import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type pg from 'pg';
import {
	browserConnectCodePattern,
	MEDSOS_BROWSER_LIMITS,
	medsosBrowserSecretKind,
	validateBrowserSessionPayload
} from '../../medsos/browser.js';
import type { SocialOAuthPlatform } from '../../medsos/posts.js';
import { isJsonRequest } from '../auth/request.js';
import { checkRateLimit } from '../auth/service.js';
import { hashToken, hashWithPepper } from '../auth/tokens.js';
import { getPool } from '../db/index.js';
import { withWorkspace, type Database } from '../db/context.js';
import { socialBrowserConnectCodes, socialChannels } from '../db/schema.js';
import { submitProposal } from '../gateway/service.js';
import type { SecretsKeyRing } from '../vault/crypto.js';
import { putSecret } from '../vault/index.js';

const maxUploadEnvelopeBytes = 32_768;

export class BrowserConnectError extends Error {
	readonly code: string;
	readonly status: number;

	constructor(code: string, message: string, status = 400) {
		super(message);
		this.name = 'BrowserConnectError';
		this.code = code;
		this.status = status;
	}
}

export function newBrowserConnectCode(): string {
	return `nmbc_${randomBytes(24).toString('base64url')}`;
}

export function hashBrowserConnectCode(code: string): string {
	return createHash('sha256').update(code, 'utf8').digest('hex');
}

export async function issueBrowserConnectCode(
	db: Database,
	input: {
		workspaceId: string;
		userId: string;
		channelId: string;
		ttlMinutes?: number;
		purpose?: 'upload' | 'companion';
	}
): Promise<{ code: string; expiresAt: Date }> {
	const [channel] = await db
		.select({
			id: socialChannels.id,
			connectionMode: socialChannels.connectionMode
		})
		.from(socialChannels)
		.where(
			and(eq(socialChannels.workspaceId, input.workspaceId), eq(socialChannels.id, input.channelId))
		)
		.for('update');

	if (!channel || channel.connectionMode !== 'browser_eksperimen') {
		throw new BrowserConnectError(
			'kanal_tidak_ditemukan',
			'Kanal eksperimen tidak ditemukan.',
			404
		);
	}

	await db
		.update(socialBrowserConnectCodes)
		.set({ consumedAt: sql`now()` })
		.where(
			and(
				eq(socialBrowserConnectCodes.workspaceId, input.workspaceId),
				eq(socialBrowserConnectCodes.channelId, input.channelId),
				isNull(socialBrowserConnectCodes.consumedAt)
			)
		);

	const code = newBrowserConnectCode();
	const ttlMinutes = input.ttlMinutes ?? MEDSOS_BROWSER_LIMITS.codeTtlMinutes;
	const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);

	await db.insert(socialBrowserConnectCodes).values({
		workspaceId: input.workspaceId,
		channelId: input.channelId,
		createdBy: input.userId,
		purpose: input.purpose ?? 'upload',
		codeHash: hashBrowserConnectCode(code),
		expiresAt
	});

	return { code, expiresAt };
}

export async function completeBrowserSessionUpload(
	pool: pg.Pool,
	input: {
		code: string;
		rawState: unknown;
		keyRing: SecretsKeyRing;
		allowLocalhostForTest?: boolean;
	}
): Promise<{
	channelId: string;
	platform: SocialOAuthPlatform;
	handle: string;
	cookieCount: number;
}> {
	if (!browserConnectCodePattern.test(input.code)) {
		throw new BrowserConnectError(
			'kode_tidak_valid',
			'Kode sambung sekali pakai tidak valid atau kedaluwarsa.',
			401
		);
	}
	if (
		typeof input.rawState !== 'object' ||
		input.rawState === null ||
		Array.isArray(input.rawState)
	) {
		throw new BrowserConnectError(
			'payload_tidak_valid',
			'Payload sesi browser harus berupa JSON.',
			400
		);
	}
	const roughBytes = Buffer.byteLength(JSON.stringify(input.rawState), 'utf8');
	if (roughBytes > MEDSOS_BROWSER_LIMITS.maxSessionPlaintextBytes) {
		throw new BrowserConnectError(
			'payload_terlalu_besar',
			`Ukuran sesi melebihi batas ${MEDSOS_BROWSER_LIMITS.maxSessionPlaintextBytes} byte.`,
			413
		);
	}

	const { rows } = await pool.query<{
		code_id: string;
		workspace_id: string;
		channel_id: string;
		platform: string;
		handle: string;
		created_by: string;
	}>('SELECT * FROM consume_social_browser_connect_code($1)', [hashBrowserConnectCode(input.code)]);

	const consumed = rows[0];
	if (!consumed) {
		throw new BrowserConnectError(
			'kode_tidak_valid',
			'Kode sambung sekali pakai tidak ditemukan, kedaluwarsa, atau sudah digunakan.',
			401
		);
	}

	const platform = consumed.platform as SocialOAuthPlatform;
	const checked = validateBrowserSessionPayload(
		input.rawState,
		platform,
		Boolean(input.allowLocalhostForTest)
	);
	if (!checked.ok) {
		throw new BrowserConnectError('payload_tidak_valid', checked.message, 400);
	}

	await withWorkspace(
		pool,
		{ userId: consumed.created_by, workspaceId: consumed.workspace_id },
		async (db) => {
			await putSecret(
				db,
				{
					workspaceId: consumed.workspace_id,
					kind: medsosBrowserSecretKind(consumed.channel_id),
					label: `Browser ${platform} ${consumed.handle}`.slice(0, 160),
					plaintext: checked.serialized
				},
				input.keyRing
			);

			const outcome = await submitProposal(
				db,
				{
					workspaceId: consumed.workspace_id,
					actor: { type: 'user', id: consumed.created_by }
				},
				{
					actionType: 'social_channel.complete_browser_connect',
					params: {
						channelId: consumed.channel_id,
						cookieCount: checked.state.cookies.length
					},
					idempotencyKey: randomUUID(),
					mode: 'direct'
				}
			);
			if (outcome.kind !== 'executed') {
				throw new BrowserConnectError('gagal_simpan', 'Gagal mengaktifkan sesi browser.', 409);
			}
		}
	);

	return {
		channelId: consumed.channel_id,
		platform,
		handle: consumed.handle,
		cookieCount: checked.state.cookies.length
	};
}

export async function completeBrowserSessionUploadFromServer(input: {
	code: string;
	rawState: unknown;
	keyRing: SecretsKeyRing;
	allowLocalhostForTest?: boolean;
}) {
	return completeBrowserSessionUpload(getPool(), input);
}

export async function readBoundedText(
	request: Request,
	maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false }> {
	if (!request.body) return { ok: true, text: '' };
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			if (!value) continue;
			totalBytes += value.byteLength;
			if (totalBytes > maxBytes) {
				await reader.cancel().catch(() => undefined);
				return { ok: false };
			}
			chunks.push(value);
		}
		return { ok: true, text: Buffer.concat(chunks, totalBytes).toString('utf8') };
	} finally {
		reader.releaseLock();
	}
}

export async function handleBrowserSessionUploadRequest(input: {
	pool?: pg.Pool;
	request: Request;
	clientIp: string;
	enabled: boolean;
	rateLimitPepper: string;
	keyRing: SecretsKeyRing;
	allowLocalhostForTest?: boolean;
}): Promise<{ status: number; body: Record<string, unknown>; headers?: Record<string, string> }> {
	if (!input.enabled) {
		return {
			status: 503,
			body: { ok: false, error: 'Eksperimen browser medsos sedang dinonaktifkan oleh server.' }
		};
	}

	const pool = input.pool ?? getPool();
	const bearer = input.request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? null;
	const ipLimit = await checkRateLimit(pool, {
		scope: 'medsos-browser-upload-ip',
		keyHash: hashWithPepper(input.clientIp, input.rateLimitPepper),
		limit: MEDSOS_BROWSER_LIMITS.uploadRateLimitPerIpPerMinute,
		windowSeconds: 60
	});
	if (!ipLimit.allowed) {
		return {
			status: 429,
			body: { ok: false, error: 'Terlalu banyak percobaan unggah sesi.' },
			headers: { 'Retry-After': String(ipLimit.retryAfter) }
		};
	}

	if (!bearer || !browserConnectCodePattern.test(bearer)) {
		return { status: 401, body: { ok: false, error: 'Kode sambung sekali pakai tidak valid.' } };
	}

	const codeLimit = await checkRateLimit(pool, {
		scope: 'medsos-browser-upload-code',
		keyHash: hashToken(bearer),
		limit: MEDSOS_BROWSER_LIMITS.uploadRateLimitPerCodePerMinute,
		windowSeconds: 60
	});
	if (!codeLimit.allowed) {
		return {
			status: 429,
			body: { ok: false, error: 'Terlalu banyak percobaan untuk kode ini.' },
			headers: { 'Retry-After': String(codeLimit.retryAfter) }
		};
	}

	if (!isJsonRequest(input.request)) {
		return {
			status: 415,
			body: { ok: false, error: 'Permintaan harus memakai Content-Type application/json.' }
		};
	}

	const contentLength = Number(input.request.headers.get('content-length') ?? '0');
	if (contentLength > maxUploadEnvelopeBytes) {
		return { status: 413, body: { ok: false, error: 'Payload sesi melebihi batas ukuran.' } };
	}

	const bounded = await readBoundedText(input.request, maxUploadEnvelopeBytes);
	if (!bounded.ok) {
		return { status: 413, body: { ok: false, error: 'Payload sesi melebihi batas ukuran.' } };
	}

	let parsedBody: unknown;
	try {
		parsedBody = JSON.parse(bounded.text);
	} catch {
		return { status: 400, body: { ok: false, error: 'JSON payload sesi tidak valid.' } };
	}

	const rawState =
		typeof parsedBody === 'object' &&
		parsedBody !== null &&
		!Array.isArray(parsedBody) &&
		'storageState' in parsedBody
			? parsedBody.storageState
			: parsedBody;

	try {
		const saved = await completeBrowserSessionUpload(pool, {
			code: bearer,
			rawState,
			keyRing: input.keyRing,
			allowLocalhostForTest: input.allowLocalhostForTest
		});
		return { status: 200, body: { ok: true, ...saved } };
	} catch (error) {
		if (error instanceof BrowserConnectError) {
			return { status: error.status, body: { ok: false, error: error.message } };
		}
		return { status: 500, body: { ok: false, error: 'Gagal menyimpan sesi browser eksperimen.' } };
	}
}
