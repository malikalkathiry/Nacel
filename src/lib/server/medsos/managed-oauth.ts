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

export class ManagedConnectionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ManagedConnectionError';
	}
}

const COMPOSIO_BASE = 'https://backend.composio.dev/api/v3';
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
	return nested;
}

async function findActiveComposioAccountId(
	apiKey: string,
	workspaceId: string,
	authConfigId: string
): Promise<string> {
	const listUrl = new URL(`${COMPOSIO_BASE}/connected_accounts`);
	listUrl.searchParams.set('user_ids', workspaceId);
	listUrl.searchParams.set('auth_config_ids', authConfigId);
	const { data } = await fetchJson(listUrl.toString(), {
		method: 'GET',
		headers: { 'x-api-key': apiKey }
	});
	const items = Array.isArray(data.items) ? (data.items as Array<Record<string, unknown>>) : [];
	const active = items.find((item) => item.status === 'ACTIVE');
	return typeof active?.id === 'string' ? active.id : '';
}

async function resolveZernioProfileId(apiKey: string): Promise<string> {
	const { status, data } = await fetchJson(`${ZERNIO_BASE}/profiles`, {
		method: 'GET',
		headers: { Authorization: `Bearer ${apiKey}` }
	});
	const profiles = Array.isArray(data.profiles)
		? (data.profiles as Array<Record<string, unknown>>)
		: [];
	const def = profiles.find((p) => p.isDefault === true) ?? profiles[0];
	const id = typeof def?._id === 'string' ? def._id : typeof def?.id === 'string' ? def.id : null;
	if (status < 200 || status >= 300 || !id) {
		throw new Error('Gagal membaca profil Zernio.');
	}
	return id;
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
	const profileId = await resolveZernioProfileId(zernioKey);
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
		via?: string | null;
		code?: string | null;
		connectedAccountId?: string | null;
		accountId?: string | null;
	}
): Promise<ManagedOAuthExchanged> {
	if (
		input.via === 'composio' ||
		(!input.via && getManagedBackendForPlatform(platform, env) === 'composio')
	) {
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
		const fields = await verifyComposioAccount(apiKey, accountId, input.workspaceId, accountLabel);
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
	if (!zernioKey) {
		throw new Error('ZERNIO_API_KEY belum diisi.');
	}
	const profileId = await resolveZernioProfileId(zernioKey);
	let zernioAccountId = input.accountId?.trim() || '';
	let handle = `@${platform}_tersambung`;
	let displayName = `${platform === 'threads' ? 'Threads' : 'TikTok'} (Zernio)`;

	if (input.code?.trim()) {
		const { data } = await fetchJson(`${ZERNIO_BASE}/connect/${platform}/callback`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${zernioKey}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({ code: input.code.trim(), profileId })
		});
		const acc = (data.account as Record<string, unknown> | undefined) ?? data;
		if (typeof acc?._id === 'string') zernioAccountId = acc._id;
		if (typeof acc?.id === 'string' && !zernioAccountId) zernioAccountId = acc.id;
		if (typeof acc?.username === 'string' && acc.username.trim()) {
			const clean = acc.username.trim().replace(/^@+/, '');
			handle = `@${clean}`;
			displayName = clean;
		}
	}

	if (!zernioAccountId) {
		const { data } = await fetchJson(
			`${ZERNIO_BASE}/accounts?profileId=${encodeURIComponent(profileId)}`,
			{ method: 'GET', headers: { Authorization: `Bearer ${zernioKey}` } }
		);
		const accounts = Array.isArray(data.accounts)
			? (data.accounts as Array<Record<string, unknown>>)
			: [];
		const matched = accounts.find((a) => a.platform === platform);
		if (typeof matched?._id === 'string') zernioAccountId = matched._id;
		if (typeof matched?.username === 'string' && matched.username.trim()) {
			const clean = matched.username.trim().replace(/^@+/, '');
			handle = `@${clean}`;
			displayName = clean;
		}
	}

	if (!zernioAccountId) {
		throw new ManagedConnectionError(
			`Akun ${platform === 'threads' ? 'Threads' : 'TikTok'} belum tersambung di Zernio.`
		);
	}

	return {
		displayName,
		handle,
		externalAccountId: zernioAccountId,
		availablePages: [],
		oauthScopes: 'zernio_managed',
		tokenExpiresAt: null,
		tokenPayloadJson: JSON.stringify({
			provider: 'zernio',
			profileId,
			accountId: zernioAccountId
		})
	};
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
	const fields = await verifyComposioAccount(apiKey, accountId, input.workspaceId, label);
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

export async function executeComposioTool(
	apiKey: string,
	input: {
		slug: string;
		userId: string;
		connectedAccountId?: string;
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
				arguments: input.arguments
			})
		}
	);
	const successful = status >= 200 && status < 300 && data.successful !== false;
	const error =
		typeof data.error === 'string'
			? data.error
			: typeof data.message === 'string'
				? data.message
				: undefined;
	return { ok: successful, status, data, error };
}
