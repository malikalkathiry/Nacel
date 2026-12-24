import { fail, redirect } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { oauthDoneMessages, oauthErrorMessages, socialOAuthPlatforms } from '#lib/medsos/posts.js';
import { config } from '#lib/server/config.js';
import { listProducts } from '#lib/server/catalog/read.js';
import { listConnectionsOverview } from '#lib/server/connections/read.js';
import { workspaceSecrets } from '#lib/server/db/schema.js';
import { handleUserForm, parseRupiah } from '#lib/server/gateway/form.js';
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
import { marketplaceOverview } from '#lib/server/marketplace/read.js';
import { workspaceToday } from '#lib/server/shift/read.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const today = await locals.withWorkspace(workspaceToday);
	const overview = await locals.withWorkspace(async (db) => {
		await expireExpiredOAuthChannels(db);
		return listConnectionsOverview(db);
	});
	const marketplace = await locals.withWorkspace((db) =>
		marketplaceOverview(db, config.marketplaceEnv)
	);
	const marketplaceProducts =
		marketplace.shops.length > 0
			? (await locals.withWorkspace(listProducts)).map(({ id, name, sku }) => ({ id, name, sku }))
			: [];
	const oauthDoneKey = url?.searchParams.get('oauth_done') ?? '';
	const oauthErrorKey = url?.searchParams.get('oauth_error') ?? '';
	const gmailDone = url?.searchParams.get('gmail_done') === '1';
	const canvaDone = url?.searchParams.get('canva_done') === '1';
	const figmaDone = url?.searchParams.get('figma_done') === '1';
	const whatsappDone = url?.searchParams.get('whatsapp_done') === '1';
	return {
		...overview,
		marketplace,
		marketplaceProducts,
		oauthProviders: listOAuthProviderStatuses(config.oauthEnv),
		oauthDone: gmailDone
			? 'Gmail berhasil dihubungkan.'
			: canvaDone
				? 'Canva untuk Studio poster berhasil dihubungkan.'
				: figmaDone
					? 'Figma untuk Studio poster berhasil dihubungkan.'
					: whatsappDone
						? 'WhatsApp Bisnis untuk CRM & Lead berhasil dihubungkan.'
						: (oauthDoneMessages[oauthDoneKey] ?? null),
		oauthError: oauthErrorMessages[oauthErrorKey] ?? null,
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
	mapMarketplaceShop: (event) => handleUserForm(event, 'marketplace_shop.map'),
	mapMarketplaceItem: (event) => handleUserForm(event, 'marketplace_item.map'),
	setMarketplaceSync: (event) =>
		handleUserForm(event, 'marketplace_shop.set_sync', (params) => ({
			shopId: params.shopId,
			syncStock: params.syncStock === 'true',
			syncPrice: params.syncPrice === 'true'
		})),
	syncMarketplace: (event) => handleUserForm(event, 'marketplace_sync.trigger'),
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
		}))
};
