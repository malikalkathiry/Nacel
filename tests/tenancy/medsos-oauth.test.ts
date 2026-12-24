import { createHash, randomBytes } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { handle as hooksHandle } from '../../src/hooks.server.ts';
import {
	channelMonitoringCapabilities,
	medsosOAuthSecretKind
} from '../../src/lib/medsos/posts.ts';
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
	getOAuthProviderConfig,
	listOAuthProviderStatuses,
	OAuthFlowError,
	refreshInstagramLongLivedToken,
	refreshThreadsLongLivedToken,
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
			codeChallenge?: string;
			redirectUri: string;
			accessToken: string;
			longAccessToken?: string;
			refreshToken: string;
			pages?: Array<{
				id: string;
				name: string;
				access_token?: string;
				instagram_business_account?: { id: string; username: string; name: string };
			}>;
			igUser?: { id: string; user_id: string; username: string; account_type?: string };
			igProfileShape?: 'array' | 'flat';
			igPermissions?: string[];
			threadsUser?: { id: string; username: string; name?: string };
			rejectExchange?: boolean;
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
				if (!record || record.redirectUri !== redirectUri) {
					res.writeHead(400, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: 'invalid_grant' }));
					return;
				}
				if (record.platform === 'instagram') {
					if (
						body.get('client_id') !== 'ig-id-dummy' ||
						body.get('client_secret') !== 'ig-secret-dummy' ||
						body.has('code_verifier')
					) {
						res.writeHead(400, { 'Content-Type': 'application/json' });
						res.end(JSON.stringify({ error: 'invalid_client' }));
						return;
					}
					res.writeHead(200, { 'Content-Type': 'application/json' });
					res.end(
						JSON.stringify({
							access_token: record.accessToken,
							user_id: record.igUser?.user_id ?? '17841400999',
							permissions: record.igPermissions ?? ['instagram_business_basic']
						})
					);
					return;
				}
				if (record.platform === 'threads') {
					if (
						record.rejectExchange ||
						body.get('client_id') !== 'threads-id-dummy' ||
						body.get('client_secret') !== 'threads-secret-dummy' ||
						body.has('code_verifier')
					) {
						res.writeHead(400, { 'Content-Type': 'application/json' });
						res.end(JSON.stringify({ error: 'invalid_grant' }));
						return;
					}
					res.writeHead(200, { 'Content-Type': 'application/json' });
					res.end(
						JSON.stringify({
							access_token: record.accessToken,
							user_id: Number(record.threadsUser?.id ?? '24681357')
						})
					);
					return;
				}
				const expectedChallenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');
				if (record.codeChallenge !== expectedChallenge) {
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
						scope: 'pages_show_list,pages_read_engagement'
					})
				);
				return;
			}

			if (req.method === 'GET' && url.pathname === '/access_token') {
				const grantType = url.searchParams.get('grant_type');
				const clientSecret = url.searchParams.get('client_secret');
				const shortToken = url.searchParams.get('access_token');
				const entry = [...issuedCodes.values()].find((v) => v.accessToken === shortToken);
				const expected =
					entry?.platform === 'threads'
						? { grant: 'th_exchange_token', secret: 'threads-secret-dummy' }
						: { grant: 'ig_exchange_token', secret: 'ig-secret-dummy' };
				if (
					grantType !== expected.grant ||
					clientSecret !== expected.secret ||
					!entry ||
					!entry.longAccessToken
				) {
					res.writeHead(400, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: 'invalid_token' }));
					return;
				}
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(
					JSON.stringify({
						access_token: entry.longAccessToken,
						token_type: 'bearer',
						expires_in: 5184000
					})
				);
				return;
			}

			if (req.method === 'GET' && url.pathname === '/refresh_access_token') {
				const grantType = url.searchParams.get('grant_type');
				const longToken = url.searchParams.get('access_token');
				const entry = [...issuedCodes.values()].find((v) => v.longAccessToken === longToken);
				const expectedGrant =
					entry?.platform === 'threads' ? 'th_refresh_token' : 'ig_refresh_token';
				if (grantType !== expectedGrant || !entry) {
					res.writeHead(400, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: 'invalid_token' }));
					return;
				}
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(
					JSON.stringify({
						access_token:
							entry.platform === 'threads'
								? 'threads-refreshed-secret-9001'
								: 'ig-refreshed-secret-9000',
						token_type: 'bearer',
						expires_in: 5184000
					})
				);
				return;
			}

			if (req.method === 'GET' && (url.pathname === '/me' || url.pathname === '/v1.0/me')) {
				const auth = req.headers.authorization ?? '';
				const token = auth.replace(/^Bearer\s+/i, '');
				const entry = [...issuedCodes.values()].find((v) => v.longAccessToken === token);
				if (entry?.platform === 'threads' && entry.threadsUser) {
					res.writeHead(200, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify(entry.threadsUser));
					return;
				}
				if (!entry || !entry.igUser) {
					res.writeHead(401, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: 'unauthorized' }));
					return;
				}
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(
					JSON.stringify(entry.igProfileShape === 'flat' ? entry.igUser : { data: [entry.igUser] })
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
				sandbox: true,
				backend: null
			},
			{
				platform: 'instagram',
				label: 'Instagram',
				oauthSupported: true,
				configured: false,
				sandbox: true,
				backend: null
			},
			{
				platform: 'threads',
				label: 'Threads',
				oauthSupported: true,
				configured: false,
				sandbox: true,
				backend: null
			},
			{
				platform: 'tiktok',
				label: 'TikTok',
				oauthSupported: true,
				configured: false,
				sandbox: true,
				backend: null
			}
		]);

		const partial = listOAuthProviderStatuses({
			META_CLIENT_ID: 'meta-app-1',
			META_CLIENT_SECRET: 'meta-secret-1'
		});
		expect(partial.find((p) => p.platform === 'facebook')?.configured).toBe(true);
		expect(partial.find((p) => p.platform === 'instagram')?.configured).toBe(false);
		expect(partial.find((p) => p.platform === 'threads')?.configured).toBe(false);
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
		const fbStart = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'facebook', redirectUri },
				{ env, keyRing: ring }
			)
		);
		const storedStatesBefore = await a.run((db) => db.select().from(socialOauthStates));
		expect(storedStatesBefore).toHaveLength(1);
		expect(storedStatesBefore[0].verifierCiphertext).not.toBeNull();
		expect(storedStatesBefore[0].verifierNonce).not.toBeNull();
		const fbAuthUrl = new URL(fbStart.authorizationUrl);
		expect(fbAuthUrl.searchParams.get('code_challenge_method')).toBe('S256');
		expect(fbAuthUrl.searchParams.get('client_id')).toBe('meta-id-dummy');

		const fbAccessSecret = 'meta-access-secret-9991';
		const fbRefreshSecret = 'meta-refresh-secret-8881';
		fakeOAuth.issueCode('code-fb-1', {
			platform: 'facebook',
			codeChallenge: fbAuthUrl.searchParams.get('code_challenge')!,
			redirectUri,
			accessToken: fbAccessSecret,
			refreshToken: fbRefreshSecret,
			pages: [
				{
					id: 'fb-page-1',
					name: 'Toko Batik FB',
					access_token: 'page-secret-never-save'
				},
				{
					id: 'fb-page-2',
					name: 'Toko Batik Cabang'
				}
			]
		});

		const fbCallback = await completeSocialOAuthCallback(
			a.run,
			{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
			{ state: fbStart.state, code: 'code-fb-1' },
			{ env, keyRing: ring, allowInsecureLocalhostForTest: true }
		);
		expect(fbCallback).toMatchObject({
			platform: 'facebook',
			status: 'pilih_halaman',
			redirectCode: 'pilih_halaman'
		});

		const channelsAfterFb = await a.run((db) => listSocialChannels(db));
		expect(channelsAfterFb).toHaveLength(1);
		expect(channelsAfterFb[0]).toMatchObject({
			platform: 'facebook',
			status: 'pilih_halaman',
			pageName: null,
			hasOAuthToken: true
		});
		expect(channelsAfterFb[0].availablePages).toEqual([
			{ id: 'fb-page-1', name: 'Toko Batik FB' },
			{ id: 'fb-page-2', name: 'Toko Batik Cabang' }
		]);
		expect(JSON.stringify(channelsAfterFb)).not.toContain(fbAccessSecret);
		expect(JSON.stringify(channelsAfterFb)).not.toContain(fbRefreshSecret);
		expect(JSON.stringify(channelsAfterFb)).not.toContain('page-secret-never-save');

		const storedFbSecret = await readSecretForWorker(
			database.worker,
			{ workspaceId: a.workspaceId, kind: medsosOAuthSecretKind(fbCallback.channelId) },
			ring
		);
		expect(JSON.parse(storedFbSecret!.plaintext)).toMatchObject({
			platform: 'facebook',
			accessToken: fbAccessSecret,
			refreshToken: fbRefreshSecret
		});

		const form = new FormData();
		form.set('idempotencyKey', crypto.randomUUID());
		form.set('channelId', fbCallback.channelId);
		form.set('pageName', 'Toko Batik Cabang');
		const selected = await koneksiActions.selectPage({
			request: new Request('http://localhost/koneksi', { method: 'POST', body: form }),
			locals: { session: a, withWorkspace: a.run }
		} as never);
		expect((selected as { done?: string }).done).toContain('Toko Batik Cabang');

		const [fbActive] = await a.run((db) => listSocialChannels(db));
		expect(fbActive).toMatchObject({
			status: 'aktif',
			pageName: 'Toko Batik Cabang',
			externalPageId: 'fb-page-2'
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
			expect(blob).not.toContain(fbAccessSecret);
			expect(blob).not.toContain(fbRefreshSecret);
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

	it('menjalankan Business Login for Instagram (tanpa Page FB, tanpa PKCE, potong #_, scope minimal/monitoring), menolak akun PERSONAL, dan menangani token kedaluwarsa', async () => {
		const a = await setupTenant('oauth-ig-a');
		const b = await setupTenant('oauth-ig-b');
		const fakeOAuth = await startFakeOAuthServer();
		const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
		const redirectUri = 'https://app.nacel.test/medsos/oauth/callback';

		expect(
			getOAuthProviderConfig('instagram', {
				META_CLIENT_ID: 'meta-only-id',
				META_CLIENT_SECRET: 'meta-only-secret'
			})
		).toBeNull();
		const prodDefaultConfig = getOAuthProviderConfig('instagram', {
			INSTAGRAM_CLIENT_ID: 'ig-prod-id',
			INSTAGRAM_CLIENT_SECRET: 'ig-prod-secret'
		});
		expect(prodDefaultConfig).toMatchObject({
			authUrl: 'https://www.instagram.com/oauth/authorize',
			tokenUrl: 'https://api.instagram.com/oauth/access_token',
			longLivedTokenUrl: 'https://graph.instagram.com/access_token',
			refreshTokenUrl: 'https://graph.instagram.com/refresh_access_token',
			scopes: ['instagram_business_basic'],
			usePkce: false
		});

		const igEnv = {
			INSTAGRAM_CLIENT_ID: 'ig-id-dummy',
			INSTAGRAM_CLIENT_SECRET: 'ig-secret-dummy',
			INSTAGRAM_OAUTH_BASE_URL: fakeOAuth.baseUrl
		};

		const igStart = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'instagram', redirectUri },
				{ env: igEnv, keyRing: ring }
			)
		);
		const igAuthUrl = new URL(igStart.authorizationUrl);
		expect(igAuthUrl.pathname).toBe('/oauth/authorize');
		expect(igAuthUrl.searchParams.get('client_id')).toBe('ig-id-dummy');
		expect(igAuthUrl.searchParams.get('scope')).toBe('instagram_business_basic');
		expect(igAuthUrl.searchParams.get('code_challenge')).toBeNull();
		expect(igAuthUrl.searchParams.get('code_challenge_method')).toBeNull();

		const shortSecret = 'ig-short-secret-111';
		const longSecret = 'ig-long-secret-222';
		fakeOAuth.issueCode('code-ig-biz-1', {
			platform: 'instagram',
			redirectUri,
			accessToken: shortSecret,
			longAccessToken: longSecret,
			refreshToken: '',
			igUser: {
				id: '178414001',
				user_id: '178414001',
				username: 'batik.nusantara',
				account_type: 'BUSINESS'
			},
			igPermissions: ['instagram_business_basic']
		});

		await expect(
			completeSocialOAuthCallback(
				a.run,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: crypto.randomUUID() },
				{ state: igStart.state, code: 'code-ig-biz-1#_' },
				{ env: igEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'state_tidak_valid' });

		await expect(
			completeSocialOAuthCallback(
				b.run,
				{ workspaceId: b.workspaceId, userId: b.userId, sessionId: b.sessionId },
				{ state: igStart.state, code: 'code-ig-biz-1#_' },
				{ env: igEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'state_tidak_valid' });

		const igOk = await completeSocialOAuthCallback(
			a.run,
			{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
			{ state: igStart.state, code: 'code-ig-biz-1#_' },
			{ env: igEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
		);
		expect(igOk).toEqual({
			channelId: expect.any(String) as string,
			platform: 'instagram',
			status: 'aktif',
			redirectCode: 'tersambung'
		});

		const igReplayStart = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'instagram', redirectUri },
				{ env: igEnv, keyRing: ring }
			)
		);
		await expect(
			completeSocialOAuthCallback(
				a.run,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ state: igReplayStart.state, code: 'code-ig-biz-1' },
				{ env: igEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'kode_ganda' });

		const [igChannel] = await a.run((db) => listSocialChannels(db));
		expect(igChannel).toMatchObject({
			platform: 'instagram',
			status: 'aktif',
			handle: '@batik.nusantara',
			pageName: null,
			externalAccountId: '178414001',
			oauthScopes: 'instagram_business_basic',
			hasOAuthToken: true
		});
		expect(igChannel.tokenExpiresAt).not.toBeNull();
		const daysLeft = (igChannel.tokenExpiresAt!.getTime() - Date.now()) / (24 * 3600 * 1000);
		expect(daysLeft).toBeGreaterThan(55);
		expect(daysLeft).toBeLessThan(65);

		const storedSecret = await readSecretForWorker(
			database.worker,
			{ workspaceId: a.workspaceId, kind: medsosOAuthSecretKind(igOk.channelId) },
			ring
		);
		expect(JSON.parse(storedSecret!.plaintext)).toMatchObject({
			platform: 'instagram',
			accessToken: longSecret
		});
		const audits = await a.run((db) => db.select().from(auditEvents));
		const loadedUi = await koneksiLoad({
			locals: { session: { ...a, id: a.sessionId }, withWorkspace: a.run },
			url: new URL('http://localhost/koneksi')
		} as never);
		for (const blob of [JSON.stringify(audits), JSON.stringify(loadedUi)]) {
			expect(blob).not.toContain(shortSecret);
			expect(blob).not.toContain(longSecret);
			expect(blob).not.toContain('ig-secret-dummy');
		}

		const igCreatorLowerStart = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{
					platform: 'instagram',
					channelId: igOk.channelId,
					scopePreset: 'monitoring',
					redirectUri
				},
				{ env: igEnv, keyRing: ring }
			)
		);
		expect(new URL(igCreatorLowerStart.authorizationUrl).searchParams.get('scope')).toBe(
			'instagram_business_basic,instagram_business_manage_insights,instagram_business_manage_comments'
		);
		fakeOAuth.issueCode('code-ig-creator-lower', {
			platform: 'instagram',
			redirectUri,
			accessToken: 'ig-short-creator-1',
			longAccessToken: 'ig-long-creator-2',
			refreshToken: '',
			igUser: {
				id: '178414001',
				user_id: '178414001',
				username: 'batik.nusantara',
				account_type: 'media_creator'
			},
			igPermissions: [
				'instagram_business_basic',
				'instagram_business_manage_insights',
				'instagram_business_manage_comments'
			]
		});
		const igMonitoringOk = await completeSocialOAuthCallback(
			a.run,
			{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
			{ state: igCreatorLowerStart.state, code: 'code-ig-creator-lower' },
			{ env: igEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
		);
		expect(igMonitoringOk.status).toBe('aktif');

		const igFlatStart = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'instagram', channelId: igOk.channelId, redirectUri },
				{ env: igEnv, keyRing: ring }
			)
		);
		fakeOAuth.issueCode('code-ig-flat', {
			platform: 'instagram',
			redirectUri,
			accessToken: 'ig-short-flat-1',
			longAccessToken: 'ig-long-flat-2',
			refreshToken: '',
			igProfileShape: 'flat',
			igUser: {
				id: '178414001',
				user_id: '178414001',
				username: 'batik.nusantara',
				account_type: 'business'
			},
			igPermissions: [
				'instagram_business_basic',
				'instagram_business_manage_insights',
				'instagram_business_manage_comments'
			]
		});
		const igFlatOk = await completeSocialOAuthCallback(
			a.run,
			{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
			{ state: igFlatStart.state, code: 'code-ig-flat' },
			{ env: igEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
		);
		expect(igFlatOk.status).toBe('aktif');
		const [igMonChannel] = await a.run((db) => listSocialChannels(db));
		expect(
			channelMonitoringCapabilities({
				platform: 'instagram',
				status: igMonChannel.status,
				hasOAuthToken: igMonChannel.hasOAuthToken,
				oauthScopes: igMonChannel.oauthScopes
			}).weeklyInsights.available
		).toBe(true);

		const personalStart = await b.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: b.workspaceId, userId: b.userId, sessionId: b.sessionId },
				{ platform: 'instagram', redirectUri },
				{ env: igEnv, keyRing: ring }
			)
		);
		fakeOAuth.issueCode('code-ig-personal', {
			platform: 'instagram',
			redirectUri,
			accessToken: 'ig-short-personal',
			longAccessToken: 'ig-long-personal',
			refreshToken: '',
			igUser: {
				id: '178414999',
				user_id: '178414999',
				username: 'pribadi.user',
				account_type: 'PERSONAL'
			}
		});
		await expect(
			completeSocialOAuthCallback(
				b.run,
				{ workspaceId: b.workspaceId, userId: b.userId, sessionId: b.sessionId },
				{ state: personalStart.state, code: 'code-ig-personal' },
				{ env: igEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({
			code: 'akun_harus_profesional',
			message: 'Ubah akun menjadi Creator atau Business di pengaturan Instagram'
		});
		expect(await b.run((db) => listSocialChannels(db))).toEqual([]);

		const unknownStart = await b.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: b.workspaceId, userId: b.userId, sessionId: b.sessionId },
				{ platform: 'instagram', redirectUri },
				{ env: igEnv, keyRing: ring }
			)
		);
		fakeOAuth.issueCode('code-ig-unknown', {
			platform: 'instagram',
			redirectUri,
			accessToken: 'ig-short-unknown',
			longAccessToken: 'ig-long-unknown',
			refreshToken: '',
			igUser: {
				id: '178414998',
				user_id: '178414998',
				username: 'unknown.user'
			}
		});
		await expect(
			completeSocialOAuthCallback(
				b.run,
				{ workspaceId: b.workspaceId, userId: b.userId, sessionId: b.sessionId },
				{ state: unknownStart.state, code: 'code-ig-unknown' },
				{ env: igEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'akun_harus_profesional' });

		const loadedPersonalErr = await koneksiLoad({
			locals: { session: { ...b, id: b.sessionId }, withWorkspace: b.run },
			url: new URL('http://localhost/koneksi?oauth_error=akun_harus_profesional')
		} as never);
		expect(loadedPersonalErr).toMatchObject({
			oauthError: 'Ubah akun menjadi Creator atau Business di pengaturan Instagram'
		});

		const refreshed = await refreshInstagramLongLivedToken(
			getOAuthProviderConfig('instagram', igEnv)!,
			{ accessToken: 'ig-long-creator-2' },
			true
		);
		expect(refreshed.accessToken).toBe('ig-refreshed-secret-9000');

		await a.run((db) =>
			db
				.update(socialChannels)
				.set({ tokenExpiresAt: sql`now() - interval '1 hour'` })
				.where(eq(socialChannels.id, igOk.channelId))
		);
		await koneksiLoad({
			locals: { session: { ...a, id: a.sessionId }, withWorkspace: a.run },
			url: new URL('http://localhost/koneksi')
		} as never);
		const [expiredCh] = await a.run((db) => listSocialChannels(db));
		expect(expiredCh.status).toBe('perlu_sambung_ulang');
		expect(expiredCh.note).toContain('kedaluwarsa');
		expect(await a.run((db) => verifyAuditChain(db))).toMatchObject({ valid: true });

		for (const publicPath of ['/privacy', '/data-deletion']) {
			const res = await hooksHandle({
				event: {
					request: new Request(`https://app.nacel.test${publicPath}`, { method: 'GET' }),
					url: new URL(`https://app.nacel.test${publicPath}`),
					cookies: {
						get: () => undefined,
						set: () => {},
						delete: () => {},
						serialize: () => ''
					},
					locals: {}
				} as never,
				resolve: () => Promise.resolve(new Response('ok', { status: 200 }))
			});
			expect(res.status).toBe(200);
		}

		for (const [machinePath, method] of [
			['/api/medsos/publish-scheduled', 'POST'],
			['/api/medsos/check-channels', 'POST'],
			['/api/medsos/pull-insights', 'POST'],
			['/api/medsos/media/token', 'GET']
		]) {
			const event = (headers: Record<string, string>) =>
				({
					request: new Request(`https://app.nacel.test${machinePath}`, { method, headers }),
					url: new URL(`https://app.nacel.test${machinePath}`),
					cookies: { get: () => undefined, set: () => {}, delete: () => {}, serialize: () => '' },
					locals: {}
				}) as never;
			const resolve = () => Promise.resolve(new Response('ok', { status: 200 }));
			const res = await hooksHandle({ event: event({}), resolve });
			expect(res.status).toBe(200);
			await expect(
				hooksHandle({ event: event({ origin: 'https://evil.test' }), resolve })
			).rejects.toMatchObject({ status: 403 });
		}
	});

	it('menjalankan OAuth Threads dengan env terpisah, memvalidasi state/tenant/kode ditolak tanpa bocor rahasia, menyegarkan token, dan mendeteksi kedaluwarsa', async () => {
		const a = await setupTenant('oauth-th-a');
		const b = await setupTenant('oauth-th-b');
		const fakeOAuth = await startFakeOAuthServer();
		const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
		const redirectUri = 'https://app.nacel.test/medsos/oauth/callback';

		expect(
			getOAuthProviderConfig('threads', {
				META_CLIENT_ID: 'meta-id',
				META_CLIENT_SECRET: 'meta-secret',
				INSTAGRAM_CLIENT_ID: 'ig-id',
				INSTAGRAM_CLIENT_SECRET: 'ig-secret',
				TIKTOK_CLIENT_ID: 'tt-id',
				TIKTOK_CLIENT_SECRET: 'tt-secret'
			})
		).toBeNull();

		const threadsDefault = getOAuthProviderConfig('threads', {
			THREADS_CLIENT_ID: 'th-prod-id',
			THREADS_CLIENT_SECRET: 'th-prod-secret'
		});
		expect(threadsDefault).toMatchObject({
			authUrl: 'https://threads.com/oauth/authorize',
			tokenUrl: 'https://graph.threads.com/oauth/access_token',
			longLivedTokenUrl: 'https://graph.threads.com/access_token',
			refreshTokenUrl: 'https://graph.threads.com/refresh_access_token',
			profileUrl: 'https://graph.threads.com/v1.0/me?fields=id,username,name',
			scopes: ['threads_basic'],
			monitoringScopes: ['threads_basic', 'threads_manage_insights'],
			usePkce: false
		});

		const statusOnlyThreads = listOAuthProviderStatuses({
			THREADS_CLIENT_ID: 'th-prod-id',
			THREADS_CLIENT_SECRET: 'th-prod-secret'
		});
		expect(statusOnlyThreads.find((s) => s.platform === 'threads')?.configured).toBe(true);
		expect(statusOnlyThreads.find((s) => s.platform === 'instagram')?.configured).toBe(false);
		expect(statusOnlyThreads.find((s) => s.platform === 'facebook')?.configured).toBe(false);

		const threadsEnv = {
			THREADS_CLIENT_ID: 'threads-id-dummy',
			THREADS_CLIENT_SECRET: 'threads-secret-dummy',
			THREADS_OAUTH_BASE_URL: fakeOAuth.baseUrl
		};

		const started = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'threads', redirectUri },
				{ env: threadsEnv, keyRing: ring }
			)
		);
		const authUrl = new URL(started.authorizationUrl);
		expect(authUrl.pathname).toBe('/oauth/authorize');
		expect(authUrl.searchParams.get('client_id')).toBe('threads-id-dummy');
		expect(authUrl.searchParams.get('scope')).toBe('threads_basic');
		expect(authUrl.searchParams.get('code_challenge')).toBeNull();

		const monitoringStarted = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'threads', scopePreset: 'monitoring', redirectUri },
				{ env: threadsEnv, keyRing: ring }
			)
		);
		const monitoringAuthUrl = new URL(monitoringStarted.authorizationUrl);
		expect(monitoringAuthUrl.searchParams.get('scope')).toBe(
			'threads_basic,threads_manage_insights'
		);
		const capsWithInsightsOnly = channelMonitoringCapabilities({
			platform: 'threads',
			status: 'aktif',
			hasOAuthToken: true,
			oauthScopes: 'threads_basic,threads_manage_insights'
		});
		expect(capsWithInsightsOnly.weeklyInsights.available).toBe(true);
		expect(capsWithInsightsOnly.comments.available).toBe(false);
		expect(capsWithInsightsOnly.mentions.available).toBe(false);

		const shortSecret = 'threads-short-secret-111';
		const longSecret = 'threads-long-secret-222';
		fakeOAuth.issueCode('code-threads-1', {
			platform: 'threads',
			redirectUri,
			accessToken: shortSecret,
			longAccessToken: longSecret,
			refreshToken: '',
			threadsUser: {
				id: '24681357',
				username: 'kopi.nusantara',
				name: 'Kopi Nusantara Threads'
			}
		});

		await expect(
			completeSocialOAuthCallback(
				a.run,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ state: 'state-palsu', code: 'code-threads-1#_' },
				{ env: threadsEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'state_tidak_valid' });

		await expect(
			completeSocialOAuthCallback(
				b.run,
				{ workspaceId: b.workspaceId, userId: b.userId, sessionId: b.sessionId },
				{ state: started.state, code: 'code-threads-1#_' },
				{ env: threadsEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'state_tidak_valid' });
		expect(await b.run((db) => listSocialChannels(db))).toEqual([]);

		const completed = await completeSocialOAuthCallback(
			a.run,
			{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
			{ state: started.state, code: 'code-threads-1#_' },
			{ env: threadsEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
		);
		expect(completed).toEqual({
			channelId: expect.any(String) as string,
			platform: 'threads',
			status: 'aktif',
			redirectCode: 'tersambung'
		});

		const replayStart = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'threads', redirectUri },
				{ env: threadsEnv, keyRing: ring }
			)
		);
		await expect(
			completeSocialOAuthCallback(
				a.run,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ state: replayStart.state, code: 'code-threads-1' },
				{ env: threadsEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
			)
		).rejects.toMatchObject({ code: 'kode_ganda' });

		const badCodeStart = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'threads', redirectUri },
				{ env: threadsEnv, keyRing: ring }
			)
		);
		fakeOAuth.issueCode('code-threads-bad', {
			platform: 'threads',
			redirectUri,
			accessToken: 'never-issued',
			refreshToken: '',
			rejectExchange: true
		});
		let rejectErrMsg = '';
		try {
			await completeSocialOAuthCallback(
				a.run,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ state: badCodeStart.state, code: 'code-threads-bad' },
				{ env: threadsEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
			);
		} catch (err) {
			rejectErrMsg = (err as Error).message;
		}
		expect(rejectErrMsg).toContain('menolak');
		expect(rejectErrMsg).not.toContain('threads-secret-dummy');
		expect(rejectErrMsg).not.toContain(shortSecret);
		expect(rejectErrMsg).not.toContain(longSecret);

		const [channel] = await a.run((db) => listSocialChannels(db));
		expect(channel).toMatchObject({
			id: completed.channelId,
			platform: 'threads',
			displayName: 'Kopi Nusantara Threads',
			handle: '@kopi.nusantara',
			pageName: null,
			status: 'aktif',
			externalAccountId: '24681357',
			oauthScopes: 'threads_basic',
			hasOAuthToken: true
		});
		expect(channel.tokenExpiresAt).not.toBeNull();

		const storedThreadsSecret = await readSecretForWorker(
			database.worker,
			{ workspaceId: a.workspaceId, kind: medsosOAuthSecretKind(completed.channelId) },
			ring
		);
		expect(JSON.parse(storedThreadsSecret!.plaintext)).toMatchObject({
			platform: 'threads',
			accessToken: longSecret
		});

		const refreshed = await refreshThreadsLongLivedToken(
			getOAuthProviderConfig('threads', threadsEnv)!,
			{ accessToken: longSecret },
			true
		);
		expect(refreshed.accessToken).toBe('threads-refreshed-secret-9001');

		const reconnectStart = await a.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
				{ platform: 'threads', channelId: completed.channelId, redirectUri },
				{ env: threadsEnv, keyRing: ring }
			)
		);
		fakeOAuth.issueCode('code-threads-reconnect', {
			platform: 'threads',
			redirectUri,
			accessToken: 'threads-short-reconnect',
			longAccessToken: 'threads-long-reconnect',
			refreshToken: '',
			threadsUser: {
				id: '24681357',
				username: 'kopi.nusantara',
				name: 'Kopi Nusantara Threads'
			}
		});
		await completeSocialOAuthCallback(
			a.run,
			{ workspaceId: a.workspaceId, userId: a.userId, sessionId: a.sessionId },
			{ state: reconnectStart.state, code: 'code-threads-reconnect' },
			{ env: threadsEnv, keyRing: ring, allowInsecureLocalhostForTest: true }
		);
		expect(await a.run((db) => listSocialChannels(db))).toHaveLength(1);

		await a.run((db) =>
			db
				.update(socialChannels)
				.set({ tokenExpiresAt: sql`now() - interval '1 hour'` })
				.where(eq(socialChannels.id, completed.channelId))
		);
		await koneksiLoad({
			locals: { session: { ...a, id: a.sessionId }, withWorkspace: a.run },
			url: new URL('http://localhost/koneksi')
		} as never);
		const [expiredChannel] = await a.run((db) => listSocialChannels(db));
		expect(expiredChannel.status).toBe('perlu_sambung_ulang');
		expect(expiredChannel.note).toContain('kedaluwarsa');
		expect(await a.run((db) => verifyAuditChain(db))).toMatchObject({ valid: true });
	});
});
