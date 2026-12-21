import { z } from 'zod';
import type { SocialPlatform } from './posts.js';

export const socialConnectionModes = ['oauth', 'browser_eksperimen'] as const;
export type SocialConnectionMode = (typeof socialConnectionModes)[number];

export const MEDSOS_BROWSER_LIMITS = {
	codeTtlMinutes: 10,
	maxSessionPlaintextBytes: 16_368,
	maxCookies: 100,
	maxDailyReadsPerChannel: 6,
	minDelaySeconds: 45,
	maxDelayJitterSeconds: 30,
	uploadRateLimitPerIpPerMinute: 12,
	uploadRateLimitPerCodePerMinute: 5
} as const;

export const BROWSER_EXPERIMENT_WARNING =
	'Mode ini berjalan langsung di browser perangkat Anda tanpa API resmi. Pastikan perangkat dan browser tetap menyala (aktif) selama mode ini digunakan.';

export function medsosBrowserSecretKind(channelId: string) {
	return `medsos_browser:${channelId}`;
}

export const browserAllowedDomains: Record<SocialPlatform, readonly string[]> = {
	instagram: ['instagram.com'],
	facebook: ['facebook.com'],
	threads: ['threads.net', 'threads.com', 'instagram.com'],
	tiktok: ['tiktok.com']
};

export const browserPlatformLoginUrls: Record<SocialPlatform, string> = {
	instagram: 'https://www.instagram.com/accounts/login/',
	facebook: 'https://www.facebook.com/login/',
	threads: 'https://www.threads.net/login',
	tiktok: 'https://www.tiktok.com/login'
};

export function buildBrowserProfileUrl(
	platform: SocialPlatform,
	handle: string,
	overrideUrl?: string,
	allowLocalhostForTest = false
): URL {
	let candidate = overrideUrl;
	if (!candidate) {
		const cleaned = handle.trim().replace(/^@+/, '');
		if (!/^[A-Za-z0-9._-]{1,100}$/.test(cleaned)) {
			throw new Error('Handle akun tidak valid.');
		}
		if (platform === 'instagram') candidate = `https://www.instagram.com/${cleaned}/`;
		else if (platform === 'facebook') candidate = `https://www.facebook.com/${cleaned}`;
		else if (platform === 'threads') candidate = `https://www.threads.net/@${cleaned}`;
		else candidate = `https://www.tiktok.com/@${cleaned}`;
	}
	const parsed = new URL(candidate);
	if (parsed.username || parsed.password) {
		throw new Error('URL target tidak diizinkan.');
	}
	if (!allowLocalhostForTest && parsed.protocol !== 'https:') {
		throw new Error('URL target wajib HTTPS.');
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
		throw new Error('Protokol URL tidak didukung.');
	}
	return parsed;
}

export const browserObservationSchema = z.object({
	capturedAt: z.string(),
	source: z.enum(['browser_eksperimen', 'situs_tiruan']),
	profileHandle: z.string().max(120).nullable(),
	followerCount: z.number().int().min(0).nullable(),
	postCount: z.number().int().min(0).nullable(),
	comments: z
		.array(
			z.object({
				author: z.string().max(120),
				text: z.string().max(500)
			})
		)
		.max(20),
	mentions: z
		.array(
			z.object({
				author: z.string().max(120),
				text: z.string().max(500)
			})
		)
		.max(20)
});

export type BrowserObservationSnapshot = z.infer<typeof browserObservationSchema>;

const rawCookieSchema = z.object({
	name: z.string().min(1).max(200),
	value: z.string().max(4096),
	domain: z.string().min(1).max(255),
	path: z.string().min(1).max(512).default('/'),
	expires: z.number().finite().default(-1),
	httpOnly: z.boolean().default(false),
	secure: z.boolean().default(false),
	sameSite: z.enum(['Strict', 'Lax', 'None']).default('Lax')
});

export type BrowserSessionCookie = z.infer<typeof rawCookieSchema>;

export const browserSessionStateSchema = z.object({
	cookies: z.array(rawCookieSchema).min(1).max(MEDSOS_BROWSER_LIMITS.maxCookies),
	origins: z.array(z.unknown()).max(0).default([])
});

export type BrowserSessionState = z.infer<typeof browserSessionStateSchema>;

export const browserConnectCodePattern = /^nmbc_[A-Za-z0-9_-]{32}$/;

function normalizeDomain(domain: string): string {
	const trimmed = domain.trim().toLowerCase();
	return trimmed.startsWith('.') ? trimmed.slice(1) : trimmed;
}

export function isDomainAllowedForPlatform(
	domain: string,
	platform: SocialPlatform,
	allowLocalhostForTest = false
): boolean {
	const host = normalizeDomain(domain);
	if (!host) return false;
	if (allowLocalhostForTest && (host === '127.0.0.1' || host === 'localhost')) {
		return true;
	}
	return browserAllowedDomains[platform].some(
		(allowed) => host === allowed || host.endsWith(`.${allowed}`)
	);
}

const textEncoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
	return textEncoder.encode(value).byteLength;
}

export function filterStorageStateForPlatform(
	raw: { cookies?: unknown[] },
	platform: SocialPlatform,
	allowLocalhostForTest = false
): BrowserSessionState {
	const rawCookies = Array.isArray(raw?.cookies) ? raw.cookies : [];
	const filtered: BrowserSessionCookie[] = [];
	for (const candidate of rawCookies) {
		const parsed = rawCookieSchema.safeParse(candidate);
		if (!parsed.success) continue;
		if (!isDomainAllowedForPlatform(parsed.data.domain, platform, allowLocalhostForTest)) {
			continue;
		}
		filtered.push(parsed.data);
		if (filtered.length >= MEDSOS_BROWSER_LIMITS.maxCookies) break;
	}
	if (filtered.length === 0) {
		throw new Error('Tidak ada cookie sesi yang cocok dengan domain platform.');
	}
	const state: BrowserSessionState = { cookies: filtered, origins: [] };
	const serialized = JSON.stringify(state);
	if (utf8ByteLength(serialized) > MEDSOS_BROWSER_LIMITS.maxSessionPlaintextBytes) {
		throw new Error('Ukuran cookie sesi melebihi batas 16.368 byte.');
	}
	return state;
}

export function validateBrowserSessionPayload(
	raw: unknown,
	platform: SocialPlatform,
	allowLocalhostForTest = false
): { ok: true; state: BrowserSessionState; serialized: string } | { ok: false; message: string } {
	const parsed = browserSessionStateSchema.safeParse(raw);
	if (!parsed.success) {
		return {
			ok: false,
			message:
				'Format sesi tidak valid: kirim objek storageState hanya berisi cookies (origins kosong).'
		};
	}
	for (const cookie of parsed.data.cookies) {
		if (!isDomainAllowedForPlatform(cookie.domain, platform, allowLocalhostForTest)) {
			return {
				ok: false,
				message: `Cookie untuk domain ${cookie.domain} tidak diizinkan bagi platform ${platform}.`
			};
		}
	}
	const serialized = JSON.stringify({ cookies: parsed.data.cookies, origins: [] });
	if (utf8ByteLength(serialized) > MEDSOS_BROWSER_LIMITS.maxSessionPlaintextBytes) {
		return {
			ok: false,
			message: `Ukuran sesi melebihi batas ${MEDSOS_BROWSER_LIMITS.maxSessionPlaintextBytes} byte.`
		};
	}
	return { ok: true, state: { cookies: parsed.data.cookies, origins: [] }, serialized };
}
