import { fail } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	attachFiles,
	copyImagesToStudio,
	validateAttachments
} from '#lib/server/agent/attachments.js';
import {
	enqueueRun,
	stopWorkspaceRuns,
	wakeWorker,
	type EnqueueRefusal
} from '#lib/server/agent/enqueue.js';
import { promptMaxLength } from '#lib/server/agent/limits.js';
import { chatState } from '#lib/server/agent/read.js';
import { auth } from '#lib/server/auth/gateway.js';
import { hashWithPepper } from '#lib/server/auth/tokens.js';
import { config } from '#lib/server/config.js';
import type { Actions, PageServerLoad } from './$types';

const refusalMessages: Record<EnqueueRefusal, string> = {
	agent_paused: 'Agen sedang dijeda. Lanjutkan agen di halaman Persetujuan untuk memakai chat.',
	circuit_open:
		'Batas pemakaian layanan AI sedang penuh. Stok, PO, Persetujuan, dan Audit tetap berfungsi. Coba lagi beberapa menit lagi.',
	workspace_quota: 'Batas pesan agen harian untuk usaha ini sudah tercapai. Coba lagi besok.',
	global_quota: 'Batas pemakaian agen harian layanan ini sudah tercapai. Coba lagi besok.',
	invalid_prompt: `Tulis pesan 1 sampai ${promptMaxLength} karakter.`,
	thread_not_found: 'Percakapan tidak ditemukan. Muat ulang halaman.',
	forbidden: 'Kamu tidak punya akses ke chat agen di usaha ini.',
	run_active: 'Agen masih mengerjakan pesan sebelumnya. Tunggu sampai selesai.'
};

const message = z.object({
	prompt: z.string().trim().min(1).max(promptMaxLength),
	threadId: z.uuid().optional()
});

export const load: PageServerLoad = ({ locals, depends, url }) => {
	depends('app:agen');
	wakeWorker(config.workerWakeUrl);
	const session = locals.session!;
	return locals.withWorkspace((db) =>
		chatState(db, session.userId, url.searchParams.get('thread'))
	);
};

export const actions: Actions = {
	send: async ({ request, locals }) => {
		if (!config.agentEnabled) {
			return fail(503, { message: 'Agen sedang dimatikan oleh pengelola layanan.' });
		}
		const formData = await request.formData();
		const form = Object.fromEntries(formData);
		const parsed = message.safeParse({ ...form, threadId: form.threadId || undefined });
		if (!parsed.success) return fail(400, { message: refusalMessages.invalid_prompt });
		const attachments = await validateAttachments(
			formData.getAll('files').filter((value): value is File => value instanceof File)
		);
		if (!attachments.ok) return fail(400, { message: attachments.message });

		const session = locals.session!;
		const limit = await auth.checkRateLimit({
			scope: 'agent-send',
			keyHash: hashWithPepper(session.workspaceId, config.rateLimitPepper),
			limit: 6,
			windowSeconds: 60
		});
		if (!limit.allowed) {
			return fail(429, { message: `Terlalu cepat. Coba lagi dalam ${limit.retryAfter} detik.` });
		}

		const result = await locals.withWorkspace(async (db) => {
			await db.execute(sql`SAVEPOINT agent_send`);
			const studioNotes = await copyImagesToStudio(db, attachments.items);
			const enqueued = await enqueueRun(db, {
				workspaceId: session.workspaceId,
				userId: session.userId,
				threadId: parsed.data.threadId ?? null,
				prompt: [parsed.data.prompt, ...studioNotes].join('\n'),
				workspaceDailyLimit: config.agentDailyLimitWorkspace,
				globalDailyLimit: config.agentDailyLimitGlobal
			});
			if (!enqueued.ok) {
				await db.execute(sql`ROLLBACK TO SAVEPOINT agent_send`);
				return enqueued;
			}
			await attachFiles(db, enqueued.runId, attachments.items);
			await db.execute(sql`RELEASE SAVEPOINT agent_send`);
			return enqueued;
		});
		if (!result.ok) return fail(409, { message: refusalMessages[result.reason] });
		wakeWorker(config.workerWakeUrl, true);
		return { queued: true };
	},
	stop: async ({ locals }) => {
		await locals.withWorkspace((db) => stopWorkspaceRuns(db));
		return { stopped: true };
	},
	hide: async ({ request, locals }) => {
		const form = await request.formData();
		const parsed = z
			.object({ threadId: z.uuid().optional() })
			.safeParse({ threadId: form.get('threadId') || undefined });
		if (!parsed.success) return fail(400, { message: 'Percakapan tidak valid.' });
		const session = locals.session!;
		try {
			await locals.withWorkspace((db) =>
				db.execute(
					sql`SELECT hide_agent_threads(${session.userId}::uuid, ${parsed.data.threadId ?? null}::uuid)`
				)
			);
		} catch {
			return fail(409, { message: 'Riwayat tidak bisa dihapus saat agen masih bekerja.' });
		}
		return { hidden: true };
	}
};
