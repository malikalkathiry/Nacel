import { createHash, randomBytes } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { medsosOAuthSecretKind } from '../../src/lib/medsos/posts.ts';
import { runTool } from '../../src/lib/server/agent/tools.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import {
	auditEvents,
	proposals,
	socialChannels,
	socialOauthStates
} from '../../src/lib/server/db/schema.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import { listSocialChannels } from '../../src/lib/server/medsos/read.ts';
import {
	completeSocialOAuthCallback,
	listOAuthProviderStatuses,
	OAuthFlowError,
	resolvePublicOAuthEndpoint,
	startSocialOAuth
} from '../../src/lib/server/medsos/oauth.ts';
import { createSecretsKeyRing } from '../../src/lib/server/vault/crypto.ts';
import { hasSecret } from '../../src/lib/server/vault/index.ts';
import {
	actions as koneksiActions,
	load as koneksiLoad
} from '../../src/routes/(app)/koneksi/+page.server.ts';
import { GET as oauthCallbackGet } from '../../src/routes/(app)/medsos/oauth/callback/+server.ts';
import { readSecretForWorker } from '../../worker/secrets.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop();
		if (fn) await fn();
	}
});

async function startFakeOAuthServer() {
	const issuedCodes = new Map<
		string,
		{
			platform: string;
			codeChallenge: string;
			redirectUri: string;
			accessToken: string;
			refreshToken: string;
			pages?: Array<{
				id: string;
				name: string;
				access_token?: string;
				instagram_business_account?: { id: string; username: string; name: string };
			}>;
			tiktokUser?: { open_id: string; display_name: string; username: string };
		}
	>();

	const server = createHttpServer((req, res) => {
		void (async () => {
			const url = new URL(req.url ?? '/', 'http://127.0.0.1');
			if (req.method === 'POST' && url.pathname === '/oauth/access_token') {
				const chunks: Buffer[] = [];
				for await (const chunk of req) chunks.push(chunk as Buffer);
				const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
				const code = body.get('code') ?? '';
				const verifier = body.get('code_verifier') ?? '';
				const redirectUri = body.get('redirect_uri') ?? '';
				const record = issuedCodes.get(code);
				const expectedChallenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');
				if (
					!record ||
					record.redirectUri !== redirectUri ||
					record.codeChallenge !== expectedChallenge
				) {
					res.writeHead(400, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: 'invalid_grant' }));
					return;
				}
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(
					JSON.stringify({
						access_token: record.accessToken,
						refresh_token: record.refreshToken,
						token_type: 'Bearer',
						expires_in: 3600,
						scope: 'pages_show_list,instagram_basic'
					})
				);
				return;
			}

			if (req.method === 'POST' && url.pathname === '/v2/oauth/token/') {
				const chunks: Buffer[] = [];
				for await (const chunk of req) chunks.push(chunk as Buffer);
				const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
				const code = body.get('code') ?? '';
				const verifier = body.get('code_verifier') ?? '';
				const record = issuedCodes.get(code);
				const expectedChallenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');
				if (!record || record.codeChallenge !== expectedChallenge) {
					res.writeHead(400, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: 'invalid_grant' }));
					return;
				}
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(
					JSON.stringify({
						data: {
							access_token: record.accessToken,
							refresh_token: record.refreshToken,
							token_type: 'Bearer',
							expires_in: 7200,
							scope: 'user.info.basic',
							open_id: record.tiktokUser?.open_id
						}
					})
				);
				return;
			}

			if (req.method === 'GET' && url.pathname === '/me/accounts') {
				const auth = req.headers.authorization ?? '';
				const token = auth.replace(/^Bearer\s+/i, '');
				const entry = [...issuedCodes.values()].find((v) => v.accessToken === token);
				if (!entry) {
					res.writeHead(401, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: 'unauthorized' }));
					return;
				}
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ data: entry.pages ?? [] }));
				return;
			}

			if (req.method === 'GET' && url.pathname === '/v2/user/info/') {
				const auth = req.headers.authorization ?? '';
				const token = auth.replace(/^Bearer\s+/i, '');
				const entry = [...issuedCodes.values()].find((v) => v.accessToken === token);
				if (!entry || !entry.tiktokUser) {
					res.writeHead(401, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: 'unauthorized' }));
					return;
				}
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ data: { user: entry.tiktokUser } }));
				return;
			}

			res.writeHead(404);
			res.end();
		})();
	});

	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	cleanups.push(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
			})
	);

	const baseUrl = `http://127.0.0.1:${port}`;
	return {
		baseUrl,
		issueCode(
			code: string,
			spec: Omit<NonNullable<ReturnType<typeof issuedCodes.get>>, 'redirectUri'> & {
				redirectUri?: string;
			}
		) {
			issuedCodes.set(code, {
				...spec,
				redirectUri: spec.redirectUri ?? 'https://app.nacel.test/medsos/oauth/callback'
			});
		}
	};
}

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const sessionId = crypto.randomUUID();
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);

	return {
		...created,
		sessionId,
		run
	};
}

describe('oauth sambung kanal medsos tanpa posting keluar', () => {
	it('menampilkan status belum dikonfigurasi saat env penyedia kosong', async () => {
		const statuses = listOAuthProviderStatuses({});
		expect(statuses).toEqual([
			{
				platform: 'facebook',
				label: 'Facebook',
				oauthSupported: true,
				configured: false,
				sandbox: true
			},
			{
				platform: 'instagram',
				label: 'Instagram',
				oauthSupported: true,
				configured: false,
				sandbox: true
			},
			{
				platform: 'threads',
				label: 'Threads',
				oauthSupported: false,
				configured: false,
				sandbox: true
			},
			{
				platform: 'tiktok',
				label: 'TikTok',
				oauthSupported: true,
				configured: false,
				sandbox: true
			}
		]);

		const partial = listOAuthProviderStatuses({
			META_CLIENT_ID: 'meta-app-1',
			META_CLIENT_SECRET: 'meta-secret-1'
		});
		expect(partial.find((p) => p.platform === 'facebook')?.configured).toBe(true);
		expect(partial.find((p) => p.platform === 'instagram')?.configured).toBe(true);
		expect(partial.find((p) => p.platform === 'tiktok')?.configured).toBe(false);

		const a = await setupTenant('oauth-unconf');
		const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
		await expect(
			a.run((db) =>
				startSocialOAuth(
					db,
					{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
					{ platform: 'tiktok', redirectUri: 'https://app.nacel.test/medsos/oauth/callback' },
					{ env: {}, keyRing: ring }
				)
			)
		).rejects.toThrow('belum dikonfigurasi');
	});

	it('menjalankan OAuth2+PKCE Meta (pilih_halaman) dan TikTok (aktif), menyimpan token ke brankas tanpa bocor', async () => {
		const a = await setupTenant('oauth-a');
		const b = await setupTenant('oauth-b');
		const fakeOAuth = await startFakeOAuthServer();
		const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
		const env = {
			META_CLIENT_ID: 'meta-id-dummy',
			META_CLIENT_SECRET: 'meta-secret-dummy',
			META_OAUTH_BASE_URL: fakeOAuth.baseUrl,
			TIKTOK_CLIENT_ID: 'tiktok-key-dummy',
			TIKTOK_CLIENT_SECRET: 'tiktok-secret-dummy',
			TIKTOK_OAUTH_BASE_URL: fakeOAuth.baseUrl
		};

		const agentAttempt = await a.run((db) =>
			submitProposal(
				db,
				{ workspaceId: a.workspaceId, actor: { type: 'agent', id: null } },
				{
					actionType: 'social_channel.connect_oauth',
					params: {
						platform: 'tiktok',
						displayName: 'Agent Try',
						handle: '@agenttry',
						externalAccountId: 'tt-1'
					},
					idempotencyKey: crypto.randomUUID(),
					mode: 'propose'
				}
			)
		);
		expect(agentAttempt).toMatchObject({ kind: 'rejected', code: 'forbidden' });

		const redirectUri = 'https://app.nacel.test/medsos/oauth/callback';
		const igStart = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'instagram', redirectUri },
				{ env, keyRing: ring }
			)
		);
		const storedStatesBefore = await a.run((db) => db.select().from(socialOauthStates));
		expect(storedStatesBefore).toHaveLength(1);
		expect(storedStatesBefore[0].verifierCiphertext).not.toBeNull();
		expect(storedStatesBefore[0].verifierNonce).not.toBeNull();
		const igAuthUrl = new URL(igStart.authorizationUrl);
		expect(igAuthUrl.searchParams.get('code_challenge_method')).toBe('S256');
		expect(igAuthUrl.searchParams.get('client_id')).toBe('meta-id-dummy');

		const igAccessSecret = 'meta-access-secret-9991';
		const igRefreshSecret = 'meta-refresh-secret-8881';
		fakeOAuth.issueCode('code-ig-1', {
			platform: 'instagram',
			codeChallenge: igAuthUrl.searchParams.get('code_challenge')!,
			redirectUri,
			accessToken: igAccessSecret,
			refreshToken: igRefreshSecret,
			pages: [
				{
					id: 'fb-page-1',
					name: 'Toko Batik FB',
					access_token: 'page-secret-never-save',
					instagram_business_account: {
						id: 'ig-biz-1',
						username: 'tokobatik.id',
						name: 'Toko Batik IG'
					}
				},
				{
					id: 'fb-page-2',
					name: 'Toko Batik Cabang',
					instagram_business_account: {
						id: 'ig-biz-2',
						username: 'tokobatik.cabang',
						name: 'Toko Batik Cabang'
					}
				}
			]
		});

		const igCallback = await completeSocialOAuthCallback(
			a.run,
			{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
			{ state: igStart.state, code: 'code-ig-1' },
			{ env, keyRing: ring, allowInsecureLocalhostForTest: true }
		);
		expect(igCallback).toMatchObject({
			platform: 'instagram',
			status: 'pilih_halaman',
			redirectCode: 'pilih_halaman'
		});

		const channelsAfterIg = await a.run((db) => listSocialChannels(db));
		expect(channelsAfterIg).toHaveLength(1);
		expect(channelsAfterIg[0]).toMatchObject({
			platform: 'instagram',
			handle: '@tokobatik.id',
			status: 'pilih_halaman',
			pageName: null,
			hasOAuthToken: true
		});
		expect(channelsAfterIg[0].availablePages).toEqual([
			{ id: 'ig-biz-1', name: 'Toko Batik IG', username: 'tokobatik.id' },
			{ id: 'ig-biz-2', name: 'Toko Batik Cabang', username: 'tokobatik.cabang' }
		]);
		expect(JSON.stringify(channelsAfterIg)).not.toContain(igAccessSecret);
		expect(JSON.stringify(channelsAfterIg)).not.toContain(igRefreshSecret);
		expect(JSON.stringify(channelsAfterIg)).not.toContain('page-secret-never-save');

		const storedIgSecret = await readSecretForWorker(
			database.worker,
			{ workspaceId: a.workspaceId, kind: medsosOAuthSecretKind(igCallback.channelId) },
			ring
		);
		expect(JSON.parse(storedIgSecret!.plaintext)).toMatchObject({
			platform: 'instagram',
			accessToken: igAccessSecret,
			refreshToken: igRefreshSecret
		});

		const form = new FormData();
		form.set('idempotencyKey', crypto.randomUUID());
		form.set('channelId', igCallback.channelId);
		form.set('pageName', 'Toko Batik Cabang');
		const selected = await koneksiActions.selectPage({
			request: new Request('http://localhost/koneksi', { method: 'POST', body: form }),
			locals: { session: a, withWorkspace: a.run }
		} as never);
		expect((selected as { done?: string }).done).toContain('Toko Batik Cabang');

		const [igActive] = await a.run((db) => listSocialChannels(db));
		expect(igActive).toMatchObject({
			status: 'aktif',
			pageName: 'Toko Batik Cabang',
			externalPageId: 'ig-biz-2'
		});

		const ttStart = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'tiktok', redirectUri },
				{ env, keyRing: ring }
			)
		);
		const ttAuthUrl = new URL(ttStart.authorizationUrl);
		expect(ttAuthUrl.searchParams.get('client_key')).toBe('tiktok-key-dummy');
		const ttAccessSecret = 'tt-access-secret-7771';
		const ttRefreshSecret = 'tt-refresh-secret-6661';
		fakeOAuth.issueCode('code-tt-1', {
			platform: 'tiktok',
			codeChallenge: ttAuthUrl.searchParams.get('code_challenge')!,
			redirectUri,
			accessToken: ttAccessSecret,
			refreshToken: ttRefreshSecret,
			tiktokUser: {
				open_id: 'tt-open-88',
				display_name: 'Batik Official TikTok',
				username: 'batik.official'
			}
		});

		const ttCallback = await completeSocialOAuthCallback(
			a.run,
			{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
			{ state: ttStart.state, code: 'code-tt-1' },
			{ env, keyRing: ring, allowInsecureLocalhostForTest: true }
		);
		expect(ttCallback).toMatchObject({
			platform: 'tiktok',
			status: 'aktif',
			redirectCode: 'tersambung'
		});

		const toolOut = await a.run((db) =>
			runTool(
				db,
				{ workspaceId: a.workspaceId, runId: crypto.randomUUID() },
				'list_social_channels',
				{}
			)
		);
		const props = await a.run((db) => db.select().from(proposals));
		const audits = await a.run((db) => db.select().from(auditEvents));
		for (const blob of [JSON.stringify(toolOut), JSON.stringify(props), JSON.stringify(audits)]) {
			expect(blob).not.toContain(igAccessSecret);
			expect(blob).not.toContain(igRefreshSecret);
			expect(blob).not.toContain(ttAccessSecret);
			expect(blob).not.toContain(ttRefreshSecret);
		}

		expect(await b.run((db) => listSocialChannels(db))).toEqual([]);
		expect(
			await b.run((db) =>
				hasSecret(db, {
					workspaceId: b.workspaceId,
					kind: medsosOAuthSecretKind(ttCallback.channelId)
				})
			)
		).toBe(false);

		await a.run((db) =>
			db
				.update(socialChannels)
				.set({ status: 'perlu_sambung_ulang' })
				.where(eq(socialChannels.id, ttCallback.channelId))
		);

		const reconnectStart = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'tiktok', channelId: ttCallback.channelId, redirectUri },
				{ env, keyRing: ring }
			)
		);
		const reconnectAuthUrl = new URL(reconnectStart.authorizationUrl);
		fakeOAuth.issueCode('code-tt-2', {
			platform: 'tiktok',
			codeChallenge: reconnectAuthUrl.searchParams.get('code_challenge')!,
			redirectUri,
			accessToken: 'tt-access-rotated-222',
			refreshToken: 'tt-refresh-rotated-222',
			tiktokUser: {
				open_id: 'tt-open-88',
				display_name: 'Batik Official TikTok',
				username: 'batik.official'
			}
		});
		const reconnected = await completeSocialOAuthCallback(
			a.run,
			{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
			{ state: reconnectStart.state, code: 'code-tt-2' },
			{ env, keyRing: ring, allowInsecureLocalhostForTest: true }
		);
		expect(reconnected).toMatchObject({
			channelId: ttCallback.channelId,
			status: 'aktif',
			redirectCode: 'tersambung'
		});
		const rotatedSecret = await readSecretForWorker(
			database.worker,
			{ workspaceId: a.workspaceId, kind: medsosOAuthSecretKind(ttCallback.channelId) },
			ring
		);
		const rotatedPayload = JSON.parse(rotatedSecret!.plaintext) as { accessToken: string };
		expect(rotatedPayload.accessToken).toBe('tt-access-rotated-222');
		expect(await a.run((db) => verifyAuditChain(db))).toMatchObject({ valid: true });
	});

	it('menolak state sesi salah/kedaluwarsa, kode ganda, error penyedia, dan host internal SSRF', async () => {
		const a = await setupTenant('oauth-sec-a');
		const b = await setupTenant('oauth-sec-b');
		const fakeOAuth = await startFakeOAuthServer();
		const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
		const env = {
			TIKTOK_CLIENT_ID: 'tiktok-key-dummy',
			TIKTOK_CLIENT_SECRET: 'tiktok-secret-dummy',
			TIKTOK_OAUTH_BASE_URL: fakeOAuth.baseUrl
		};
		const redirectUri = 'https://app.nacel.test/medsos/oauth/callback';

		await expect(
			completeSocialOAuthCallback(
				a.run,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ error: 'access_denied' },
				{ env, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'dibatalkan' });

		const s1 = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'tiktok', redirectUri },
				{ env, keyRing: ring }
			)
		);
		const authUrl1 = new URL(s1.authorizationUrl);
		fakeOAuth.issueCode('code-once-1', {
			platform: 'tiktok',
			codeChallenge: authUrl1.searchParams.get('code_challenge')!,
			redirectUri,
			accessToken: 'tok-once',
			refreshToken: 'ref-once',
			tiktokUser: { open_id: 'tt-99', display_name: 'Toko Sekali', username: 'tokosekali' }
		});

		await expect(
			completeSocialOAuthCallback(
				a.run,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: crypto.randomUUID() },
				{ state: s1.state, code: 'code-once-1' },
				{ env, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'state_tidak_valid' });

		await expect(
			completeSocialOAuthCallback(
				b.run,
				{ workspaceId: b.workspaceId, userId: b.userId, sessionId: b.sessionId },
				{ state: s1.state, code: 'code-once-1' },
				{ env, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'state_tidak_valid' });

		const okFirst = await completeSocialOAuthCallback(
			a.run,
			{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
			{ state: s1.state, code: 'code-once-1' },
			{ env, keyRing: ring, allowInsecureLocalhostForTest: true }
		);
		expect(okFirst.redirectCode).toBe('tersambung');

		await expect(
			completeSocialOAuthCallback(
				a.run,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ state: s1.state, code: 'code-once-1' },
				{ env, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'state_tidak_valid' });

		const s2 = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'tiktok', redirectUri },
				{ env, keyRing: ring }
			)
		);
		await expect(
			completeSocialOAuthCallback(
				a.run,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ state: s2.state, code: 'code-once-1' },
				{ env, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'kode_ganda' });

		await a.run((db) =>
			db.insert(socialOauthStates).values({
				workspaceId: a.workspaceId,
				userId: a.userId,
				sessionId: a.sessionId,
				platform: 'tiktok',
				stateHash: createHash('sha256').update('abandoned-state').digest('hex'),
				redirectUri,
				expiresAt: sql`now() - interval '1 minute'`
			})
		);
		const s3 = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'tiktok', redirectUri },
				{ env, keyRing: ring }
			)
		);
		const remainingStates = await a.run((db) => db.select().from(socialOauthStates));
		expect(
			remainingStates.some(
				(row) => row.stateHash === createHash('sha256').update('abandoned-state').digest('hex')
			)
		).toBe(false);
		expect(
			remainingStates.some(
				(row) => row.stateHash === createHash('sha256').update(s3.state).digest('hex')
			)
		).toBe(true);
		const consumedRows = remainingStates.filter((row) => row.consumedAt !== null);
		expect(
			consumedRows.every((row) => row.verifierCiphertext === null && row.verifierNonce === null)
		).toBe(true);

		for (const blockedUrl of [
			'http://example.com/oauth',
			'https://127.0.0.1/oauth',
			'https://localhost/oauth',
			'https://169.254.169.254/latest/meta-data/',
			'https://10.0.0.5/oauth',
			'https://192.168.1.10/oauth',
			'https://[::1]/oauth',
			'https://[::ffff:127.0.0.1]/oauth'
		]) {
			await expect(resolvePublicOAuthEndpoint(blockedUrl, false)).rejects.toBeInstanceOf(
				OAuthFlowError
			);
		}

		const startForm = new FormData();
		startForm.set('platform', 'tiktok');
		const unconfiguredForm = await koneksiActions.startOAuth({
			request: new Request('http://localhost/koneksi', { method: 'POST', body: startForm }),
			url: new URL('http://localhost/koneksi'),
			locals: { session: { ...a, id: a.sessionId }, withWorkspace: a.run }
		} as never);
		expect((unconfiguredForm as { status?: number }).status).toBe(400);

		await expect(
			oauthCallbackGet({
				url: new URL('http://localhost/medsos/oauth/callback?error=access_denied'),
				locals: { session: { ...a, id: a.sessionId }, withWorkspace: a.run }
			} as never)
		).rejects.toMatchObject({
			status: 303,
			location: '/koneksi?oauth_error=dibatalkan#media-sosial'
		});

		await expect(
			oauthCallbackGet({
				url: new URL('http://localhost/medsos/oauth/callback?state=bad&code=bad'),
				locals: { session: { ...a, id: a.sessionId }, withWorkspace: a.run }
			} as never)
		).rejects.toMatchObject({
			status: 303,
			location: '/koneksi?oauth_error=state_tidak_valid#media-sosial'
		});

		const loadedErr = await koneksiLoad({
			locals: { session: { ...a, id: a.sessionId }, withWorkspace: a.run },
			url: new URL('http://localhost/koneksi?oauth_error=kode_ganda&oauth_done=tersambung')
		} as never);
		expect(loadedErr).toMatchObject({
			oauthError: 'Kode otorisasi OAuth sudah pernah digunakan.',
			oauthDone: 'Kanal media sosial berhasil disambungkan lewat OAuth.'
		});
	});
});
