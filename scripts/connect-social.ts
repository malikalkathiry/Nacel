import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import {
	browserConnectCodePattern,
	browserPlatformLoginUrls,
	filterStorageStateForPlatform
} from '../src/lib/medsos/browser.ts';
import type { SocialPlatform } from '../src/lib/medsos/posts.ts';

const supportedPlatforms = new Set(['facebook', 'instagram', 'threads', 'tiktok']);

const candidateBrowsers = [
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/brave'
];

export function resolveBrowserExecutable(explicitPath?: string): string | undefined {
	if (explicitPath) return explicitPath;
	if (process.env.PLAYWRIGHT_EXECUTABLE_PATH) return process.env.PLAYWRIGHT_EXECUTABLE_PATH;
	for (const candidate of candidateBrowsers) {
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

export function buildConnectBrowserLaunchArgs(): string[] {
	return ['--disable-dev-shm-usage'];
}

export type ConnectSocialOptions = {
	url: string;
	code: string;
	platform: SocialPlatform;
	loginUrl?: string;
	executablePath?: string;
	headless?: boolean;
	allowLocalhost?: boolean;
	waitForLogin?: (
		context: Awaited<ReturnType<Awaited<ReturnType<typeof chromium.launch>>['newContext']>>,
		page: Awaited<ReturnType<Awaited<ReturnType<typeof chromium.launch>>['newPage']>>
	) => Promise<void>;
	fetchImpl?: typeof fetch;
};

export async function runConnectSocialBrowser(options: ConnectSocialOptions): Promise<{
	channelId: string;
	platform: string;
	handle: string;
	cookieCount: number;
}> {
	if (!browserConnectCodePattern.test(options.code)) {
		throw new Error('Format kode sambung sekali pakai tidak valid.');
	}
	const targetUrl = new URL('/api/koneksi/browser/upload', options.url);
	const isLocal = targetUrl.hostname === '127.0.0.1' || targetUrl.hostname === 'localhost';
	if (targetUrl.protocol !== 'https:' && !(options.allowLocalhost && isLocal)) {
		throw new Error('Alamat Nacel harus memakai HTTPS.');
	}

	const executablePath = resolveBrowserExecutable(options.executablePath);
	const browser = await chromium.launch({
		headless: options.headless ?? false,
		...(executablePath ? { executablePath } : {}),
		args: buildConnectBrowserLaunchArgs()
	});

	let filteredState: ReturnType<typeof filterStorageStateForPlatform>;
	try {
		const context = await browser.newContext();
		const page = await context.newPage();
		await page.goto(options.loginUrl ?? browserPlatformLoginUrls[options.platform], {
			waitUntil: 'domcontentloaded'
		});

		if (options.waitForLogin) {
			await options.waitForLogin(context, page);
		} else {
			const rl = createInterface({ input: process.stdin, output: process.stdout });
			try {
				await rl.question(
					'Silakan login di jendela browser, lalu tekan Enter di terminal ini untuk mengunggah sesi: '
				);
			} finally {
				rl.close();
			}
		}

		const rawState = await context.storageState();
		filteredState = filterStorageStateForPlatform(
			rawState,
			options.platform,
			Boolean(options.allowLocalhost)
		);
		await context.close();
	} finally {
		await browser.close();
	}

	const fetchFn = options.fetchImpl ?? fetch;
	const response = await fetchFn(targetUrl.toString(), {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${options.code}`
		},
		body: JSON.stringify({ storageState: filteredState })
	});

	const payload = (await response.json().catch(() => null)) as {
		ok?: boolean;
		error?: string;
		channelId?: string;
		platform?: string;
		handle?: string;
		cookieCount?: number;
	} | null;

	if (!response.ok || !payload?.ok || !payload.channelId) {
		throw new Error(payload?.error ?? `Gagal mengunggah sesi (HTTP ${response.status}).`);
	}

	return {
		channelId: payload.channelId,
		platform: payload.platform ?? options.platform,
		handle: payload.handle ?? '',
		cookieCount: payload.cookieCount ?? filteredState.cookies.length
	};
}

function parseArgs(argv: string[]) {
	const map = new Map<string, string>();
	let allowLocalhost = false;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--allow-localhost') {
			allowLocalhost = true;
			continue;
		}
		if (arg.startsWith('--') && i + 1 < argv.length) {
			map.set(arg.slice(2), argv[i + 1]);
			i += 1;
		}
	}
	const url = map.get('url') ?? '';
	const code = map.get('code') ?? '';
	const platform = (map.get('platform') ?? 'instagram') as SocialPlatform;
	const loginUrl = map.get('login-url');
	const executablePath = map.get('executable-path');
	if (!url || !code || !supportedPlatforms.has(platform)) {
		throw new Error(
			'Pemakaian: node scripts/connect-social.ts --url <alamat> --platform <instagram|facebook|tiktok> --code <kode>'
		);
	}
	return { url, code, platform, loginUrl, executablePath, allowLocalhost };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	runConnectSocialBrowser(parseArgs(process.argv.slice(2)))
		.then((res) => {
			console.log(
				`Tersambung (${res.platform}): ${res.handle} (${res.cookieCount} cookie tersimpan terenkripsi).`
			);
		})
		.catch((error: unknown) => {
			console.error(error instanceof Error ? error.message : 'Gagal menyambungkan sesi browser.');
			process.exit(1);
		});
}
