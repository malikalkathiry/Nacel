import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { readdir, readFile } from 'node:fs/promises';
import { isIPv4, isIPv6 } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import type pg from 'pg';
import {
	MEDSOS_BROWSER_LIMITS,
	medsosBrowserSecretKind,
	type BrowserObservationSnapshot
} from '../src/lib/medsos/browser.ts';
import type { SocialPlatform } from '../src/lib/medsos/posts.ts';
import type { SecretsKeyRing } from '../src/lib/server/vault/crypto.ts';
import { getWorkerSecretsKeyRing } from './secrets.ts';
import {
	BROWSER_READER_INACTIVE_REASON,
	BrowserWorkerError,
	isBrowserNoSandboxAllowed,
	type BrowserChildRequest,
	type BrowserChildSuccess
} from './social-browser-child.ts';

export const BROWSER_WORKER_LIMITS = {
	timeoutMs: 30_000,
	maxRssMb: 512,
	maxOldSpaceMb: 256,
	rssPollMs: 250
} as const;

const repoRoot = resolve(import.meta.dirname, '..');
const defaultChildScript = resolve(import.meta.dirname, 'social-browser-child.ts');

let inProcessBusy = false;

function isInternalAddress(address: string): boolean {
	if (isIPv4(address)) {
		const [a, b] = address.split('.').map(Number);
		return (
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 100 && b >= 64 && b <= 127) ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			a >= 224
		);
	}
	if (isIPv6(address)) {
		const lower = address.toLowerCase();
		if (lower.startsWith('::ffff:')) return isInternalAddress(lower.slice(7));
		return (
			lower === '::' ||
			lower === '::1' ||
			lower.startsWith('fc') ||
			lower.startsWith('fd') ||
			lower.startsWith('fe8') ||
			lower.startsWith('fe9') ||
			lower.startsWith('fea') ||
			lower.startsWith('feb')
		);
	}
	return true;
}

export async function buildBrowserTargetUrl(
	platform: SocialPlatform,
	handle: string,
	overrideUrl?: string,
	allowLocalhostForTest = false
): Promise<string> {
	let candidate = overrideUrl;
	if (!candidate) {
		const cleaned = handle.trim().replace(/^@+/, '');
		if (!/^[A-Za-z0-9._-]{1,100}$/.test(cleaned)) {
			throw new BrowserWorkerError('handle_tidak_valid', 'Handle akun tidak valid.');
		}
		if (platform === 'instagram') candidate = `https://www.instagram.com/${cleaned}/`;
		else if (platform === 'facebook') candidate = `https://www.facebook.com/${cleaned}`;
		else if (platform === 'threads') candidate = `https://www.threads.net/@${cleaned}`;
		else candidate = `https://www.tiktok.com/@${cleaned}`;
	}

	const parsed = new URL(candidate);
	if (parsed.username || parsed.password) {
		throw new BrowserWorkerError('url_tidak_diizinkan', 'URL target tidak diizinkan.');
	}
	if (!allowLocalhostForTest && parsed.protocol !== 'https:') {
		throw new BrowserWorkerError('url_tidak_diizinkan', 'URL target wajib HTTPS.');
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
		throw new BrowserWorkerError('url_tidak_diizinkan', 'Protokol URL tidak didukung.');
	}
	const host = parsed.hostname.replace(/^\[|\]$/g, '');
	if (isIPv4(host) || isIPv6(host)) {
		if (!allowLocalhostForTest && isInternalAddress(host)) {
			throw new BrowserWorkerError('url_tidak_diizinkan', 'Host internal tidak diizinkan.');
		}
		return parsed.toString();
	}
	const addresses = await lookup(host, { all: true }).catch(() => []);
	if (addresses.length === 0) {
		throw new BrowserWorkerError('url_tidak_diizinkan', 'Host target tidak ditemukan.');
	}
	if (!allowLocalhostForTest && addresses.some((entry) => isInternalAddress(entry.address))) {
		throw new BrowserWorkerError('url_tidak_diizinkan', 'Host internal tidak diizinkan.');
	}
	return parsed.toString();
}

export function sanitizeBrowserSyncError(error: unknown): string {
	if (error instanceof BrowserWorkerError) {
		if (error.code === 'sandbox_tidak_tersedia') {
			return BROWSER_READER_INACTIVE_REASON;
		}
		if (error.code === 'browser_timeout') return 'Pembacaan browser melewati batas waktu.';
		if (error.code === 'browser_memori') return 'Penggunaan memori browser melewati batas.';
		if (error.code === 'sesi_tidak_valid') return 'Sesi browser tidak valid atau kedaluwarsa.';
		return error.message.slice(0, 200);
	}
	return 'Pembacaan browser eksperimen gagal.';
}

export async function readProcessGroupRssBytes(pgid: number): Promise<number | null> {
	try {
		const entries = await readdir('/proc');
		let totalPages = 0;
		let found = false;
		for (const name of entries) {
			if (!/^\d+$/.test(name)) continue;
			try {
				const stat = await readFile(`/proc/${name}/stat`, 'utf8');
				const closeParen = stat.lastIndexOf(')');
				if (closeParen < 0) continue;
				const fieldsAfterComm = stat.slice(closeParen + 2).split(' ');
				if (Number(fieldsAfterComm[2]) !== pgid) continue;
				const statm = await readFile(`/proc/${name}/statm`, 'utf8');
				const rssPages = Number(statm.trim().split(/\s+/)[1]);
				if (Number.isFinite(rssPages) && rssPages > 0) {
					totalPages += rssPages;
					found = true;
				}
			} catch {
				continue;
			}
		}
		return found ? totalPages * 4096 : null;
	} catch {
		return null;
	}
}

export function killProcessGroup(pid: number | undefined): void {
	if (!pid) return;
	try {
		process.kill(-pid, 'SIGKILL');
	} catch {
		try {
			process.kill(pid, 'SIGKILL');
		} catch {
			return;
		}
	}
}

export function buildIsolatedBrowserChildEnv(maxRssMb: number): NodeJS.ProcessEnv {
	return {
		NODE_ENV: process.env.NODE_ENV ?? 'production',
		PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
		LANG: process.env.LANG ?? 'C.UTF-8',
		TZ: process.env.TZ ?? 'Asia/Jakarta',
		HOME: tmpdir(),
		NACEL_BROWSER_MAX_RSS_MB: String(maxRssMb)
	};
}

export function buildIsolatedBrowserChildArgs(options: {
	childScript: string;
	maxOldSpaceMb: number;
}): string[] {
	const tempRoot = resolve(tmpdir());
	const readRoots = [
		resolve(repoRoot, 'worker'),
		resolve(repoRoot, 'src', 'lib'),
		resolve(repoRoot, 'node_modules'),
		resolve(options.childScript),
		'/usr',
		'/lib',
		'/lib64',
		'/etc',
		'/opt',
		'/proc/sys/fs/binfmt_misc',
		'/proc/version',
		'/run/WSL',
		tempRoot
	];
	return [
		'--permission',
		'--allow-child-process',
		...new Set(readRoots).values().map((root) => `--allow-fs-read=${root}`),
		`--allow-fs-write=${tempRoot}`,
		`--max-old-space-size=${options.maxOldSpaceMb}`,
		options.childScript
	];
}

export type IsolatedBrowserReadOptions = {
	timeoutMs?: number;
	maxRssMb?: number;
	maxOldSpaceMb?: number;
	childScript?: string;
};

type ChildReply = BrowserChildSuccess | { ok: false; code?: string; message?: string };

export async function runIsolatedBrowserRead(
	request: BrowserChildRequest,
	options: IsolatedBrowserReadOptions = {}
): Promise<BrowserChildSuccess> {
	const timeoutMs = options.timeoutMs ?? BROWSER_WORKER_LIMITS.timeoutMs;
	const maxRssMb = options.maxRssMb ?? BROWSER_WORKER_LIMITS.maxRssMb;
	const maxOldSpaceMb = options.maxOldSpaceMb ?? BROWSER_WORKER_LIMITS.maxOldSpaceMb;
	const childScript = options.childScript ?? defaultChildScript;
	const maxRssBytes = maxRssMb * 1024 * 1024;
	const childArgs = buildIsolatedBrowserChildArgs({ childScript, maxOldSpaceMb });

	return await new Promise<BrowserChildSuccess>((resolveResult, rejectResult) => {
		const child = spawn(process.execPath, childArgs, {
			detached: true,
			stdio: ['pipe', 'ignore', 'pipe', 'ipc'],
			env: buildIsolatedBrowserChildEnv(maxRssMb)
		});
		let settled = false;
		let stderrBuf = '';

		const cleanup = () => {
			clearTimeout(timeoutTimer);
			clearInterval(rssInterval);
			killProcessGroup(child.pid);
		};

		const fail = (err: BrowserWorkerError) => {
			if (settled) return;
			settled = true;
			cleanup();
			rejectResult(err);
		};

		const timeoutTimer = setTimeout(() => {
			fail(new BrowserWorkerError('browser_timeout'));
		}, timeoutMs);

		const rssInterval = setInterval(() => {
			if (!child.pid || settled) return;
			void readProcessGroupRssBytes(child.pid).then((rss) => {
				if (rss !== null && rss > maxRssBytes) {
					fail(
						new BrowserWorkerError(
							'browser_memori',
							`Memori grup proses browser (${Math.round(rss / 1048576)} MB) melebihi batas ${maxRssMb} MB`
						)
					);
				}
			});
		}, BROWSER_WORKER_LIMITS.rssPollMs);

		child.stderr?.on('data', (chunk: Buffer) => {
			if (stderrBuf.length < 1024) stderrBuf += chunk.toString('utf8');
		});

		child.on('message', (msg: ChildReply) => {
			if (settled) return;
			settled = true;
			cleanup();
			if (msg && msg.ok) {
				resolveResult(msg);
				return;
			}
			const code = msg && !msg.ok && msg.code ? msg.code : 'browser_gagal';
			const message = msg && !msg.ok && msg.message ? msg.message : undefined;
			rejectResult(new BrowserWorkerError(code, message));
		});

		child.on('error', (err) => {
			fail(new BrowserWorkerError('browser_gagal', err.message));
		});

		child.on('exit', (code, signal) => {
			if (settled) return;
			if (signal === 'SIGKILL') {
				fail(new BrowserWorkerError('browser_memori'));
				return;
			}
			fail(new BrowserWorkerError('browser_gagal', stderrBuf || `exit=${code ?? 'unknown'}`));
		});

		child.stdin?.end(JSON.stringify(request));
	});
}

async function inWorkspaceTx<T>(
	pool: pg.Pool,
	workspaceId: string,
	work: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
	const client = await pool.connect();
	let broken = false;
	try {
		await client.query('BEGIN');
		await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);
		const result = await work(client);
		await client.query('COMMIT');
		return result;
	} catch (error) {
		try {
			await client.query('ROLLBACK');
		} catch {
			broken = true;
		}
		throw error;
	} finally {
		client.release(broken);
	}
}

function todayJakarta(): string {
	return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
}

function formatDateKey(value: string | Date | null): string | null {
	if (!value) return null;
	if (typeof value === 'string') return value.slice(0, 10);
	return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(value);
}

export type SyncBrowserChannelOptions = {
	enabled?: () => boolean;
	allowNoSandbox?: () => boolean;
	keyRing?: SecretsKeyRing;
	targetUrlOverride?: string;
	allowLocalhostForTest?: boolean;
	executablePath?: string;
	timeoutMs?: number;
	maxRssMb?: number;
	dailyCap?: number;
	minDelaySeconds?: number;
	maxJitterSeconds?: number;
	ignoreDelayForTest?: boolean;
	source?: 'browser_eksperimen' | 'situs_tiruan';
	childScript?: string;
};

export type SyncBrowserChannelResult =
	| {
			ok: false;
			skipped:
				| 'disabled_global'
				| 'busy'
				| 'not_found'
				| 'inactive'
				| 'cooldown'
				| 'daily_limit'
				| 'no_secret';
	  }
	| {
			ok: false;
			skipped: 'sandbox_unavailable';
			reason: string;
	  }
	| {
			ok: true;
			status: 'aktif' | 'perlu_verifikasi' | 'perlu_sambung_ulang';
			snapshot: BrowserObservationSnapshot | null;
			checkpointReason: string | null;
	  };

async function recordServerReaderInactive(input: {
	pool: pg.Pool;
	workspaceId: string;
	channelId: string;
	previousStatus: string;
	previousVersion: number;
	usedToday: number;
	syncDate: string;
}): Promise<SyncBrowserChannelResult> {
	await inWorkspaceTx(input.pool, input.workspaceId, async (client) => {
		const { rows } = await client.query<{
			browser_checkpoint_reason: string | null;
			browser_daily_date: string | Date | null;
		}>(
			`SELECT browser_checkpoint_reason, browser_daily_date
			 FROM social_channels
			 WHERE workspace_id = $1 AND id = $2
			 FOR UPDATE`,
			[input.workspaceId, input.channelId]
		);
		const current = rows[0];
		const alreadyRecordedThisPeriod =
			current?.browser_checkpoint_reason === BROWSER_READER_INACTIVE_REASON &&
			formatDateKey(current.browser_daily_date) === input.syncDate;

		if (alreadyRecordedThisPeriod) {
			await client.query(
				`UPDATE social_channels
				 SET browser_last_sync_at = now(),
				     updated_at = now()
				 WHERE workspace_id = $1 AND id = $2`,
				[input.workspaceId, input.channelId]
			);
			return;
		}

		await client.query(
			`UPDATE social_channels
			 SET browser_checkpoint_reason = $3,
			     browser_last_sync_at = now(),
			     browser_daily_date = $4::date,
			     browser_daily_count = $5,
			     version = version + 1,
			     updated_at = now()
			 WHERE workspace_id = $1 AND id = $2`,
			[
				input.workspaceId,
				input.channelId,
				BROWSER_READER_INACTIVE_REASON,
				input.syncDate,
				input.usedToday
			]
		);

		await client.query(
			`SELECT append_audit('system', NULL, $1, 'social_channel', $2::uuid, NULL, $3::jsonb, $4::jsonb)`,
			[
				'gagal',
				input.channelId,
				JSON.stringify({
					status: input.previousStatus,
					browserDailyCount: input.usedToday,
					version: input.previousVersion
				}),
				JSON.stringify({
					status: input.previousStatus,
					readerState: 'nonaktif_server',
					reason: BROWSER_READER_INACTIVE_REASON,
					browserDailyCount: input.usedToday,
					version: input.previousVersion + 1
				})
			]
		);
	});

	return {
		ok: false,
		skipped: 'sandbox_unavailable',
		reason: BROWSER_READER_INACTIVE_REASON
	};
}

async function persistBrowserSyncOutcome(input: {
	pool: pg.Pool;
	workspaceId: string;
	channelId: string;
	previousStatus: string;
	previousVersion: number;
	usedToday: number;
	syncDate: string;
	incrementDailyCount: boolean;
	outcome: BrowserChildSuccess;
}): Promise<SyncBrowserChannelResult> {
	await inWorkspaceTx(input.pool, input.workspaceId, async (client) => {
		const nextCount = input.incrementDailyCount ? input.usedToday + 1 : input.usedToday;
		await client.query(
			`UPDATE social_channels
			 SET status = $3,
			     browser_checkpoint_reason = $4,
			     browser_last_sync_at = CASE WHEN $8 THEN now() ELSE browser_last_sync_at END,
			     browser_daily_date = $5::date,
			     browser_daily_count = $6,
			     browser_snapshot = COALESCE($7::jsonb, browser_snapshot),
			     version = version + 1,
			     updated_at = now()
			 WHERE workspace_id = $1 AND id = $2`,
			[
				input.workspaceId,
				input.channelId,
				input.outcome.status,
				input.outcome.status === 'aktif' ? null : input.outcome.checkpointReason,
				input.syncDate,
				nextCount,
				input.outcome.snapshot ? JSON.stringify(input.outcome.snapshot) : null,
				input.incrementDailyCount
			]
		);

		await client.query(
			`SELECT append_audit('system', NULL, $1, 'social_channel', $2::uuid, NULL, $3::jsonb, $4::jsonb)`,
			[
				input.outcome.status === 'aktif' ? 'dieksekusi' : 'gagal',
				input.channelId,
				JSON.stringify({
					status: input.previousStatus,
					browserDailyCount: input.usedToday,
					version: input.previousVersion
				}),
				JSON.stringify({
					status: input.outcome.status,
					browserDailyCount: nextCount,
					hasSnapshot: Boolean(input.outcome.snapshot),
					checkpointReason: input.outcome.checkpointReason,
					version: input.previousVersion + 1
				})
			]
		);
	});

	return {
		ok: true,
		status: input.outcome.status,
		snapshot: input.outcome.snapshot,
		checkpointReason: input.outcome.checkpointReason
	};
}

export async function syncExperimentalBrowserChannel(
	pool: pg.Pool,
	channelId: string,
	options: SyncBrowserChannelOptions = {}
): Promise<SyncBrowserChannelResult> {
	const isEnabled = options.enabled ?? (() => process.env.MEDSOS_BROWSER_ENABLED === 'true');
	if (!isEnabled()) {
		return { ok: false, skipped: 'disabled_global' };
	}

	if (inProcessBusy) {
		return { ok: false, skipped: 'busy' };
	}
	inProcessBusy = true;

	try {
		const { rows: channelRows } = await pool.query<{
			id: string;
			workspace_id: string;
			platform: string;
			handle: string;
			status: string;
			connection_mode: string;
			browser_last_sync_at: Date | null;
			browser_daily_count: number;
			browser_daily_date: string | Date | null;
			version: number;
		}>('SELECT * FROM get_social_browser_channel_for_worker($1)', [channelId]);

		const channel = channelRows[0];
		if (!channel) return { ok: false, skipped: 'not_found' };
		if (channel.status !== 'aktif') return { ok: false, skipped: 'inactive' };

		const syncDate = todayJakarta();
		const dailyCap = options.dailyCap ?? MEDSOS_BROWSER_LIMITS.maxDailyReadsPerChannel;
		const existingDate = formatDateKey(channel.browser_daily_date);
		const usedToday = existingDate === syncDate ? channel.browser_daily_count : 0;

		const noSandboxAllowed =
			options.allowNoSandbox !== undefined
				? options.allowNoSandbox() === true
				: isBrowserNoSandboxAllowed();
		if (!noSandboxAllowed) {
			return await recordServerReaderInactive({
				pool,
				workspaceId: channel.workspace_id,
				channelId: channel.id,
				previousStatus: channel.status,
				previousVersion: channel.version,
				usedToday,
				syncDate
			});
		}

		if (usedToday >= dailyCap) {
			return { ok: false, skipped: 'daily_limit' };
		}

		if (!options.ignoreDelayForTest && channel.browser_last_sync_at) {
			const minDelay = options.minDelaySeconds ?? MEDSOS_BROWSER_LIMITS.minDelaySeconds;
			const maxJitter = options.maxJitterSeconds ?? MEDSOS_BROWSER_LIMITS.maxDelayJitterSeconds;
			const jitter = maxJitter > 0 ? randomInt(0, maxJitter + 1) : 0;
			const elapsedSec = (Date.now() - new Date(channel.browser_last_sync_at).getTime()) / 1000;
			if (elapsedSec < minDelay + jitter) {
				return { ok: false, skipped: 'cooldown' };
			}
		}

		const kind = medsosBrowserSecretKind(channel.id);
		const secretRes = await pool.query<{
			kind: string;
			ciphertext: Buffer;
			nonce: Buffer;
			key_version: number;
		}>('SELECT kind, ciphertext, nonce, key_version FROM read_workspace_secret($1, $2)', [
			channel.workspace_id,
			kind
		]);
		const secretRow = secretRes.rows[0];
		if (!secretRow) {
			return { ok: false, skipped: 'no_secret' };
		}

		const keyRing = options.keyRing ?? getWorkerSecretsKeyRing();
		const versionKey = keyRing.keys.get(secretRow.key_version);
		if (!versionKey) {
			return { ok: false, skipped: 'no_secret' };
		}

		const lockAcquired = await inWorkspaceTx(pool, channel.workspace_id, async (client) => {
			const res = await client.query<{ locked: boolean }>(
				`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked`,
				[`medsos_browser_sync:${channel.workspace_id}:${channel.id}`]
			);
			return res.rows[0]?.locked === true;
		});
		if (!lockAcquired) {
			return { ok: false, skipped: 'busy' };
		}

		const targetUrl = await buildBrowserTargetUrl(
			channel.platform as SocialPlatform,
			channel.handle,
			options.targetUrlOverride,
			Boolean(options.allowLocalhostForTest)
		);

		let outcome: BrowserChildSuccess;
		try {
			outcome = await runIsolatedBrowserRead(
				{
					workspaceId: channel.workspace_id,
					kind,
					encrypted: {
						ciphertextBase64: secretRow.ciphertext.toString('base64'),
						nonceBase64: secretRow.nonce.toString('base64'),
						keyVersion: secretRow.key_version
					},
					decryptionKeyBase64: versionKey.toString('base64'),
					platform: channel.platform as SocialPlatform,
					targetUrl,
					executablePath: options.executablePath,
					timeoutMs: options.timeoutMs,
					allowLocalhostForTest: options.allowLocalhostForTest,
					allowNoSandbox: true,
					source: options.source
				},
				{
					timeoutMs: options.timeoutMs,
					maxRssMb: options.maxRssMb,
					childScript: options.childScript
				}
			);
		} catch (error) {
			if (error instanceof BrowserWorkerError && error.code === 'sandbox_tidak_tersedia') {
				return await recordServerReaderInactive({
					pool,
					workspaceId: channel.workspace_id,
					channelId: channel.id,
					previousStatus: channel.status,
					previousVersion: channel.version,
					usedToday,
					syncDate
				});
			}
			const reason = sanitizeBrowserSyncError(error);
			outcome = {
				ok: true,
				status: 'perlu_sambung_ulang',
				checkpointReason: reason,
				snapshot: null
			};
		}

		return await persistBrowserSyncOutcome({
			pool,
			workspaceId: channel.workspace_id,
			channelId: channel.id,
			previousStatus: channel.status,
			previousVersion: channel.version,
			usedToday,
			syncDate,
			incrementDailyCount: true,
			outcome
		});
	} finally {
		inProcessBusy = false;
	}
}
