import { timezoneZone } from '../format.js';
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
	return platform === 'facebook';
}

export const socialOAuthPlatforms = ['facebook', 'instagram', 'threads', 'tiktok'] as const;
export type SocialOAuthPlatform = (typeof socialOAuthPlatforms)[number];

export type SocialOAuthPage = {
	id: string;
	name: string;
	username?: string | null;
};

export function medsosOAuthSecretKind(channelId: string) {
	return `medsos_oauth:${channelId}`;
}

export const oauthDoneMessages: Record<string, string> = {
	tersambung: 'Kanal media sosial berhasil disambungkan lewat OAuth.',
	pilih_halaman: 'Otorisasi OAuth berhasil. Pilih Page bisnis pada langkah berikutnya.'
};

export const oauthErrorMessages: Record<string, string> = {
	dibatalkan: 'Otorisasi OAuth dibatalkan oleh pengguna.',
	belum_dikonfigurasi: 'Penyedia OAuth belum dikonfigurasi pada server.',
	state_tidak_valid: 'Sesi otorisasi OAuth tidak valid, kedaluwarsa, atau sudah dipakai.',
	kode_ganda: 'Kode otorisasi OAuth sudah pernah digunakan.',
	gagal_tukar_token: 'Gagal menukar kode otorisasi dengan penyedia OAuth.',
	akun_belum_aktif:
		'Akun belum aktif di penyedia atau bukan milik workspace ini. Selesaikan proses sambung lalu coba lagi.',
	akun_harus_profesional: 'Ubah akun menjadi Creator atau Business di pengaturan Instagram',
	tidak_ada_halaman: 'Akun yang disambungkan tidak memiliki Page atau akun bisnis aktif.',
	gagal_simpan: 'Gagal menyimpan sambungan kanal media sosial.'
};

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
	'menerbitkan',
	'terbit',
	'gagal',
	'kedaluwarsa',
	'dibatalkan'
] as const;
export type SocialPostStatus = (typeof socialPostStatuses)[number];

export const socialPostStatusLabels: Record<SocialPostStatus, string> = {
	draf: 'Draf',
	terjadwal: 'Terjadwal',
	menerbitkan: 'Menerbitkan',
	terbit: 'Terbit',
	gagal: 'Gagal',
	kedaluwarsa: 'Kedaluwarsa',
	dibatalkan: 'Dibatalkan'
};

export const socialPostStatusClasses: Record<SocialPostStatus, string> = {
	draf: 'bg-muted text-muted-foreground',
	terjadwal: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
	menerbitkan: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	terbit: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	gagal: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
	kedaluwarsa: 'bg-muted text-muted-foreground',
	dibatalkan: 'bg-muted text-muted-foreground'
};

export const socialTargetStatuses = [
	'menunggu',
	'menerbitkan',
	'terbit',
	'gagal',
	'ditarik'
] as const;
export type SocialTargetStatus = (typeof socialTargetStatuses)[number];

export const socialTargetStatusLabels: Record<SocialTargetStatus, string> = {
	menunggu: 'Menunggu',
	menerbitkan: 'Menerbitkan',
	terbit: 'Terbit',
	gagal: 'Gagal',
	ditarik: 'Ditarik'
};

export const socialTargetStatusClasses: Record<SocialTargetStatus, string> = {
	menunggu: 'bg-muted text-muted-foreground',
	menerbitkan: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	terbit: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	gagal: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
	ditarik: 'bg-muted text-muted-foreground'
};

export const platformCaptionLimits: Record<SocialPlatform, number> = {
	facebook: 2200,
	instagram: 2200,
	threads: 500,
	tiktok: 2200
};

const platformsRequiringImage: readonly SocialPlatform[] = ['instagram', 'tiktok'];

export function captionLength(platform: SocialPlatform, caption: string) {
	if (platform !== 'threads') return [...caption].length;
	const encoder = new TextEncoder();
	let total = 0;
	for (const char of caption) {
		total += /\p{Extended_Pictographic}/u.test(char) ? encoder.encode(char).length : 1;
	}
	return total;
}

export function platformRuleError(platform: SocialPlatform, caption: string, hasImage: boolean) {
	const label = socialPlatformLabels[platform];
	const length = captionLength(platform, caption);
	if (length > platformCaptionLimits[platform]) {
		return `Caption untuk ${label} maksimal ${platformCaptionLimits[platform]} karakter (sekarang ${length}).`;
	}
	if (!hasImage && platformsRequiringImage.includes(platform)) {
		return `${label} wajib punya gambar: lampirkan poster Studio yang sudah dirender atau unggah gambar.`;
	}
	return null;
}

const captionLinkPattern =
	/(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|co\.id|id|net|org|link|shop|store)\b/i;

export function captionHasLink(caption: string) {
	return captionLinkPattern.test(caption);
}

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

export function toDateKey(value: Date | string, timeZone = 'Asia/Jakarta') {
	return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(value));
}

export function toDatetimeLocal(
	value: Date | string | null | undefined,
	timeZone = 'Asia/Jakarta'
) {
	if (!value) return '';
	const parts = new Intl.DateTimeFormat('en-GB', {
		timeZone,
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

export function parseDatetimeLocal(raw: string | undefined, timeZone = 'Asia/Jakarta') {
	const trimmed = raw?.trim();
	if (!trimmed) return undefined;
	const localMatch = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(trimmed);
	if (localMatch) {
		const [, day, hour, minute] = localMatch;
		if (!datePattern.test(day) || !isRealDate(day)) return 'INVALID';
		return `${day}T${hour}:${minute}:00${timezoneZone(timeZone).offset}`;
	}
	const parsed = Date.parse(trimmed);
	return Number.isNaN(parsed) ? 'INVALID' : new Date(parsed).toISOString();
}

export type MonitoringCapability = {
	available: boolean;
	missingScopes: string[];
	reason: string | null;
};

export type ChannelMonitoringCapabilities = {
	comments: MonitoringCapability;
	mentions: MonitoringCapability;
	weeklyInsights: MonitoringCapability;
	schedulePosts: MonitoringCapability;
};

export const managedOAuthScopes = ['composio_managed', 'zernio_managed'];

export function parseOAuthScopes(oauthScopes: string | null | undefined): Set<string> {
	if (!oauthScopes) return new Set();
	return new Set(
		oauthScopes
			.split(/[\s,]+/)
			.map((scope) => scope.trim().toLowerCase())
			.filter((scope) => scope.length > 0)
	);
}

export function channelMonitoringCapabilities(channel: {
	platform: SocialPlatform;
	status: SocialChannelStatus;
	hasOAuthToken: boolean;
	oauthScopes: string | null;
}): ChannelMonitoringCapabilities {
	const granted = parseOAuthScopes(channel.oauthScopes);
	const isActiveOAuth = channel.status === 'aktif' && channel.hasOAuthToken;

	const checkScopes = (scopeSets: string[][], requiresWebhook: boolean): MonitoringCapability => {
		if (!isActiveOAuth) {
			const needed = scopeSets[0] ?? [];
			const missing = needed.filter((scope) => !granted.has(scope));
			return {
				available: false,
				missingScopes: missing.length > 0 ? missing : needed,
				reason:
					channel.status === 'pilih_halaman'
						? 'Butuh izin tambahan setelah memilih Page dan sambung OAuth aktif'
						: 'Butuh izin tambahan (kanal belum tersambung aktif)'
			};
		}
		if (requiresWebhook) {
			const needed = scopeSets[0] ?? [];
			const missing = needed.filter((scope) => !granted.has(scope));
			return {
				available: false,
				missingScopes: missing.length > 0 ? missing : needed,
				reason: 'Butuh izin tambahan dan webhook server (belum tersedia)'
			};
		}
		const satisfied = scopeSets.some((required) => required.every((scope) => granted.has(scope)));
		if (!satisfied) {
			const missing = (scopeSets[0] ?? []).filter((scope) => !granted.has(scope));
			return {
				available: false,
				missingScopes: missing,
				reason:
					missing.length > 0 ? `Butuh izin tambahan (${missing.join(', ')})` : 'Butuh izin tambahan'
			};
		}
		return { available: true, missingScopes: [], reason: null };
	};

	const commentsByPlatform: Record<SocialPlatform, string[][]> = {
		facebook: [['pages_read_engagement', 'pages_read_user_content']],
		instagram: [
			['instagram_business_basic', 'instagram_business_manage_comments'],
			['instagram_basic', 'instagram_manage_comments']
		],
		threads: [
			['threads_basic', 'threads_read_replies'],
			['threads_basic', 'threads_manage_replies']
		],
		tiktok: [['video.list']]
	};

	const mentionsByPlatform: Record<SocialPlatform, string[][]> = {
		facebook: [['pages_read_user_content']],
		instagram: [
			['instagram_business_basic', 'instagram_business_manage_comments'],
			['instagram_basic', 'instagram_manage_comments']
		],
		threads: [
			['threads_basic', 'threads_read_replies'],
			['threads_basic', 'threads_manage_replies']
		],
		tiktok: [['user.info.basic']]
	};

	const insightsByPlatform: Record<SocialPlatform, string[][]> = {
		facebook: [['read_insights', 'pages_read_engagement']],
		instagram: [
			['instagram_basic', 'instagram_manage_insights'],
			['instagram_business_basic', 'instagram_business_manage_insights']
		],
		threads: [['threads_basic', 'threads_manage_insights']],
		tiktok: [['user.info.basic', 'video.list']]
	};

	const managed = isActiveOAuth && managedOAuthScopes.includes(channel.oauthScopes ?? '');

	return {
		comments: checkScopes(commentsByPlatform[channel.platform], true),
		mentions: checkScopes(mentionsByPlatform[channel.platform], true),
		weeklyInsights: managed
			? { available: true, missingScopes: [], reason: null }
			: checkScopes(insightsByPlatform[channel.platform], false),
		schedulePosts: { available: true, missingScopes: [], reason: null }
	};
}
