import { json, type RequestHandler } from '@sveltejs/kit';
import { readSessionToken, setSessionCookie } from '#lib/server/auth/cookie.js';
import { isJsonRequest } from '#lib/server/auth/request.js';
import { auth } from '#lib/server/auth/gateway.js';
import { hashToken, hashWithPepper, tokenSchema } from '#lib/server/auth/tokens.js';
import { config } from '#lib/server/config.js';

const noStore = { 'Cache-Control': 'no-store' };

function reject(status: number, message: string, headers: Record<string, string> = {}) {
	return json({ error: message }, { status, headers: { ...noStore, ...headers } });
}

export const POST: RequestHandler = async ({ request, cookies, getClientAddress, locals }) => {
	if (!config.demoLoginEnabled) return reject(403, 'Masuk demo sedang dinonaktifkan');
	if (!isJsonRequest(request)) return reject(415, 'Jenis isi tidak didukung');

	const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
	const parsed = tokenSchema.safeParse(body?.token);
	if (!parsed.success) return reject(401, 'Kode demo tidak valid');

	const limits = [
		{
			scope: 'demo-ip',
			keyHash: hashWithPepper(getClientAddress(), config.rateLimitPepper),
			limit: 10
		},
		{ scope: 'demo-token', keyHash: hashToken(parsed.data), limit: 20 }
	];
	for (const rule of limits) {
		const result = await auth.checkRateLimit({ ...rule, windowSeconds: 60 });
		if (!result.allowed) {
			return reject(429, 'Terlalu banyak percobaan', { 'Retry-After': String(result.retryAfter) });
		}
	}

	const issued = await auth.exchangeDemoToken({
		token: parsed.data,
		userAgent: request.headers.get('user-agent') ?? ''
	});
	if (!issued) return reject(401, 'Kode demo tidak valid');

	const previous = readSessionToken(cookies, locals.secureCookies);
	if (previous) await auth.revokeSession(previous);
	setSessionCookie(cookies, locals.secureCookies, issued);
	return json({ ok: true }, { headers: noStore });
};
