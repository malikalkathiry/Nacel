import { fail, redirect } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { imapSecretKind } from '#lib/connections/connectors.js';
import { oauthDoneMessages, oauthErrorMessages, socialOAuthPlatforms } from '#lib/medsos/posts.js';
import { config } from '#lib/server/config.js';
import { listConnectionsOverview } from '#lib/server/connections/read.js';
import { workspaceConnectors } from '#lib/server/db/schema.js';
import { formParams, handleUserForm, parseRupiah } from '#lib/server/gateway/form.js';
import { submitProposal } from '#lib/server/gateway/service.js';
import {
	BrowserConnectError,
	issueBrowserConnectCode,
	submitBrowserVerificationCode
} from '#lib/server/medsos/browser.js';
import {
	listOAuthProviderStatuses,
	OAuthFlowError,
	startSocialOAuth
} from '#lib/server/medsos/oauth.js';
import { hasSecret, putSecret } from '#lib/server/vault/index.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
	const overview = await locals.withWorkspace((db) => listConnectionsOverview(db));
	const oauthDoneKey = url?.searchParams.get('oauth_done') ?? '';
	const oauthErrorKey = url?.searchParams.get('oauth_error') ?? '';
	return {
		...overview,
		oauthProviders: listOAuthProviderStatuses(config.oauthEnv),
		oauthDone: oauthDoneMessages[oauthDoneKey] ?? null,
		oauthError: oauthErrorMessages[oauthErrorKey] ?? null,
		medsosBrowserEnabled: config.medsosBrowserEnabled,
		appOrigin: url?.origin ?? '',
		today
	};
};

export const actions: Actions = {
	createAccount: (event) =>
		handleUserForm(
			event,
			'cash_account.create',
			({ openingBalanceIdr, accountNumberLast4, ...rest }) => ({
				...rest,
				...(accountNumberLast4 ? { accountNumberLast4 } : {}),
				openingBalanceIdr: parseRupiah(openingBalanceIdr ?? '0')
			})
		),
	configureBankEmail: (event) =>
		handleUserForm(
			event,
			'connector.configure_bank_email',
			({ cashAccountId, senderFilter, mailboxHint, effectiveFrom }) => ({
				cashAccountId,
				senderFilter,
				...(mailboxHint ? { mailboxHint } : {}),
				effectiveFrom
			})
		),
	connectMailbox: async (event) => {
		const data = await event.request.formData();
		const key = z.uuid().safeParse(data.get('idempotencyKey'));
		if (!key.success || !event.locals.session) {
			return fail(400, { message: 'Permintaan tidak valid.' });
		}
		const session = event.locals.session;
		const rawPassword = data.get('password');
		const password = typeof rawPassword === 'string' ? rawPassword : '';
		data.delete('idempotencyKey');
		data.delete('password');

		if (password.length > 0 && Buffer.byteLength(password, 'utf8') > 500) {
			return fail(400, { message: 'App password terlalu panjang.' });
		}

		const params = formParams(data);
		const parsedPort = Number(params.port);
		const cashAccountId = params.cashAccountId ?? '';
		const secure = params.secure !== 'false';

		return event.locals.withWorkspace(async (db) => {
			const accountCheck = z.uuid().safeParse(cashAccountId);
			let alreadyHasSecret = false;
			if (accountCheck.success) {
				const [existing] = await db
					.select({ id: workspaceConnectors.id })
					.from(workspaceConnectors)
					.where(
						and(
							eq(workspaceConnectors.workspaceId, session.workspaceId),
							eq(workspaceConnectors.cashAccountId, accountCheck.data),
							eq(workspaceConnectors.connectorKey, 'kas_email_notifikasi')
						)
					)
					.limit(1);
				if (existing) {
					alreadyHasSecret = await hasSecret(db, {
						workspaceId: session.workspaceId,
						kind: imapSecretKind(existing.id)
					});
				}
			}

			if (!password && !alreadyHasSecret) {
				return fail(400, { message: 'App password mailbox wajib diisi.', fields: ['password'] });
			}

			const outcome = await submitProposal(
				db,
				{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
				{
					actionType: 'connector.connect_mailbox',
					params: {
						cashAccountId,
						host: params.host ?? '',
						port: Number.isInteger(parsedPort) ? parsedPort : 0,
						email: params.email ?? '',
						secure
					},
					idempotencyKey: key.data,
					mode: 'direct'
				}
			);

			if (outcome.kind === 'executed') {
				const connectorId = (outcome.proposal.result as { entityId: string }).entityId;
				if (password.length > 0) {
					await putSecret(
						db,
						{
							workspaceId: session.workspaceId,
							kind: imapSecretKind(connectorId),
							label: `IMAP ${(params.email ?? '').trim().toLowerCase()}`,
							plaintext: password
						},
						config.secretsKeyRing
					);
				}
				return { done: outcome.proposal.summary };
			}
			if (outcome.kind === 'rejected') {
				const status = outcome.code === 'invalid_params' ? 400 : 409;
				return fail(status, {
					message: outcome.message,
					...(outcome.fields ? { fields: outcome.fields } : {})
				});
			}
			if (outcome.kind === 'failed') {
				return fail(422, { message: outcome.proposal.error ?? 'Aksi gagal dijalankan.' });
			}
			return fail(409, { message: 'Aksi belum selesai dijalankan.' });
		});
	},
	setStatus: (event) =>
		handleUserForm(event, 'connector.set_status', ({ connectorId, status }) => ({
			connectorId,
			status
		})),
	startOAuth: async (event) => {
		if (!event.locals.session) {
			return fail(401, { message: 'Sesi tidak ditemukan.' });
		}
		const session = event.locals.session;
		const data = await event.request.formData();
		const parsed = z
			.object({
				platform: z.enum(socialOAuthPlatforms),
				channelId: z.uuid().optional()
			})
			.safeParse({
				platform: data.get('platform'),
				channelId:
					typeof data.get('channelId') === 'string' && data.get('channelId')
						? data.get('channelId')
						: undefined
			});
		if (!parsed.success) {
			return fail(400, { message: 'Penyedia OAuth tidak valid.' });
		}

		let authUrl: string;
		try {
			const started = await event.locals.withWorkspace((db) =>
				startSocialOAuth(
					db,
					{
						workspaceId: session.workspaceId,
						userId: session.userId,
						sessionId: session.id
					},
					{
						platform: parsed.data.platform,
						channelId: parsed.data.channelId,
						redirectUri: `${event.url.origin}/medsos/oauth/callback`
					},
					{ env: config.oauthEnv, keyRing: config.secretsKeyRing }
				)
			);
			authUrl = started.authorizationUrl;
		} catch (error) {
			if (error instanceof OAuthFlowError) {
				return fail(400, { message: error.message });
			}
			return fail(500, { message: 'Gagal memulai otorisasi OAuth.' });
		}

		redirect(303, authUrl);
	},
	selectPage: (event) => handleUserForm(event, 'social_channel.select_page'),
	setChannelStatus: (event) =>
		handleUserForm(event, 'social_channel.set_status', ({ channelId, status, note }) => ({
			channelId,
			status,
			...(note !== undefined ? { note } : {})
		})),
	updateMonitoring: (event) =>
		handleUserForm(event, 'social_channel.update_monitoring', (_, data) => ({
			channelId: typeof data.get('channelId') === 'string' ? data.get('channelId') : '',
			monitorComments: data.get('monitorComments') === 'true',
			monitorMentions: data.get('monitorMentions') === 'true',
			monitorWeeklyInsights: data.get('monitorWeeklyInsights') === 'true',
			allowSchedulePosts: data.get('allowSchedulePosts') === 'true'
		})),
	startBrowserConnect: async (event) => {
		if (!config.medsosBrowserEnabled) {
			return fail(503, { message: 'Eksperimen browser medsos sedang dinonaktifkan.' });
		}
		if (!event.locals.session) {
			return fail(401, { message: 'Sesi tidak ditemukan.' });
		}
		const session = event.locals.session;
		const data = await event.request.formData();
		const keyParsed = z.uuid().safeParse(data.get('idempotencyKey'));
		const idempotencyKey = keyParsed.success ? keyParsed.data : crypto.randomUUID();
		const rawDisplayName = data.get('displayName');
		const parsed = z
			.object({
				platform: z.enum(socialOAuthPlatforms),
				handle: z.string().trim().min(1).max(120),
				displayName: z.string().trim().max(80).optional(),
				channelId: z.uuid().optional()
			})
			.safeParse({
				platform: data.get('platform'),
				handle: data.get('handle'),
				displayName:
					typeof rawDisplayName === 'string' && rawDisplayName.trim() ? rawDisplayName : undefined,
				channelId:
					typeof data.get('channelId') === 'string' && data.get('channelId')
						? data.get('channelId')
						: undefined
			});
		if (!parsed.success) {
			return fail(400, { message: 'Isi platform dan username akun dengan benar.' });
		}

		return event.locals.withWorkspace(async (db) => {
			const outcome = await submitProposal(
				db,
				{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
				{
					actionType: 'social_channel.start_browser',
					params: parsed.data,
					idempotencyKey,
					mode: 'direct'
				}
			);
			if (outcome.kind === 'rejected') {
				return fail(outcome.code === 'invalid_params' ? 400 : 409, { message: outcome.message });
			}
			if (outcome.kind === 'failed') {
				return fail(422, { message: outcome.proposal.error ?? 'Gagal menyiapkan kanal.' });
			}
			if (outcome.kind !== 'executed') {
				return fail(409, { message: 'Aksi belum selesai dijalankan.' });
			}
			const channelId = (outcome.proposal.result as { entityId: string }).entityId;
			const issued = await issueBrowserConnectCode(db, {
				workspaceId: session.workspaceId,
				userId: session.userId,
				channelId
			});
			return {
				done: outcome.proposal.summary,
				browserConnect: {
					channelId,
					platform: parsed.data.platform,
					handle: parsed.data.handle,
					code: issued.code,
					expiresAt: issued.expiresAt.toISOString()
				}
			};
		});
	},
	submitBrowserVerification: async (event) => {
		if (!config.medsosBrowserEnabled) {
			return fail(503, { message: 'Eksperimen browser medsos sedang dinonaktifkan.' });
		}
		if (!event.locals.session) {
			return fail(401, { message: 'Sesi tidak ditemukan.' });
		}
		const session = event.locals.session;
		const data = await event.request.formData();
		const parsed = z
			.object({
				channelId: z.uuid(),
				verificationCode: z.string().trim().min(4).max(32)
			})
			.safeParse({
				channelId: data.get('channelId'),
				verificationCode: data.get('verificationCode')
			});
		data.delete('verificationCode');
		if (!parsed.success) {
			return fail(400, { message: 'Kode verifikasi harus 4–32 karakter.' });
		}
		return event.locals.withWorkspace(async (db) => {
			try {
				await submitBrowserVerificationCode(db, {
					workspaceId: session.workspaceId,
					userId: session.userId,
					channelId: parsed.data.channelId,
					verificationCode: parsed.data.verificationCode,
					keyRing: config.secretsKeyRing
				});
				return { done: 'Kode verifikasi tersimpan terenkripsi di brankas.' };
			} catch (error) {
				if (error instanceof BrowserConnectError) {
					return fail(error.status, { message: error.message });
				}
				return fail(422, { message: 'Gagal menyimpan kode verifikasi.' });
			}
		});
	},
	disconnectBrowser: (event) =>
		handleUserForm(event, 'social_channel.disconnect_browser', ({ channelId }) => ({
			channelId
		}))
};
