import { redirect, type RequestHandler } from '@sveltejs/kit';
import { clearSessionCookie, readSessionToken } from '#lib/server/auth/cookie.js';
import { auth } from '#lib/server/auth/gateway.js';

export const POST: RequestHandler = async ({ cookies, locals }) => {
	const token = readSessionToken(cookies, locals.secureCookies);
	if (token) await auth.revokeSession(token);
	clearSessionCookie(cookies, locals.secureCookies);
	redirect(303, '/masuk');
};
