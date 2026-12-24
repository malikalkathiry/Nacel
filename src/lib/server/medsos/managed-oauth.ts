import { createHash } from 'node:crypto';
import type { SocialOAuthPage, SocialOAuthPlatform } from '../../medsos/posts.js';

export type ManagedOAuthEnv = {
	COMPOSIO_API_KEY?: string;
	COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID?: string;
	COMPOSIO_FACEBOOK_AUTH_CONFIG_ID?: string;
	COMPOSIO_GMAIL_AUTH_CONFIG_ID?: string;
	COMPOSIO_CANVA_AUTH_CONFIG_ID?: string;
	COMPOSIO_FIGMA_AUTH_CONFIG_ID?: string;
	COMPOSIO_WHATSAPP_AUTH_CONFIG_ID?: string;
	ZERNIO_API_KEY?: string;
};

export type ManagedOAuthExchanged = {
	displayName: string;
	handle: string;
	externalAccountId: string;
	availablePages: SocialOAuthPage[];
	oauthScopes?: string;
	tokenExpiresAt?: string | null;
	tokenPayloadJson: string;
};

export type ManagedBackend = 'composio' | 'zernio';

export { managedOAuthScopes } from '../../medsos/posts.js';

export class ManagedConnectionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ManagedConnectionError';
	}
}

const COMPOSIO_BASE = 'https://backend.composio.dev/api/v3';
const COMPOSIO_FILES_UPLOAD_URL = 'https://backend.composio.dev/api/v3.1/files/upload/request';
const ZERNIO_BASE = 'https://zernio.com/api/v1';

function composioAuthConfigFor(platform: SocialOAuthPlatform, env: ManagedOAuthEnv): string | null {
	if (!env.COMPOSIO_API_KEY?.trim()) return null;
	if (platform === 'instagram') return env.COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID?.trim() || null;
	if (platform === 'facebook') return env.COMPOSIO_FACEBOOK_AUTH_CONFIG_ID?.trim() || null;
	return null;
}

export function getManagedBackendForPlatform(
	platform: SocialOAuthPlatform,
	env: ManagedOAuthEnv = {}
): ManagedBackend | null {
	if (composioAuthConfigFor(platform, env)) return 'composio';
	if ((platform === 'threads' || platform === 'tiktok') && env.ZERNIO_API_KEY?.trim()) {
		return 'zernio';
	}
	return null;
}

async function fetchJson(
	url: string,
	init: RequestInit
): Promise<{ status: number; data: Record<string, unknown> }> {
	const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
	const text = await res.text();
	let data: Record<string, unknown>;
	try {
		data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
	} catch {
		data = {};
	}
	return { status: res.status, data };
}

function buildCallbackWithParams(baseRedirectUri: string, params: Record<string, string>): string {
	const url = new URL(baseRedirectUri);
	for (const [k, v] of Object.entries(params)) {
		url.searchParams.set(k, v);
	}
	return url.toString();
}

async function verifyComposioAccount(
	apiKey: string,
	accountId: string,
	workspaceId: string,
	authConfigId: string,
	label: string
): Promise<Record<string, unknown>> {
	const { status, data } = await fetchJson(
		`${COMPOSIO_BASE}/connected_accounts/${encodeURIComponent(accountId)}`,
		{ method: 'GET', headers: { 'x-api-key': apiKey } }
	);
	if (status < 200 || status >= 300) {
		throw new ManagedConnectionError(`${label} belum bisa diverifikasi di Composio.`);
	}
	const nested =
		(data.data as Record<string, unknown> | undefined) ??
		(data.params as Record<string, unknown> | undefined) ??
		{};
	const accountStatus = data.status ?? nested.status;
	if (typeof accountStatus !== 'string' || accountStatus.toUpperCase() !== 'ACTIVE') {
		throw new ManagedConnectionError(`${label} belum aktif di Composio.`);
	}
	const owner = data.user_id ?? nested.user_id;
	if (typeof owner === 'string' && owner !== workspaceId) {
		throw new ManagedConnectionError(`${label} bukan milik workspace ini.`);
	}
	if (typeof owner !== 'string') {
		const owned = await listComposioAccounts(apiKey, workspaceId, authConfigId);
		if (!owned.ok) {
			throw new ManagedConnectionError(`${label} belum bisa diverifikasi di Composio.`);
		}
		if (!owned.items.some((item) => item.id === accountId)) {
			throw new ManagedConnectionError(`${label} bukan milik workspace ini.`);
		}
	}
	const configId = idOf(data.auth_config ?? nested.auth_config);
	if (configId && configId !== authConfigId) {
		throw new ManagedConnectionError(`${label} tidak berasal dari sambungan yang benar.`);
	}
	return nested;
}

async function listComposioAccounts(
	apiKey: string,
	workspaceId: string,
	authConfigId: string
): Promise<{ ok: boolean; items: Array<Record<string, unknown>> }> {
	const listUrl = new URL(`${COMPOSIO_BASE}/connected_accounts`);
	listUrl.searchParams.set('user_ids', workspaceId);
	listUrl.searchParams.set('auth_config_ids', authConfigId);
	listUrl.searchParams.set('statuses', 'ACTIVE');
	const { status, data } = await fetchJson(listUrl.toString(), {
		method: 'GET',
		headers: { 'x-api-key': apiKey }
	});
	return {
		ok: status >= 200 && status < 300 && Array.isArray(data.items),
		items: recordsOf(data.items).filter((item) => item.status === 'ACTIVE')
	};
}

async function findActiveComposioAccountId(
	apiKey: string,
	workspaceId: string,
	authConfigId: string
): Promise<string> {
	const { items } = await listComposioAccounts(apiKey, workspaceId, authConfigId);
	const active = items.find((item) => item.status === 'ACTIVE');
	return typeof active?.id === 'string' ? active.id : '';
}

export function recordsOf(value: unknown): Array<Record<string, unknown>> {
	return Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];
}

export function idOf(value: unknown): string | null {
	if (typeof value === 'string') return value || null;
	if (value && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		const nested = record._id ?? record.id;
		return typeof nested === 'string' && nested ? nested : null;
	}
	return null;
}

const zernioHeaders = (apiKey: string) => ({ Authorization: `Bearer ${apiKey}` });

export async function findZernioProfileId(
	apiKey: string,
	workspaceId: string
): Promise<string | null> {
	const { status, data } = await fetchJson(
		`${ZERNIO_BASE}/profiles?externalId=${encodeURIComponent(workspaceId)}`,
		{ method: 'GET', headers: zernioHeaders(apiKey) }
	);
	if (status < 200 || status >= 300) {
		throw new Error('Gagal membaca profil Zernio.');
	}
	const own = recordsOf(data.profiles).find((profile) => profile.externalId === workspaceId);
	return own ? idOf(own) : null;
}

async function ensureZernioProfileId(apiKey: string, workspaceId: string): Promise<string> {
	const existing = await findZernioProfileId(apiKey, workspaceId);
	if (existing) return existing;
	const { status, data } = await fetchJson(`${ZERNIO_BASE}/profiles`, {
		method: 'POST',
		headers: { ...zernioHeaders(apiKey), 'Content-Type': 'application/json' },
		body: JSON.stringify({ name: `Nacel ${workspaceId}`, externalId: workspaceId })
	});
	const created = idOf(data.profile);
	if (status >= 200 && status < 300 && created) return created;
	if (status === 409 && data.code === 'profile_external_id_conflict') {
		const raced = idOf((data.details as Record<string, unknown> | undefined)?.existingProfileId);
		if (raced) return raced;
	}
	if (status === 402) {
		throw new Error(
			'Paket Zernio belum mengizinkan profil baru; periksa tagihan atau batas profil.'
		);
	}
	throw new Error(`Gagal membuat profil Zernio untuk workspace ini (kode ${status}).`);
}

async function verifyZernioAccount(
	apiKey: string,
	workspaceId: string,
	platform: 'threads' | 'tiktok',
	accountId: string | null
): Promise<{ profileId: string; accountId: string; username: string | null }> {
	const label = platform === 'threads' ? 'Threads' : 'TikTok';
	const profileId = await findZernioProfileId(apiKey, workspaceId);
	if (!profileId) {
		throw new ManagedConnectionError(`Akun ${label} belum tersambung di Zernio.`);
	}
	const { status, data } = await fetchJson(
		`${ZERNIO_BASE}/accounts?profileId=${encodeURIComponent(profileId)}`,
		{ method: 'GET', headers: zernioHeaders(apiKey) }
	);
	if (status < 200 || status >= 300) {
		throw new Error('Gagal membaca akun Zernio.');
	}
	const owned = recordsOf(data.accounts).filter(
		(account) =>
			account.platform === platform &&
			idOf(account.profileId) === profileId &&
			account.isActive !== false
	);
	if (accountId) {
		const match = owned.find((account) => idOf(account) === accountId);
		if (!match) {
			throw new ManagedConnectionError(
				`Akun ${label} bukan milik workspace ini atau belum aktif di Zernio.`
			);
		}
		return { profileId, accountId, username: stringOrNull(match.username) };
	}
	if (owned.length !== 1) {
		throw new ManagedConnectionError(
			owned.length === 0
				? `Akun ${label} belum tersambung di Zernio.`
				: `Ada lebih dari satu akun ${label} di Zernio; ulangi sambungan dari Koneksi.`
		);
	}
	return { profileId, accountId: idOf(owned[0])!, username: stringOrNull(owned[0].username) };
}

function stringOrNull(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export async function startManagedSocialOAuth(
	platform: SocialOAuthPlatform,
	env: ManagedOAuthEnv,
	input: { workspaceId: string; redirectUri: string; state: string }
): Promise<string | null> {
	const backend = getManagedBackendForPlatform(platform, env);
	if (!backend) return null;

	if (backend === 'composio') {
		const apiKey = env.COMPOSIO_API_KEY!.trim();
		const authConfigId = composioAuthConfigFor(platform, env)!;
		const callbackUrl = buildCallbackWithParams(input.redirectUri, {
			state: input.state,
			via: 'composio'
		});
		const { status, data } = await fetchJson(`${COMPOSIO_BASE}/connected_accounts/link`, {
			method: 'POST',
			headers: {
				'x-api-key': apiKey,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				auth_config_id: authConfigId,
				user_id: input.workspaceId,
				callback_url: callbackUrl
			})
		});
		const redirectUrl = typeof data.redirect_url === 'string' ? data.redirect_url : null;
		if (status < 200 || status >= 300 || !redirectUrl) {
			throw new Error(`Gagal memulai otorisasi Composio untuk ${platform}.`);
		}
		return redirectUrl;
	}

	const zernioKey = env.ZERNIO_API_KEY!.trim();
	const profileId = await ensureZernioProfileId(zernioKey, input.workspaceId);
	const callbackUrl = buildCallbackWithParams(input.redirectUri, {
		state: input.state,
		via: 'zernio'
	});
	const connectUrl = new URL(`${ZERNIO_BASE}/connect/${platform}`);
	connectUrl.searchParams.set('profileId', profileId);
	connectUrl.searchParams.set('redirect_url', callbackUrl);
	const { status, data } = await fetchJson(connectUrl.toString(), {
		method: 'GET',
		headers: { Authorization: `Bearer ${zernioKey}` }
	});
	const authUrl = typeof data.authUrl === 'string' ? data.authUrl : null;
	if (status < 200 || status >= 300 || !authUrl) {
		throw new Error(`Gagal memulai otorisasi Zernio untuk ${platform}.`);
	}
	return authUrl;
}

export async function completeManagedSocialOAuth(
	platform: SocialOAuthPlatform,
	env: ManagedOAuthEnv,
	input: {
		workspaceId: string;
		connectedAccountId?: string | null;
		accountId?: string | null;
	}
): Promise<ManagedOAuthExchanged> {
	const backend = getManagedBackendForPlatform(platform, env);
	if (backend === 'composio') {
		const apiKey = env.COMPOSIO_API_KEY?.trim();
		const authConfigId = composioAuthConfigFor(platform, env);
		if (!apiKey || !authConfigId) {
			throw new Error('Konfigurasi Composio belum lengkap.');
		}
		const accountLabel = platform === 'instagram' ? 'Instagram' : 'Facebook';
		const accountId =
			input.connectedAccountId?.trim() ||
			(await findActiveComposioAccountId(apiKey, input.workspaceId, authConfigId));
		if (!accountId) {
			throw new ManagedConnectionError(`${accountLabel} belum tersambung di Composio.`);
		}
		const fields = await verifyComposioAccount(
			apiKey,
			accountId,
			input.workspaceId,
			authConfigId,
			accountLabel
		);
		let handle = `@${platform}_tersambung`;
		let displayName = `${accountLabel} (Composio)`;
		const rawUser = fields.username;
		if (typeof rawUser === 'string' && rawUser.trim()) {
			const clean = rawUser.trim().replace(/^@+/, '');
			handle = `@${clean}`;
			displayName = clean;
		}

		return {
			displayName,
			handle,
			externalAccountId: accountId,
			availablePages: [],
			oauthScopes: 'composio_managed',
			tokenExpiresAt: null,
			tokenPayloadJson: JSON.stringify({
				provider: 'composio',
				authConfigId,
				connectedAccountId: accountId,
				userId: input.workspaceId
			})
		};
	}

	const zernioKey = env.ZERNIO_API_KEY?.trim();
	if (backend !== 'zernio' || !zernioKey || (platform !== 'threads' && platform !== 'tiktok')) {
		throw new Error('Konfigurasi penyedia sambungan belum lengkap.');
	}
	const verified = await verifyZernioAccount(
		zernioKey,
		input.workspaceId,
		platform,
		input.accountId?.trim() || null
	);
	const clean = verified.username?.replace(/^@+/, '');

	return {
		displayName: clean ?? `${platform === 'threads' ? 'Threads' : 'TikTok'} (Zernio)`,
		handle: clean ? `@${clean}` : `@${platform}_tersambung`,
		externalAccountId: verified.accountId,
		availablePages: [],
		oauthScopes: 'zernio_managed',
		tokenExpiresAt: null,
		tokenPayloadJson: JSON.stringify({
			provider: 'zernio',
			profileId: verified.profileId,
			accountId: verified.accountId
		})
	};
}

export type ChannelHealth = { verdict: 'ok' | 'reconnect' | 'unknown'; reason: string | null };

const unknownHealth: ChannelHealth = { verdict: 'unknown', reason: null };

async function composioPlatformHealth(
	platform: SocialOAuthPlatform,
	env: ManagedOAuthEnv,
	workspaceId: string
): Promise<ChannelHealth> {
	const apiKey = env.COMPOSIO_API_KEY?.trim();
	const authConfigId = composioAuthConfigFor(platform, env);
	if (!apiKey || !authConfigId) return unknownHealth;
	const { ok, items } = await listComposioAccounts(apiKey, workspaceId, authConfigId);
	if (!ok) return unknownHealth;
	return items.some((item) => item.status === 'ACTIVE')
		? { verdict: 'ok', reason: null }
		: { verdict: 'reconnect', reason: 'Akun di Composio sudah tidak aktif.' };
}

async function zernioChannelsHealth(
	env: ManagedOAuthEnv,
	workspaceId: string,
	channels: Array<{ id: string; externalAccountId: string | null }>
): Promise<Map<string, ChannelHealth>> {
	const result = new Map<string, ChannelHealth>();
	const apiKey = env.ZERNIO_API_KEY?.trim();
	if (!apiKey) return result;
	const profileId = await findZernioProfileId(apiKey, workspaceId);
	const gone: ChannelHealth = {
		verdict: 'reconnect',
		reason: 'Akun tidak ditemukan di profil Zernio workspace ini.'
	};
	if (!profileId) {
		for (const channel of channels) result.set(channel.id, gone);
		return result;
	}
	const { status, data } = await fetchJson(
		`${ZERNIO_BASE}/accounts/health?profileId=${encodeURIComponent(profileId)}`,
		{ method: 'GET', headers: zernioHeaders(apiKey) }
	);
	if (status < 200 || status >= 300 || !Array.isArray(data.accounts)) return result;
	const accounts = recordsOf(data.accounts);
	for (const channel of channels) {
		const entry = accounts.find((account) => idOf(account.accountId) === channel.externalAccountId);
		const broken = entry && (entry.needsReconnect === true || entry.tokenValid === false);
		result.set(
			channel.id,
			!entry
				? gone
				: broken
					? { verdict: 'reconnect', reason: 'Zernio melaporkan akun perlu disambung ulang.' }
					: { verdict: 'ok', reason: null }
		);
	}
	return result;
}

export async function checkManagedChannelHealth(
	env: ManagedOAuthEnv,
	workspaceId: string,
	channels: Array<{
		id: string;
		platform: SocialOAuthPlatform;
		externalAccountId: string | null;
	}>
): Promise<Map<string, ChannelHealth>> {
	const result = new Map<string, ChannelHealth>();
	const composioPlatforms = [
		...new Set(
			channels
				.filter((channel) => getManagedBackendForPlatform(channel.platform, env) === 'composio')
				.map((channel) => channel.platform)
		)
	];
	for (const platform of composioPlatforms) {
		const health = await composioPlatformHealth(platform, env, workspaceId).catch(
			() => unknownHealth
		);
		for (const channel of channels) {
			if (channel.platform === platform) result.set(channel.id, health);
		}
	}
	const zernioChannels = channels.filter(
		(channel) => getManagedBackendForPlatform(channel.platform, env) === 'zernio'
	);
	if (zernioChannels.length > 0) {
		const zernio = await zernioChannelsHealth(env, workspaceId, zernioChannels).catch(
			() => new Map<string, ChannelHealth>()
		);
		for (const [id, health] of zernio) result.set(id, health);
	}
	return result;
}

type WorkspaceIntegrationKind = 'gmail' | 'canva' | 'figma' | 'whatsapp';

function workspaceAuthConfigFor(
	kind: WorkspaceIntegrationKind,
	env: ManagedOAuthEnv
): string | null {
	if (kind === 'canva') return env.COMPOSIO_CANVA_AUTH_CONFIG_ID?.trim() || null;
	if (kind === 'figma') return env.COMPOSIO_FIGMA_AUTH_CONFIG_ID?.trim() || null;
	if (kind === 'whatsapp') return env.COMPOSIO_WHATSAPP_AUTH_CONFIG_ID?.trim() || null;
	return env.COMPOSIO_GMAIL_AUTH_CONFIG_ID?.trim() || null;
}

function workspaceIntegrationLabel(kind: WorkspaceIntegrationKind): string {
	if (kind === 'canva') return 'Canva';
	if (kind === 'figma') return 'Figma';
	if (kind === 'whatsapp') return 'WhatsApp';
	return 'Gmail';
}

async function startComposioWorkspaceOAuth(
	env: ManagedOAuthEnv,
	kind: WorkspaceIntegrationKind,
	input: { workspaceId: string; redirectUri: string; state: string }
): Promise<string> {
	const apiKey = env.COMPOSIO_API_KEY?.trim();
	const authConfigId = workspaceAuthConfigFor(kind, env);
	const label = workspaceIntegrationLabel(kind);
	if (!apiKey || !authConfigId) {
		throw new Error(`Konfigurasi ${label} Composio belum diatur di server.`);
	}
	const callbackUrl = buildCallbackWithParams(input.redirectUri, {
		state: input.state
	});
	const { status, data } = await fetchJson(`${COMPOSIO_BASE}/connected_accounts/link`, {
		method: 'POST',
		headers: {
			'x-api-key': apiKey,
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({
			auth_config_id: authConfigId,
			user_id: input.workspaceId,
			callback_url: callbackUrl
		})
	});
	const redirectUrl = typeof data.redirect_url === 'string' ? data.redirect_url : null;
	if (status < 200 || status >= 300 || !redirectUrl) {
		throw new Error(`Gagal memulai otorisasi ${label} via Composio.`);
	}
	return redirectUrl;
}

async function completeComposioWorkspaceOAuth(
	env: ManagedOAuthEnv,
	kind: WorkspaceIntegrationKind,
	input: { workspaceId: string; connectedAccountId?: string | null }
): Promise<{
	connectedAccountId: string;
	email: string | null;
	displayName: string | null;
	authConfigId: string;
}> {
	const apiKey = env.COMPOSIO_API_KEY?.trim();
	const authConfigId = workspaceAuthConfigFor(kind, env);
	const label = workspaceIntegrationLabel(kind);
	if (!apiKey || !authConfigId) {
		throw new Error(`Konfigurasi ${label} Composio belum diatur di server.`);
	}
	const accountId =
		input.connectedAccountId?.trim() ||
		(await findActiveComposioAccountId(apiKey, input.workspaceId, authConfigId));
	if (!accountId) {
		throw new ManagedConnectionError(`${label} belum tersambung di Composio.`);
	}
	const fields = await verifyComposioAccount(
		apiKey,
		accountId,
		input.workspaceId,
		authConfigId,
		label
	);
	const rawEmail = fields.email;
	const email = typeof rawEmail === 'string' && rawEmail.includes('@') ? rawEmail.trim() : null;
	const rawName = fields.display_name ?? fields.name ?? fields.username;
	const displayName = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : null;
	return { connectedAccountId: accountId, email, displayName, authConfigId };
}

export function startComposioGmailOAuth(
	env: ManagedOAuthEnv,
	input: { workspaceId: string; redirectUri: string; state: string }
): Promise<string> {
	return startComposioWorkspaceOAuth(env, 'gmail', input);
}

export async function completeComposioGmailOAuth(
	env: ManagedOAuthEnv,
	input: { workspaceId: string; connectedAccountId?: string | null }
): Promise<{ connectedAccountId: string; email: string | null; authConfigId: string }> {
	const result = await completeComposioWorkspaceOAuth(env, 'gmail', input);
	return {
		connectedAccountId: result.connectedAccountId,
		email: result.email,
		authConfigId: result.authConfigId
	};
}

export function startComposioCanvaOAuth(
	env: ManagedOAuthEnv,
	input: { workspaceId: string; redirectUri: string; state: string }
): Promise<string> {
	return startComposioWorkspaceOAuth(env, 'canva', input);
}

export function completeComposioCanvaOAuth(
	env: ManagedOAuthEnv,
	input: { workspaceId: string; connectedAccountId?: string | null }
) {
	return completeComposioWorkspaceOAuth(env, 'canva', input);
}

export function startComposioFigmaOAuth(
	env: ManagedOAuthEnv,
	input: { workspaceId: string; redirectUri: string; state: string }
): Promise<string> {
	return startComposioWorkspaceOAuth(env, 'figma', input);
}

export function completeComposioFigmaOAuth(
	env: ManagedOAuthEnv,
	input: { workspaceId: string; connectedAccountId?: string | null }
) {
	return completeComposioWorkspaceOAuth(env, 'figma', input);
}

export function startComposioWhatsAppOAuth(
	env: ManagedOAuthEnv,
	input: { workspaceId: string; redirectUri: string; state: string }
): Promise<string> {
	return startComposioWorkspaceOAuth(env, 'whatsapp', input);
}

export function completeComposioWhatsAppOAuth(
	env: ManagedOAuthEnv,
	input: { workspaceId: string; connectedAccountId?: string | null }
) {
	return completeComposioWorkspaceOAuth(env, 'whatsapp', input);
}

export async function uploadComposioFile(
	apiKey: string,
	input: {
		toolkitSlug: string;
		toolSlug: string;
		filename: string;
		mimetype: string;
		bytes: Buffer;
	}
): Promise<{ name: string; mimetype: string; s3key: string }> {
	const { status, data } = await fetchJson(COMPOSIO_FILES_UPLOAD_URL, {
		method: 'POST',
		headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			toolkit_slug: input.toolkitSlug,
			tool_slug: input.toolSlug,
			filename: input.filename,
			mimetype: input.mimetype,
			md5: createHash('md5').update(input.bytes).digest('hex')
		})
	});
	const key = data.key;
	const uploadUrl = data.new_presigned_url;
	if (status < 200 || status >= 300 || typeof key !== 'string' || typeof uploadUrl !== 'string') {
		throw new Error(`Composio menolak permintaan unggah berkas (${status})`);
	}
	const azure =
		(data.metadata as { storage_backend?: unknown } | undefined)?.storage_backend ===
		'azure_blob_storage';
	const put = await fetch(uploadUrl, {
		method: 'PUT',
		headers: {
			'Content-Type': input.mimetype,
			...(azure ? { 'x-ms-blob-type': 'BlockBlob' } : {})
		},
		body: new Uint8Array(input.bytes),
		signal: AbortSignal.timeout(30_000)
	});
	if (!put.ok) throw new Error(`Unggah berkas ke Composio gagal (${put.status})`);
	return { name: input.filename, mimetype: input.mimetype, s3key: key };
}

export async function executeComposioTool(
	apiKey: string,
	input: {
		slug: string;
		userId: string;
		connectedAccountId?: string;
		version?: string;
		arguments: Record<string, unknown>;
	}
): Promise<{ ok: boolean; status: number; data: Record<string, unknown>; error?: string }> {
	const { status, data } = await fetchJson(
		`${COMPOSIO_BASE}/tools/execute/${encodeURIComponent(input.slug)}`,
		{
			method: 'POST',
			headers: {
				'x-api-key': apiKey,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				user_id: input.userId,
				...(input.connectedAccountId ? { connected_account_id: input.connectedAccountId } : {}),
				...(input.version ? { version: input.version } : {}),
				arguments: input.arguments
			})
		}
	);
	const successful = status >= 200 && status < 300 && data.successful !== false;
	const nested = (data.error as { message?: unknown } | null | undefined)?.message;
	const error =
		typeof data.error === 'string'
			? data.error
			: typeof nested === 'string'
				? nested
				: typeof data.message === 'string'
					? data.message
					: undefined;
	return { ok: successful, status, data, error };
}
