import { crmAttentionCounts } from '#lib/server/crm/read.js';
import { pendingApprovalCount } from '#lib/server/gateway/read.js';
import { workspaceTimezone } from '#lib/server/shift/read.js';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => {
	const session = locals.session!;
	return {
		account: {
			email: session.email,
			name: session.userName,
			workspaceName: session.workspaceName,
			isDemo: session.isDemo,
			mustChangePassword: session.mustChangePassword
		},
		...(await locals.withWorkspace(async (db) => ({
			pendingApprovals: await pendingApprovalCount(db),
			crm: await crmAttentionCounts(db),
			timezone: await workspaceTimezone(db)
		})))
	};
};
