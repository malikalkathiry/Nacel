import { error, type RequestEvent } from '@sveltejs/kit';
import { handleUserForm } from '../gateway/form.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireId(id: string) {
	if (!uuidPattern.test(id)) error(404, 'Data tidak ditemukan');
	return id;
}

export const crmDetailActions = {
	addActivity: (event: RequestEvent) => handleUserForm(event, 'crm_activity.add'),
	addTask: (event: RequestEvent) => handleUserForm(event, 'crm_task.create'),
	updateTask: (event: RequestEvent) =>
		handleUserForm(
			event,
			'crm_task.update',
			({ taskId, version, title, notes, dueDate, priority }) => ({
				taskId,
				version: Number(version),
				title,
				notes: notes ?? null,
				dueDate: dueDate ?? null,
				priority
			})
		),
	setTaskStatus: (event: RequestEvent) =>
		handleUserForm(event, 'crm_task.set_status', ({ taskId, version, status }) => ({
			taskId,
			version: Number(version),
			status
		})),
	setTags: (event: RequestEvent) =>
		handleUserForm(event, 'crm_tag.set', ({ contactId, leadId, tags }) => ({
			...(contactId ? { contactId } : {}),
			...(leadId ? { leadId } : {}),
			names: (tags ?? '')
				.split(',')
				.map((name) => name.trim())
				.filter(Boolean)
		})),
	logMessage: (event: RequestEvent) => handleUserForm(event, 'crm_message.log')
};
