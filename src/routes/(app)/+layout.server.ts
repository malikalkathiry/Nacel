import { pendingApprovalCount } from '#lib/server/gateway/read.js';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => {
	const session = locals.session!;
	return {
		account: {
			email: session.email,
			name: session.userName,
			workspaceName: session.workspaceName,
			isDemo: session.isDemo
		},
		pendingApprovals: await locals.withWorkspace(pendingApprovalCount)
	};
};
