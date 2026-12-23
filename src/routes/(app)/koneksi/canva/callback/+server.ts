import { redirect } from '@sveltejs/kit';
import { config } from '#lib/server/config.js';
import {
	completeComposioCanvaOAuth,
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
		redirect(303, '/koneksi?oauth_error=dibatalkan#desain-studio');
	}

	try {
		const connectedAccountId =
			url.searchParams.get('connected_account_id') ?? url.searchParams.get('connectedAccountId');
		const completed = await completeComposioCanvaOAuth(config.oauthEnv, {
			workspaceId: session.workspaceId,
			connectedAccountId
		});

		const labelSuffix = completed.displayName ?? completed.email;
		await locals.withWorkspace((db) =>
			putSecret(
				db,
				{
					workspaceId: session.workspaceId,
					kind: 'studio_canva_composio',
					label: labelSuffix ? `Canva (${labelSuffix})` : 'Canva (Composio)',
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
			`/koneksi?oauth_error=${error instanceof ManagedConnectionError ? 'akun_belum_aktif' : 'gagal_tukar_token'}#desain-studio`
		);
	}

	redirect(303, '/koneksi?canva_done=1#desain-studio');
};
