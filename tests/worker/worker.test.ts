import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { enqueueRun, stopWorkspaceRuns } from '../../src/lib/server/agent/enqueue.ts';
import { callTool } from '../../src/lib/server/agent/tool-call.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { agentEvents, agentMessages, agentRuns, contacts } from '../../src/lib/server/db/schema.ts';
import { setAgentPaused } from '../../src/lib/server/gateway/service.ts';
import { createHermesClient } from '../../worker/hermes.ts';
import { reapGraceEndsAt, startWorker } from '../../worker/index.ts';
import { systemPrompt } from '../../worker/prompt.ts';
import { executeRun, type RunTiming } from '../../worker/run.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();
const limits = { workspaceDailyLimit: 1000, globalDailyLimit: 1_000_000 };
const timing: RunTiming = { timeoutMs: 2000, heartbeatMs: 60, flushMs: 40, circuitSeconds: 30 };

type Script = (context: {
	token: string;
	headers: Headers;
	body: { messages: { role: string; content: unknown }[] };
	write: (text: string) => void;
	toolStarted: () => void;
	end: () => void;
	fail: (
		detail: string,
		shownText?: string,
		usage?: { prompt: number; completion: number }
	) => void;
	finish: (reason: string) => void;
}) => Promise<void> | void;

const servers: Server[] = [];
afterAll(async () => {
	await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
});

async function fakeHermes(script: Script, status = 200) {
	const server = createServer((request, response) => {
		const headers = new Headers(request.headers as Record<string, string>);
		const chunks: Buffer[] = [];
		request.on('data', (chunk: Buffer) => chunks.push(chunk));
		request.on('end', () => {
			const body = JSON.parse(
				Buffer.concat(chunks).toString('utf8') || '{}'
			) as Parameters<Script>[0]['body'];
			if (status !== 200) {
				response.writeHead(status).end();
				return;
			}
			response.writeHead(200, { 'Content-Type': 'text/event-stream' });
			const write = (text: string) =>
				response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
			const toolStarted = () =>
				response.write(
					`event: hermes.tool.progress\ndata: ${JSON.stringify({ choices: [{ delta: { content: 'list_products' } }] })}\n\n`
				);
			const end = () => {
				response.write(
					`data: ${JSON.stringify({ usage: { prompt_tokens: 50, completion_tokens: 9 } })}\n\n`
				);
				response.write('data: [DONE]\n\n');
				response.end();
			};
			const finish = (reason: string) => {
				response.write(
					`data: ${JSON.stringify({
						choices: [{ index: 0, delta: {}, finish_reason: reason }],
						usage: { prompt_tokens: 50, completion_tokens: 9 }
					})}\n\n`
				);
				response.write('data: [DONE]\n\n');
				response.end();
			};
			const fail = (detail: string, shownText = detail, usage = { prompt: 0, completion: 0 }) => {
				write(shownText);
				response.write(
					`data: ${JSON.stringify({
						choices: [{ index: 0, delta: {}, finish_reason: 'error' }],
						usage: { prompt_tokens: usage.prompt, completion_tokens: usage.completion },
						error: { message: detail, type: 'agent_error' },
						hermes: { completed: false, failed: true, error: detail, error_code: 'agent_error' }
					})}\n\n`
				);
				response.write('data: [DONE]\n\n');
				response.end();
			};
			const token = headers.get('x-hermes-session-id') ?? '';
			void Promise.resolve(
				script({ token, headers, body, write, toolStarted, end, fail, finish })
			).catch(() => response.destroy());
		});
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return createHermesClient({
		url: `http://127.0.0.1:${port}/v1/chat/completions`,
		apiKey: 'kunci-uji'
	});
}

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const enqueue = async (prompt = 'Berapa stok?') => {
		const result = await run((db) =>
			enqueueRun(db, {
				workspaceId: created.workspaceId,
				userId: created.userId,
				threadId: null,
				prompt,
				...limits
			})
		);
		if (!result.ok) throw new Error(result.reason);
		return result.runId;
	};
	const getRun = async (runId: string) =>
		(await run((db) => db.select().from(agentRuns).where(eq(agentRuns.id, runId))))[0];
	return { ...created, run, enqueue, getRun };
}

describe('eksekusi run', () => {
	afterEach(async () => {
		await database.admin.query("UPDATE agent_runtime SET open_until = now() - interval '1 second'");
	});

	it('menunda penyapu 5 menit setelah box bangun dari tidur', () => {
		expect(reapGraceEndsAt(0, 30_000, 30_000, 0)).toBe(0);
		expect(reapGraceEndsAt(0, 89_000, 30_000, 0)).toBe(0);
		expect(reapGraceEndsAt(0, 14 * 60_000, 30_000, 0)).toBe(19 * 60_000);
		expect(reapGraceEndsAt(14 * 60_000, 14 * 60_000 + 30_000, 30_000, 19 * 60_000)).toBe(
			19 * 60_000
		);
	});

	it('memanggil Hermes dengan token run, Hermes memakai Tool API, jawaban tersimpan', async () => {
		const t = await tenant('sukses');
		await t.run((db) =>
			db.insert(contacts).values({ workspaceId: t.workspaceId, name: 'Bu Rina' })
		);
		const seen: string[] = [];
		const hermes = await fakeHermes(async ({ token, headers, write, end }) => {
			seen.push(headers.get('authorization') ?? '');
			const list = await callTool(database.app, { token, tool: 'list_contacts', body: {} });
			const submit = await callTool(database.app, {
				token,
				tool: 'submit_proposal',
				body: { actionType: 'contact.create', params: { name: 'Pak Dedi' } }
			});
			write(`Ada ${(list.body as { data: unknown[] }).data.length} kontak. `);
			write(submit.status === 200 ? 'Pak Dedi ditambahkan.' : 'gagal');
			end();
		});
		const runId = await t.enqueue();
		expect(await executeRun({ pool: database.worker, hermes, runId, workerId: 'w1', timing })).toBe(
			'selesai'
		);

		expect(seen[0]).toBe('Bearer kunci-uji');
		const row = await t.getRun(runId);
		expect(row).toMatchObject({ status: 'selesai', errorCode: null, toolCallsCount: 2 });
		const messages = await t.run((db) =>
			db.select().from(agentMessages).orderBy(agentMessages.createdAt)
		);
		expect(messages.at(-1)).toMatchObject({
			role: 'assistant',
			content: 'Ada 1 kontak. Pak Dedi ditambahkan.'
		});
		const events = await t.run((db) =>
			db.select().from(agentEvents).where(eq(agentEvents.runId, runId)).orderBy(agentEvents.seq)
		);
		expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
		expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['status', 'tool', 'teks']));
		expect(events.at(-1)).toMatchObject({ type: 'status', payload: { status: 'selesai' } });
		const names = await t.run((db) => db.select().from(contacts).orderBy(contacts.name));
		expect(names.map((c) => c.name)).toEqual(['Bu Rina', 'Pak Dedi']);
	});

	it('hanya menyimpan teks sesudah tool terakhir sebagai jawaban, bukan narasi di antaranya', async () => {
		const t = await tenant('narasi');
		const hermes = await fakeHermes(({ write, toolStarted, end }) => {
			write('Saya cek dulu produknya. ');
			toolStarted();
			write('Saya perlu schema dulu. ');
			toolStarted();
			write('Stok Teh Botol 9 botol.');
			end();
		});
		const runId = await t.enqueue();
		await executeRun({ pool: database.worker, hermes, runId, workerId: 'w1', timing });
		const messages = await t.run((db) =>
			db.select().from(agentMessages).orderBy(agentMessages.createdAt)
		);
		expect(messages.at(-1)).toMatchObject({
			role: 'assistant',
			content: 'Stok Teh Botol 9 botol.'
		});
	});

	it('potongan teks tetap berurutan walau penulisan pertama lambat', async () => {
		const t = await tenant('urutan-teks');
		const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		const hermes = await fakeHermes(async ({ write, end }) => {
			write('Satu ');
			await pause(timing.flushMs * 2);
			write('dua ');
			await pause(timing.flushMs * 2);
			write('tiga.');
			end();
		});
		let delayed = false;
		const slowFirstAppend = new Proxy(database.worker, {
			get(target, property, receiver) {
				if (property !== 'query') return Reflect.get(target, property, receiver) as unknown;
				return async (text: string, values?: unknown[]) => {
					if (!delayed && String(text).includes('append_agent_text')) {
						delayed = true;
						await pause(timing.flushMs * 5);
					}
					return target.query(text, values);
				};
			}
		});
		const runId = await t.enqueue();
		await executeRun({ pool: slowFirstAppend, hermes, runId, workerId: 'w1', timing });
		const events = await t.run((db) =>
			db.select().from(agentEvents).where(eq(agentEvents.runId, runId)).orderBy(agentEvents.seq)
		);
		const streamed = events
			.filter((event) => event.type === 'teks')
			.map((event) => (event.payload as { text: string }).text)
			.join('');
		expect(streamed).toBe('Satu dua tiga.');
	});

	it('memakai teks terakhir yang ada bila agen diam sesudah tool terakhir', async () => {
		const t = await tenant('narasi-diam');
		const hermes = await fakeHermes(({ write, toolStarted, end }) => {
			write('Usulan sudah diajukan dan menunggu persetujuanmu.');
			toolStarted();
			end();
		});
		const runId = await t.enqueue();
		expect(await executeRun({ pool: database.worker, hermes, runId, workerId: 'w1', timing })).toBe(
			'selesai'
		);
		const messages = await t.run((db) =>
			db.select().from(agentMessages).orderBy(agentMessages.createdAt)
		);
		expect(messages.at(-1)).toMatchObject({
			content: 'Usulan sudah diajukan dan menunggu persetujuanmu.'
		});
	});

	it('token run tidak berlaku lagi sesudah selesai', async () => {
		const t = await tenant('tokenmati');
		let captured = '';
		const hermes = await fakeHermes(({ token, write, end }) => {
			captured = token;
			write('Halo');
			end();
		});
		await executeRun({
			pool: database.worker,
			hermes,
			runId: await t.enqueue(),
			workerId: 'w1',
			timing
		});
		const after = await callTool(database.app, {
			token: captured,
			tool: 'get_agent_context',
			body: {}
		});
		expect(after.status).toBe(401);
	});

	it('429 dari penyedia menandai gagal dan membuka pemutus sirkuit', async () => {
		const t = await tenant('penuh');
		const hermes = await fakeHermes(() => undefined, 429);
		const runId = await t.enqueue();
		expect(await executeRun({ pool: database.worker, hermes, runId, workerId: 'w1', timing })).toBe(
			'gagal'
		);
		expect(await t.getRun(runId)).toMatchObject({ status: 'gagal', errorCode: 'penyedia_penuh' });
		const next = await t.run((db) =>
			enqueueRun(db, {
				workspaceId: t.workspaceId,
				userId: t.userId,
				threadId: null,
				prompt: 'lagi',
				...limits
			})
		);
		expect(next).toEqual({ ok: false, reason: 'circuit_open' });
		await database.admin.query("UPDATE agent_runtime SET open_until = now() - interval '1 second'");
	});

	const providerRefusal = (t: Awaited<ReturnType<typeof tenant>>, runId: string) =>
		t.run((db) => db.select().from(agentMessages).where(eq(agentMessages.runId, runId)));

	it('402 yang dialirkan Hermes sebagai teks jawaban ditandai gagal, tidak disimpan, dan membuka sirkuit', async () => {
		const t = await tenant('habis');
		const detail = 'HTTP 402: Insufficient credits';
		const hermes = await fakeHermes(({ fail }) =>
			fail(
				detail,
				`Billing or credits exhausted: ${detail}\n\nYou can switch providers temporarily with /model <model> --provider <provider>.`
			)
		);
		const runId = await t.enqueue();
		expect(await executeRun({ pool: database.worker, hermes, runId, workerId: 'w1', timing })).toBe(
			'gagal'
		);
		expect(await t.getRun(runId)).toMatchObject({
			status: 'gagal',
			errorCode: 'penyedia_habis'
		});
		const stored = await providerRefusal(t, runId);
		expect(stored.map((m) => m.role)).toEqual(['user']);
		const next = await t.run((db) =>
			enqueueRun(db, {
				workspaceId: t.workspaceId,
				userId: t.userId,
				threadId: null,
				prompt: 'lagi',
				...limits
			})
		);
		expect(next).toEqual({ ok: false, reason: 'circuit_open' });
	});

	it('galat 5xx penyedia ditandai penyedia_galat dan membuka sirkuit', async () => {
		const t = await tenant('galat5xx');
		const hermes = await fakeHermes(({ fail }) =>
			fail('HTTP 503: upstream unavailable', undefined, { prompt: 120, completion: 15 })
		);
		const runId = await t.enqueue();
		await executeRun({ pool: database.worker, hermes, runId, workerId: 'w1', timing });
		expect(await t.getRun(runId)).toMatchObject({ status: 'gagal', errorCode: 'penyedia_galat' });
		expect((await providerRefusal(t, runId)).map((m) => m.role)).toEqual(['user']);
		const usage = await database.admin.query(
			'SELECT tokens_in, tokens_out FROM agent_runs WHERE id = $1',
			[runId]
		);
		expect(usage.rows[0]).toEqual({ tokens_in: 120, tokens_out: 15 });
		const next = await t.run((db) =>
			enqueueRun(db, {
				workspaceId: t.workspaceId,
				userId: t.userId,
				threadId: null,
				prompt: 'lagi',
				...limits
			})
		);
		expect(next).toEqual({ ok: false, reason: 'circuit_open' });
	});

	it('429 yang dialirkan Hermes menjadi penyedia_penuh dan membuka sirkuit', async () => {
		const t = await tenant('penuh-stream');
		const hermes = await fakeHermes(({ fail }) => fail('HTTP 429: Rate limit reached'));
		const runId = await t.enqueue();
		await executeRun({ pool: database.worker, hermes, runId, workerId: 'w1', timing });
		expect(await t.getRun(runId)).toMatchObject({ status: 'gagal', errorCode: 'penyedia_penuh' });
		const next = await t.run((db) =>
			enqueueRun(db, {
				workspaceId: t.workspaceId,
				userId: t.userId,
				threadId: null,
				prompt: 'lagi',
				...limits
			})
		);
		expect(next).toEqual({ ok: false, reason: 'circuit_open' });
	});

	it('galat penyedia lain (400, tanpa pesan) gagal tanpa membuka sirkuit', async () => {
		const t = await tenant('galat-lain');
		const bad = await fakeHermes(({ fail }) => fail('HTTP 400: context window exceeded'));
		const first = await t.enqueue();
		await executeRun({ pool: database.worker, hermes: bad, runId: first, workerId: 'w1', timing });
		expect(await t.getRun(first)).toMatchObject({ status: 'gagal', errorCode: 'penyedia_galat' });
		const silent = await fakeHermes(({ fail }) => fail(''));
		const second = await t.enqueue();
		await executeRun({
			pool: database.worker,
			hermes: silent,
			runId: second,
			workerId: 'w1',
			timing
		});
		expect(await t.getRun(second)).toMatchObject({ status: 'gagal', errorCode: 'penyedia_galat' });
		expect((await providerRefusal(t, second)).map((m) => m.role)).toEqual(['user']);
		const next = await t.run((db) =>
			enqueueRun(db, {
				workspaceId: t.workspaceId,
				userId: t.userId,
				threadId: null,
				prompt: 'lagi',
				...limits
			})
		);
		expect(next.ok).toBe(true);
	});

	it.each(['stop', 'length'])(
		'finish_reason %s dari Hermes tetap menyimpan jawaban sebagai selesai',
		async (reason) => {
			const t = await tenant(`akhir-${reason}`);
			const hermes = await fakeHermes(({ write, finish }) => {
				write('Ringkasan akhir.');
				finish(reason);
			});
			const runId = await t.enqueue();
			expect(
				await executeRun({ pool: database.worker, hermes, runId, workerId: 'w1', timing })
			).toBe('selesai');
			expect((await providerRefusal(t, runId)).map((m) => m.content)).toContain('Ringkasan akhir.');
		}
	);

	it('status usulan run sebelumnya ikut dikirim ke Hermes di run berikutnya', async () => {
		const t = await tenant('riwayat-usulan');
		let second: { role: string; content: unknown }[] = [];
		const first = await fakeHermes(async ({ token, write, end }) => {
			await callTool(database.app, {
				token,
				tool: 'submit_proposal',
				body: { actionType: 'contact.create', params: { name: 'Pak Dedi' } }
			});
			write('Pak Dedi ditambahkan.');
			end();
		});
		const firstRun = await t.enqueue('Tambah Pak Dedi');
		await executeRun({
			pool: database.worker,
			hermes: first,
			runId: firstRun,
			workerId: 'w1',
			timing
		});
		const threadId = (
			await t.run((db) => db.select().from(agentRuns).where(eq(agentRuns.id, firstRun)))
		)[0].threadId;
		const next = await fakeHermes(({ body, write, end }) => {
			second = body.messages;
			write('Ok');
			end();
		});
		const secondRun = await t.run((db) =>
			enqueueRun(db, {
				workspaceId: t.workspaceId,
				userId: t.userId,
				threadId,
				prompt: 'Apa kabar usulan tadi?',
				...limits
			})
		);
		if (!secondRun.ok) throw new Error(secondRun.reason);
		await executeRun({
			pool: database.worker,
			hermes: next,
			runId: secondRun.runId,
			workerId: 'w1',
			timing
		});
		expect(second[0].content).toBe(systemPrompt);
		const last = second.at(-1);
		expect(last?.role).toBe('user');
		expect(last?.content).toContain('usulan agen sebelumnya');
		expect(last?.content).toMatch(/- ".*Pak Dedi.*": berhasil/);
		expect(last?.content).toMatch(/Pesan pengguna:\nApa kabar usulan tadi\?$/);
	});

	it('usulan workspace lain tidak ikut ke riwayat', async () => {
		const a = await tenant('riwayat-usulan-a');
		const b = await tenant('riwayat-usulan-b');
		const withProposal = await fakeHermes(async ({ token, write, end }) => {
			await callTool(database.app, {
				token,
				tool: 'submit_proposal',
				body: { actionType: 'contact.create', params: { name: 'Rahasia B' } }
			});
			write('ok');
			end();
		});
		await executeRun({
			pool: database.worker,
			hermes: withProposal,
			runId: await b.enqueue(),
			workerId: 'w1',
			timing
		});
		let sent = '';
		const capture = await fakeHermes(({ body, write, end }) => {
			sent = JSON.stringify(body.messages);
			write('ok');
			end();
		});
		await executeRun({
			pool: database.worker,
			hermes: capture,
			runId: await a.enqueue(),
			workerId: 'w1',
			timing
		});
		expect(sent).not.toContain('Rahasia B');
		expect(sent).not.toContain('usulan agen sebelumnya');
	});

	it('Hermes yang menggantung dihentikan oleh batas waktu', async () => {
		const t = await tenant('waktu');
		const hermes = await fakeHermes(({ write }) => {
			write('setengah');
		});
		const runId = await t.enqueue();
		const started = Date.now();
		const outcome = await executeRun({
			pool: database.worker,
			hermes,
			runId,
			workerId: 'w1',
			timing: { ...timing, timeoutMs: 400 }
		});
		expect(outcome).toBe('gagal');
		expect(Date.now() - started).toBeLessThan(3000);
		expect(await t.getRun(runId)).toMatchObject({ status: 'gagal', errorCode: 'waktu_habis' });
	});

	it('jawaban kosong dan error server ditandai gagal dengan kode jelas', async () => {
		const t = await tenant('kosong');
		const empty = await fakeHermes(({ end }) => end());
		const first = await t.enqueue();
		await executeRun({
			pool: database.worker,
			hermes: empty,
			runId: first,
			workerId: 'w1',
			timing
		});
		expect(await t.getRun(first)).toMatchObject({ status: 'gagal', errorCode: 'jawaban_kosong' });
		const broken = await fakeHermes(() => undefined, 500);
		const second = await t.enqueue();
		await executeRun({
			pool: database.worker,
			hermes: broken,
			runId: second,
			workerId: 'w1',
			timing
		});
		expect(await t.getRun(second)).toMatchObject({ status: 'gagal', errorCode: 'hermes_gagal' });
	});

	it('jeda agen di tengah jalan menghentikan run dan memutus Hermes', async () => {
		const t = await tenant('jedatengah');
		let release: () => void = () => undefined;
		const hermes = await fakeHermes(({ write }) => {
			write('mulai ');
			return new Promise<void>((resolve) => {
				release = resolve;
			});
		});
		const runId = await t.enqueue();
		const running = executeRun({
			pool: database.worker,
			hermes,
			runId,
			workerId: 'w1',
			timing: { ...timing, timeoutMs: 5000 }
		});
		await new Promise((resolve) => setTimeout(resolve, 300));
		await t.run((db) =>
			setAgentPaused(
				db,
				{ workspaceId: t.workspaceId, actor: { type: 'user', id: t.userId } },
				true
			)
		);
		expect(await running).toBe('dihentikan');
		release();
		expect(await t.getRun(runId)).toMatchObject({ status: 'dihentikan', errorCode: 'agen_dijeda' });
	});

	it('tombol berhenti menghentikan run yang berjalan, memutus Hermes, dan tidak menjeda agen', async () => {
		const t = await tenant('berhenti');
		let release: () => void = () => undefined;
		const hermes = await fakeHermes(({ write }) => {
			write('mulai ');
			return new Promise<void>((resolve) => {
				release = resolve;
			});
		});
		const runId = await t.enqueue();
		const running = executeRun({
			pool: database.worker,
			hermes,
			runId,
			workerId: 'w1',
			timing: { ...timing, timeoutMs: 5000 }
		});
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(await t.run(stopWorkspaceRuns)).toBe(1);
		expect(await running).toBe('dihentikan');
		release();
		expect(await t.getRun(runId)).toMatchObject({ status: 'dihentikan', errorCode: 'dihentikan' });
		const next = await t.run((db) =>
			enqueueRun(db, {
				workspaceId: t.workspaceId,
				userId: t.userId,
				threadId: null,
				prompt: 'Lanjut',
				...limits
			})
		);
		expect(next.ok).toBe(true);
	});

	it('tombol berhenti hanya menghentikan run di usahanya sendiri dan aman bila tidak ada run', async () => {
		const a = await tenant('berhenti-a');
		const b = await tenant('berhenti-b');
		expect(await a.run(stopWorkspaceRuns)).toBe(0);
		const runA = await a.enqueue();
		const runB = await b.enqueue();
		expect(await a.run(stopWorkspaceRuns)).toBe(1);
		expect(await a.getRun(runA)).toMatchObject({ status: 'dihentikan', errorCode: 'dihentikan' });
		expect(await b.getRun(runB)).toMatchObject({ status: 'antre' });
		expect(await a.run(stopWorkspaceRuns)).toBe(0);
	});

	it('run yang sudah diklaim worker lain dilewati', async () => {
		const t = await tenant('dilewati');
		const hermes = await fakeHermes(({ write, end }) => {
			write('Halo');
			end();
		});
		const runId = await t.enqueue();
		const outcomes = await Promise.all([
			executeRun({ pool: database.worker, hermes, runId, workerId: 'a', timing }),
			executeRun({ pool: database.worker, hermes, runId, workerId: 'b', timing })
		]);
		expect(outcomes.sort()).toEqual(['selesai', 'skipped']);
	});
});

describe('pg-boss', () => {
	it('worker utuh mengantre dan menyelesaikan run lewat pg-boss', async () => {
		const t = await tenant('boss');
		const hermes = await fakeHermes(({ write, end }) => {
			write('Dari antrean.');
			end();
		});
		const worker = await startWorker({
			databaseUrl: database.urls.worker,
			hermes,
			enabled: () => true,
			pollMs: 150,
			reapMs: 60_000,
			timing
		});
		try {
			const runId = await t.enqueue();
			const deadline = Date.now() + 20_000;
			let row = await t.getRun(runId);
			while (row.status !== 'selesai' && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 200));
				row = await t.getRun(runId);
			}
			expect(row.status).toBe('selesai');
		} finally {
			await worker.stop();
		}
		const direct = await database.app
			.query('SELECT 1 FROM pgboss.job LIMIT 1')
			.catch((e: { code?: string }) => e.code);
		expect(direct).toBe('42501');
	});

	it('sakelar global mematikan dispatch tanpa menyentuh run', async () => {
		const t = await tenant('sakelar');
		const hermes = await fakeHermes(({ write, end }) => {
			write('x');
			end();
		});
		const worker = await startWorker({
			databaseUrl: database.urls.worker,
			hermes,
			enabled: () => false,
			pollMs: 100,
			reapMs: 60_000,
			timing
		});
		try {
			const runId = await t.enqueue();
			await new Promise((resolve) => setTimeout(resolve, 800));
			expect((await t.getRun(runId)).status).toBe('antre');
		} finally {
			await worker.stop();
		}
	});
});
