import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { readSessionToken, setSessionCookie } from '#lib/server/auth/cookie.js';
import { auth } from '#lib/server/auth/gateway.js';
import { hashWithPepper } from '#lib/server/auth/tokens.js';
import { config } from '#lib/server/config.js';
import type { Actions, PageServerLoad } from './$types';

const credentials = z.object({
	email: z.string().trim().min(3).max(254),
	password: z.string().min(1).max(256)
});

export const load: PageServerLoad = ({ locals }) => {
	if (locals.session) redirect(303, '/');
};

export const actions: Actions = {
	default: async ({ request, cookies, getClientAddress, locals }) => {
		const parsed = credentials.safeParse(Object.fromEntries(await request.formData()));
		if (!parsed.success) return fail(400, { message: 'Isi email dan kata sandi.' });

		const rules = [
			{ scope: 'login-ip', value: getClientAddress(), limit: 10 },
			{ scope: 'login-email', value: parsed.data.email.toLowerCase(), limit: 5 }
		];
		for (const rule of rules) {
			const result = await auth.checkRateLimit({
				scope: rule.scope,
				keyHash: hashWithPepper(rule.value, config.rateLimitPepper),
				limit: rule.limit,
				windowSeconds: 60
			});
			if (!result.allowed) {
				return fail(429, {
					message: `Terlalu banyak percobaan. Coba lagi dalam ${result.retryAfter} detik.`
				});
			}
		}

		const issued = await auth.loginWithPassword({
			...parsed.data,
			userAgent: request.headers.get('user-agent') ?? '',
			allowDemo: config.demoLoginEnabled
		});
		if (!issued) return fail(401, { message: 'Email atau kata sandi salah.' });

		const previous = readSessionToken(cookies, locals.secureCookies);
		if (previous) await auth.revokeSession(previous);
		setSessionCookie(cookies, locals.secureCookies, issued);
		redirect(303, '/');
	}
};
