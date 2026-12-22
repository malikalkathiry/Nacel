import { fail } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { readSessionToken } from '#lib/server/auth/cookie.js';
import { auth } from '#lib/server/auth/gateway.js';
import { hashWithPepper } from '#lib/server/auth/tokens.js';
import { config } from '#lib/server/config.js';
import { workspaces } from '#lib/server/db/schema.js';
import type { Actions } from './$types';

const nameSchema = z.object({ name: z.string().trim().min(1).max(120) });
const workspaceNameSchema = z.object({ workspaceName: z.string().trim().min(1).max(120) });
const passwordSchema = z.object({
	currentPassword: z.string().min(1).max(256),
	newPassword: z.string().min(10).max(256)
});

export const actions: Actions = {
	renameWorkspace: async ({ request, locals }) => {
		const session = locals.session!;
		const parsed = workspaceNameSchema.safeParse(Object.fromEntries(await request.formData()));
		if (!parsed.success) {
			return fail(400, { workspaceRename: 'Tulis nama usaha 1 sampai 120 karakter.' });
		}
		await locals.withWorkspace((db) =>
			db
				.update(workspaces)
				.set({ name: parsed.data.workspaceName })
				.where(eq(workspaces.id, session.workspaceId))
		);
		return { workspaceRenamed: true };
	},
	rename: async ({ request, locals }) => {
		const session = locals.session!;
		if (session.isDemo) return fail(403, { rename: 'Akun demo tidak bisa diubah.' });
		const parsed = nameSchema.safeParse(Object.fromEntries(await request.formData()));
		if (!parsed.success) return fail(400, { rename: 'Tulis nama 1 sampai 120 karakter.' });
		await auth.renameUser(session.userId, parsed.data.name);
		return { renamed: true };
	},
	password: async ({ request, locals, cookies }) => {
		const session = locals.session!;
		if (session.isDemo) return fail(403, { password: 'Akun demo tidak memakai kata sandi.' });
		const parsed = passwordSchema.safeParse(Object.fromEntries(await request.formData()));
		if (!parsed.success) {
			return fail(400, { password: 'Kata sandi baru minimal 10 karakter.' });
		}
		if (parsed.data.newPassword === parsed.data.currentPassword) {
			return fail(400, { password: 'Kata sandi baru harus berbeda dari yang lama.' });
		}
		const limit = await auth.checkRateLimit({
			scope: 'password-change',
			keyHash: hashWithPepper(session.userId, config.rateLimitPepper),
			limit: 5,
			windowSeconds: 900
		});
		if (!limit.allowed) {
			return fail(429, { password: `Terlalu sering. Coba lagi dalam ${limit.retryAfter} detik.` });
		}
		const result = await auth.changePassword({
			userId: session.userId,
			currentPassword: parsed.data.currentPassword,
			newPassword: parsed.data.newPassword,
			keepSessionToken: readSessionToken(cookies, locals.secureCookies) ?? ''
		});
		if (result === 'wrong_password') return fail(400, { password: 'Kata sandi saat ini salah.' });
		if (result === 'no_password')
			return fail(400, { password: 'Akun ini tidak memakai kata sandi.' });
		return { passwordChanged: true };
	}
};
