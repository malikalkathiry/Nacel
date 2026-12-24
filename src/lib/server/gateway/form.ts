import { fail, type ActionFailure } from '@sveltejs/kit';
import { z } from 'zod';
import {
	extraChannelKinds,
	normalizeChannelValue,
	normalizePhone
} from '../../contact-channels.js';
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

export { normalizePhone };

export function channelParams(params: Record<string, string>) {
	const channels: Record<string, string | null> = {};
	for (const kind of extraChannelKinds) {
		const next = params[kind] ? normalizeChannelValue(kind, params[kind]) : null;
		const before = params[`${kind}Before`] ?? null;
		if (next !== before) channels[kind] = next;
	}
	return channels;
}

export function sourceParam(params: Record<string, string>) {
	if ((params.source ?? '') === (params.sourceBefore ?? '')) return {};
	return { source: params.source ?? null };
}

export function withoutPersonInputs(params: Record<string, string>) {
	return Object.fromEntries(
		Object.entries(params).filter(
			([key]) =>
				key !== 'source' &&
				key !== 'sourceBefore' &&
				!extraChannelKinds.some((kind) => key === kind || key === `${kind}Before`)
		)
	);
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
