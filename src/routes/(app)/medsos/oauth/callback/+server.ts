import { redirect } from '@sveltejs/kit';
import { config } from '#lib/server/config.js';
import { completeSocialOAuthCallback, OAuthFlowError } from '#lib/server/medsos/oauth.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url }) => {
	if (!locals.session) {
		redirect(303, '/masuk');
	}
	const session = locals.session;

	let redirectTarget = '/koneksi?oauth_error=gagal_simpan#media-sosial';
	try {
		const result = await completeSocialOAuthCallback(
			locals.withWorkspace,
			{
				workspaceId: session.workspaceId,
				userId: session.userId,
				sessionId: session.id
			},
			{
				state: url.searchParams.get('state'),
				code: url.searchParams.get('code'),
				error: url.searchParams.get('error'),
				via: url.searchParams.get('via'),
				connectedAccountId:
					url.searchParams.get('connected_account_id') ??
					url.searchParams.get('connectedAccountId'),
				accountId: url.searchParams.get('accountId')
			},
			{
				env: config.oauthEnv,
				keyRing: config.secretsKeyRing
			}
		);
		redirectTarget = `/koneksi?oauth_done=${result.redirectCode}#media-sosial`;
	} catch (error) {
		if (error instanceof OAuthFlowError) {
			redirectTarget = `/koneksi?oauth_error=${encodeURIComponent(error.code)}#media-sosial`;
		}
	}

	redirect(303, redirectTarget);
};
