import { createHash, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIPv4, isIPv6 } from 'node:net';
import { and, eq, gt, isNotNull, isNull, or, sql } from 'drizzle-orm';
import {
	medsosOAuthSecretKind,
	requiresPageSelection,
	socialOAuthPlatforms,
	socialPlatformLabels,
	socialPlatforms,
	type SocialOAuthPage,
	type SocialOAuthPlatform,
	type SocialPlatform
} from '../../medsos/posts.js';
import type { Database } from '../db/context.js';
import { socialChannels, socialOauthStates } from '../db/schema.js';
import { submitProposal } from '../gateway/service.js';
import { decryptSecret, encryptSecret, type SecretsKeyRing } from '../vault/crypto.js';
import { putSecret } from '../vault/index.js';

const oauthStateTtlMs = 10 * 60 * 1000;
const oauthHttpTimeoutMs = 15_000;
const maxOAuthResponseBytes = 262_144;

export type OAuthEnv = {
	META_CLIENT_ID?: string;
	META_CLIENT_SECRET?: string;
	META_OAUTH_BASE_URL?: string;
	TIKTOK_CLIENT_ID?: string;
	TIKTOK_CLIENT_SECRET?: string;
	TIKTOK_OAUTH_BASE_URL?: string;
};

export type OAuthProviderConfig = {
	platform: SocialOAuthPlatform;
	label: string;
	clientId: string;
	clientSecret: string;
	authUrl: string;
	tokenUrl: string;
	profileUrl: string;
	scopes: string[];
	clientParamName: 'client_id' | 'client_key';
};

export type OAuthProviderStatus = {
	platform: SocialPlatform;
	label: string;
	oauthSupported: boolean;
	configured: boolean;
	sandbox: boolean;
};

export type OAuthExecutionOptions = {
	env?: OAuthEnv;
	providerOverrides?: Partial<Record<SocialOAuthPlatform, OAuthProviderConfig>>;
	allowInsecureLocalhostForTest?: boolean;
	keyRing: SecretsKeyRing;
};

export type ConsumedOAuthState = {
	id: string;
	platform: SocialOAuthPlatform;
	channelId: string | null;
	codeVerifier: string;
	redirectUri: string;
};

export class OAuthFlowError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.name = 'OAuthFlowError';
		this.code = code;
	}
}

export function isInternalAddress(address: string): boolean {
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

function unbracketHost(hostname: string): string {
	return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

export async function resolvePublicOAuthEndpoint(
	rawUrl: string,
	allowInsecureLocalhostForTest = false
): Promise<{ url: URL; pinnedIp: string; family: 4 | 6 }> {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new OAuthFlowError('gagal_tukar_token', 'URL penyedia OAuth tidak valid.');
	}
	if (parsed.username || parsed.password) {
		throw new OAuthFlowError('gagal_tukar_token', 'URL penyedia OAuth tidak diizinkan.');
	}
	if (!allowInsecureLocalhostForTest && parsed.protocol !== 'https:') {
		throw new OAuthFlowError('gagal_tukar_token', 'Endpoint OAuth wajib memakai HTTPS.');
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
		throw new OAuthFlowError('gagal_tukar_token', 'Protokol endpoint OAuth tidak didukung.');
	}

	const host = unbracketHost(parsed.hostname);
	if (isIPv4(host) || isIPv6(host)) {
		if (!allowInsecureLocalhostForTest && isInternalAddress(host)) {
			throw new OAuthFlowError('gagal_tukar_token', 'Host OAuth internal tidak diizinkan.');
		}
		return { url: parsed, pinnedIp: host, family: isIPv6(host) ? 6 : 4 };
	}

	const addresses = await lookup(host, { all: true }).catch(() => []);
	if (addresses.length === 0) {
		throw new OAuthFlowError('gagal_tukar_token', 'Host penyedia OAuth tidak dapat ditemukan.');
	}
	if (
		!allowInsecureLocalhostForTest &&
		addresses.some((entry) => isInternalAddress(entry.address))
	) {
		throw new OAuthFlowError('gagal_tukar_token', 'Host OAuth internal tidak diizinkan.');
	}
	const chosen = addresses[0];
	return { url: parsed, pinnedIp: chosen.address, family: isIPv6(chosen.address) ? 6 : 4 };
}

async function oauthHttpJson(
	rawUrl: string,
	init: {
		method: 'GET' | 'POST';
		headers?: Record<string, string>;
		body?: string;
	},
	allowInsecureLocalhostForTest = false
): Promise<{ status: number; data: Record<string, unknown> }> {
	const resolved = await resolvePublicOAuthEndpoint(rawUrl, allowInsecureLocalhostForTest);
	const { url, pinnedIp, family } = resolved;
	const transport = url.protocol === 'https:' ? https : http;
	const customLookup = (
		_hostname: string,
		options: { all?: boolean },
		callback: (
			err: NodeJS.ErrnoException | null,
			address: string | Array<{ address: string; family: number }>,
			family?: number
		) => void
	) => {
		if (options?.all) {
			callback(null, [{ address: pinnedIp, family }]);
			return;
		}
		callback(null, pinnedIp, family);
	};

	const headers: Record<string, string> = {
		Accept: 'application/json',
		...(init.headers ?? {})
	};
	if (init.body !== undefined) {
		headers['Content-Length'] = String(Buffer.byteLength(init.body, 'utf8'));
	}

	const rawText = await new Promise<{ status: number; body: string }>((resolve, reject) => {
		const req = transport.request(
			{
				protocol: url.protocol,
				hostname: url.hostname,
				port: url.port ? Number(url.port) : undefined,
				path: `${url.pathname}${url.search}`,
				method: init.method,
				headers,
				timeout: oauthHttpTimeoutMs,
				lookup: customLookup,
				...(url.protocol === 'https:' ? { rejectUnauthorized: true, servername: url.hostname } : {})
			},
			(res) => {
				const status = res.statusCode ?? 0;
				if (status >= 300 && status < 400) {
					res.resume();
					reject(
						new OAuthFlowError('gagal_tukar_token', 'Pengalihan endpoint OAuth tidak diizinkan.')
					);
					return;
				}
				const chunks: Buffer[] = [];
				let total = 0;
				res.on('data', (chunk: Buffer) => {
					total += chunk.length;
					if (total > maxOAuthResponseBytes) {
						req.destroy(
							new OAuthFlowError('gagal_tukar_token', 'Respons penyedia OAuth terlalu besar.')
						);
						return;
					}
					chunks.push(chunk);
				});
				res.on('end', () => {
					resolve({ status, body: Buffer.concat(chunks).toString('utf8') });
				});
			}
		);
		req.on('timeout', () => {
			req.destroy(new OAuthFlowError('gagal_tukar_token', 'Waktu tunggu OAuth habis.'));
		});
		req.on('error', (error) => {
			if (error instanceof OAuthFlowError) {
				reject(error);
				return;
			}
			reject(new OAuthFlowError('gagal_tukar_token', 'Gagal menghubungi penyedia OAuth.'));
		});
		if (init.body !== undefined) {
			req.write(init.body);
		}
		req.end();
	});

	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText.body);
	} catch {
		throw new OAuthFlowError('gagal_tukar_token', 'Respons penyedia OAuth tidak valid.');
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new OAuthFlowError('gagal_tukar_token', 'Format respons OAuth tidak dikenali.');
	}
	return { status: rawText.status, data: parsed as Record<string, unknown> };
}

function cleanBaseUrl(raw: string | undefined): string | null {
	const trimmed = raw?.trim();
	if (!trimmed) return null;
	return trimmed.replace(/\/+$/, '');
}

export function getOAuthProviderConfig(
	platform: SocialOAuthPlatform,
	env: OAuthEnv = {},
	overrides?: Partial<Record<SocialOAuthPlatform, OAuthProviderConfig>>
): OAuthProviderConfig | null {
	const custom = overrides?.[platform];
	if (custom) return custom;

	if (platform === 'facebook' || platform === 'instagram') {
		const clientId = env.META_CLIENT_ID?.trim();
		const clientSecret = env.META_CLIENT_SECRET?.trim();
		if (!clientId || !clientSecret) return null;
		const base = cleanBaseUrl(env.META_OAUTH_BASE_URL);
		const isInstagram = platform === 'instagram';
		return {
			platform,
			label: socialPlatformLabels[platform],
			clientId,
			clientSecret,
			authUrl: base ? `${base}/dialog/oauth` : 'https://www.facebook.com/v21.0/dialog/oauth',
			tokenUrl: base
				? `${base}/oauth/access_token`
				: 'https://graph.facebook.com/v21.0/oauth/access_token',
			profileUrl: base
				? `${base}/me/accounts`
				: isInstagram
					? 'https://graph.facebook.com/v21.0/me/accounts?fields=id,name,instagram_business_account{id,username,name}'
					: 'https://graph.facebook.com/v21.0/me/accounts?fields=id,name',
			scopes: isInstagram
				? ['instagram_basic', 'pages_show_list']
				: ['pages_show_list', 'pages_read_engagement'],
			clientParamName: 'client_id'
		};
	}

	const clientId = env.TIKTOK_CLIENT_ID?.trim();
	const clientSecret = env.TIKTOK_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) return null;
	const base = cleanBaseUrl(env.TIKTOK_OAUTH_BASE_URL);
	return {
		platform: 'tiktok',
		label: socialPlatformLabels.tiktok,
		clientId,
		clientSecret,
		authUrl: base ? `${base}/v2/auth/authorize/` : 'https://www.tiktok.com/v2/auth/authorize/',
		tokenUrl: base ? `${base}/v2/oauth/token/` : 'https://open.tiktokapis.com/v2/oauth/token/',
		profileUrl: base
			? `${base}/v2/user/info/?fields=open_id,display_name,username`
			: 'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username',
		scopes: ['user.info.basic'],
		clientParamName: 'client_key'
	};
}

export function listOAuthProviderStatuses(
	env: OAuthEnv = {},
	overrides?: Partial<Record<SocialOAuthPlatform, OAuthProviderConfig>>
): OAuthProviderStatus[] {
	return socialPlatforms.map((platform) => {
		const oauthSupported = (socialOAuthPlatforms as readonly string[]).includes(platform);
		const resolved = oauthSupported
			? getOAuthProviderConfig(platform as SocialOAuthPlatform, env, overrides)
			: null;
		const configured = Boolean(resolved);
		const isCustomBase =
			Boolean(resolved?.authUrl.includes('127.0.0.1')) ||
			Boolean(resolved?.authUrl.includes('localhost')) ||
			Boolean(
				platform === 'tiktok' ? env.TIKTOK_OAUTH_BASE_URL?.trim() : env.META_OAUTH_BASE_URL?.trim()
			);
		return {
			platform,
			label: socialPlatformLabels[platform],
			oauthSupported,
			configured,
			sandbox: !configured || isCustomBase
		};
	});
}

export function generatePkceVerifier(): string {
	return randomBytes(32).toString('base64url');
}

export function pkceChallengeS256(verifier: string): string {
	return createHash('sha256').update(verifier, 'utf8').digest('base64url');
}

export function sha256Hex(value: string): string {
	return createHash('sha256').update(value, 'utf8').digest('hex');
}

function pkceAadKind(stateHash: string): string {
	return `medsos_oauth_pkce:${stateHash.slice(0, 48)}`;
}

export async function startSocialOAuth(
	db: Database,
	context: { workspaceId: string; userId: string; sessionId: string },
	input: {
		platform: SocialOAuthPlatform;
		channelId?: string | null;
		redirectUri: string;
	},
	options: {
		env?: OAuthEnv;
		providerOverrides?: Partial<Record<SocialOAuthPlatform, OAuthProviderConfig>>;
		keyRing: SecretsKeyRing;
	}
): Promise<{ authorizationUrl: string; state: string }> {
	await purgeExpiredOAuthStates(db, context.workspaceId);

	const provider = getOAuthProviderConfig(input.platform, options.env, options.providerOverrides);
	if (!provider) {
		throw new OAuthFlowError(
			'belum_dikonfigurasi',
			`Penyedia OAuth ${socialPlatformLabels[input.platform]} belum dikonfigurasi.`
		);
	}

	let verifiedChannelId: string | null = null;
	if (input.channelId) {
		const [existing] = await db
			.select({ id: socialChannels.id, platform: socialChannels.platform })
			.from(socialChannels)
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					eq(socialChannels.id, input.channelId)
				)
			);
		if (!existing || existing.platform !== input.platform) {
			throw new OAuthFlowError(
				'state_tidak_valid',
				'Kanal target tidak sesuai untuk disambung ulang.'
			);
		}
		verifiedChannelId = existing.id;
	}

	const state = randomBytes(32).toString('base64url');
	const stateHash = sha256Hex(state);
	const codeVerifier = generatePkceVerifier();
	const codeChallenge = pkceChallengeS256(codeVerifier);
	const encryptedVerifier = encryptSecret(
		{
			workspaceId: context.workspaceId,
			kind: pkceAadKind(stateHash),
			plaintext: codeVerifier
		},
		options.keyRing
	);
	const expiresAt = new Date(Date.now() + oauthStateTtlMs);

	await db.insert(socialOauthStates).values({
		workspaceId: context.workspaceId,
		userId: context.userId,
		sessionId: context.sessionId,
		platform: input.platform,
		channelId: verifiedChannelId,
		stateHash,
		verifierCiphertext: encryptedVerifier.ciphertext,
		verifierNonce: encryptedVerifier.nonce,
		verifierKeyVersion: encryptedVerifier.keyVersion,
		redirectUri: input.redirectUri,
		expiresAt
	});

	const authUrl = new URL(provider.authUrl);
	authUrl.searchParams.set(provider.clientParamName, provider.clientId);
	authUrl.searchParams.set('redirect_uri', input.redirectUri);
	authUrl.searchParams.set('response_type', 'code');
	authUrl.searchParams.set('scope', provider.scopes.join(','));
	authUrl.searchParams.set('state', state);
	authUrl.searchParams.set('code_challenge', codeChallenge);
	authUrl.searchParams.set('code_challenge_method', 'S256');

	return { authorizationUrl: authUrl.toString(), state };
}

export async function consumeOAuthState(
	db: Database,
	input: {
		workspaceId: string;
		userId: string;
		sessionId: string;
		state: string;
		code: string;
		keyRing: SecretsKeyRing;
	}
): Promise<ConsumedOAuthState> {
	await purgeExpiredOAuthStates(db, input.workspaceId);

	const stateHash = sha256Hex(input.state);
	const now = new Date();
	const claimed = await db
		.update(socialOauthStates)
		.set({ consumedAt: now })
		.where(
			and(
				eq(socialOauthStates.workspaceId, input.workspaceId),
				eq(socialOauthStates.stateHash, stateHash),
				eq(socialOauthStates.userId, input.userId),
				eq(socialOauthStates.sessionId, input.sessionId),
				isNull(socialOauthStates.consumedAt),
				gt(socialOauthStates.expiresAt, now)
			)
		)
		.returning({
			id: socialOauthStates.id,
			platform: socialOauthStates.platform,
			channelId: socialOauthStates.channelId,
			verifierCiphertext: socialOauthStates.verifierCiphertext,
			verifierNonce: socialOauthStates.verifierNonce,
			verifierKeyVersion: socialOauthStates.verifierKeyVersion,
			redirectUri: socialOauthStates.redirectUri
		});

	const row = claimed[0];
	if (!row || !row.verifierCiphertext || !row.verifierNonce || row.verifierKeyVersion === null) {
		throw new OAuthFlowError(
			'state_tidak_valid',
			'Sesi otorisasi OAuth tidak valid, kedaluwarsa, atau sudah dipakai.'
		);
	}

	const codeVerifier = decryptSecret(
		{
			workspaceId: input.workspaceId,
			kind: pkceAadKind(stateHash),
			ciphertext: row.verifierCiphertext,
			nonce: row.verifierNonce,
			keyVersion: row.verifierKeyVersion
		},
		input.keyRing
	);

	const codeHash = sha256Hex(`${row.platform}:${input.code}`);
	try {
		await db
			.update(socialOauthStates)
			.set({
				codeHash,
				verifierCiphertext: null,
				verifierNonce: null,
				verifierKeyVersion: null
			})
			.where(
				and(eq(socialOauthStates.workspaceId, input.workspaceId), eq(socialOauthStates.id, row.id))
			);
	} catch (error) {
		const pgCode =
			(error as { code?: string; cause?: { code?: string } })?.code ??
			(error as { cause?: { code?: string } })?.cause?.code;
		if (pgCode === '23505') {
			throw new OAuthFlowError('kode_ganda', 'Kode otorisasi OAuth sudah pernah digunakan.');
		}
		throw error;
	}

	return {
		id: row.id,
		platform: row.platform as SocialOAuthPlatform,
		channelId: row.channelId,
		codeVerifier,
		redirectUri: row.redirectUri
	};
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function cleanString(value: unknown, maxLen: number): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed ? trimmed.slice(0, maxLen) : null;
}

function normalizeHandle(raw: string, fallback: string): string {
	const cleaned = raw.trim().replace(/\s+/g, '');
	if (!cleaned) return fallback;
	return cleaned.startsWith('@') ? cleaned.slice(0, 120) : `@${cleaned}`.slice(0, 120);
}

type ProviderExchangeResult = {
	displayName: string;
	handle: string;
	externalAccountId: string;
	availablePages: SocialOAuthPage[];
	oauthScopes: string | null;
	tokenExpiresAt: string | null;
	tokenPayloadJson: string;
};

export async function exchangeCodeWithProvider(
	provider: OAuthProviderConfig,
	input: { code: string; codeVerifier: string; redirectUri: string },
	allowInsecureLocalhostForTest = false
): Promise<ProviderExchangeResult> {
	const form = new URLSearchParams();
	form.set(provider.clientParamName, provider.clientId);
	form.set('client_secret', provider.clientSecret);
	form.set('code', input.code);
	form.set('grant_type', 'authorization_code');
	form.set('redirect_uri', input.redirectUri);
	form.set('code_verifier', input.codeVerifier);

	const tokenRes = await oauthHttpJson(
		provider.tokenUrl,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: form.toString()
		},
		allowInsecureLocalhostForTest
	);
	if (tokenRes.status < 200 || tokenRes.status >= 300) {
		throw new OAuthFlowError('gagal_tukar_token', 'Penyedia OAuth menolak penukaran kode.');
	}

	const nested = asRecord(tokenRes.data.data);
	const payload = nested && typeof nested.access_token === 'string' ? nested : tokenRes.data;
	const accessToken = cleanString(payload.access_token, 8000);
	if (!accessToken) {
		throw new OAuthFlowError(
			'gagal_tukar_token',
			'Token akses tidak ditemukan dari penyedia OAuth.'
		);
	}
	const refreshToken = cleanString(payload.refresh_token, 8000);
	const tokenType = cleanString(payload.token_type, 60) ?? 'Bearer';
	const scope = cleanString(payload.scope, 500);
	const expiresIn =
		typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in)
			? payload.expires_in
			: null;
	const tokenExpiresAt =
		expiresIn && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : null;

	const tokenPayloadJson = JSON.stringify({
		platform: provider.platform,
		accessToken,
		refreshToken,
		tokenType,
		expiresAt: tokenExpiresAt,
		scope
	});

	const profileRes = await oauthHttpJson(
		provider.profileUrl,
		{
			method: 'GET',
			headers: { Authorization: `Bearer ${accessToken}` }
		},
		allowInsecureLocalhostForTest
	);
	if (profileRes.status < 200 || profileRes.status >= 300) {
		throw new OAuthFlowError(
			'gagal_tukar_token',
			'Gagal mengambil profil akun dari penyedia OAuth.'
		);
	}

	if (provider.platform === 'facebook' || provider.platform === 'instagram') {
		const rawList = Array.isArray(profileRes.data.data) ? profileRes.data.data : [];
		const pages: SocialOAuthPage[] = [];
		for (const item of rawList) {
			const rec = asRecord(item);
			if (!rec) continue;
			if (provider.platform === 'instagram') {
				const ig = asRecord(rec.instagram_business_account);
				if (ig) {
					const igId = cleanString(ig.id, 128);
					const igName = cleanString(ig.name, 120) ?? cleanString(rec.name, 120);
					const igUser = cleanString(ig.username, 120);
					if (igId && (igName || igUser)) {
						pages.push({
							id: igId,
							name: igName ?? igUser!,
							username: igUser
						});
					}
					continue;
				}
			}
			const id = cleanString(rec.id, 128);
			const name = cleanString(rec.name, 120);
			const username = cleanString(rec.username, 120);
			if (id && name) {
				pages.push({ id, name, username });
			}
		}

		if (pages.length === 0) {
			throw new OAuthFlowError(
				'tidak_ada_halaman',
				'Akun yang disambungkan tidak memiliki Page atau akun bisnis aktif.'
			);
		}
		const primary = pages[0];
		const displayName = primary.name.slice(0, 80);
		const handle = normalizeHandle(
			primary.username ?? primary.id,
			`@${provider.platform}_${primary.id.slice(0, 12)}`
		);
		return {
			displayName,
			handle,
			externalAccountId: primary.id,
			availablePages: pages.slice(0, 25),
			oauthScopes: scope,
			tokenExpiresAt,
			tokenPayloadJson
		};
	}

	const userObj =
		asRecord(asRecord(profileRes.data.data)?.user) ??
		asRecord(profileRes.data.data) ??
		profileRes.data;
	const openId =
		cleanString(userObj.open_id, 128) ??
		cleanString(payload.open_id, 128) ??
		cleanString(userObj.id, 128);
	const rawName = cleanString(userObj.display_name, 80) ?? cleanString(userObj.username, 80);
	const rawUser = cleanString(userObj.username, 120);
	if (!openId || !rawName) {
		throw new OAuthFlowError('gagal_tukar_token', 'Profil akun TikTok tidak lengkap.');
	}
	return {
		displayName: rawName,
		handle: normalizeHandle(rawUser ?? openId, `@tiktok_${openId.slice(0, 12)}`),
		externalAccountId: openId,
		availablePages: [],
		oauthScopes: scope,
		tokenExpiresAt,
		tokenPayloadJson
	};
}

export async function completeSocialOAuthCallback(
	runWorkspace: <T>(work: (db: Database) => Promise<T>) => Promise<T>,
	context: { workspaceId: string; userId: string; sessionId: string },
	input: {
		state?: string | null;
		code?: string | null;
		error?: string | null;
	},
	options: OAuthExecutionOptions
): Promise<{
	channelId: string;
	platform: SocialOAuthPlatform;
	status: 'aktif' | 'pilih_halaman';
	redirectCode: 'tersambung' | 'pilih_halaman';
}> {
	if (input.error) {
		const code = input.error === 'access_denied' ? 'dibatalkan' : 'gagal_tukar_token';
		throw new OAuthFlowError(code, 'Otorisasi OAuth dibatalkan atau ditolak penyedia.');
	}
	const rawState = input.state?.trim() ?? '';
	const rawCode = input.code?.trim() ?? '';
	if (!rawState || rawState.length > 256 || !rawCode || rawCode.length > 2048) {
		throw new OAuthFlowError('state_tidak_valid', 'Parameter callback OAuth tidak lengkap.');
	}

	const consumed = await runWorkspace((db) =>
		consumeOAuthState(db, {
			workspaceId: context.workspaceId,
			userId: context.userId,
			sessionId: context.sessionId,
			state: rawState,
			code: rawCode,
			keyRing: options.keyRing
		})
	);

	const provider = getOAuthProviderConfig(
		consumed.platform,
		options.env,
		options.providerOverrides
	);
	if (!provider) {
		throw new OAuthFlowError(
			'belum_dikonfigurasi',
			`Penyedia OAuth ${socialPlatformLabels[consumed.platform]} belum dikonfigurasi.`
		);
	}

	const exchanged = await exchangeCodeWithProvider(
		provider,
		{
			code: rawCode,
			codeVerifier: consumed.codeVerifier,
			redirectUri: consumed.redirectUri
		},
		options.allowInsecureLocalhostForTest ?? false
	);

	const saved = await runWorkspace(async (db) => {
		const outcome = await submitProposal(
			db,
			{ workspaceId: context.workspaceId, actor: { type: 'user', id: context.userId } },
			{
				actionType: 'social_channel.connect_oauth',
				params: {
					platform: consumed.platform,
					...(consumed.channelId ? { channelId: consumed.channelId } : {}),
					displayName: exchanged.displayName,
					handle: exchanged.handle,
					externalAccountId: exchanged.externalAccountId,
					availablePages: exchanged.availablePages,
					...(exchanged.oauthScopes ? { oauthScopes: exchanged.oauthScopes } : {}),
					...(exchanged.tokenExpiresAt ? { tokenExpiresAt: exchanged.tokenExpiresAt } : {})
				},
				idempotencyKey: consumed.id,
				mode: 'direct'
			}
		);

		if (outcome.kind !== 'executed') {
			const msg =
				outcome.kind === 'failed'
					? (outcome.proposal.error ?? 'Gagal menyambungkan kanal.')
					: 'Gagal menyambungkan kanal.';
			throw new OAuthFlowError('gagal_simpan', msg);
		}

		const result = outcome.proposal.result as {
			entityId: string;
			after: { status: 'aktif' | 'pilih_halaman' };
		};

		await putSecret(
			db,
			{
				workspaceId: context.workspaceId,
				kind: medsosOAuthSecretKind(result.entityId),
				label: `OAuth ${socialPlatformLabels[consumed.platform]} ${exchanged.handle}`,
				plaintext: exchanged.tokenPayloadJson
			},
			options.keyRing
		);

		return {
			channelId: result.entityId,
			platform: consumed.platform,
			status: result.after.status
		};
	});

	return {
		...saved,
		redirectCode:
			saved.status === 'pilih_halaman' && requiresPageSelection(saved.platform)
				? 'pilih_halaman'
				: 'tersambung'
	};
}

export async function purgeExpiredOAuthStates(db: Database, workspaceId: string) {
	await db
		.delete(socialOauthStates)
		.where(
			and(
				eq(socialOauthStates.workspaceId, workspaceId),
				or(
					and(isNull(socialOauthStates.consumedAt), sql`${socialOauthStates.expiresAt} <= now()`),
					and(
						isNotNull(socialOauthStates.consumedAt),
						sql`${socialOauthStates.expiresAt} <= now() - interval '24 hours'`
					)
				)
			)
		);
}
