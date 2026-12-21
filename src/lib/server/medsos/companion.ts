import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type pg from 'pg';
import { browserConnectCodePattern } from '../../medsos/browser.js';
import { companionPairingBodySchema, MEDSOS_COMPANION_LIMITS } from '../../medsos/companion.js';
import type { SocialOAuthPlatform } from '../../medsos/posts.js';
import { isJsonRequest } from '../auth/request.js';
import { checkRateLimit } from '../auth/service.js';
import { hashToken, hashWithPepper } from '../auth/tokens.js';
import { withWorkspace } from '../db/context.js';
import { getPool } from '../db/index.js';
import { socialCompanionTokens } from '../db/schema.js';
import { submitProposal } from '../gateway/service.js';
import { hashBrowserConnectCode, readBoundedText } from './browser.js';

export class CompanionApiError extends Error {
	readonly code: string;
	readonly status: number;

	constructor(code: string, message: string, status = 400) {
		super(message);
		this.name = 'CompanionApiError';
		this.code = code;
		this.status = status;
	}
}

export function newCompanionToken(): { token: string; tokenPrefix: string; tokenHash: string } {
	const token = `nmcp_${randomBytes(24).toString('base64url')}`;
	return {
		token,
		tokenPrefix: token.slice(0, 12),
		tokenHash: hashToken(token)
	};
}

export async function completeCompanionPairing(
	pool: pg.Pool,
	input: {
		code: string;
		label?: string;
	}
): Promise<{
	token: string;
	tokenPrefix: string;
	channelId: string;
	platform: SocialOAuthPlatform;
	handle: string;
}> {
	if (!browserConnectCodePattern.test(input.code)) {
		throw new CompanionApiError(
			'kode_tidak_valid',
			'Kode sambung sekali pakai tidak valid atau kedaluwarsa.',
			401
		);
	}

	const { rows } = await pool.query<{
		code_id: string;
		workspace_id: string;
		channel_id: string;
		platform: string;
		handle: string;
		created_by: string;
	}>('SELECT * FROM consume_social_companion_connect_code($1)', [
		hashBrowserConnectCode(input.code)
	]);

	const consumed = rows[0];
	if (!consumed) {
		throw new CompanionApiError(
			'kode_tidak_valid',
			'Kode sambung sekali pakai tidak ditemukan, kedaluwarsa, atau sudah digunakan.',
			401
		);
	}

	const platform = consumed.platform as SocialOAuthPlatform;
	const issued = newCompanionToken();
	const tokenLabel = (input.label?.trim() || `Pendamping ${platform} ${consumed.handle}`).slice(
		0,
		80
	);

	await withWorkspace(
		pool,
		{ userId: consumed.created_by, workspaceId: consumed.workspace_id },
		async (db) => {
			await db
				.update(socialCompanionTokens)
				.set({ revokedAt: sql`now()` })
				.where(
					and(
						eq(socialCompanionTokens.workspaceId, consumed.workspace_id),
						eq(socialCompanionTokens.channelId, consumed.channel_id),
						isNull(socialCompanionTokens.revokedAt)
					)
				);

			const [inserted] = await db
				.insert(socialCompanionTokens)
				.values({
					workspaceId: consumed.workspace_id,
					channelId: consumed.channel_id,
					createdBy: consumed.created_by,
					tokenPrefix: issued.tokenPrefix,
					tokenHash: issued.tokenHash,
					label: tokenLabel,
					lastSeenAt: sql`now()`
				})
				.returning({ id: socialCompanionTokens.id });

			const outcome = await submitProposal(
				db,
				{
					workspaceId: consumed.workspace_id,
					actor: { type: 'user', id: consumed.created_by }
				},
				{
					actionType: 'social_channel.complete_companion_pairing',
					params: {
						channelId: consumed.channel_id,
						tokenId: inserted.id,
						tokenPrefix: issued.tokenPrefix
					},
					idempotencyKey: randomUUID(),
					mode: 'direct'
				}
			);
			if (outcome.kind !== 'executed') {
				throw new CompanionApiError('gagal_simpan', 'Gagal mengaktifkan pendamping kanal.', 409);
			}
		}
	);

	return {
		token: issued.token,
		tokenPrefix: issued.tokenPrefix,
		channelId: consumed.channel_id,
		platform,
		handle: consumed.handle
	};
}

export async function handleCompanionPairingRequest(input: {
	pool?: pg.Pool;
	request: Request;
	clientIp: string;
	enabled: boolean;
	rateLimitPepper: string;
}): Promise<{ status: number; body: Record<string, unknown>; headers?: Record<string, string> }> {
	if (!input.enabled) {
		return {
			status: 503,
			body: { ok: false, error: 'Eksperimen pendamping medsos sedang dinonaktifkan oleh server.' }
		};
	}

	const pool = input.pool ?? getPool();
	const bearer = input.request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? null;

	const ipLimit = await checkRateLimit(pool, {
		scope: 'medsos-companion-pair-ip',
		keyHash: hashWithPepper(input.clientIp, input.rateLimitPepper),
		limit: MEDSOS_COMPANION_LIMITS.pairingRateLimitPerIpPerMinute,
		windowSeconds: 60
	});
	if (!ipLimit.allowed) {
		return {
			status: 429,
			body: { ok: false, error: 'Terlalu banyak percobaan pairing pendamping.' },
			headers: { 'Retry-After': String(ipLimit.retryAfter) }
		};
	}

	if (!bearer || !browserConnectCodePattern.test(bearer)) {
		return { status: 401, body: { ok: false, error: 'Kode sambung sekali pakai tidak valid.' } };
	}

	const codeLimit = await checkRateLimit(pool, {
		scope: 'medsos-companion-pair-code',
		keyHash: hashToken(bearer),
		limit: MEDSOS_COMPANION_LIMITS.pairingRateLimitPerCodePerMinute,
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
	if (contentLength > MEDSOS_COMPANION_LIMITS.maxPairingBodyBytes) {
		return { status: 413, body: { ok: false, error: 'Payload pairing melebihi batas ukuran.' } };
	}

	const bounded = await readBoundedText(input.request, MEDSOS_COMPANION_LIMITS.maxPairingBodyBytes);
	if (!bounded.ok) {
		return { status: 413, body: { ok: false, error: 'Payload pairing melebihi batas ukuran.' } };
	}

	let rawJson: unknown = {};
	if (bounded.text.trim()) {
		try {
			rawJson = JSON.parse(bounded.text);
		} catch {
			return { status: 400, body: { ok: false, error: 'JSON payload pairing tidak valid.' } };
		}
	}

	const parsed = companionPairingBodySchema.safeParse(rawJson);
	if (!parsed.success) {
		return { status: 400, body: { ok: false, error: 'Parameter pairing tidak valid.' } };
	}

	try {
		const paired = await completeCompanionPairing(pool, {
			code: bearer,
			label: parsed.data.label
		});
		return { status: 200, body: { ok: true, ...paired } };
	} catch (error) {
		if (error instanceof CompanionApiError) {
			return { status: error.status, body: { ok: false, error: error.message } };
		}
		return { status: 500, body: { ok: false, error: 'Gagal memproses pairing pendamping.' } };
	}
}
