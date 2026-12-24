import { sql } from 'drizzle-orm';
import { listContacts, listDeals, listLeads } from '#lib/server/catalog/read.js';
import { crmDetailActions } from '#lib/server/crm/forms.js';
import { listTasks } from '#lib/server/crm/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) =>
	locals.withWorkspace(async (db) => {
		const today = await db.execute<{ today: string }>(sql`SELECT workspace_today()::text AS today`);
		return {
			today: today.rows[0].today,
			open: await listTasks(db, { status: 'terbuka', limit: 200 }),
			done: await listTasks(db, { status: 'selesai', limit: 20 }),
			owners: [
				...(await listContacts(db)).map((row) => ({
					value: `kontak:${row.id}`,
					label: `Kontak · ${row.name}`
				})),
				...(await listLeads(db)).map((row) => ({
					value: `lead:${row.id}`,
					label: `Lead · ${row.name}`
				})),
				...(await listDeals(db)).map((row) => ({
					value: `deal:${row.id}`,
					label: `Deal · ${row.title}`
				}))
			]
		};
	});

const ownerFields = { kontak: 'contactId', lead: 'leadId', deal: 'dealId' } as const;

export const actions: Actions = {
	addTask: (event) =>
		handleUserForm(event, 'crm_task.create', ({ owner, ...rest }) => {
			const [kind, id] = (owner ?? '').split(':');
			const field = ownerFields[kind as keyof typeof ownerFields];
			return { ...rest, ...(field && id ? { [field]: id } : {}) };
		}),
	updateTask: crmDetailActions.updateTask,
	setTaskStatus: crmDetailActions.setTaskStatus
};
