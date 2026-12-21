import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type pg from 'pg';
import { browserConnectCodePattern, buildBrowserProfileUrl } from '../../medsos/browser.js';
import {
	companionPairingBodySchema,
	companionResultBodySchema,
	companionTokenPattern,
	MEDSOS_COMPANION_LIMITS
} from '../../medsos/companion.js';
import type { SocialOAuthPlatform, SocialPlatform } from '../../medsos/posts.js';
import { isJsonRequest } from '../auth/request.js';
import { checkRateLimit } from '../auth/service.js';
import { hashToken, hashWithPepper } from '../auth/tokens.js';
import { withWorkspace } from '../db/context.js';
import { getPool } from '../db/index.js';
import { socialChannels, socialCompanionTokens } from '../db/schema.js';
import { appendAudit } from '../gateway/audit.js';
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

export type CompanionHttpResult = {
	status: number;
	body: Record<string, unknown>;
	headers?: Record<string, string>;
};

type ResolvedCompanionToken = {
	token_id: string;
	workspace_id: string;
	channel_id: string;
	created_by: string;
	platform: string;
	handle: string;
	status: string;
	connection_mode: string;
	browser_last_sync_at: Date | null;
	browser_daily_count: number;
	browser_daily_date: string | Date | null;
	browser_checkpoint_reason: string | null;
	companion_status_reason: string | null;
	monitor_comments: boolean;
	monitor_mentions: boolean;
	monitor_weekly_insights: boolean;
	version: number;
};

function todayJakarta(): string {
	return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
}

function formatDateKey(value: string | Date | null): string | null {
	if (!value) return null;
	if (typeof value === 'string') return value.slice(0, 10);
	return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(value);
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
}): Promise<CompanionHttpResult> {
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

async function resolveCompanionFromRequest(input: {
	pool: pg.Pool;
	request: Request;
	clientIp: string;
	rateLimitPepper: string;
	ipScope: string;
	ipLimit: number;
	tokenScope: string;
	tokenLimit: number;
}): Promise<{ ok: true; token: ResolvedCompanionToken } | { ok: false; res: CompanionHttpResult }> {
	const ipResult = await checkRateLimit(input.pool, {
		scope: input.ipScope,
		keyHash: hashWithPepper(input.clientIp, input.rateLimitPepper),
		limit: input.ipLimit,
		windowSeconds: 60
	});
	if (!ipResult.allowed) {
		return {
			ok: false,
			res: {
				status: 429,
				body: { ok: false, error: 'Terlalu banyak permintaan dari IP ini.' },
				headers: { 'Retry-After': String(ipResult.retryAfter) }
			}
		};
	}

	const bearer = input.request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? null;
	if (!bearer || !companionTokenPattern.test(bearer)) {
		return {
			ok: false,
			res: { status: 401, body: { ok: false, error: 'Token pendamping tidak valid.' } }
		};
	}

	const tokenHash = hashToken(bearer);
	const tokenResult = await checkRateLimit(input.pool, {
		scope: input.tokenScope,
		keyHash: tokenHash,
		limit: input.tokenLimit,
		windowSeconds: 60
	});
	if (!tokenResult.allowed) {
		return {
			ok: false,
			res: {
				status: 429,
				body: { ok: false, error: 'Batas laju token pendamping tercapai.' },
				headers: { 'Retry-After': String(tokenResult.retryAfter) }
			}
		};
	}

	const { rows } = await input.pool.query<ResolvedCompanionToken>(
		'SELECT * FROM resolve_social_companion_token($1)',
		[tokenHash]
	);
	const resolved = rows[0];
	if (!resolved) {
		return {
			ok: false,
			res: {
				status: 401,
				body: { ok: false, error: 'Token pendamping tidak ditemukan atau sudah dicabut.' }
			}
		};
	}
	return { ok: true, token: resolved };
}

export async function handleCompanionTaskRequest(input: {
	pool?: pg.Pool;
	request: Request;
	clientIp: string;
	enabled: boolean;
	rateLimitPepper: string;
	dailyCap?: number;
	minDelaySeconds?: number;
	maxJitterSeconds?: number;
	ignoreDelayForTest?: boolean;
	allowLocalhostForTest?: boolean;
}): Promise<CompanionHttpResult> {
	if (!input.enabled) {
		return {
			status: 503,
			body: { ok: false, error: 'Eksperimen pendamping medsos sedang dinonaktifkan oleh server.' }
		};
	}

	const pool = input.pool ?? getPool();
	const auth = await resolveCompanionFromRequest({
		pool,
		request: input.request,
		clientIp: input.clientIp,
		rateLimitPepper: input.rateLimitPepper,
		ipScope: 'medsos-companion-task-ip',
		ipLimit: MEDSOS_COMPANION_LIMITS.taskRateLimitPerIpPerMinute,
		tokenScope: 'medsos-companion-task-token',
		tokenLimit: MEDSOS_COMPANION_LIMITS.taskRateLimitPerTokenPerMinute
	});
	if (!auth.ok) return auth.res;

	const token = auth.token;
	await withWorkspace(
		pool,
		{ userId: token.created_by, workspaceId: token.workspace_id },
		async (db) => {
			await db
				.update(socialCompanionTokens)
				.set({ lastSeenAt: sql`now()` })
				.where(
					and(
						eq(socialCompanionTokens.workspaceId, token.workspace_id),
						eq(socialCompanionTokens.id, token.token_id)
					)
				);
			await db
				.update(socialChannels)
				.set({ companionLastSeenAt: sql`now()` })
				.where(
					and(
						eq(socialChannels.workspaceId, token.workspace_id),
						eq(socialChannels.id, token.channel_id)
					)
				);
		}
	);

	if (token.status !== 'aktif') {
		return { status: 200, body: { ok: true, due: false, reason: 'inactive' } };
	}
	if (!token.monitor_comments && !token.monitor_mentions && !token.monitor_weekly_insights) {
		return { status: 200, body: { ok: true, due: false, reason: 'monitoring_off' } };
	}

	const syncDate = todayJakarta();
	const dailyCap = input.dailyCap ?? MEDSOS_COMPANION_LIMITS.maxDailyReadsPerChannel;
	const existingDate = formatDateKey(token.browser_daily_date);
	const usedToday = existingDate === syncDate ? token.browser_daily_count : 0;
	if (usedToday >= dailyCap) {
		return { status: 200, body: { ok: true, due: false, reason: 'daily_limit' } };
	}

	if (!input.ignoreDelayForTest && token.browser_last_sync_at) {
		const minDelay = input.minDelaySeconds ?? MEDSOS_COMPANION_LIMITS.minDelaySeconds;
		const maxJitter = input.maxJitterSeconds ?? MEDSOS_COMPANION_LIMITS.maxDelayJitterSeconds;
		const jitter = maxJitter > 0 ? randomInt(0, maxJitter + 1) : 0;
		const requiredDelay = minDelay + jitter;
		const elapsedSec = (Date.now() - new Date(token.browser_last_sync_at).getTime()) / 1000;
		if (elapsedSec < requiredDelay) {
			return {
				status: 200,
				body: {
					ok: true,
					due: false,
					reason: 'cooldown',
					retryAfterSeconds: Math.max(1, Math.ceil(requiredDelay - elapsedSec))
				}
			};
		}
	}

	let targetUrl: string;
	try {
		targetUrl = buildBrowserProfileUrl(
			token.platform as SocialPlatform,
			token.handle,
			undefined,
			Boolean(input.allowLocalhostForTest)
		).toString();
	} catch {
		return {
			status: 400,
			body: { ok: false, error: 'Handle kanal tidak valid untuk target URL.' }
		};
	}

	return {
		status: 200,
		body: {
			ok: true,
			due: true,
			task: {
				channelId: token.channel_id,
				platform: token.platform,
				handle: token.handle,
				targetUrl,
				monitor: {
					comments: token.monitor_comments,
					mentions: token.monitor_mentions,
					weeklyInsights: token.monitor_weekly_insights
				}
			}
		}
	};
}

export async function handleCompanionResultRequest(input: {
	pool?: pg.Pool;
	request: Request;
	clientIp: string;
	enabled: boolean;
	rateLimitPepper: string;
	dailyCap?: number;
	minDelaySeconds?: number;
	ignoreDelayForTest?: boolean;
}): Promise<CompanionHttpResult> {
	if (!input.enabled) {
		return {
			status: 503,
			body: { ok: false, error: 'Eksperimen pendamping medsos sedang dinonaktifkan oleh server.' }
		};
	}

	const pool = input.pool ?? getPool();
	const auth = await resolveCompanionFromRequest({
		pool,
		request: input.request,
		clientIp: input.clientIp,
		rateLimitPepper: input.rateLimitPepper,
		ipScope: 'medsos-companion-result-ip',
		ipLimit: MEDSOS_COMPANION_LIMITS.resultRateLimitPerIpPerMinute,
		tokenScope: 'medsos-companion-result-token',
		tokenLimit: MEDSOS_COMPANION_LIMITS.resultRateLimitPerTokenPerMinute
	});
	if (!auth.ok) return auth.res;

	if (!isJsonRequest(input.request)) {
		return {
			status: 415,
			body: { ok: false, error: 'Permintaan harus memakai Content-Type application/json.' }
		};
	}

	const contentLength = Number(input.request.headers.get('content-length') ?? '0');
	if (contentLength > MEDSOS_COMPANION_LIMITS.maxResultBodyBytes) {
		return { status: 413, body: { ok: false, error: 'Payload hasil melebihi batas ukuran.' } };
	}

	const bounded = await readBoundedText(input.request, MEDSOS_COMPANION_LIMITS.maxResultBodyBytes);
	if (!bounded.ok) {
		return { status: 413, body: { ok: false, error: 'Payload hasil melebihi batas ukuran.' } };
	}

	let rawJson: unknown;
	try {
		rawJson = JSON.parse(bounded.text);
	} catch {
		return { status: 400, body: { ok: false, error: 'JSON payload hasil tidak valid.' } };
	}

	const parsed = companionResultBodySchema.safeParse(rawJson);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		const path = issue?.path?.join('.') || 'body';
		return {
			status: 400,
			body: {
				ok: false,
				error: `Payload hasil tidak valid (${path}: ${issue?.message ?? 'invalid'}).`
			}
		};
	}

	const token = auth.token;
	if (parsed.data.channelId && parsed.data.channelId !== token.channel_id) {
		return {
			status: 403,
			body: { ok: false, error: 'Token pendamping tidak terikat ke kanal ini.' }
		};
	}

	const syncDate = todayJakarta();
	const dailyCap = input.dailyCap ?? MEDSOS_COMPANION_LIMITS.maxDailyReadsPerChannel;
	const minDelay = input.minDelaySeconds ?? MEDSOS_COMPANION_LIMITS.minDelaySeconds;

	try {
		return await withWorkspace(
			pool,
			{ userId: token.created_by, workspaceId: token.workspace_id },
			async (db) => {
				await db
					.update(socialCompanionTokens)
					.set({ lastSeenAt: sql`now()` })
					.where(
						and(
							eq(socialCompanionTokens.workspaceId, token.workspace_id),
							eq(socialCompanionTokens.id, token.token_id)
						)
					);

				const [existing] = await db
					.select()
					.from(socialChannels)
					.where(
						and(
							eq(socialChannels.workspaceId, token.workspace_id),
							eq(socialChannels.id, token.channel_id)
						)
					)
					.for('update');

				if (!existing) {
					return { status: 404, body: { ok: false, error: 'Kanal tidak ditemukan.' } };
				}

				const existingDate = formatDateKey(existing.browserDailyDate);
				const usedToday = existingDate === syncDate ? existing.browserDailyCount : 0;

				if (parsed.data.outcome === 'local_config_error') {
					const reason = (
						parsed.data.reason ??
						'Pendamping lokal belum siap (periksa instalasi Chromium di komputer Anda).'
					).slice(0, 300);
					const alreadyRecorded =
						existing.companionStatusReason === reason && existingDate === syncDate;

					if (alreadyRecorded) {
						await db
							.update(socialChannels)
							.set({ companionLastSeenAt: sql`now()`, updatedAt: sql`now()` })
							.where(
								and(
									eq(socialChannels.workspaceId, token.workspace_id),
									eq(socialChannels.id, existing.id)
								)
							);
						return {
							status: 200,
							body: { ok: true, status: existing.status, companionStatusReason: reason }
						};
					}

					await db
						.update(socialChannels)
						.set({
							companionStatusReason: reason,
							companionLastSeenAt: sql`now()`,
							browserDailyDate: syncDate,
							browserDailyCount: usedToday,
							version: sql`${socialChannels.version} + 1`,
							updatedAt: sql`now()`
						})
						.where(
							and(
								eq(socialChannels.workspaceId, token.workspace_id),
								eq(socialChannels.id, existing.id)
							)
						);

					await appendAudit(db, {
						actor: { type: 'system', id: null },
						eventType: 'gagal',
						entityType: 'social_channel',
						entityId: existing.id,
						before: {
							status: existing.status,
							companionStatusReason: existing.companionStatusReason,
							version: existing.version
						},
						after: {
							status: existing.status,
							companionState: 'konfigurasi_lokal',
							companionStatusReason: reason,
							version: existing.version + 1
						}
					});

					return {
						status: 200,
						body: { ok: true, status: existing.status, companionStatusReason: reason }
					};
				}

				if (existing.status !== 'aktif') {
					return {
						status: 409,
						body: {
							ok: false,
							error: 'Kanal tidak aktif; selesaikan sambung ulang terlebih dahulu.'
						}
					};
				}

				if (usedToday >= dailyCap) {
					return {
						status: 429,
						body: { ok: false, error: 'Batas pembacaan harian untuk kanal ini sudah tercapai.' }
					};
				}

				if (!input.ignoreDelayForTest && existing.browserLastSyncAt) {
					const elapsedSec = (Date.now() - existing.browserLastSyncAt.getTime()) / 1000;
					if (elapsedSec < minDelay) {
						const retryAfter = Math.max(1, Math.ceil(minDelay - elapsedSec));
						return {
							status: 429,
							body: { ok: false, error: 'Pembacaan terlalu rapat; tunggu jeda minimum.' },
							headers: { 'Retry-After': String(retryAfter) }
						};
					}
				}

				const nextStatus =
					parsed.data.outcome === 'ok'
						? 'aktif'
						: parsed.data.outcome === 'login_required'
							? 'perlu_sambung_ulang'
							: 'perlu_verifikasi';

				const checkpointReason =
					parsed.data.outcome === 'ok'
						? null
						: (
								parsed.data.reason ??
								(nextStatus === 'perlu_verifikasi'
									? 'Platform meminta verifikasi atau checkpoint pada browser pendamping.'
									: 'Sesi browser lokal keluar; jalankan login ulang di pendamping.')
							).slice(0, 300);

				const filteredSnapshot =
					parsed.data.outcome === 'ok' && parsed.data.snapshot
						? {
								...parsed.data.snapshot,
								followerCount: existing.monitorWeeklyInsights
									? parsed.data.snapshot.followerCount
									: null,
								postCount: existing.monitorWeeklyInsights ? parsed.data.snapshot.postCount : null,
								comments: existing.monitorComments ? parsed.data.snapshot.comments : [],
								mentions: existing.monitorMentions ? parsed.data.snapshot.mentions : []
							}
						: null;

				const nextCount = usedToday + 1;
				await db
					.update(socialChannels)
					.set({
						status: nextStatus,
						browserCheckpointReason: checkpointReason,
						companionStatusReason: null,
						companionLastSeenAt: sql`now()`,
						browserLastSyncAt: sql`now()`,
						browserDailyDate: syncDate,
						browserDailyCount: nextCount,
						...(filteredSnapshot ? { browserSnapshot: filteredSnapshot } : {}),
						version: sql`${socialChannels.version} + 1`,
						updatedAt: sql`now()`
					})
					.where(
						and(
							eq(socialChannels.workspaceId, token.workspace_id),
							eq(socialChannels.id, existing.id)
						)
					);

				await appendAudit(db, {
					actor: { type: 'system', id: null },
					eventType: nextStatus === 'aktif' ? 'dieksekusi' : 'gagal',
					entityType: 'social_channel',
					entityId: existing.id,
					before: {
						status: existing.status,
						browserDailyCount: usedToday,
						version: existing.version
					},
					after: {
						status: nextStatus,
						sourceMode: 'pendamping_lokal',
						browserDailyCount: nextCount,
						hasSnapshot: Boolean(filteredSnapshot),
						checkpointReason,
						version: existing.version + 1
					}
				});

				return {
					status: 200,
					body: {
						ok: true,
						status: nextStatus,
						checkpointReason,
						browserDailyCount: nextCount
					}
				};
			}
		);
	} catch {
		return { status: 500, body: { ok: false, error: 'Gagal menyimpan hasil pendamping.' } };
	}
}
