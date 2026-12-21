import { z } from 'zod';
import { browserObservationSchema, MEDSOS_BROWSER_LIMITS } from './browser.ts';

export const companionTokenPattern = /^nmcp_[A-Za-z0-9_-]{32}$/;

export const MEDSOS_COMPANION_LIMITS = {
	maxDailyReadsPerChannel: MEDSOS_BROWSER_LIMITS.maxDailyReadsPerChannel,
	minDelaySeconds: MEDSOS_BROWSER_LIMITS.minDelaySeconds,
	maxDelayJitterSeconds: MEDSOS_BROWSER_LIMITS.maxDelayJitterSeconds,
	pairingRateLimitPerIpPerMinute: 12,
	pairingRateLimitPerCodePerMinute: 5,
	taskRateLimitPerIpPerMinute: 30,
	taskRateLimitPerTokenPerMinute: 20,
	resultRateLimitPerIpPerMinute: 20,
	resultRateLimitPerTokenPerMinute: 15,
	maxPairingBodyBytes: 2_048,
	maxResultBodyBytes: 32_768
} as const;

export const COMPANION_EXPERIMENT_WARNING =
	'Eksperimen pendamping lokal: browser berjalan di komputer Anda (harus tetap menyala saat bacaan berjalan) dan Meta atau TikTok dapat membatasi atau memblokir akun. Belum terbukti terhadap Instagram sungguhan.';

export const companionPairingBodySchema = z
	.object({
		label: z.string().trim().min(1).max(80).optional()
	})
	.strict();

export const companionResultBodySchema = z
	.object({
		channelId: z.uuid().optional(),
		outcome: z.enum(['ok', 'checkpoint', 'login_required', 'local_config_error', 'rate_limited']),
		reason: z.string().trim().min(1).max(300).nullable().optional(),
		snapshot: browserObservationSchema.nullable().optional()
	})
	.strict()
	.superRefine((val, ctx) => {
		if (val.outcome === 'ok' && !val.snapshot) {
			ctx.addIssue({
				code: 'custom',
				path: ['snapshot'],
				message: 'Snapshot bacaan wajib diisi saat outcome ok.'
			});
		}
		if (val.outcome !== 'ok' && val.snapshot) {
			ctx.addIssue({
				code: 'custom',
				path: ['snapshot'],
				message: 'Snapshot tidak boleh dikirim saat pembacaan gagal.'
			});
		}
	});

export type CompanionResultPayload = z.infer<typeof companionResultBodySchema>;

export const forbiddenDailyBrowserPathSegments = new Set([
	'google-chrome',
	'google',
	'chrome',
	'chromium',
	'brave-browser',
	'bravesoftware',
	'microsoft edge',
	'microsoft-edge',
	'mozilla',
	'firefox',
	'user data'
]);

export function validateIsolatedCompanionProfilePath(profilePath: string): string {
	const normalized = profilePath.replace(/\\/g, '/').trim();
	if (!normalized) {
		throw new Error('Direktori profil pendamping tidak boleh kosong.');
	}
	const segments = normalized
		.split('/')
		.map((part) => part.trim().toLowerCase())
		.filter((part) => part.length > 0);
	for (const seg of segments) {
		if (forbiddenDailyBrowserPathSegments.has(seg)) {
			throw new Error(
				'Pendamping wajib memakai profil browser khusus Nacel, bukan profil browser harian Anda.'
			);
		}
	}
	if (!segments.includes('nacel-companion')) {
		throw new Error('Direktori profil pendamping wajib berada di dalam folder nacel-companion.');
	}
	return profilePath;
}
