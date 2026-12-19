import type { Cookies } from '@sveltejs/kit';

export function sessionCookieName(secure: boolean) {
	return secure ? '__Host-nacel_session' : 'nacel_session';
}

export function readSessionToken(cookies: Cookies, secure: boolean) {
	return cookies.get(sessionCookieName(secure));
}

export function setSessionCookie(
	cookies: Cookies,
	secure: boolean,
	session: { token: string; expiresAt: Date }
) {
	cookies.set(sessionCookieName(secure), session.token, {
		path: '/',
		httpOnly: true,
		secure,
		sameSite: 'lax',
		expires: session.expiresAt
	});
}

export function clearSessionCookie(cookies: Cookies, secure: boolean) {
	cookies.delete(sessionCookieName(secure), { path: '/', httpOnly: true, secure, sameSite: 'lax' });
}
