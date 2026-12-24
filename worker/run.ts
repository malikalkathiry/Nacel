import type pg from 'pg';
import { runTimeoutMs, runTokenTtlSeconds } from '../src/lib/server/agent/limits.ts';
import { hashRunToken, newRunToken } from '../src/lib/server/agent/run-token.ts';
import {
	classifyProviderFailure,
	HermesHttpError,
	HermesProviderError,
	type HermesClient
} from './hermes.ts';
import { buildMessages, type RunAttachment } from './prompt.ts';

export type RunTiming = {
	timeoutMs: number;
	heartbeatMs: number;
	flushMs: number;
	circuitSeconds: number;
};

export const defaultTiming: RunTiming = {
	timeoutMs: runTimeoutMs,
	heartbeatMs: 15_000,
	flushMs: 400,
	circuitSeconds: 90
};

export type RunOutcome = 'skipped' | 'selesai' | 'gagal' | 'dihentikan';

const estimateTokens = (text: string) => Math.ceil(text.length / 4);

const maxProposalNotes = 8;
const proposalNoteChars = 160;

async function loadProposalNotes(pool: pg.Pool, workspaceId: string, runId: string) {
	const client = await pool.connect();
	try {
		await client.query('BEGIN');
		await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);
		const { rows } = await client.query<{ summary: string; status: string }>(
			`SELECT p.summary, p.status FROM proposals p
			WHERE p.run_id IN (
				SELECT r.id FROM agent_runs r
				WHERE r.id <> $1 AND r.thread_id = (SELECT x.thread_id FROM agent_runs x WHERE x.id = $1)
			)
			ORDER BY p.created_at DESC LIMIT $2`,
			[runId, maxProposalNotes]
		);
		await client.query('COMMIT');
		return rows
			.reverse()
			.map(
				(row) =>
					`- "${row.summary.replace(/\s+/g, ' ').replace(/"/g, "'").slice(0, proposalNoteChars)}": ${row.status}`
			);
	} catch (error) {
		console.error('riwayat usulan', runId, (error as Error).message);
		await client.query('ROLLBACK').catch(() => undefined);
		return [];
	} finally {
		client.release();
	}
}

export async function executeRun(input: {
	pool: pg.Pool;
	hermes: HermesClient;
	runId: string;
	workerId: string;
	timing?: RunTiming;
}): Promise<RunOutcome> {
	const { pool, hermes, runId, workerId } = input;
	const timing = input.timing ?? defaultTiming;
	const token = newRunToken();

	const claimed = await pool.query<{ workspace_id: string }>(
		'SELECT workspace_id FROM claim_agent_run($1, $2, $3, $4)',
		[runId, workerId, hashRunToken(token), runTokenTtlSeconds]
	);
	if (claimed.rowCount === 0) return 'skipped';

	const history = await pool.query<{ role: string; content: string }>(
		'SELECT role, content FROM agent_run_history($1, 12)',
		[runId]
	);
	const proposalNotes = await loadProposalNotes(pool, claimed.rows[0].workspace_id, runId);
	const attachments = await pool.query<RunAttachment>(
		'SELECT name, mime, bytes FROM agent_run_attachments($1)',
		[runId]
	);

	const controller = new AbortController();
	let abortReason: 'timeout' | 'cancelled' | null = null;
	const abort = (reason: 'timeout' | 'cancelled') => {
		abortReason ??= reason;
		controller.abort();
	};
	const timeout = setTimeout(() => abort('timeout'), timing.timeoutMs);

	const heartbeat = setInterval(() => {
		void pool
			.query<{ ok: boolean }>('SELECT heartbeat_agent_run($1, $2) AS ok', [runId, workerId])
			.then((result) => {
				if (!result.rows[0].ok) abort('cancelled');
			})
			.catch(() => undefined);
	}, timing.heartbeatMs);

	let pending = '';
	let flushing: Promise<void> = Promise.resolve();
	const flush = () => {
		flushing = flushing
			.catch(() => undefined)
			.then(async () => {
				if (!pending) return;
				const chunk = pending;
				pending = '';
				const result = await pool.query<{ ok: boolean }>(
					'SELECT append_agent_text($1, $2, $3) AS ok',
					[runId, workerId, chunk]
				);
				if (!result.rows[0].ok) abort('cancelled');
			});
		return flushing;
	};
	const flusher = setInterval(() => void flush().catch(() => undefined), timing.flushMs);

	const openCircuit = () =>
		pool.query('SELECT open_agent_circuit($1)', [timing.circuitSeconds]).catch(() => undefined);

	let status: 'selesai' | 'gagal' = 'gagal';
	let errorCode: string | null = 'hermes_gagal';
	let finalText: string | null = null;
	let tokensIn = 0;
	let tokensOut = 0;
	try {
		const result = await hermes({
			messages: buildMessages(history.rows, attachments.rows, proposalNotes),
			sessionToken: token,
			signal: controller.signal,
			onText: (chunk) => {
				pending += chunk;
			}
		});
		const text = result.text.trim();
		if (text) {
			status = 'selesai';
			errorCode = null;
			finalText = text;
		} else {
			errorCode = 'jawaban_kosong';
		}
		const promptChars = history.rows.reduce((sum, row) => sum + row.content.length, 0);
		tokensIn = result.tokensIn ?? Math.ceil(promptChars / 4);
		tokensOut = result.tokensOut ?? estimateTokens(text);
	} catch (error) {
		if (abortReason === 'timeout') errorCode = 'waktu_habis';
		else if (abortReason === 'cancelled') errorCode = 'dihentikan';
		else if (error instanceof HermesProviderError) {
			const failure = classifyProviderFailure(error.detail);
			errorCode = failure.code;
			tokensIn = error.tokensIn ?? 0;
			tokensOut = error.tokensOut ?? 0;
			pending = '';
			if (failure.circuit) await openCircuit();
		} else if (error instanceof HermesHttpError && error.status === 429) {
			errorCode = 'penyedia_penuh';
			await openCircuit();
		}
	} finally {
		clearTimeout(timeout);
		clearInterval(heartbeat);
		clearInterval(flusher);
		await flush().catch(() => undefined);
	}

	const finished = await pool.query<{ ok: boolean }>(
		'SELECT finish_agent_run($1, $2, $3, $4, $5, $6, $7) AS ok',
		[runId, workerId, status, errorCode, finalText, tokensIn, tokensOut]
	);
	if (!finished.rows[0].ok) return 'dihentikan';
	return status;
}
