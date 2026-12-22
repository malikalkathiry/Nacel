import { error, fail, redirect } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { wakeWorker } from '#lib/server/agent/enqueue.js';
import { getPoster, listPosterUploads, listPriceableProducts } from '#lib/server/catalog/read.js';
import { config } from '#lib/server/config.js';
import { handleUserForm, runUserAction } from '#lib/server/gateway/form.js';
import { submitProposal } from '#lib/server/gateway/service.js';
import { handlePosterDeleteAction, handlePosterForm } from '#lib/server/studio/submit.js';
import { validateStudioScene } from '#lib/studio/scene.js';
import { findTemplate, uploadLimits } from '#lib/studio/templates.js';
import type { Actions, PageServerLoad } from './$types';

const uploadErrors: Record<string, string> = {
	NA301: 'Ukuran foto harus antara 1 byte dan 2 MB.',
	NA302: 'Foto harus berformat PNG, JPEG, atau WebP.',
	NA303: `Batas ${uploadLimits.maxFilesPerWorkspace} foto unggahan tercapai.`
};

const isVersionConflict = (message: string | null | undefined) =>
	!!message && /Versi desain sudah berubah|Konflik versi/.test(message);

const pgCode = (err: unknown) => {
	const candidate = err as { code?: string; cause?: { code?: string } };
	return candidate.code ?? candidate.cause?.code ?? '';
};

export const load: PageServerLoad = async ({ locals, params, depends }) => {
	depends('studio:detail');
	if (!z.uuid().safeParse(params.id).success) error(404, 'Poster tidak ditemukan');
	const poster = await locals.withWorkspace((db) => getPoster(db, params.id));
	const template = poster ? (findTemplate(poster.templateKey) ?? null) : null;
	if (!poster || (!poster.scene && !template)) error(404, 'Poster tidak ditemukan');
	if (poster.status === 'antre') wakeWorker(config.workerWakeUrl);
	return {
		poster,
		template,
		products: await locals.withWorkspace(listPriceableProducts),
		uploads: await locals.withWorkspace((db) => listPosterUploads(db, 30))
	};
};

export const actions: Actions = {
	simpanScene: async ({ request, locals, params }) => {
		const data = await request.formData();
		const key = z.uuid().safeParse(data.get('idempotencyKey'));
		const session = locals.session;
		if (!key.success || !session || !z.uuid().safeParse(params.id).success) {
			return fail(400, { message: 'Permintaan tidak valid.' });
		}
		const expectedVersion = Number(data.get('expectedVersion'));
		const rawScene = data.get('scene');
		const rawTitle = data.get('title');
		if (!Number.isInteger(expectedVersion) || expectedVersion < 1 || typeof rawScene !== 'string') {
			return fail(400, { message: 'Data scene tidak lengkap.' });
		}
		let parsedJson: unknown;
		try {
			parsedJson = JSON.parse(rawScene);
		} catch {
			return fail(400, { message: 'Format scene JSON tidak valid.' });
		}
		const checked = validateStudioScene(parsedJson);
		if (!checked.ok) {
			return fail(400, { message: checked.error });
		}
		const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : undefined;
		const outcome = await locals.withWorkspace((db) =>
			submitProposal(
				db,
				{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
				{
					actionType: 'studio.apply_ops',
					params: {
						posterId: params.id,
						expectedVersion,
						ops: [{ op: 'replace_scene', scene: checked.scene }],
						...(title ? { title } : {})
					},
					idempotencyKey: key.data,
					mode: 'direct'
				}
			)
		);
		if (outcome.kind === 'executed') {
			const res = outcome.proposal.result as {
				after?: { posterId?: string; version?: number };
			} | null;
			const after = res?.after;
			return {
				done: outcome.proposal.summary,
				revisionId: after?.posterId ?? null,
				version: after?.version ?? expectedVersion + 1
			};
		}
		if (outcome.kind === 'rejected') {
			return fail(outcome.code === 'invalid_params' ? 400 : 409, {
				message: outcome.message,
				conflict: outcome.code === 'stale'
			});
		}
		if (outcome.kind === 'failed') {
			return fail(422, {
				message: outcome.proposal.error ?? 'Gagal menyimpan scene.',
				conflict: isVersionConflict(outcome.proposal.error)
			});
		}
		return fail(409, { message: 'Penyimpanan scene belum selesai.' });
	},
	simpanSalinan: async ({ request, locals }) => {
		const data = await request.formData();
		const key = z.uuid().safeParse(data.get('idempotencyKey'));
		const session = locals.session;
		const rawScene = data.get('scene');
		const rawTitle = data.get('title');
		if (!key.success || !session || typeof rawScene !== 'string' || typeof rawTitle !== 'string') {
			return fail(400, { message: 'Permintaan tidak valid.' });
		}
		let parsedJson: unknown;
		try {
			parsedJson = JSON.parse(rawScene);
		} catch {
			return fail(400, { message: 'Format scene JSON tidak valid.' });
		}
		const checked = validateStudioScene(parsedJson);
		if (!checked.ok) return fail(400, { message: checked.error });
		const outcome = await locals.withWorkspace((db) =>
			submitProposal(
				db,
				{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
				{
					actionType: 'studio.create_design',
					params: {
						title: rawTitle.trim().slice(0, 120) || 'Salinan desain',
						width: checked.scene.width,
						height: checked.scene.height,
						ops: [{ op: 'replace_scene', scene: checked.scene }]
					},
					idempotencyKey: key.data,
					mode: 'direct'
				}
			)
		);
		if (outcome.kind === 'executed') {
			return { posterId: (outcome.proposal.result as { entityId: string }).entityId };
		}
		if (outcome.kind === 'rejected') return fail(409, { message: outcome.message });
		if (outcome.kind === 'failed') {
			return fail(422, { message: outcome.proposal.error ?? 'Gagal menyimpan salinan desain.' });
		}
		return fail(409, { message: 'Salinan belum tersimpan.' });
	},
	renderScene: async ({ request, locals, params }) => {
		const data = await request.formData();
		const key = z.uuid().safeParse(data.get('idempotencyKey'));
		const session = locals.session;
		const expectedVersion = Number(data.get('expectedVersion'));
		if (
			!key.success ||
			!session ||
			!z.uuid().safeParse(params.id).success ||
			!Number.isInteger(expectedVersion) ||
			expectedVersion < 1
		) {
			return fail(400, { message: 'Permintaan render tidak valid.' });
		}
		const result = await runUserAction(locals.withWorkspace, session, 'studio.render', key.data, {
			posterId: params.id,
			expectedVersion
		});
		wakeWorker(config.workerWakeUrl, true);
		return result;
	},
	unggahFoto: async ({ request, locals }) => {
		const data = await request.formData();
		const session = locals.session;
		const file = data.get('foto');
		if (!session || !(file instanceof File) || file.size === 0) {
			return fail(400, { message: 'Pilih berkas foto PNG, JPEG, atau WebP.' });
		}
		if (file.size > uploadLimits.maxBytes) {
			return fail(400, { message: uploadErrors.NA301 });
		}
		const bytes = Buffer.from(await file.arrayBuffer());
		try {
			const res = await locals.withWorkspace((db) =>
				db.execute<{ id: string }>(
					sql`SELECT store_poster_upload(${file.name}, ${file.type}, ${bytes}, ${uploadLimits.maxFilesPerWorkspace}) AS id`
				)
			);
			return { done: 'Foto diunggah ke galeri Studio.', uploadedId: res.rows[0].id };
		} catch (err) {
			return fail(400, { message: uploadErrors[pgCode(err)] ?? 'Foto gagal diunggah.' });
		}
	},
	ubah: (event) =>
		handlePosterForm(event, 'poster.update_slots', (data) => ({
			posterId: event.params.id,
			version: Number(data.get('version'))
		})),
	ambilCanva: (event) =>
		handleUserForm(event, 'studio.canva_sync', () => ({ posterId: event.params.id })),
	setujui: (event) =>
		handleUserForm(event, 'poster.approve', ({ version }) => ({
			posterId: event.params.id,
			version: Number(version)
		})),
	salinKanvas: async ({ request, locals, params }) => {
		const data = await request.formData();
		const session = locals.session;
		if (!session || !z.uuid().safeParse(params.id).success) {
			return fail(400, { message: 'Permintaan tidak valid.' });
		}
		const rawKey = data.get('idempotencyKey');
		const idempotencyKey =
			typeof rawKey === 'string' && z.uuid().safeParse(rawKey).success
				? rawKey
				: crypto.randomUUID();
		const outcome = await locals.withWorkspace((db) =>
			submitProposal(
				db,
				{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
				{
					actionType: 'studio.from_legacy',
					params: { posterId: params.id },
					idempotencyKey,
					mode: 'direct'
				}
			)
		);
		if (outcome.kind === 'executed') {
			const res = outcome.proposal.result as { entityId?: string } | null;
			if (res?.entityId) {
				redirect(303, `/studio/${res.entityId}`);
			}
		}
		if (outcome.kind === 'rejected') {
			return fail(outcome.code === 'invalid_params' ? 400 : 409, { message: outcome.message });
		}
		if (outcome.kind === 'failed') {
			return fail(422, { message: outcome.proposal.error ?? 'Gagal menyalin ke editor kanvas.' });
		}
		return fail(409, { message: 'Penyalinan menunggu persetujuan.' });
	},
	hapus: (event) => handlePosterDeleteAction(event, event.params.id)
};
