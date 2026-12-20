import { datePattern, isRealDate, shiftDate } from '../shift/times.js';

export const socialPlatforms = ['facebook', 'instagram', 'threads', 'tiktok'] as const;
export type SocialPlatform = (typeof socialPlatforms)[number];

export const socialPlatformLabels: Record<SocialPlatform, string> = {
	facebook: 'Facebook',
	instagram: 'Instagram',
	threads: 'Threads',
	tiktok: 'TikTok'
};

export function requiresPageSelection(platform: SocialPlatform) {
	return platform === 'facebook' || platform === 'instagram';
}

export const socialChannelStatuses = [
	'aktif',
	'nonaktif',
	'perlu_sambung_ulang',
	'pilih_halaman'
] as const;
export type SocialChannelStatus = (typeof socialChannelStatuses)[number];

export const socialChannelSettableStatuses = ['aktif', 'nonaktif', 'perlu_sambung_ulang'] as const;
export type SocialChannelSettableStatus = (typeof socialChannelSettableStatuses)[number];

export const socialChannelStatusLabels: Record<SocialChannelStatus, string> = {
	aktif: 'Aktif',
	nonaktif: 'Nonaktif',
	perlu_sambung_ulang: 'Perlu disambung ulang',
	pilih_halaman: 'Pilih Page'
};

export const socialChannelStatusClasses: Record<SocialChannelStatus, string> = {
	aktif: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	nonaktif: 'bg-muted text-muted-foreground',
	perlu_sambung_ulang: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	pilih_halaman: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
};

export const socialPostStatuses = [
	'draf',
	'terjadwal',
	'terbit',
	'gagal',
	'kedaluwarsa',
	'dibatalkan'
] as const;
export type SocialPostStatus = (typeof socialPostStatuses)[number];

export const socialPostStatusLabels: Record<SocialPostStatus, string> = {
	draf: 'Draf',
	terjadwal: 'Terjadwal',
	terbit: 'Terbit',
	gagal: 'Gagal',
	kedaluwarsa: 'Kedaluwarsa',
	dibatalkan: 'Dibatalkan'
};

export const socialPostStatusClasses: Record<SocialPostStatus, string> = {
	draf: 'bg-muted text-muted-foreground',
	terjadwal: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
	terbit: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	gagal: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
	kedaluwarsa: 'bg-muted text-muted-foreground',
	dibatalkan: 'bg-muted text-muted-foreground'
};

const weekdayShorts = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

export function weekStartMonday(dateIso: string) {
	const day = new Date(`${dateIso}T00:00:00Z`).getUTCDay();
	const offset = day === 0 ? -6 : 1 - day;
	return shiftDate(dateIso, offset);
}

export function weekDays(mondayIso: string) {
	return Array.from({ length: 7 }, (_, index) => {
		const date = shiftDate(mondayIso, index);
		const parsed = new Date(`${date}T00:00:00Z`);
		return {
			date,
			weekdayShort: weekdayShorts[parsed.getUTCDay()],
			dayNumber: parsed.getUTCDate()
		};
	});
}

export function formatShortDate(dateIso: string) {
	return new Intl.DateTimeFormat('id-ID', {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		timeZone: 'UTC'
	}).format(new Date(`${dateIso}T00:00:00Z`));
}

export function toJakartaDateKey(value: Date | string) {
	return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(value));
}

export function toJakartaDatetimeLocal(value: Date | string | null | undefined) {
	if (!value) return '';
	const parts = new Intl.DateTimeFormat('en-GB', {
		timeZone: 'Asia/Jakarta',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		hour12: false
	}).formatToParts(new Date(value));
	const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
	return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

export function parseJakartaDatetimeLocal(raw: string | undefined) {
	const trimmed = raw?.trim();
	if (!trimmed) return undefined;
	const localMatch = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(trimmed);
	if (localMatch) {
		const [, day, hour, minute] = localMatch;
		if (!datePattern.test(day) || !isRealDate(day)) return 'INVALID';
		return `${day}T${hour}:${minute}:00+07:00`;
	}
	const parsed = Date.parse(trimmed);
	return Number.isNaN(parsed) ? 'INVALID' : new Date(parsed).toISOString();
}
