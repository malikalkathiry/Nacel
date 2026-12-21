import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { COMPANION_EXPERIMENT_WARNING } from '../../src/lib/medsos/companion.ts';
import { handle as hooksHandle } from '../../src/hooks.server.ts';
import { hashToken } from '../../src/lib/server/auth/tokens.ts';
import { config } from '../../src/lib/server/config.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import {
	auditEvents,
	proposals,
	socialBrowserConnectCodes,
	socialChannels,
	socialCompanionTokens,
	workspaceSecrets
} from '../../src/lib/server/db/schema.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import { handleBrowserSessionUploadRequest } from '../../src/lib/server/medsos/browser.ts';
import {
	handleCompanionPairingRequest,
	handleCompanionResultRequest,
	handleCompanionTaskRequest
} from '../../src/lib/server/medsos/companion.ts';
import { listSocialChannels } from '../../src/lib/server/medsos/read.ts';
import { createSecretsKeyRing } from '../../src/lib/server/vault/crypto.ts';
import {
	actions as koneksiActions,
	load as koneksiLoad
} from '../../src/routes/(app)/koneksi/+page.server.ts';
import {
	assertIsolatedCompanionProfileDir,
	buildCompanionBrowserLaunchArgs,
	openCompanionLoginBrowser,
	readCompanionChannelWithBrowser,
	runCompanionPairing,
	runCompanionSyncOnce
} from '../../scripts/nacel-companion.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();
const servers: Server[] = [];
const tempDirs: string[] = [];
const keyString = Buffer.from('test-companion-secrets-key-32byt').toString('base64');
const testKeyRing = createSecretsKeyRing({ key: keyString, version: 1 });

afterAll(async () => {
	await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
	for (const dir of tempDirs) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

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
	let mode: 'ok' | '429' | 'checkpoint' | 'expired' = 'ok';
	const server = createHttpServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://127.0.0.1');
		if (url.pathname === '/login' && req.method === 'GET') {
			res.writeHead(200, { 'Content-Type': 'text/html' });
			res.end(
				`<form method="POST" action="/login"><input name="username" value="@toko.pendamping"/><button type="submit">Masuk</button></form>`
			);
			return;
		}
		if (url.pathname === '/login' && req.method === 'POST') {
			res.writeHead(302, {
				Location: '/dashboard',
				'Set-Cookie': 'ig_session=sess_pendamping_abc123; HttpOnly; Path=/; Max-Age=3600'
			});
			res.end();
			return;
		}
		if (url.pathname === '/dashboard') {
			if (mode === '429') {
				res.writeHead(429, { 'Content-Type': 'text/plain' }).end('rate limited');
				return;
			}
			if (mode === 'checkpoint') {
				res.writeHead(200, { 'Content-Type': 'text/html' });
				res.end(
					`<div data-checkpoint="true" data-checkpoint-reason="Verifikasi 2 langkah dibutuhkan"><input name="verification_code" /></div>`
				);
				return;
			}
			const hasSessionCookie = (req.headers.cookie ?? '').includes(
				'ig_session=sess_pendamping_abc123'
			);
			if (mode === 'expired' || !hasSessionCookie) {
				res.writeHead(200, { 'Content-Type': 'text/html' });
				res.end(`<form action="/login"><input type="password" name="password" /></form>`);
				return;
			}
			res.writeHead(200, { 'Content-Type': 'text/html' });
			res.end(`
				<main data-profile-handle="@toko.pendamping" data-followers="2450" data-posts="31">
					<article data-browser-comment data-author="@pembeli.satu">Masih ready kak?</article>
					<article data-browser-mention data-author="@reseller.id">@toko.pendamping rekomended</article>
				</main>
			`);
			return;
		}
		res.writeHead(404).end('not found');
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	servers.push(server);
	const address = server.address() as AddressInfo;
	return {
		baseUrl: `http://127.0.0.1:${address.port}`,
		setMode: (next: typeof mode) => {
			mode = next;
		}
	};
}

async function startMockCompanionBridge(options: {
	ignoreDelayForTest?: boolean;
	dailyCap?: number;
	clientIp?: string;
}) {
	const recordedBodies: Array<{ path: string; body: string }> = [];
	const server = createHttpServer((req, res) => {
		void (async () => {
			const url = new URL(req.url ?? '/', 'http://127.0.0.1');
			const chunks: Buffer[] = [];
			for await (const chunk of req) {
				chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
			}
			const bodyText = Buffer.concat(chunks).toString('utf8');
			recordedBodies.push({ path: url.pathname, body: bodyText });

			const headers = new Headers();
			for (const [k, v] of Object.entries(req.headers)) {
				if (typeof v === 'string') headers.set(k, v);
			}
			const reqObj = new Request(`http://127.0.0.1${url.pathname}`, {
				method: req.method ?? 'GET',
				headers,
				...(req.method !== 'GET' && req.method !== 'HEAD' ? { body: bodyText } : {})
			});

			const clientIp = options.clientIp ?? '198.51.100.42';
			let out: { status: number; body: Record<string, unknown>; headers?: Record<string, string> };
			if (url.pathname === '/api/pendamping/pairing' && req.method === 'POST') {
				out = await handleCompanionPairingRequest({
					pool: database.app,
					request: reqObj,
					clientIp,
					enabled: config.medsosBrowserEnabled,
					rateLimitPepper: 'test-companion-pepper'
				});
			} else if (url.pathname === '/api/pendamping/tugas' && req.method === 'GET') {
				out = await handleCompanionTaskRequest({
					pool: database.app,
					request: reqObj,
					clientIp,
					enabled: config.medsosBrowserEnabled,
					rateLimitPepper: 'test-companion-pepper',
					ignoreDelayForTest: options.ignoreDelayForTest ?? true,
					dailyCap: options.dailyCap ?? 6,
					allowLocalhostForTest: true
				});
			} else if (url.pathname === '/api/pendamping/hasil' && req.method === 'POST') {
				out = await handleCompanionResultRequest({
					pool: database.app,
					request: reqObj,
					clientIp,
					enabled: config.medsosBrowserEnabled,
					rateLimitPepper: 'test-companion-pepper',
					ignoreDelayForTest: options.ignoreDelayForTest ?? true,
					dailyCap: options.dailyCap ?? 6
				});
			} else {
				res.writeHead(404).end('not found');
				return;
			}

			res.writeHead(out.status, {
				'Content-Type': 'application/json',
				...(out.headers ?? {})
			});
			res.end(JSON.stringify(out.body));
		})();
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	servers.push(server);
	const address = server.address() as AddressInfo;
	return {
		baseUrl: `http://127.0.0.1:${address.port}`,
		recordedBodies
	};
}

describe('medsos pendamping lokal eksperimen', () => {
	it('menjaga isolasi profil, saklar mati bawaan, menolak Origin/Cookie, pairing 0600 tanpa mengirim cookie, dan bacaan situs tiruan', async () => {
		expect(buildCompanionBrowserLaunchArgs()).not.toContain('--no-sandbox');
		expect(COMPANION_EXPERIMENT_WARNING).toContain('harus tetap menyala');
		expect(COMPANION_EXPERIMENT_WARNING).toContain('Belum terbukti terhadap Instagram sungguhan');

		expect(() =>
			assertIsolatedCompanionProfileDir('/home/user/.config/google-chrome/Default')
		).toThrow(/profil browser khusus Nacel/);
		expect(() => assertIsolatedCompanionProfileDir('/home/user/.config/chromium/Default')).toThrow(
			/profil browser khusus Nacel/
		);
		expect(() => assertIsolatedCompanionProfileDir('/tmp/outside-random-dir')).toThrow(
			/nacel-companion/
		);
		expect(
			assertIsolatedCompanionProfileDir('/home/user/.local/share/nacel-companion/profiles/ch-1')
		).toContain('nacel-companion');

		const symlinkRoot = makeTempDir('nacel-symlink-test-');
		const fakeDailyChrome = join(symlinkRoot, 'google-chrome', 'Default');
		const outsideTarget = join(symlinkRoot, 'outside-dir');
		const companionProfilesDir = join(symlinkRoot, 'nacel-companion', 'profiles');
		mkdirSync(fakeDailyChrome, { recursive: true });
		mkdirSync(outsideTarget, { recursive: true });
		mkdirSync(companionProfilesDir, { recursive: true });

		const leafSymlinkChrome = join(companionProfilesDir, 'ch-chrome-link');
		symlinkSync(fakeDailyChrome, leafSymlinkChrome, 'dir');
		expect(() => assertIsolatedCompanionProfileDir(leafSymlinkChrome)).toThrow(/symlink/);

		const leafSymlinkOutside = join(companionProfilesDir, 'ch-outside-link');
		symlinkSync(outsideTarget, leafSymlinkOutside, 'dir');
		expect(() => assertIsolatedCompanionProfileDir(leafSymlinkOutside)).toThrow(/symlink/);

		const sneakyAncestor = join(symlinkRoot, 'sneaky-link');
		symlinkSync(join(symlinkRoot, 'google-chrome'), sneakyAncestor, 'dir');
		expect(() =>
			assertIsolatedCompanionProfileDir(join(sneakyAncestor, 'nacel-companion', 'profiles', 'ch-1'))
		).toThrow(/profil browser khusus Nacel/);

		await expect(
			openCompanionLoginBrowser({
				url: 'https://nacel.example',
				token: 'nmcp_validtokenvalidtokenvalidto12',
				channelId: 'ch-chrome-link',
				platform: 'instagram',
				handle: '@toko.symlink',
				profileDir: leafSymlinkChrome
			})
		).rejects.toThrow(/symlink/);

		await expect(
			readCompanionChannelWithBrowser(
				{
					url: 'https://nacel.example',
					token: 'nmcp_validtokenvalidtokenvalidto12',
					channelId: 'ch-outside-link',
					platform: 'instagram',
					handle: '@toko.symlink',
					profileDir: leafSymlinkOutside
				},
				'https://www.instagram.com/toko.symlink/'
			)
		).rejects.toThrow(/symlink/);

		const a = await setupTenant('pendamping-a');
		const b = await setupTenant('pendamping-b');

		const disabledTask = await handleCompanionTaskRequest({
			pool: database.app,
			request: new Request('https://nacel.example/api/pendamping/tugas', {
				headers: { Authorization: 'Bearer nmcp_invalidinvalidinvalidinvalid12' }
			}),
			clientIp: '198.51.100.1',
			enabled: false,
			rateLimitPepper: 'test-companion-pepper'
		});
		expect(disabledTask.status).toBe(503);

		async function checkHookRejected(
			path: string,
			headers: Record<string, string>
		): Promise<number> {
			try {
				await (
					hooksHandle as (input: {
						event: unknown;
						resolve: () => Promise<Response>;
					}) => Promise<Response>
				)({
					event: {
						request: new Request(`https://nacel.example${path}`, { method: 'POST', headers }),
						url: new URL(`https://nacel.example${path}`),
						locals: {}
					},
					resolve: () => Promise.resolve(new Response('ok'))
				});
				return 200;
			} catch (err) {
				return (err as { status?: number }).status ?? 500;
			}
		}

		expect(
			await checkHookRejected('/api/pendamping/pairing', { Origin: 'https://evil.example' })
		).toBe(403);
		expect(await checkHookRejected('/api/pendamping/tugas', { Cookie: 'session=abc' })).toBe(403);
		expect(
			await checkHookRejected('/api/pendamping/hasil', { Origin: 'https://evil.example' })
		).toBe(403);

		const spy = vi.spyOn(config, 'medsosBrowserEnabled', 'get').mockReturnValue(true);
		try {
			const bridge = await startMockCompanionBridge({ ignoreDelayForTest: true });
			const mockSite = await startMockSocialSite();

			const startRes = (await a.postKoneksi(koneksiActions.startBrowserConnect, {
				platform: 'instagram',
				handle: '@toko.pendamping',
				displayName: 'IG Pendamping A'
			})) as {
				browserConnect: { channelId: string; code: string; connectMode: string };
			};
			expect(startRes.browserConnect.connectMode).toBe('companion');
			const channelId = startRes.browserConnect.channelId;

			const [codeRow] = await a.run((db) =>
				db
					.select()
					.from(socialBrowserConnectCodes)
					.where(eq(socialBrowserConnectCodes.channelId, channelId))
			);
			expect(codeRow.purpose).toBe('companion');

			const wrongEndpointUpload = await handleBrowserSessionUploadRequest({
				pool: database.app,
				request: new Request('https://nacel.example/api/koneksi/browser/upload', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${startRes.browserConnect.code}`
					},
					body: JSON.stringify({
						storageState: {
							cookies: [{ name: 'sid', value: 'x', domain: '.instagram.com', path: '/' }],
							origins: []
						}
					})
				}),
				clientIp: '198.51.100.43',
				enabled: true,
				rateLimitPepper: 'test-companion-pepper',
				keyRing: testKeyRing
			});
			expect(wrongEndpointUpload.status).toBe(401);

			const tempRoot = makeTempDir('nacel-companion-test-');
			const configPath = join(tempRoot, 'config.json');
			const profileDir = join(tempRoot, 'nacel-companion', 'profiles', channelId);

			await expect(
				runCompanionPairing({
					url: 'http://remote.example',
					code: startRes.browserConnect.code,
					configPath,
					profileDir
				})
			).rejects.toThrow(/HTTPS/);

			const paired = await runCompanionPairing({
				url: bridge.baseUrl,
				code: startRes.browserConnect.code,
				configPath,
				profileDir,
				allowLocalhost: true
			});
			expect(paired.config.token).toMatch(/^nmcp_[A-Za-z0-9_-]{32}$/);
			expect(statSync(configPath).mode & 0o777).toBe(0o600);

			const [storedToken] = await a.run((db) =>
				db
					.select()
					.from(socialCompanionTokens)
					.where(eq(socialCompanionTokens.channelId, channelId))
			);
			expect(storedToken.tokenHash).toBe(hashToken(paired.config.token));
			expect(storedToken.tokenHash).not.toBe(paired.config.token);
			expect(storedToken.tokenPrefix).toBe(paired.config.token.slice(0, 12));
			expect(storedToken.revokedAt).toBeNull();

			await expect(
				runCompanionPairing({
					url: bridge.baseUrl,
					code: startRes.browserConnect.code,
					configPath,
					profileDir,
					allowLocalhost: true
				})
			).rejects.toThrow(/sudah digunakan/);

			const secrets = await a.run((db) =>
				db.select({ kind: workspaceSecrets.kind }).from(workspaceSecrets)
			);
			expect(secrets).toHaveLength(0);

			await openCompanionLoginBrowser(paired.config, {
				loginUrl: `${mockSite.baseUrl}/login`,
				headless: true,
				waitForLogin: async (_ctx, page) => {
					await Promise.all([page.waitForURL('**/dashboard'), page.click('button[type="submit"]')]);
				}
			});

			const enableMon = await a.postKoneksi(koneksiActions.updateMonitoring, {
				channelId,
				monitorComments: 'true',
				monitorMentions: 'true',
				monitorWeeklyInsights: 'true',
				allowSchedulePosts: 'true'
			});
			expect((enableMon as { done?: string }).done).toContain('Atur pantauan');

			const synced = await runCompanionSyncOnce(paired.config, {
				headless: true,
				targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
				source: 'situs_tiruan'
			});
			expect(synced).toMatchObject({
				synced: true,
				outcome: 'ok',
				channelStatus: 'aktif',
				checkpointReason: null,
				companionStatusReason: null
			});

			const postBodyText =
				bridge.recordedBodies.find((entry) => entry.path === '/api/pendamping/hasil')?.body ?? '';
			expect(postBodyText).not.toContain('sess_pendamping_abc123');
			expect(postBodyText).not.toContain('cookies');
			expect(postBodyText).not.toContain('storageState');

			const loadedA = (await a.loadKoneksi()) as {
				channels: Awaited<ReturnType<typeof listSocialChannels>>;
			};
			expect(JSON.stringify(loadedA)).not.toContain(paired.config.token);
			const chA = loadedA.channels.find((c) => c.id === channelId)!;
			expect(chA.hasCompanionToken).toBe(true);
			expect(chA.hasBrowserSession).toBe(false);
			expect(chA.companionLastSeenAt).toBeTruthy();
			expect(chA.browserSnapshot).toMatchObject({
				source: 'situs_tiruan',
				profileHandle: '@toko.pendamping',
				followerCount: 2450,
				postCount: 31
			});

			const missingBrowserOutcome = await readCompanionChannelWithBrowser(
				paired.config,
				`${mockSite.baseUrl}/dashboard`,
				{ executablePath: '/nonexistent/chromium-missing-binary', headless: true }
			);
			expect(missingBrowserOutcome.outcome).toBe('local_config_error');

			const localErrPost = await handleCompanionResultRequest({
				pool: database.app,
				request: new Request('https://nacel.example/api/pendamping/hasil', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${paired.config.token}`
					},
					body: JSON.stringify({ channelId, ...missingBrowserOutcome })
				}),
				clientIp: '198.51.100.44',
				enabled: true,
				rateLimitPepper: 'test-companion-pepper',
				ignoreDelayForTest: true
			});
			expect(localErrPost.status).toBe(200);
			expect(localErrPost.body.status).toBe('aktif');

			const afterLocalErr = (await a.run((db) => listSocialChannels(db))).find(
				(c) => c.id === channelId
			)!;
			expect(afterLocalErr.status).toBe('aktif');
			expect(afterLocalErr.companionStatusReason).toContain('Chromium');

			mockSite.setMode('checkpoint');
			const checkpointSync = await runCompanionSyncOnce(paired.config, {
				headless: true,
				targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
				source: 'situs_tiruan'
			});
			expect(checkpointSync).toMatchObject({
				synced: true,
				outcome: 'checkpoint',
				channelStatus: 'perlu_verifikasi'
			});

			await a.run((db) =>
				db
					.update(socialChannels)
					.set({ status: 'aktif', version: sql`${socialChannels.version} + 1` })
					.where(eq(socialChannels.id, channelId))
			);
			mockSite.setMode('ok');
			const recoveredSync = await runCompanionSyncOnce(paired.config, {
				headless: true,
				targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
				source: 'situs_tiruan'
			});
			expect(recoveredSync).toMatchObject({
				synced: true,
				outcome: 'ok',
				channelStatus: 'aktif',
				checkpointReason: null,
				companionStatusReason: null
			});

			mockSite.setMode('expired');
			const expiredSync = await runCompanionSyncOnce(paired.config, {
				headless: true,
				targetUrlOverride: `${mockSite.baseUrl}/dashboard`,
				source: 'situs_tiruan'
			});
			expect(expiredSync).toMatchObject({
				synced: true,
				outcome: 'login_required',
				channelStatus: 'perlu_sambung_ulang'
			});

			await a.run((db) =>
				db
					.update(socialChannels)
					.set({ status: 'aktif', version: sql`${socialChannels.version} + 1` })
					.where(eq(socialChannels.id, channelId))
			);

			expect(await b.run((db) => db.select().from(socialCompanionTokens))).toHaveLength(0);
			const bChannelRes = await b.run((db) =>
				submitProposal(
					db,
					{ workspaceId: b.workspaceId, actor: b.user },
					{
						actionType: 'social_channel.create',
						params: { platform: 'instagram', displayName: 'Tenant B IG', handle: '@tenant.b' },
						idempotencyKey: crypto.randomUUID(),
						mode: 'direct'
					}
				)
			);
			expect(bChannelRes.kind).toBe('executed');
			const bChannelId = (
				bChannelRes as { kind: 'executed'; proposal: { result: { entityId: string } } }
			).proposal.result.entityId;

			const crossTenantPost = await handleCompanionResultRequest({
				pool: database.app,
				request: new Request('https://nacel.example/api/pendamping/hasil', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${paired.config.token}`
					},
					body: JSON.stringify({
						channelId: bChannelId,
						outcome: 'checkpoint',
						reason: 'cross-tenant probe',
						snapshot: null
					})
				}),
				clientIp: '198.51.100.45',
				enabled: true,
				rateLimitPepper: 'test-companion-pepper',
				ignoreDelayForTest: true
			});
			expect(crossTenantPost.status).toBe(403);

			const badZodPost = await handleCompanionResultRequest({
				pool: database.app,
				request: new Request('https://nacel.example/api/pendamping/hasil', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${paired.config.token}`
					},
					body: JSON.stringify({
						outcome: 'ok',
						snapshot: null,
						cookies: [{ name: 'sessionid', value: 'leak' }]
					})
				}),
				clientIp: '198.51.100.46',
				enabled: true,
				rateLimitPepper: 'test-companion-pepper',
				ignoreDelayForTest: true
			});
			expect(badZodPost.status).toBe(400);

			let streamReads = 0;
			const oversizedStream = new ReadableStream<Uint8Array>({
				pull(controller) {
					streamReads += 1;
					if (streamReads > 20) {
						controller.close();
						return;
					}
					controller.enqueue(new Uint8Array(8192).fill(97));
				}
			});
			const oversizedPost = await handleCompanionResultRequest({
				pool: database.app,
				request: new Request('https://nacel.example/api/pendamping/hasil', {
					method: 'POST',
					duplex: 'half',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${paired.config.token}`
					},
					body: oversizedStream
				} as RequestInit),
				clientIp: '198.51.100.47',
				enabled: true,
				rateLimitPepper: 'test-companion-pepper',
				ignoreDelayForTest: true
			});
			expect(oversizedPost.status).toBe(413);
			expect(streamReads).toBeLessThan(10);

			const wrongTokenRes = await handleCompanionTaskRequest({
				pool: database.app,
				request: new Request('https://nacel.example/api/pendamping/tugas', {
					headers: { Authorization: 'Bearer nmcp_wrongtokenwrongtokenwrongt12' }
				}),
				clientIp: '198.51.100.48',
				enabled: true,
				rateLimitPepper: 'test-companion-pepper'
			});
			expect(wrongTokenRes.status).toBe(401);

			await a.postKoneksi(koneksiActions.disconnectBrowser, { channelId });
			const afterDisconnect = (await a.run((db) => listSocialChannels(db))).find(
				(c) => c.id === channelId
			)!;
			expect(afterDisconnect.status).toBe('nonaktif');
			expect(afterDisconnect.hasCompanionToken).toBe(false);

			const revokedTask = await handleCompanionTaskRequest({
				pool: database.app,
				request: new Request('https://nacel.example/api/pendamping/tugas', {
					headers: { Authorization: `Bearer ${paired.config.token}` }
				}),
				clientIp: '198.51.100.49',
				enabled: true,
				rateLimitPepper: 'test-companion-pepper'
			});
			expect(revokedTask.status).toBe(401);

			const revokedPost = await handleCompanionResultRequest({
				pool: database.app,
				request: new Request('https://nacel.example/api/pendamping/hasil', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${paired.config.token}`
					},
					body: JSON.stringify({ outcome: 'login_required', reason: 'test', snapshot: null })
				}),
				clientIp: '198.51.100.50',
				enabled: true,
				rateLimitPepper: 'test-companion-pepper'
			});
			expect(revokedPost.status).toBe(401);

			let rateLimitedRes: { status: number; headers?: Record<string, string> } | null = null;
			for (let i = 0; i < 22; i += 1) {
				const r = await handleCompanionTaskRequest({
					pool: database.app,
					request: new Request('https://nacel.example/api/pendamping/tugas', {
						headers: { Authorization: `Bearer ${paired.config.token}` }
					}),
					clientIp: `198.51.100.${60 + i}`,
					enabled: true,
					rateLimitPepper: 'test-companion-pepper',
					ignoreDelayForTest: true
				});
				if (r.status === 429) rateLimitedRes = r;
			}
			expect(rateLimitedRes?.status).toBe(429);
			expect(Number(rateLimitedRes?.headers?.['Retry-After'])).toBeGreaterThanOrEqual(1);

			const allProposals = await a.run((db) => db.select().from(proposals));
			const allAudits = await a.run((db) => db.select().from(auditEvents));
			expect(JSON.stringify(allProposals)).not.toContain(paired.config.token);
			expect(JSON.stringify(allProposals)).not.toContain('sess_pendamping_abc123');
			expect(JSON.stringify(allAudits)).not.toContain(paired.config.token);
			expect(JSON.stringify(allAudits)).not.toContain('sess_pendamping_abc123');
			expect(await a.run((db) => verifyAuditChain(db))).toMatchObject({ valid: true });
		} finally {
			spy.mockRestore();
		}
	});
});
