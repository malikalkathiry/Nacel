import { error, redirect } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { clearSessionCookie, readSessionToken } from '#lib/server/auth/cookie.js';
import { isCrossSiteMutation } from '#lib/server/auth/request.js';
import { auth } from '#lib/server/auth/gateway.js';
import { config } from '#lib/server/config.js';
import { withWorkspace } from '#lib/server/db/context.js';
import { getPool } from '#lib/server/db/index.js';

const toolApiPrefix = '/api/agent/tools/';
const browserUploadPath = '/api/koneksi/browser/upload';
const companionApiPrefix = '/api/pendamping/';
const publicPaths = new Set([
	'/masuk',
	'/demo/enter',
	'/api/demo/exchange',
	'/privacy',
	'/data-deletion'
]);

export const handle: Handle = async ({ event, resolve }) => {
	if (
		event.url.pathname.startsWith(toolApiPrefix) ||
		event.url.pathname === browserUploadPath ||
		event.url.pathname.startsWith(companionApiPrefix)
	) {
		event.locals.secureCookies = event.url.protocol === 'https:';
		event.locals.session = null;
		event.locals.withWorkspace = () => Promise.reject(new Error('API token tidak memakai sesi'));
		if (event.request.headers.has('cookie') || event.request.headers.has('origin')) {
			error(403, 'Permintaan ditolak');
		}
		const toolResponse = await resolve(event);
		toolResponse.headers.set('Cache-Control', 'no-store');
		toolResponse.headers.append('Vary', 'Authorization');
		return toolResponse;
	}

	if (isCrossSiteMutation(event.request, event.url.origin)) error(403, 'Permintaan ditolak');

	const secure = event.url.protocol === 'https:';
	event.locals.secureCookies = secure;
	event.locals.session = null;
	event.locals.withWorkspace = () => Promise.reject(new Error('Tidak ada sesi'));

	const token = readSessionToken(event.cookies, secure);
	if (token) {
		const session = await auth.resolveSession(token);
		const allowed = session && (!session.isDemo || config.demoLoginEnabled);
		if (allowed) {
			event.locals.session = session;
			event.locals.withWorkspace = (work) =>
				withWorkspace(
					getPool(),
					{ userId: session.userId, workspaceId: session.workspaceId },
					work
				);
		} else {
			if (session) await auth.revokeSession(token);
			clearSessionCookie(event.cookies, secure);
		}
	}

	if (!event.locals.session && !publicPaths.has(event.url.pathname)) {
		redirect(303, '/masuk');
	}

	const response = await resolve(event);
	response.headers.set('Cache-Control', 'private, no-store');
	response.headers.append('Vary', 'Cookie');
	return response;
};
