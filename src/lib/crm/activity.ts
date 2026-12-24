import {
	isValidChannelValue,
	normalizeChannelValue,
	type ChannelKind
} from '../contact-channels.js';

export const manualActivityKinds = ['catatan', 'panggilan'] as const;
export const activityKinds = [...manualActivityKinds, 'tahap', 'status', 'tugas'] as const;
export type ActivityKind = (typeof activityKinds)[number];

export const activityKindLabels: Record<ActivityKind, string> = {
	catatan: 'Catatan',
	panggilan: 'Panggilan',
	tahap: 'Tahap deal',
	status: 'Status',
	tugas: 'Tugas'
};

export const messageDirections = ['masuk', 'keluar'] as const;
export type MessageDirection = (typeof messageDirections)[number];
export const messageDirectionLabels: Record<MessageDirection, string> = {
	masuk: 'Masuk',
	keluar: 'Keluar'
};

export const taskPriorities = ['rendah', 'sedang', 'tinggi'] as const;
export type TaskPriority = (typeof taskPriorities)[number];
export const taskPriorityLabels: Record<TaskPriority, string> = {
	rendah: 'Rendah',
	sedang: 'Sedang',
	tinggi: 'Tinggi'
};

export const taskStatuses = ['terbuka', 'selesai', 'dibatalkan'] as const;
export type TaskStatus = (typeof taskStatuses)[number];
export const taskStatusLabels: Record<TaskStatus, string> = {
	terbuka: 'Terbuka',
	selesai: 'Selesai',
	dibatalkan: 'Dibatalkan'
};

export const conversationStatuses = ['terbuka', 'selesai'] as const;
export type ConversationStatus = (typeof conversationStatuses)[number];

export const maxTagsPerPerson = 10;
export const maxTagsPerWorkspace = 200;

export function normalizePeer(channel: ChannelKind, raw: string) {
	const value = normalizeChannelValue(channel, raw);
	return isValidChannelValue(channel, value) ? value : null;
}

export function normalizeTagName(raw: string) {
	return raw.trim().replace(/\s+/g, ' ');
}
