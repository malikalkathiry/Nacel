import { fail, type ActionFailure } from '@sveltejs/kit';
import { z } from 'zod';
import type { Session } from '../auth/service.js';
import { submitProposal, type WithWorkspace } from './service.js';

const decimalFields = new Set(['minStock', 'reorderQty', 'qty', 'minQty']);

export function formParams(data: FormData) {
	const params: Record<string, string> = {};
	for (const [key, raw] of data.entries()) {
		if (typeof raw !== 'string') continue;
		const value = raw.trim();
		if (!value) continue;
		params[key] = decimalFields.has(key) ? value.replace(',', '.') : value;
	}
	return params;
}

export function normalizePhone(value: string) {
	const digits = value.replace(/[\s\-().]/g, '');
	if (digits.startsWith('+')) return digits;
	if (digits.startsWith('62')) return `+${digits}`;
	if (digits.startsWith('0')) return `+62${digits.slice(1)}`;
	return digits;
}

export function parseRupiah(value: string) {
	const digits = value
		.trim()
		.replace(/^rp\s*/i, '')
		.replace(/\./g, '');
	return /^\d+$/.test(digits) ? Number(digits) : Number.NaN;
}

export async function runUserAction(
	withWorkspace: WithWorkspace,
	session: Pick<Session, 'userId' | 'workspaceId'>,
	actionType: string,
	idempotencyKey: string,
	params: Record<string, unknown>,
	aliases: Record<string, string> = {}
): Promise<{ done: string } | ActionFailure<{ message: string; fields?: string[] }>> {
	const outcome = await withWorkspace((db) =>
		submitProposal(
			db,
			{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
			{ actionType, params, idempotencyKey, mode: 'direct' }
		)
	);
	if (outcome.kind === 'executed') return { done: outcome.proposal.summary };
	if (outcome.kind === 'rejected') {
		const status = outcome.code === 'invalid_params' ? 400 : 409;
		const fields = outcome.fields?.map((name) => aliases[name] ?? name);
		return fail(status, { message: outcome.message, ...(fields ? { fields } : {}) });
	}
	if (outcome.kind === 'failed') {
		return fail(422, { message: outcome.proposal.error ?? 'Aksi gagal dijalankan.' });
	}
	return fail(409, { message: 'Aksi belum selesai dijalankan.' });
}

export async function handleUserForm(
	event: {
		request: Request;
		locals: {
			session: Pick<Session, 'userId' | 'workspaceId'> | null;
			withWorkspace: WithWorkspace;
		};
	},
	actionType: string,
	shape: (params: Record<string, string>, data: FormData) => Record<string, unknown> = (params) =>
		params,
	aliases: Record<string, string> = {}
) {
	const data = await event.request.formData();
	const key = z.uuid().safeParse(data.get('idempotencyKey'));
	if (!key.success || !event.locals.session)
		return fail(400, { message: 'Permintaan tidak valid.' });
	data.delete('idempotencyKey');
	return runUserAction(
		event.locals.withWorkspace,
		event.locals.session,
		actionType,
		key.data,
		shape(formParams(data), data),
		aliases
	);
}
