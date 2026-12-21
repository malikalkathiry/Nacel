import { browserObservationSchema, type BrowserObservationSnapshot } from './browser.ts';

export type BrowserPageObservationResult =
	| {
			outcome: 'ok';
			snapshot: BrowserObservationSnapshot;
	  }
	| {
			outcome: 'checkpoint' | 'login_required' | 'rate_limited';
			reason: string;
	  };

export type BrowserReadablePage = {
	url(): string;
	evaluate<T>(fn: () => T): Promise<T>;
};

function parseIntAttr(value: string | null): number | null {
	if (!value) return null;
	const n = Number(value.replace(/[^\d]/g, ''));
	return Number.isInteger(n) && n >= 0 ? n : null;
}

export async function extractBrowserPageObservation(
	page: BrowserReadablePage,
	httpStatus: number,
	source: 'browser_eksperimen' | 'situs_tiruan',
	options: { rateLimitMessage?: string; loginRequiredMessage?: string } = {}
): Promise<BrowserPageObservationResult> {
	if (httpStatus === 429) {
		return {
			outcome: 'rate_limited',
			reason: options.rateLimitMessage ?? 'Platform membatasi akses (HTTP 429).'
		};
	}

	const currentUrl = page.url().toLowerCase();
	const probe = await page.evaluate(() => {
		const checkpointEl = document.querySelector(
			'[data-checkpoint], #checkpoint_challenge, input[name="verification_code"], iframe[src*="captcha"]'
		);
		const loginForm = document.querySelector('form[action*="login"], input[name="password"]');
		const profileEl = document.querySelector('[data-profile-handle]');
		const followersEl = document.querySelector('[data-followers]');
		const postsEl = document.querySelector('[data-posts]');
		const commentEls = [...document.querySelectorAll('[data-browser-comment]')].slice(0, 20);
		const mentionEls = [...document.querySelectorAll('[data-browser-mention]')].slice(0, 20);
		return {
			hasCheckpoint: Boolean(checkpointEl),
			checkpointText: checkpointEl?.getAttribute('data-checkpoint-reason') ?? null,
			hasLoginForm: Boolean(loginForm),
			profileHandle: profileEl?.getAttribute('data-profile-handle') ?? null,
			followersRaw: followersEl?.getAttribute('data-followers') ?? null,
			postsRaw: postsEl?.getAttribute('data-posts') ?? null,
			comments: commentEls.map((el) => ({
				author: (el.getAttribute('data-author') ?? 'anonim').slice(0, 120),
				text: (el.textContent ?? '').trim().slice(0, 500)
			})),
			mentions: mentionEls.map((el) => ({
				author: (el.getAttribute('data-author') ?? 'anonim').slice(0, 120),
				text: (el.textContent ?? '').trim().slice(0, 500)
			}))
		};
	});

	if (
		probe.hasCheckpoint ||
		currentUrl.includes('/challenge') ||
		currentUrl.includes('/checkpoint')
	) {
		return {
			outcome: 'checkpoint',
			reason: (
				probe.checkpointText ?? 'Platform meminta verifikasi atau checkpoint keamanan.'
			).slice(0, 300)
		};
	}

	if (
		probe.hasLoginForm ||
		currentUrl.includes('/accounts/login') ||
		currentUrl.endsWith('/login')
	) {
		return {
			outcome: 'login_required',
			reason:
				options.loginRequiredMessage ??
				'Sesi browser kedaluwarsa atau keluar; sambungkan ulang lewat komputer.'
		};
	}

	const snapshot = browserObservationSchema.parse({
		capturedAt: new Date().toISOString(),
		source,
		profileHandle: probe.profileHandle ? probe.profileHandle.slice(0, 120) : null,
		followerCount: parseIntAttr(probe.followersRaw),
		postCount: parseIntAttr(probe.postsRaw),
		comments: probe.comments,
		mentions: probe.mentions
	});

	return {
		outcome: 'ok',
		snapshot
	};
}
