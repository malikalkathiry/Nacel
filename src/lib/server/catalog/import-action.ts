import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import type { Session } from '../auth/service.js';
import { submitProposal, type WithWorkspace } from '../gateway/service.js';

const importBodySchema = z
	.object({
		duplicateMode: z.enum(['skip', 'update']),
		rows: z.array(z.record(z.string(), z.unknown())).min(1).max(500)
	})
	.strict();

export async function handleCatalogImportAction(
	event: {
		request: Request;
		locals: {
			session: Pick<Session, 'userId' | 'workspaceId'> | null;
			withWorkspace: WithWorkspace;
		};
	},
	actionType: 'catalog.import_products' | 'catalog.import_suppliers'
) {
	const data = await event.request.formData();
	const key = z.uuid().safeParse(data.get('idempotencyKey'));
	const rawPayload = data.get('payload');
	const session = event.locals.session;
	if (!key.success || !session || typeof rawPayload !== 'string') {
		return fail(400, { message: 'Permintaan impor CSV tidak valid.' });
	}

	let decoded: unknown;
	try {
		decoded = JSON.parse(rawPayload);
	} catch {
		return fail(400, { message: 'Data impor CSV tidak dapat dibaca.' });
	}

	const checked = importBodySchema.safeParse(decoded);
	if (!checked.success) {
		return fail(400, { message: 'Isi baris impor CSV tidak valid atau melebihi batas 500 baris.' });
	}

	const outcome = await event.locals.withWorkspace((db) =>
		submitProposal(
			db,
			{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
			{
				actionType,
				params: checked.data,
				idempotencyKey: key.data,
				mode: 'direct'
			}
		)
	);

	if (outcome.kind === 'executed') {
		const res = outcome.proposal.result as { after?: unknown } | null;
		return {
			done: outcome.proposal.summary,
			importSummary: res?.after ?? null
		};
	}
	if (outcome.kind === 'rejected') {
		return fail(outcome.code === 'invalid_params' ? 400 : 409, { message: outcome.message });
	}
	if (outcome.kind === 'failed') {
		return fail(422, { message: outcome.proposal.error ?? 'Impor CSV gagal dijalankan.' });
	}
	return fail(409, { message: 'Impor CSV menunggu persetujuan.' });
}
