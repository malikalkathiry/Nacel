import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { approvalsOverview } from '#lib/server/gateway/read.js';
import {
	cancelProposal,
	decideAndExecute,
	retryProposal,
	setAgentPaused
} from '#lib/server/gateway/service.js';
import type { Actions, PageServerLoad } from './$types';

const decision = z.object({
	proposalId: z.uuid(),
	payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
	decision: z.enum(['setuju', 'tolak']),
	reason: z.string().trim().max(300).optional()
});

export const load: PageServerLoad = ({ locals }) => locals.withWorkspace(approvalsOverview);

export const actions: Actions = {
	decide: async ({ request, locals }) => {
		const parsed = decision.safeParse(Object.fromEntries(await request.formData()));
		if (!parsed.success) return fail(400, { message: 'Permintaan tidak valid.' });
		const session = locals.session!;
		const outcome = await decideAndExecute(
			locals.withWorkspace,
			{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
			parsed.data
		);
		if (outcome.kind === 'rejected') return fail(409, { message: outcome.message });
		if (outcome.kind === 'failed') {
			return fail(422, { message: outcome.proposal.error ?? 'Aksi gagal dijalankan.' });
		}
		return { done: outcome.kind };
	},
	cancel: async ({ request, locals }) => {
		const parsed = z.uuid().safeParse((await request.formData()).get('proposalId'));
		if (!parsed.success) return fail(400, { message: 'Permintaan tidak valid.' });
		const session = locals.session!;
		const outcome = await locals.withWorkspace((db) =>
			cancelProposal(
				db,
				{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
				parsed.data
			)
		);
		if (outcome.kind === 'rejected') return fail(409, { message: outcome.message });
		return { done: 'dibatalkan' };
	},
	retry: async ({ request, locals }) => {
		const parsed = z.uuid().safeParse((await request.formData()).get('proposalId'));
		if (!parsed.success) return fail(400, { message: 'Permintaan tidak valid.' });
		const session = locals.session!;
		const outcome = await locals.withWorkspace((db) =>
			retryProposal(
				db,
				{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
				parsed.data
			)
		);
		if (outcome.kind === 'rejected') return fail(409, { message: outcome.message });
		if (outcome.kind === 'failed') {
			return fail(422, { message: outcome.proposal.error ?? 'Aksi gagal dijalankan.' });
		}
		return { done: outcome.kind };
	},
	pause: async ({ request, locals }) => {
		const paused = (await request.formData()).get('paused') === 'true';
		const session = locals.session!;
		await locals.withWorkspace((db) =>
			setAgentPaused(
				db,
				{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
				paused
			)
		);
		return { done: paused ? 'dijeda' : 'dilanjutkan' };
	}
};
