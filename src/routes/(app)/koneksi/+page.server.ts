import { fail, redirect } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { imapSecretKind } from '#lib/connections/connectors.js';
import { oauthDoneMessages, oauthErrorMessages, socialOAuthPlatforms } from '#lib/medsos/posts.js';
import { config } from '#lib/server/config.js';
import { listConnectionsOverview } from '#lib/server/connections/read.js';
import { workspaceConnectors, workspaceSecrets } from '#lib/server/db/schema.js';
import { formParams, handleUserForm, parseRupiah } from '#lib/server/gateway/form.js';
import { submitProposal } from '#lib/server/gateway/service.js';
import { issueBrowserConnectCode } from '#lib/server/medsos/browser.js';
import {
	startComposioCanvaOAuth,
	startComposioFigmaOAuth,
	startComposioGmailOAuth,
	startComposioWhatsAppOAuth
} from '#lib/server/medsos/managed-oauth.js';
import {
	expireExpiredOAuthChannels,
	listOAuthProviderStatuses,
	OAuthFlowError,
	startSocialOAuth
} from '#lib/server/medsos/oauth.js';
import { hasSecret, putSecret } from '#lib/server/vault/index.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
	const overview = await locals.withWorkspace(async (db) => {
		await expireExpiredOAuthChannels(db);
		return listConnectionsOverview(db);
	});
	const oauthDoneKey = url?.searchParams.get('oauth_done') ?? '';
	const oauthErrorKey = url?.searchParams.get('oauth_error') ?? '';
	const gmailDone = url?.searchParams.get('gmail_done') === '1';
	const canvaDone = url?.searchParams.get('canva_done') === '1';
	const figmaDone = url?.searchParams.get('figma_done') === '1';
	const whatsappDone = url?.searchParams.get('whatsapp_done') === '1';
	return {
		...overview,
		oauthProviders: listOAuthProviderStatuses(config.oauthEnv),
		oauthDone: gmailDone
			? 'Gmail untuk mutasi bank berhasil dihubungkan.'
			: canvaDone
				? 'Canva untuk Studio poster berhasil dihubungkan.'
				: figmaDone
					? 'Figma untuk Studio poster berhasil dihubungkan.'
					: whatsappDone
						? 'WhatsApp Bisnis untuk CRM & Lead berhasil dihubungkan.'
						: (oauthDoneMessages[oauthDoneKey] ?? null),
		oauthError: oauthErrorMessages[oauthErrorKey] ?? null,
		medsosBrowserEnabled: config.medsosBrowserEnabled,
		composioGmailConfigured: config.composioGmailConfigured,
		composioCanvaConfigured: config.composioCanvaConfigured,
		composioFigmaConfigured: config.composioFigmaConfigured,
		composioWhatsAppConfigured: config.composioWhatsAppConfigured,
		composioApiConfigured: config.composioApiConfigured,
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
				channelId: z.uuid().optional(),
				scopePreset: z.enum(['basic', 'monitoring']).optional()
			})
			.safeParse({
				platform: data.get('platform'),
				channelId:
					typeof data.get('channelId') === 'string' && data.get('channelId')
						? data.get('channelId')
						: undefined,
				scopePreset:
					data.get('scopePreset') === 'monitoring' || data.get('scopePreset') === 'basic'
						? data.get('scopePreset')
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
						scopePreset: parsed.data.scopePreset,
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

		return { authUrl };
	},
	startGmailOAuth: async (event) => {
		const session = event.locals.session;
		if (!session) redirect(303, '/masuk');
		try {
			const authUrl = await startComposioGmailOAuth(config.oauthEnv, {
				workspaceId: session.workspaceId,
				redirectUri: `${event.url.origin}/koneksi/gmail/callback`,
				state: crypto.randomUUID()
			});
			return { authUrl };
		} catch (error) {
			return fail(400, {
				message: error instanceof Error ? error.message : 'Gagal memulai otorisasi Gmail.'
			});
		}
	},
	disconnectGmail: async (event) => {
		const session = event.locals.session;
		if (!session) redirect(303, '/masuk');
		await event.locals.withWorkspace((db) =>
			db
				.delete(workspaceSecrets)
				.where(
					and(
						eq(workspaceSecrets.workspaceId, session.workspaceId),
						eq(workspaceSecrets.kind, 'kas_gmail_composio')
					)
				)
		);
		return { done: 'Sambungan Gmail diputuskan.' };
	},
	startCanvaOAuth: async (event) => {
		const session = event.locals.session;
		if (!session) redirect(303, '/masuk');
		try {
			const authUrl = await startComposioCanvaOAuth(config.oauthEnv, {
				workspaceId: session.workspaceId,
				redirectUri: `${event.url.origin}/koneksi/canva/callback`,
				state: crypto.randomUUID()
			});
			return { authUrl };
		} catch (error) {
			return fail(400, {
				message: error instanceof Error ? error.message : 'Gagal memulai otorisasi Canva.'
			});
		}
	},
	disconnectCanva: async (event) => {
		const session = event.locals.session;
		if (!session) redirect(303, '/masuk');
		await event.locals.withWorkspace((db) =>
			db
				.delete(workspaceSecrets)
				.where(
					and(
						eq(workspaceSecrets.workspaceId, session.workspaceId),
						eq(workspaceSecrets.kind, 'studio_canva_composio')
					)
				)
		);
		return { done: 'Sambungan Canva diputuskan.' };
	},
	startFigmaOAuth: async (event) => {
		const session = event.locals.session;
		if (!session) redirect(303, '/masuk');
		try {
			const authUrl = await startComposioFigmaOAuth(config.oauthEnv, {
				workspaceId: session.workspaceId,
				redirectUri: `${event.url.origin}/koneksi/figma/callback`,
				state: crypto.randomUUID()
			});
			return { authUrl };
		} catch (error) {
			return fail(400, {
				message: error instanceof Error ? error.message : 'Gagal memulai otorisasi Figma.'
			});
		}
	},
	disconnectFigma: async (event) => {
		const session = event.locals.session;
		if (!session) redirect(303, '/masuk');
		await event.locals.withWorkspace((db) =>
			db
				.delete(workspaceSecrets)
				.where(
					and(
						eq(workspaceSecrets.workspaceId, session.workspaceId),
						eq(workspaceSecrets.kind, 'studio_figma_composio')
					)
				)
		);
		return { done: 'Sambungan Figma diputuskan.' };
	},
	startWhatsAppOAuth: async (event) => {
		const session = event.locals.session;
		if (!session) redirect(303, '/masuk');
		try {
			const authUrl = await startComposioWhatsAppOAuth(config.oauthEnv, {
				workspaceId: session.workspaceId,
				redirectUri: `${event.url.origin}/koneksi/whatsapp/callback`,
				state: crypto.randomUUID()
			});
			return { authUrl };
		} catch (error) {
			return fail(400, {
				message: error instanceof Error ? error.message : 'Gagal memulai otorisasi WhatsApp.'
			});
		}
	},
	disconnectWhatsApp: async (event) => {
		const session = event.locals.session;
		if (!session) redirect(303, '/masuk');
		await event.locals.withWorkspace((db) =>
			db
				.delete(workspaceSecrets)
				.where(
					and(
						eq(workspaceSecrets.workspaceId, session.workspaceId),
						eq(workspaceSecrets.kind, 'crm_whatsapp_composio')
					)
				)
		);
		return { done: 'Sambungan WhatsApp diputuskan.' };
	},
	disconnectSocialOAuth: async (event) => {
		const session = event.locals.session;
		if (!session) redirect(303, '/masuk');
		const formData = await event.request.clone().formData();
		const rawChannelId = formData.get('channelId');
		const channelId = typeof rawChannelId === 'string' ? rawChannelId : '';
		if (z.uuid().safeParse(channelId).success) {
			await event.locals.withWorkspace((db) =>
				db
					.delete(workspaceSecrets)
					.where(
						and(
							eq(workspaceSecrets.workspaceId, session.workspaceId),
							eq(workspaceSecrets.kind, `social_oauth:${channelId}`)
						)
					)
			);
		}
		return handleUserForm(event, 'social_channel.set_status', ({ channelId: id }) => ({
			channelId: id,
			status: 'nonaktif',
			note: 'Sambungan OAuth diputuskan.'
		}));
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
				channelId: z.uuid().optional(),
				connectMode: z.enum(['companion', 'upload']).default('companion')
			})
			.safeParse({
				platform: data.get('platform'),
				handle: data.get('handle'),
				displayName:
					typeof rawDisplayName === 'string' && rawDisplayName.trim() ? rawDisplayName : undefined,
				channelId:
					typeof data.get('channelId') === 'string' && data.get('channelId')
						? data.get('channelId')
						: undefined,
				connectMode:
					data.get('connectMode') === 'upload'
						? 'upload'
						: data.get('connectMode') === 'companion' || !data.get('connectMode')
							? 'companion'
							: 'invalid'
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
					params: {
						platform: parsed.data.platform,
						handle: parsed.data.handle,
						...(parsed.data.displayName ? { displayName: parsed.data.displayName } : {}),
						...(parsed.data.channelId ? { channelId: parsed.data.channelId } : {})
					},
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
				channelId,
				purpose: parsed.data.connectMode
			});
			return {
				done: outcome.proposal.summary,
				browserConnect: {
					channelId,
					platform: parsed.data.platform,
					handle: parsed.data.handle,
					connectMode: parsed.data.connectMode,
					code: issued.code,
					expiresAt: issued.expiresAt.toISOString()
				}
			};
		});
	},
	disconnectBrowser: (event) =>
		handleUserForm(event, 'social_channel.disconnect_browser', ({ channelId }) => ({
			channelId
		}))
};
