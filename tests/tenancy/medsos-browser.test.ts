import { readFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
	filterStorageStateForPlatform,
	MEDSOS_BROWSER_LIMITS,
	medsosBrowserSecretKind
} from '../../src/lib/medsos/browser.ts';
import { channelMonitoringCapabilities } from '../../src/lib/medsos/posts.ts';
import { handle as hooksHandle } from '../../src/hooks.server.ts';
import { checkRateLimit } from '../../src/lib/server/auth/service.ts';
import { hashToken, hashWithPepper } from '../../src/lib/server/auth/tokens.ts';
import { config } from '../../src/lib/server/config.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import {
	auditEvents,
	proposals,
	socialBrowserConnectCodes,
	socialChannels,
	workspaceSecrets
} from '../../src/lib/server/db/schema.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import {
	completeBrowserSessionUpload,
	handleBrowserSessionUploadRequest,
	hashBrowserConnectCode,
	issueBrowserConnectCode
} from '../../src/lib/server/medsos/browser.ts';
import { listSocialChannels } from '../../src/lib/server/medsos/read.ts';
import { createSecretsKeyRing } from '../../src/lib/server/vault/crypto.ts';
import {
	actions as koneksiActions,
	load as koneksiLoad
} from '../../src/routes/(app)/koneksi/+page.server.ts';
import {
	buildConnectBrowserLaunchArgs,
	resolveBrowserExecutable,
	runConnectSocialBrowser
} from '../../scripts/connect-social.ts';
import {
	BROWSER_READER_INACTIVE_REASON,
	buildWorkerBrowserLaunchArgs,
	isBrowserNoSandboxAllowed,
	runIsolatedBrowserExtraction
} from '../../worker/social-browser-child.ts';
import {
	buildIsolatedBrowserChildEnv,
	syncExperimentalBrowserChannel
} from '../../worker/social-browser.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();
const servers: Server[] = [];
const keyString = Buffer.from('test-browser-secrets-key-32bytes').toString('base64');
const testKeyRing = createSecretsKeyRing({ key: keyString, version: 1 });

afterAll(async () => {
	await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
});

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const user = { type: 'user' as const, id: created.userId };
	const agent = { type: 'agent' as const, id: null };
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);

	return {
		...created,
		user,
		agent,
		run,
		postKoneksi: (handler: (event: never) => unknown, entries: Record<string, string>) => {
			const form = new FormData();
			form.set('idempotencyKey', crypto.randomUUID());
			for (const [k, v] of Object.entries(entries)) form.set(k, v);
			return Promise.resolve(
				handler({
					request: new Request('http://localhost/koneksi', { method: 'POST', body: form }),
					url: new URL('http://localhost/koneksi'),
					locals: { session: created, withWorkspace: run }
				} as never)
			);
		},
		loadKoneksi: () =>
			koneksiLoad({
				locals: { session: created, withWorkspace: run },
				url: new URL('http://localhost/koneksi')
			} as never)
	};
}

async function startMockSocialSite() {
	let mode: 'ok' | '429' | 'checkpoint' | 'expired' | 'slow' = 'ok';
	const server = createHttpServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://127.0.0.1');
		if (url.pathname === '/login' && req.method === 'GET') {
			res.writeHead(200, { 'Content-Type': 'text/html' });
			res.end(
				`<form method="POST" action="/login"><input name="username" value="@toko.uji"/><button type="submit">Masuk</button></form>`
			);
			return;
		}
		if (url.pathname === '/login' && req.method === 'POST') {
			res.writeHead(302, {
				Location: '/dashboard',
				'Set-Cookie': 'ig_session=sess_rahasia_xyz987; HttpOnly; Path=/'
			});
			res.end();
			return;
		}
		if (url.pathname === '/dashboard') {
			if (mode === 'slow') {
				setTimeout(() => {
					if (!res.writableEnded) res.writeHead(200).end('slow');
				}, 1500);
				return;
			}
			if (mode === '429') {
				res.writeHead(429, { 'Content-Type': 'text/plain' }).end('Too Many Requests');
				return;
			}
			const hasSession = (req.headers.cookie ?? '').includes('ig_session=sess_rahasia_xyz987');
			if (!hasSession || mode === 'expired') {
				res.writeHead(302, { Location: '/login' }).end();
				return;
			}
			if (mode === 'checkpoint') {
				res.writeHead(200, { 'Content-Type': 'text/html' });
				res.end(
					`<div data-checkpoint="true" data-checkpoint-reason="Butuh kode keamanan 6 digit"></div>`
				);
				return;
			}
			res.writeHead(200, { 'Content-Type': 'text/html' });
			res.end(`
				<div data-profile-handle="@toko.uji" data-followers="1240" data-posts="18"></div>
				<p data-browser-comment data-author="@pembeli1">Kopi susunya ready kak?</p>
				<p data-browser-mention data-author="@pelanggan2">Mantap @toko.uji</p>
			`);
			return;
		}
		res.writeHead(404).end();
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return {
		baseUrl: `http://127.0.0.1:${port}`,
		setMode(next: typeof mode) {
			mode = next;
		}
	};
}

async function startMockUploadBridge(allowLocalhostForTest = true) {
	const server = createHttpServer((req, res) => {
		void (async () => {
			if (req.method !== 'POST' || req.url !== '/api/koneksi/browser/upload') {
				res.writeHead(404).end();
				return;
			}
			if (req.headers.cookie || req.headers.origin) {
				res.writeHead(403, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ ok: false, error: 'Permintaan ditolak' }));
				return;
			}
			const code = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1] ?? '';
			const ipRule = await checkRateLimit(database.app, {
				scope: 'test-upload-ip',
				keyHash: hashWithPepper('127.0.0.1', 'test-pepper'),
				limit: MEDSOS_BROWSER_LIMITS.uploadRateLimitPerIpPerMinute,
				windowSeconds: 60
			});
			if (!ipRule.allowed) {
				res.writeHead(429, {
					'Content-Type': 'application/json',
					'Retry-After': String(ipRule.retryAfter)
				});
				res.end(JSON.stringify({ ok: false, error: 'Terlalu banyak percobaan.' }));
				return;
			}
			const codeRule = await checkRateLimit(database.app, {
				scope: 'test-upload-code',
				keyHash: hashToken(code),
				limit: MEDSOS_BROWSER_LIMITS.uploadRateLimitPerCodePerMinute,
				windowSeconds: 60
			});
			if (!codeRule.allowed) {
				res.writeHead(429, {
					'Content-Type': 'application/json',
					'Retry-After': String(codeRule.retryAfter)
				});
				res.end(JSON.stringify({ ok: false, error: 'Terlalu banyak percobaan kode.' }));
				return;
			}
			const chunks: Buffer[] = [];
			for await (const c of req) chunks.push(c as Buffer);
			const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
				storageState?: unknown;
			};
			try {
				const saved = await completeBrowserSessionUpload(database.app, {
					code,
					rawState: body.storageState ?? body,
					keyRing: testKeyRing,
					allowLocalhostForTest
				});
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ ok: true, ...saved }));
			} catch (err: unknown) {
				const status =
					err && typeof err === 'object' && 'status' in err
						? Number((err as { status: number }).status)
						: 400;
				const message = err instanceof Error ? err.message : 'Gagal';
				res.writeHead(status, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ ok: false, error: message }));
			}
		})();
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

describe('medsos eksperimen browser dan isolasi worker', () => {
	it('mati secara bawaan, menerbitkan kode sekali pakai, dan menolak stream besar tanpa Content-Length maupun unggahan ganda serentak', async () => {
		const a = await setupTenant('browser-iso-a');
		const b = await setupTenant('browser-iso-b');

		expect(config.medsosBrowserEnabled).toBe(false);
		const disabledRes = (await a.postKoneksi(koneksiActions.startBrowserConnect, {
			platform: 'instagram',
			handle: '@tokoa.ig'
		})) as { status?: number };
		expect(disabledRes.status).toBe(503);

		const spy = vi.spyOn(config, 'medsosBrowserEnabled', 'get').mockReturnValue(true);
		try {
			const startRes = (await a.postKoneksi(koneksiActions.startBrowserConnect, {
				platform: 'instagram',
				handle: '@tokoa.ig',
				displayName: 'IG Eksperimen A',
				connectMode: 'upload'
			})) as { browserConnect: { channelId: string; code: string } };

			expect(startRes.browserConnect.code).toMatch(/^nmbc_[A-Za-z0-9_-]{32}$/);
			const channelId = startRes.browserConnect.channelId;

			const [storedCode] = await a.run((db) =>
				db
					.select()
					.from(socialBrowserConnectCodes)
					.where(eq(socialBrowserConnectCodes.channelId, channelId))
			);
			expect(storedCode.codeHash).toBe(hashBrowserConnectCode(startRes.browserConnect.code));
			expect(storedCode.codeHash).not.toBe(startRes.browserConnect.code);

			const bCodes = await b.run((db) => db.select().from(socialBrowserConnectCodes));
			expect(bCodes).toHaveLength(0);
			const bUpdated = await b.run((db) =>
				db
					.update(socialChannels)
					.set({ status: 'aktif' })
					.where(eq(socialChannels.id, channelId))
					.returning({ id: socialChannels.id })
			);
			expect(bUpdated).toHaveLength(0);
			const bChannels = await b.run((db) => listSocialChannels(db));
			expect(bChannels).toHaveLength(0);

			async function checkHookRejected(headers: Record<string, string>): Promise<number> {
				try {
					await (
						hooksHandle as (input: {
							event: unknown;
							resolve: () => Promise<Response>;
						}) => Promise<Response>
					)({
						event: {
							request: new Request('https://nacel.example/api/koneksi/browser/upload', {
								method: 'POST',
								headers
							}),
							url: new URL('https://nacel.example/api/koneksi/browser/upload'),
							locals: {}
						},
						resolve: () => Promise.resolve(new Response('ok'))
					});
					return 200;
				} catch (err) {
					return (err as { status?: number }).status ?? 500;
				}
			}

			expect(await checkHookRejected({ Origin: 'https://evil.example' })).toBe(403);
			expect(await checkHookRejected({ Cookie: 'session=abc' })).toBe(403);

			await expect(
				completeBrowserSessionUpload(database.app, {
					code: startRes.browserConnect.code,
					rawState: {
						cookies: [
							{
								name: 'sessionid',
								value: 'x'.repeat(MEDSOS_BROWSER_LIMITS.maxSessionPlaintextBytes),
								domain: '.instagram.com',
								path: '/',
								expires: -1
							}
						],
						origins: []
					},
					keyRing: testKeyRing
				})
			).rejects.toThrow(/melebihi batas/);

			await expect(
				completeBrowserSessionUpload(database.app, {
					code: startRes.browserConnect.code,
					rawState: {
						cookies: [
							{ name: 'sid', value: 'bad', domain: '.evil.example', path: '/', expires: -1 }
						],
						origins: []
					},
					keyRing: testKeyRing
				})
			).rejects.toThrow(/tidak diizinkan/);

			const freshValidRes = (await a.postKoneksi(koneksiActions.startBrowserConnect, {
				channelId,
				platform: 'instagram',
				handle: '@tokoa.ig',
				connectMode: 'upload'
			})) as { browserConnect: { code: string } };

			const uploadOk = await completeBrowserSessionUpload(database.app, {
				code: freshValidRes.browserConnect.code,
				rawState: {
					cookies: [
						{
							name: 'sessionid',
							value: 'rahasia_cookie_toko_a',
							domain: '.instagram.com',
							path: '/',
							expires: -1,
							httpOnly: true,
							secure: true,
							sameSite: 'Lax'
						}
					],
					origins: []
				},
				keyRing: testKeyRing
			});
			expect(uploadOk.cookieCount).toBe(1);

			await expect(
				completeBrowserSessionUpload(database.app, {
					code: freshValidRes.browserConnect.code,
					rawState: {
						cookies: [{ name: 'sessionid', value: 'reuse', domain: '.instagram.com', path: '/' }],
						origins: []
					},
					keyRing: testKeyRing
				})
			).rejects.toThrow(/sudah digunakan/);

			const raceRes = (await a.postKoneksi(koneksiActions.startBrowserConnect, {
				channelId,
				platform: 'instagram',
				handle: '@tokoa.ig',
				connectMode: 'upload'
			})) as { browserConnect: { code: string } };
			const racePayloads = [0, 1].map(() =>
				handleBrowserSessionUploadRequest({
					pool: database.app,
					request: new Request('http://localhost/api/koneksi/browser/upload', {
						method: 'POST',
						headers: {
							'Content-Type': 'application/json',
							Authorization: `Bearer ${raceRes.browserConnect.code}`
						},
						body: JSON.stringify({
							storageState: {
								cookies: [
									{
										name: 'sessionid',
										value: 'rahasia_balapan',
										domain: '.instagram.com',
										path: '/'
									}
								],
								origins: []
							}
						})
					}),
					clientIp: '198.51.100.10',
					enabled: true,
					rateLimitPepper: 'test-pepper',
					keyRing: testKeyRing
				})
			);
			const raceOutcomes = await Promise.all(racePayloads);
			expect(raceOutcomes.map((r) => r.status).sort()).toEqual([200, 401]);

			const streamRes = (await a.postKoneksi(koneksiActions.startBrowserConnect, {
				channelId,
				platform: 'instagram',
				handle: '@tokoa.ig',
				connectMode: 'upload'
			})) as { browserConnect: { code: string } };
			let chunksRead = 0;
			const oversizedStream = new ReadableStream<Uint8Array>({
				pull(controller) {
					chunksRead += 1;
					if (chunksRead > 20) {
						controller.close();
						return;
					}
					controller.enqueue(new Uint8Array(8192).fill(97));
				}
			});
			const streamUpload = await handleBrowserSessionUploadRequest({
				pool: database.app,
				request: new Request('http://localhost/api/koneksi/browser/upload', {
					method: 'POST',
					duplex: 'half',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${streamRes.browserConnect.code}`
					},
					body: oversizedStream
				} as RequestInit),
				clientIp: '198.51.100.11',
				enabled: true,
				rateLimitPepper: 'test-pepper',
				keyRing: testKeyRing
			});
			expect(streamUpload.status).toBe(413);
			expect(chunksRead).toBeLessThan(10);

			const loaded = await a.loadKoneksi();
			const serializedLoad = JSON.stringify(loaded);
			expect(serializedLoad).not.toContain('rahasia_cookie_toko_a');
			expect(serializedLoad).not.toContain('rahasia_balapan');
			expect(serializedLoad).not.toContain(freshValidRes.browserConnect.code);

			const auditRows = await a.run((db) => db.select().from(auditEvents));
			expect(JSON.stringify(auditRows)).not.toContain('rahasia_cookie_toko_a');
			expect(await a.run((db) => verifyAuditChain(db))).toMatchObject({ valid: true });

			const expiredCode = await a.run((db) =>
				issueBrowserConnectCode(db, {
					workspaceId: a.workspaceId,
					userId: a.userId,
					channelId,
					ttlMinutes: -1
				})
			);
			await expect(
				completeBrowserSessionUpload(database.app, {
					code: expiredCode.code,
					rawState: {
						cookies: [{ name: 'sessionid', value: 'late', domain: '.instagram.com', path: '/' }],
						origins: []
					},
					keyRing: testKeyRing
				})
			).rejects.toThrow(/kedaluwarsa/);
		} finally {
			spy.mockRestore();
		}
	});

	it('menolak upload di atas batas laju dengan HTTP 429 sebelum menyentuh kode dan menolak mode OAuth dicampur mode browser', async () => {
		const spy = vi.spyOn(config, 'medsosBrowserEnabled', 'get').mockReturnValue(true);
		try {
			const t = await setupTenant('browser-rate-limit');
			const uploadBaseUrl = await startMockUploadBridge(false);

			const oauthCh = await t.run((db) =>
				submitProposal(
					db,
					{ workspaceId: t.workspaceId, actor: t.user },
					{
						actionType: 'social_channel.create',
						params: {
							platform: 'instagram',
							displayName: 'IG OAuth Resmi',
							handle: '@oauth.resmi',
							pageName: 'Page Resmi'
						},
						idempotencyKey: crypto.randomUUID(),
						mode: 'direct'
					}
				)
			);
			expect(oauthCh.kind).toBe('executed');

			const rejectMix = await t.postKoneksi(koneksiActions.startBrowserConnect, {
				platform: 'instagram',
				handle: '@oauth.resmi'
			});
			expect((rejectMix as { data?: { message?: string } }).data?.message).toContain('OAuth');

			const startRes = (await t.postKoneksi(koneksiActions.startBrowserConnect, {
				platform: 'instagram',
				handle: '@rate.uji',
				connectMode: 'upload'
			})) as { browserConnect: { channelId: string; code: string } };

			let last429: Response | null = null;
			for (let i = 0; i < 6; i += 1) {
				const res = await fetch(`${uploadBaseUrl}/api/koneksi/browser/upload`, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${startRes.browserConnect.code}`
					},
					body: JSON.stringify({
						storageState: {
							cookies: [{ name: 'bad', value: '1', domain: '.evil.example', path: '/' }],
							origins: []
						}
					})
				});
				if (res.status === 429) last429 = res;
			}
			expect(last429?.status).toBe(429);
			expect(Number(last429?.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
		} finally {
			spy.mockRestore();
		}
	});

	it('menjalankan alur sambung situs tiruan lokal, worker terisolasi tanpa kredensial DB, checkpoint perlu_verifikasi, batas harian, dan tombol putus', async () => {
		const spy = vi.spyOn(config, 'medsosBrowserEnabled', 'get').mockReturnValue(true);
		try {
			expect(resolveBrowserExecutable()).toBeTruthy();
			expect(buildConnectBrowserLaunchArgs()).not.toContain('--no-sandbox');
			expect(buildWorkerBrowserLaunchArgs(false)).not.toContain('--no-sandbox');
			expect(buildWorkerBrowserLaunchArgs(true)).toContain('--no-sandbox');
			expect(isBrowserNoSandboxAllowed(undefined)).toBe(false);
			expect(isBrowserNoSandboxAllowed('')).toBe(false);
			expect(isBrowserNoSandboxAllowed('false')).toBe(false);
			expect(isBrowserNoSandboxAllowed('1')).toBe(false);
			expect(isBrowserNoSandboxAllowed('TRUE')).toBe(false);
			expect(isBrowserNoSandboxAllowed('true')).toBe(true);

			const readmeText = readFileSync('README.md', 'utf8');
			expect(readmeText).toContain('MEDSOS_BROWSER_ALLOW_NO_SANDBOX');
			expect(readmeText).toContain('systemd-run');
			expect(readmeText).toContain('MemoryMax');
			expect(readmeText).toContain('cgroup');

			await expect(
				runIsolatedBrowserExtraction({
					workspaceId: '00000000-0000-0000-0000-000000000001',
					kind: 'medsos_browser:00000000-0000-0000-0000-000000000002',
					encrypted: { ciphertextBase64: '', nonceBase64: '', keyVersion: 1 },
					decryptionKeyBase64: '',
					platform: 'instagram',
					targetUrl: 'https://www.instagram.com/toko/'
				})
			).rejects.toThrow(BROWSER_READER_INACTIVE_REASON);

			const childEnv = buildIsolatedBrowserChildEnv(512);
			expect(childEnv.DATABASE_URL).toBeUndefined();
			expect(childEnv.WORKER_DATABASE_URL).toBeUndefined();
			expect(childEnv.SECRETS_KEY).toBeUndefined();
			expect(childEnv.HERMES_API_KEY).toBeUndefined();

			const mockSite = await startMockSocialSite();
			const uploadBaseUrl = await startMockUploadBridge(true);
			const t = await setupTenant('browser-mock-e2e');

			const startRes = (await t.postKoneksi(koneksiActions.startBrowserConnect, {
				platform: 'instagram',
				handle: '@toko.uji',
				displayName: 'Toko Uji Mock',
				connectMode: 'upload'
			})) as { browserConnect: { channelId: string; code: string } };
			const channelId = startRes.browserConnect.channelId;

			const connected = await runConnectSocialBrowser({
				url: uploadBaseUrl,
				code: startRes.browserConnect.code,
				platform: 'instagram',
				loginUrl: `${mockSite.baseUrl}/login`,
				headless: true,
				allowLocalhost: true,
				waitForLogin: async (_ctx, page) => {
					await Promise.all([page.waitForURL('**/dashboard'), page.click('button[type="submit"]')]);
				}
			});
			expect(connected.channelId).toBe(channelId);
			expect(connected.cookieCount).toBe(1);

			const filteredLocal = filterStorageStateForPlatform(
				{
					cookies: [
						{ name: 'ok', value: '1', domain: '127.0.0.1', path: '/' },
						{ name: 'foreign', value: '2', domain: '.tracker.example', path: '/' }
					]
				},
				'instagram',
				true
			);
			expect(filteredLocal.cookies).toHaveLength(1);

			const chActive = (await t.run((db) => listSocialChannels(db)))[0];
			expect(chActive.status).toBe('aktif');
			expect(chActive.hasBrowserSession).toBe(true);
			expect(
				channelMonitoringCapabilities({
					platform: 'instagram',
					status: chActive.status,
					connectionMode: chActive.connectionMode,
					hasOAuthToken: chActive.hasOAuthToken,
					hasBrowserSession: chActive.hasBrowserSession,
					oauthScopes: null
				}).comments.available
			).toBe(true);

			const defaultOffSkip = await syncExperimentalBrowserChannel(database.worker, channelId, {
				keyRing: testKeyRing
			});
			expect(defaultOffSkip).toEqual({ ok: false, skipped: 'disabled_global' });

			const prevNoSandboxEnv = process.env.MEDSOS_BROWSER_ALLOW_NO_SANDBOX;
			const auditsBeforeBlocked = await t.run((db) => db.select().from(auditEvents));
			process.env.MEDSOS_BROWSER_ALLOW_NO_SANDBOX = '1';
			let syncNoSandboxFirst: Awaited<ReturnType<typeof syncExperimentalBrowserChannel>>;
			let syncNoSandboxRepeat: Awaited<ReturnType<typeof syncExperimentalBrowserChannel>>;
			try {
				syncNoSandboxFirst = await syncExperimentalBrowserChannel(database.worker, channelId, {
					enabled: () => true,
					keyRing: testKeyRing,
					targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
					allowLocalhostForTest: true,
					ignoreDelayForTest: true,
					source: 'situs_tiruan'
				});
				syncNoSandboxRepeat = await syncExperimentalBrowserChannel(database.worker, channelId, {
					enabled: () => true,
					keyRing: testKeyRing,
					targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
					allowLocalhostForTest: true,
					ignoreDelayForTest: true,
					source: 'situs_tiruan'
				});
			} finally {
				if (prevNoSandboxEnv === undefined) delete process.env.MEDSOS_BROWSER_ALLOW_NO_SANDBOX;
				else process.env.MEDSOS_BROWSER_ALLOW_NO_SANDBOX = prevNoSandboxEnv;
			}
			expect(syncNoSandboxFirst).toEqual({
				ok: false,
				skipped: 'sandbox_unavailable',
				reason: BROWSER_READER_INACTIVE_REASON
			});
			expect(syncNoSandboxRepeat).toEqual({
				ok: false,
				skipped: 'sandbox_unavailable',
				reason: BROWSER_READER_INACTIVE_REASON
			});
			const chBlockedSandbox = (await t.run((db) => listSocialChannels(db)))[0];
			expect(chBlockedSandbox.status).toBe('aktif');
			expect(chBlockedSandbox.browserCheckpointReason).toBe(BROWSER_READER_INACTIVE_REASON);
			expect(chBlockedSandbox.browserDailyCount).toBe(0);
			const auditsAfterBlocked = await t.run((db) => db.select().from(auditEvents));
			expect(auditsAfterBlocked.length - auditsBeforeBlocked.length).toBe(1);
			const loadedBlocked = (await t.loadKoneksi()) as {
				channels: Array<{ status: string; browserCheckpointReason: string | null }>;
			};
			expect(loadedBlocked.channels[0].status).toBe('aktif');
			expect(loadedBlocked.channels[0].browserCheckpointReason).toBe(
				BROWSER_READER_INACTIVE_REASON
			);

			process.env.MEDSOS_BROWSER_ALLOW_NO_SANDBOX = 'true';
			let syncOk: Awaited<ReturnType<typeof syncExperimentalBrowserChannel>>;
			try {
				syncOk = await syncExperimentalBrowserChannel(database.worker, channelId, {
					enabled: () => true,
					keyRing: testKeyRing,
					targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
					allowLocalhostForTest: true,
					ignoreDelayForTest: true,
					source: 'situs_tiruan'
				});
			} finally {
				if (prevNoSandboxEnv === undefined) delete process.env.MEDSOS_BROWSER_ALLOW_NO_SANDBOX;
				else process.env.MEDSOS_BROWSER_ALLOW_NO_SANDBOX = prevNoSandboxEnv;
			}
			expect(syncOk).toMatchObject({
				ok: true,
				status: 'aktif',
				snapshot: {
					source: 'situs_tiruan',
					profileHandle: '@toko.uji',
					followerCount: 1240,
					postCount: 18,
					comments: [{ author: '@pembeli1', text: 'Kopi susunya ready kak?' }],
					mentions: [{ author: '@pelanggan2', text: 'Mantap @toko.uji' }]
				}
			});

			const cooldownSkip = await syncExperimentalBrowserChannel(database.worker, channelId, {
				enabled: () => true,
				allowNoSandbox: () => true,
				keyRing: testKeyRing,
				targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
				allowLocalhostForTest: true,
				minDelaySeconds: 60
			});
			expect(cooldownSkip).toEqual({ ok: false, skipped: 'cooldown' });

			const dailyLimitSkip = await syncExperimentalBrowserChannel(database.worker, channelId, {
				enabled: () => true,
				allowNoSandbox: () => true,
				keyRing: testKeyRing,
				targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
				allowLocalhostForTest: true,
				ignoreDelayForTest: true,
				dailyCap: 1
			});
			expect(dailyLimitSkip).toEqual({ ok: false, skipped: 'daily_limit' });

			const killSwitchSkip = await syncExperimentalBrowserChannel(database.worker, channelId, {
				enabled: () => false,
				keyRing: testKeyRing
			});
			expect(killSwitchSkip).toEqual({ ok: false, skipped: 'disabled_global' });

			mockSite.setMode('429');
			const sync429 = await syncExperimentalBrowserChannel(database.worker, channelId, {
				enabled: () => true,
				allowNoSandbox: () => true,
				keyRing: testKeyRing,
				targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
				allowLocalhostForTest: true,
				ignoreDelayForTest: true,
				dailyCap: 10
			});
			expect(sync429).toMatchObject({ ok: true, status: 'perlu_verifikasi' });

			const chNeedVerify = (await t.run((db) => listSocialChannels(db)))[0];
			expect(chNeedVerify.status).toBe('perlu_verifikasi');
			expect(chNeedVerify.browserCheckpointReason).toContain('429');
			expect(
				channelMonitoringCapabilities({
					platform: 'instagram',
					status: chNeedVerify.status,
					connectionMode: chNeedVerify.connectionMode,
					hasOAuthToken: chNeedVerify.hasOAuthToken,
					hasBrowserSession: chNeedVerify.hasBrowserSession,
					oauthScopes: null
				}).comments.available
			).toBe(false);

			const reverifyCode = (await t.postKoneksi(koneksiActions.startBrowserConnect, {
				channelId,
				platform: 'instagram',
				handle: '@toko.uji',
				connectMode: 'upload'
			})) as { browserConnect: { code: string } };
			mockSite.setMode('ok');
			await runConnectSocialBrowser({
				url: uploadBaseUrl,
				code: reverifyCode.browserConnect.code,
				platform: 'instagram',
				loginUrl: `${mockSite.baseUrl}/login`,
				headless: true,
				allowLocalhost: true,
				waitForLogin: async (_ctx, page) => {
					await Promise.all([page.waitForURL('**/dashboard'), page.click('button[type="submit"]')]);
				}
			});

			mockSite.setMode('checkpoint');
			const syncCheckpoint = await syncExperimentalBrowserChannel(database.worker, channelId, {
				enabled: () => true,
				allowNoSandbox: () => true,
				keyRing: testKeyRing,
				targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
				allowLocalhostForTest: true,
				ignoreDelayForTest: true,
				dailyCap: 10
			});
			expect(syncCheckpoint).toMatchObject({
				ok: true,
				status: 'perlu_verifikasi',
				checkpointReason: 'Butuh kode keamanan 6 digit'
			});

			await t.run((db) =>
				db
					.update(socialChannels)
					.set({ status: 'aktif', version: sql`${socialChannels.version} + 1` })
					.where(eq(socialChannels.id, channelId))
			);
			mockSite.setMode('slow');
			const syncTimeout = await syncExperimentalBrowserChannel(database.worker, channelId, {
				enabled: () => true,
				allowNoSandbox: () => true,
				keyRing: testKeyRing,
				targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
				allowLocalhostForTest: true,
				ignoreDelayForTest: true,
				dailyCap: 10,
				timeoutMs: 80
			});
			expect(syncTimeout).toMatchObject({
				ok: true,
				status: 'perlu_sambung_ulang'
			});

			await t.run((db) =>
				db
					.update(socialChannels)
					.set({ status: 'aktif', version: sql`${socialChannels.version} + 1` })
					.where(eq(socialChannels.id, channelId))
			);
			const draft = await t.run((db) =>
				submitProposal(
					db,
					{ workspaceId: t.workspaceId, actor: t.user },
					{
						actionType: 'social_post.create_draft',
						params: {
							title: 'Promo Eksperimen',
							caption: 'Promo spesial',
							channelIds: [channelId]
						},
						idempotencyKey: crypto.randomUUID(),
						mode: 'direct'
					}
				)
			);
			expect(draft.kind).toBe('executed');
			const postId = (draft as { kind: 'executed'; proposal: { result: { entityId: string } } })
				.proposal.result.entityId;
			const scheduledR2 = await t.run((db) =>
				submitProposal(
					db,
					{ workspaceId: t.workspaceId, actor: t.agent },
					{
						actionType: 'social_post.schedule',
						params: {
							postId,
							scheduledAt: new Date(Date.now() + 86_400_000).toISOString()
						},
						idempotencyKey: crypto.randomUUID(),
						mode: 'propose'
					}
				)
			);
			expect(scheduledR2.kind).toBe('pending');

			await t.postKoneksi(koneksiActions.disconnectBrowser, { channelId });
			const afterDisconnect = (await t.run((db) => listSocialChannels(db)))[0];
			expect(afterDisconnect.status).toBe('nonaktif');
			expect(afterDisconnect.hasBrowserSession).toBe(false);
			expect(afterDisconnect.browserSnapshot).toBeNull();

			const remainingSecrets = await t.run((db) =>
				db
					.select({ kind: workspaceSecrets.kind })
					.from(workspaceSecrets)
					.where(eq(workspaceSecrets.kind, medsosBrowserSecretKind(channelId)))
			);
			expect(remainingSecrets).toHaveLength(0);

			const allProposals = await t.run((db) => db.select().from(proposals));
			expect(JSON.stringify(allProposals)).not.toContain('sess_rahasia_xyz987');
			expect(await t.run((db) => verifyAuditChain(db))).toMatchObject({ valid: true });
		} finally {
			spy.mockRestore();
		}
	});
});
