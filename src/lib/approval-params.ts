export type ParamRow = { label: string; value: string; long: boolean };

const maxInline = 160;
const maxLong = 5000;
const maxPreviewItems = 3;

const sendLabels: Record<string, Record<string, string>> = {
	'gmail.send': {
		to: 'Kepada',
		contactId: 'Kontak (ID)',
		channelId: 'Kanal (ID)',
		cc: 'Cc',
		subject: 'Subjek',
		body: 'Isi email'
	},
	'whatsapp.send': {
		toNumber: 'Nomor tujuan',
		contactId: 'Kontak (ID)',
		channelId: 'Kanal (ID)',
		message: 'Isi pesan',
		phoneNumberId: 'ID nomor'
	}
};

const longKeys = new Set(['body', 'message']);

function clip(value: string, max: number) {
	return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function short(value: unknown): string {
	if (value === null || value === undefined) return '-';
	if (typeof value === 'string') return clip(value, maxInline);
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	return clip(JSON.stringify(value), maxInline);
}

function compact(value: unknown): string {
	if (!Array.isArray(value)) return short(value);
	const preview = value.slice(0, maxPreviewItems).map(short).join(', ');
	return value.length > maxPreviewItems
		? `${value.length} item: ${preview}, …`
		: `${value.length} item: ${preview}`;
}

export function describeParams(actionType: string, params: unknown): ParamRow[] {
	if (!params || typeof params !== 'object' || Array.isArray(params)) return [];
	const entries = Object.entries(params as Record<string, unknown>).filter(
		([, value]) => value !== undefined && value !== null && value !== ''
	);
	const labels = sendLabels[actionType];
	if (labels) {
		return entries.map(([key, value]) => ({
			label: labels[key] ?? key,
			value: typeof value === 'string' ? clip(value, maxLong) : short(value),
			long: longKeys.has(key)
		}));
	}
	return entries.map(([key, value]) => ({ label: key, value: compact(value), long: false }));
}
