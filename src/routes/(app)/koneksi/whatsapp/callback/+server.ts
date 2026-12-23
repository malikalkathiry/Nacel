import { redirect } from '@sveltejs/kit';
import { config } from '#lib/server/config.js';
import {
	completeComposioWhatsAppOAuth,
	ManagedConnectionError
} from '#lib/server/medsos/managed-oauth.js';
import { putSecret } from '#lib/server/vault/index.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url }) => {
	if (!locals.session) {
		redirect(303, '/masuk');
	}
	const session = locals.session;
	const errorParam = url.searchParams.get('error');
	if (errorParam) {
		redirect(303, '/koneksi?oauth_error=dibatalkan#whatsapp-crm');
	}

	try {
		const connectedAccountId =
			url.searchParams.get('connected_account_id') ?? url.searchParams.get('connectedAccountId');
		const completed = await completeComposioWhatsAppOAuth(config.oauthEnv, {
			workspaceId: session.workspaceId,
			connectedAccountId
		});

		const labelSuffix = completed.displayName ?? completed.email;
		await locals.withWorkspace((db) =>
			putSecret(
				db,
				{
					workspaceId: session.workspaceId,
					kind: 'crm_whatsapp_composio',
					label: labelSuffix ? `WhatsApp (${labelSuffix})` : 'WhatsApp (Composio)',
					plaintext: JSON.stringify({
						provider: 'composio',
						authConfigId: completed.authConfigId,
						connectedAccountId: completed.connectedAccountId,
						displayName: completed.displayName,
						email: completed.email
					})
				},
				config.secretsKeyRing
			)
		);
	} catch (error) {
		redirect(
			303,
			`/koneksi?oauth_error=${error instanceof ManagedConnectionError ? 'akun_belum_aktif' : 'gagal_tukar_token'}#whatsapp-crm`
		);
	}

	redirect(303, '/koneksi?whatsapp_done=1#whatsapp-crm');
};
