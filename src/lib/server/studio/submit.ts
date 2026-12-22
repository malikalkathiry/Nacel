import { fail } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { findTemplate, uploadLimits } from '#lib/studio/templates.js';
import type { Session } from '../auth/service.js';
import { runUserAction } from '../gateway/form.js';
import type { WithWorkspace } from '../gateway/service.js';

const uploadErrors: Record<string, string> = {
	NA301: 'Ukuran foto harus antara 1 byte dan 2 MB.',
	NA302: 'Foto harus berformat PNG, JPEG, atau WebP.',
	NA303: `Batas ${uploadLimits.maxFilesPerWorkspace} foto unggahan tercapai.`
};

const uploadCode = (error: unknown) => {
	const candidate = error as { code?: string; cause?: { code?: string } };
	return candidate.code ?? candidate.cause?.code ?? '';
};

const field = (data: FormData, name: string) => {
	const value = data.get(name);
	return typeof value === 'string' ? value.trim() : '';
};

type PosterEvent = {
	request: Request;
	locals: {
		session: Pick<Session, 'userId' | 'workspaceId'> | null;
		withWorkspace: WithWorkspace;
	};
};

export async function storePosterUpload(
	withWorkspace: WithWorkspace,
	file: File
): Promise<{ fileId: string } | { message: string }> {
	if (file.size > uploadLimits.maxBytes) return { message: uploadErrors.NA301 };
	const bytes = Buffer.from(await file.arrayBuffer());
	try {
		const result = await withWorkspace((db) =>
			db.execute<{ id: string }>(
				sql`SELECT store_poster_upload(${file.name}, ${file.type}, ${bytes}, ${uploadLimits.maxFilesPerWorkspace}) AS id`
			)
		);
		return { fileId: result.rows[0].id };
	} catch (error) {
		return { message: uploadErrors[uploadCode(error)] ?? 'Foto gagal diunggah.' };
	}
}

export async function handlePosterForm(
	event: PosterEvent,
	actionType: string,
	extra: (data: FormData) => Record<string, unknown> = () => ({})
) {
	const data = await event.request.formData();
	const key = z.uuid().safeParse(data.get('idempotencyKey'));
	const template = findTemplate(field(data, 'templateKey'));
	const { session, withWorkspace } = event.locals;
	if (!key.success || !session || !template) {
		return fail(400, { message: 'Permintaan tidak valid.' });
	}

	let uploadedId = '';
	const file = data.get('foto');
	if (file instanceof File && file.size > 0) {
		const stored = await storePosterUpload(withWorkspace, file);
		if ('message' in stored) return fail(400, { message: stored.message, fields: ['foto'] });
		uploadedId = stored.fileId;
	}

	const slotValues: Record<string, unknown> = {};
	for (const slot of template.slots) {
		if (slot.kind === 'image') {
			const fileId = uploadedId || (data.has('hapusFoto') ? '' : field(data, 'fotoLama'));
			if (fileId) slotValues[slot.key] = { fileId };
			continue;
		}
		const raw = field(data, slot.key);
		if (!raw) continue;
		slotValues[slot.key] = slot.kind === 'price' ? { productId: raw } : raw;
	}

	return runUserAction(withWorkspace, session, actionType, key.data, {
		title: field(data, 'title'),
		templateKey: template.key,
		slotValues,
		...extra(data)
	});
}

export async function handlePosterDeleteAction(event: PosterEvent, routePosterId?: string) {
	const data = await event.request.formData();
	const key = z.uuid().safeParse(data.get('idempotencyKey'));
	const rawPosterId = routePosterId ?? field(data, 'posterId');
	const posterId = z.uuid().safeParse(rawPosterId);
	const expectedVersion = Number(data.get('expectedVersion'));
	const { session, withWorkspace } = event.locals;
	if (
		!key.success ||
		!session ||
		!posterId.success ||
		!Number.isInteger(expectedVersion) ||
		expectedVersion < 1
	) {
		return fail(400, { message: 'Permintaan hapus poster tidak valid.' });
	}
	return runUserAction(withWorkspace, session, 'studio.delete_design', key.data, {
		posterId: posterId.data,
		expectedVersion
	});
}
