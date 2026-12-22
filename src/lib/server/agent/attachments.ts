import { sql } from 'drizzle-orm';
import { uploadLimits } from '../../studio/templates.js';
import type { Database } from '../db/context.js';
import { maxAttachmentBytes, maxAttachmentsPerRun, maxAttachmentsTotalBytes } from './limits.js';

export type AgentAttachmentInput = { name: string; mime: string; bytes: Buffer };
export type AttachmentValidation =
	{ ok: true; items: AgentAttachmentInput[] } | { ok: false; message: string };

const startsWith = (bytes: Buffer, signature: number[], offset = 0) =>
	signature.every((value, index) => bytes[offset + index] === value);

function imageMime(bytes: Buffer) {
	if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return 'image/png';
	if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
	if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8))
		return 'image/webp';
	return null;
}

function textMime(name: string, bytes: Buffer) {
	if (!/\.(csv|txt)$/i.test(name) || bytes.includes(0)) return null;
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
	return name.toLowerCase().endsWith('.csv') ? 'text/csv' : 'text/plain';
}

const cleanName = (name: string) => name.split(/[\\/]/).pop()!.trim().slice(0, 200);

export async function validateAttachments(files: File[]): Promise<AttachmentValidation> {
	const present = files.filter((file) => file.size > 0);
	if (present.length > maxAttachmentsPerRun) {
		return { ok: false, message: `Maksimal ${maxAttachmentsPerRun} lampiran per pesan.` };
	}
	if (present.reduce((sum, file) => sum + file.size, 0) > maxAttachmentsTotalBytes) {
		return { ok: false, message: 'Total lampiran melebihi 4 MB.' };
	}
	const items: AgentAttachmentInput[] = [];
	for (const file of present) {
		const name = cleanName(file.name);
		if (!name) return { ok: false, message: 'Nama berkas tidak valid.' };
		if (file.size > maxAttachmentBytes) {
			return { ok: false, message: `${name} melebihi 2 MB.` };
		}
		const bytes = Buffer.from(await file.arrayBuffer());
		const mime = imageMime(bytes) ?? textMime(name, bytes);
		if (!mime) {
			return { ok: false, message: `${name}: hanya foto JPG, PNG, WebP atau berkas CSV, TXT.` };
		}
		items.push({ name, mime, bytes });
	}
	return { ok: true, items };
}

export async function attachFiles(db: Database, runId: string, items: AgentAttachmentInput[]) {
	for (const item of items) {
		await db.execute(
			sql`SELECT attach_agent_file(${runId}::uuid, ${item.name}, ${item.mime}, ${item.bytes})`
		);
	}
}

const galleryRefusals: Record<string, string> = {
	NA301: 'ukurannya lebih dari 2 MB',
	NA302: 'formatnya bukan PNG, JPEG, atau WebP',
	NA303: 'galeri penuh'
};

export async function copyImagesToStudio(db: Database, items: AgentAttachmentInput[]) {
	const notes: string[] = [];
	for (const item of items) {
		if (!item.mime.startsWith('image/')) continue;
		await db.execute(sql`SAVEPOINT studio_attachment`);
		try {
			const res = await db.execute<{ id: string }>(
				sql`SELECT store_poster_upload(${item.name}, ${item.mime}, ${item.bytes}, ${uploadLimits.maxFilesPerWorkspace}) AS id`
			);
			await db.execute(sql`RELEASE SAVEPOINT studio_attachment`);
			notes.push(`[Foto "${item.name}" ada di galeri Studio: fileId=${res.rows[0].id}]`);
		} catch (err) {
			await db.execute(sql`ROLLBACK TO SAVEPOINT studio_attachment`);
			const failure = err as { code?: string; cause?: { code?: string } };
			const reason = galleryRefusals[failure.code ?? failure.cause?.code ?? ''];
			if (!reason) throw err;
			notes.push(`[Foto "${item.name}" tidak masuk galeri Studio karena ${reason}]`);
		}
	}
	return notes;
}
