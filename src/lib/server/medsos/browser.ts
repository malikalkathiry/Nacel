import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type pg from 'pg';
import {
	browserConnectCodePattern,
	MEDSOS_BROWSER_LIMITS,
	medsosBrowserOtpSecretKind,
	medsosBrowserSecretKind,
	validateBrowserSessionPayload
} from '../../medsos/browser.js';
import type { SocialOAuthPlatform } from '../../medsos/posts.js';
import { getPool } from '../db/index.js';
import { withWorkspace, type Database } from '../db/context.js';
import { socialBrowserConnectCodes, socialChannels } from '../db/schema.js';
import { submitProposal } from '../gateway/service.js';
import type { SecretsKeyRing } from '../vault/crypto.js';
import { deleteSecret, putSecret } from '../vault/index.js';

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

			await deleteSecret(db, {
				workspaceId: consumed.workspace_id,
				kind: medsosBrowserOtpSecretKind(consumed.channel_id)
			});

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

export async function submitBrowserVerificationCode(
	db: Database,
	input: {
		workspaceId: string;
		userId: string;
		channelId: string;
		verificationCode: string;
		keyRing: SecretsKeyRing;
	}
) {
	const trimmed = input.verificationCode.trim();
	if (!/^[A-Za-z0-9-]{4,32}$/.test(trimmed)) {
		throw new BrowserConnectError(
			'kode_verifikasi_tidak_valid',
			'Kode verifikasi harus 4–32 karakter.',
			400
		);
	}

	await putSecret(
		db,
		{
			workspaceId: input.workspaceId,
			kind: medsosBrowserOtpSecretKind(input.channelId),
			label: 'Kode verifikasi browser',
			plaintext: trimmed
		},
		input.keyRing
	);

	const outcome = await submitProposal(
		db,
		{ workspaceId: input.workspaceId, actor: { type: 'user', id: input.userId } },
		{
			actionType: 'social_channel.submit_browser_verification',
			params: { channelId: input.channelId },
			idempotencyKey: randomUUID(),
			mode: 'direct'
		}
	);

	if (outcome.kind !== 'executed') {
		await deleteSecret(db, {
			workspaceId: input.workspaceId,
			kind: medsosBrowserOtpSecretKind(input.channelId)
		});
		throw new BrowserConnectError(
			'gagal_verifikasi',
			outcome.kind === 'rejected' ? outcome.message : 'Gagal menyimpan kode verifikasi.',
			409
		);
	}

	return outcome;
}

export async function completeBrowserSessionUploadFromServer(input: {
	code: string;
	rawState: unknown;
	keyRing: SecretsKeyRing;
	allowLocalhostForTest?: boolean;
}) {
	return completeBrowserSessionUpload(getPool(), input);
}
