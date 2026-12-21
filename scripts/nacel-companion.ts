import { lstatSync, realpathSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import {
	browserConnectCodePattern,
	browserPlatformLoginUrls,
	buildBrowserProfileUrl
} from '../src/lib/medsos/browser.ts';
import { extractBrowserPageObservation } from '../src/lib/medsos/browser-dom.ts';
import {
	type CompanionResultPayload,
	companionTokenPattern,
	validateIsolatedCompanionProfilePath
} from '../src/lib/medsos/companion.ts';
import type { SocialPlatform } from '../src/lib/medsos/posts.ts';
import { resolveBrowserExecutable } from './connect-social.ts';

const supportedPlatforms = new Set(['facebook', 'instagram', 'threads', 'tiktok']);

export type CompanionConfig = {
	url: string;
	token: string;
	channelId: string;
	platform: SocialPlatform;
	handle: string;
	profileDir: string;
	allowLocalhost?: boolean;
};

export function defaultCompanionConfigPath(): string {
	return join(homedir(), '.config', 'nacel-companion', 'config.json');
}

export function defaultCompanionProfileDir(channelId: string): string {
	return join(homedir(), '.local', 'share', 'nacel-companion', 'profiles', channelId);
}

function resolveCanonicalProfileTarget(resolvedPath: string): string {
	const missingSuffix: string[] = [];
	let cursor = resolvedPath;
	for (;;) {
		try {
			const canonicalBase = realpathSync(cursor);
			return missingSuffix.length > 0 ? join(canonicalBase, ...missingSuffix) : canonicalBase;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException)?.code;
			if (code !== 'ENOENT') throw error;
			const parent = dirname(cursor);
			if (parent === cursor) {
				return resolvedPath;
			}
			missingSuffix.unshift(basename(cursor));
			cursor = parent;
		}
	}
}

export function assertIsolatedCompanionProfileDir(profileDir: string): string {
	const trimmed = profileDir.trim();
	if (!trimmed) {
		throw new Error('Direktori profil pendamping tidak boleh kosong.');
	}
	const resolved = resolve(trimmed);
	validateIsolatedCompanionProfilePath(resolved);

	const segments: string[] = [];
	let walk = resolved;
	for (;;) {
		segments.unshift(walk);
		const parent = dirname(walk);
		if (parent === walk) break;
		walk = parent;
	}
	const companionRootIndex = segments.findIndex(
		(seg) => basename(seg).toLowerCase() === 'nacel-companion'
	);
	if (companionRootIndex < 0) {
		throw new Error('Direktori profil pendamping wajib berada di dalam folder nacel-companion.');
	}
	for (let i = companionRootIndex; i < segments.length; i += 1) {
		try {
			if (lstatSync(segments[i]).isSymbolicLink()) {
				throw new Error(
					'Direktori profil pendamping tidak boleh memakai symlink agar tidak mengarah ke profil browser harian.'
				);
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
				throw error;
			}
		}
	}

	const canonical = resolveCanonicalProfileTarget(resolved);
	validateIsolatedCompanionProfilePath(canonical);
	return resolved;
}

export function buildCompanionBrowserLaunchArgs(): string[] {
	return ['--disable-dev-shm-usage'];
}

export function normalizeBaseUrl(rawUrl: string, allowLocalhost = false): URL {
	const parsed = new URL(rawUrl);
	if (parsed.username || parsed.password) {
		throw new Error('URL Nacel tidak boleh menyertakan kredensial.');
	}
	const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
	if (parsed.protocol !== 'https:' && !(allowLocalhost && isLocal)) {
		throw new Error('Alamat Nacel harus memakai HTTPS.');
	}
	return parsed;
}

export async function saveCompanionConfig(
	configPath: string,
	data: CompanionConfig
): Promise<void> {
	const targetPath = resolve(configPath);
	const profileDir = assertIsolatedCompanionProfileDir(resolve(data.profileDir));
	await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
	await chmod(dirname(targetPath), 0o700);
	const payload: CompanionConfig = { ...data, profileDir };
	await writeFile(targetPath, `${JSON.stringify(payload, null, 2)}\n`, {
		encoding: 'utf8',
		mode: 0o600
	});
	await chmod(targetPath, 0o600);
}

export async function loadCompanionConfig(configPath: string): Promise<CompanionConfig> {
	const raw = await readFile(resolve(configPath), 'utf8');
	const parsed = JSON.parse(raw) as Partial<CompanionConfig>;
	if (
		!parsed ||
		typeof parsed.url !== 'string' ||
		typeof parsed.token !== 'string' ||
		!companionTokenPattern.test(parsed.token) ||
		typeof parsed.channelId !== 'string' ||
		typeof parsed.platform !== 'string' ||
		!supportedPlatforms.has(parsed.platform) ||
		typeof parsed.handle !== 'string' ||
		typeof parsed.profileDir !== 'string'
	) {
		throw new Error('Berkas konfigurasi pendamping tidak valid.');
	}
	return {
		url: parsed.url,
		token: parsed.token,
		channelId: parsed.channelId,
		platform: parsed.platform,
		handle: parsed.handle,
		profileDir: assertIsolatedCompanionProfileDir(resolve(parsed.profileDir)),
		allowLocalhost: Boolean(parsed.allowLocalhost)
	};
}

export type CompanionPairingOptions = {
	url: string;
	code: string;
	label?: string;
	configPath?: string;
	profileDir?: string;
	allowLocalhost?: boolean;
	fetchImpl?: typeof fetch;
};

export async function runCompanionPairing(options: CompanionPairingOptions): Promise<{
	configPath: string;
	config: CompanionConfig;
	tokenPrefix: string;
}> {
	if (!browserConnectCodePattern.test(options.code)) {
		throw new Error('Format kode sambung sekali pakai tidak valid.');
	}
	const base = normalizeBaseUrl(options.url, Boolean(options.allowLocalhost));
	const pairingUrl = new URL('/api/pendamping/pairing', base);
	const fetchFn = options.fetchImpl ?? fetch;

	const response = await fetchFn(pairingUrl.toString(), {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${options.code}`
		},
		body: JSON.stringify(options.label ? { label: options.label } : {})
	});

	const payload = (await response.json().catch(() => null)) as {
		ok?: boolean;
		error?: string;
		token?: string;
		tokenPrefix?: string;
		channelId?: string;
		platform?: string;
		handle?: string;
	} | null;

	if (
		!response.ok ||
		!payload?.ok ||
		!payload.token ||
		!companionTokenPattern.test(payload.token) ||
		!payload.channelId ||
		!payload.platform ||
		!supportedPlatforms.has(payload.platform)
	) {
		throw new Error(payload?.error ?? `Pairing pendamping gagal (HTTP ${response.status}).`);
	}

	const configPath = resolve(options.configPath ?? defaultCompanionConfigPath());
	const chosenProfileDir = assertIsolatedCompanionProfileDir(
		resolve(options.profileDir ?? defaultCompanionProfileDir(payload.channelId))
	);
	const config: CompanionConfig = {
		url: base.origin,
		token: payload.token,
		channelId: payload.channelId,
		platform: payload.platform as SocialPlatform,
		handle: payload.handle ?? '',
		profileDir: chosenProfileDir,
		allowLocalhost: Boolean(options.allowLocalhost)
	};
	await saveCompanionConfig(configPath, config);

	return {
		configPath,
		config,
		tokenPrefix: payload.tokenPrefix ?? payload.token.slice(0, 12)
	};
}

export type CompanionLoginOptions = {
	loginUrl?: string;
	executablePath?: string;
	headless?: boolean;
	waitForLogin?: (
		context: Awaited<ReturnType<typeof chromium.launchPersistentContext>>,
		page: Awaited<
			ReturnType<Awaited<ReturnType<typeof chromium.launchPersistentContext>>['newPage']>
		>
	) => Promise<void>;
};

export async function openCompanionLoginBrowser(
	config: CompanionConfig,
	options: CompanionLoginOptions = {}
): Promise<void> {
	const profileDir = assertIsolatedCompanionProfileDir(resolve(config.profileDir));
	await mkdir(profileDir, { recursive: true, mode: 0o700 });
	await chmod(profileDir, 0o700);

	const executablePath = resolveBrowserExecutable(options.executablePath);
	const context = await chromium.launchPersistentContext(profileDir, {
		headless: options.headless ?? false,
		...(executablePath ? { executablePath } : {}),
		args: buildCompanionBrowserLaunchArgs()
	});

	try {
		const page = context.pages()[0] ?? (await context.newPage());
		const targetLoginUrl = options.loginUrl ?? browserPlatformLoginUrls[config.platform];
		await page.goto(targetLoginUrl, { waitUntil: 'domcontentloaded' });

		if (options.waitForLogin) {
			await options.waitForLogin(context, page);
		} else {
			const rl = createInterface({ input: process.stdin, output: process.stdout });
			try {
				await rl.question(
					'Silakan login di jendela browser khusus Nacel (termasuk 2FA bila ada), lalu tekan Enter di terminal ini: '
				);
			} finally {
				rl.close();
			}
		}
	} finally {
		await context.close();
	}
}

export type CompanionReadOptions = {
	targetUrlOverride?: string;
	executablePath?: string;
	headless?: boolean;
	timeoutMs?: number;
	source?: 'browser_eksperimen' | 'situs_tiruan';
};

export async function readCompanionChannelWithBrowser(
	config: CompanionConfig,
	targetUrl?: string,
	options: CompanionReadOptions = {}
): Promise<CompanionResultPayload> {
	const profileDir = assertIsolatedCompanionProfileDir(resolve(config.profileDir));
	await mkdir(profileDir, { recursive: true, mode: 0o700 });
	await chmod(profileDir, 0o700);

	const resolvedUrl = buildBrowserProfileUrl(
		config.platform,
		config.handle,
		options.targetUrlOverride ?? targetUrl,
		Boolean(config.allowLocalhost)
	).toString();

	const executablePath = resolveBrowserExecutable(options.executablePath);
	let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>>;
	try {
		context = await chromium.launchPersistentContext(profileDir, {
			headless: options.headless ?? true,
			...(executablePath ? { executablePath } : {}),
			args: buildCompanionBrowserLaunchArgs()
		});
	} catch (error) {
		const detail = error instanceof Error ? error.message.split('\n')[0] : '';
		const msg = detail
			? `Browser Chromium pendamping belum siap (${detail.slice(0, 120)}). Jalankan npx playwright install chromium.`
			: 'Browser Chromium pendamping belum terpasang. Jalankan npx playwright install chromium.';
		return {
			outcome: 'local_config_error',
			reason: msg.slice(0, 300),
			snapshot: null
		};
	}

	try {
		const page = context.pages()[0] ?? (await context.newPage());
		let response: Awaited<ReturnType<typeof page.goto>>;
		try {
			response = await page.goto(resolvedUrl, {
				waitUntil: 'domcontentloaded',
				timeout: options.timeoutMs ?? 25_000
			});
		} catch (error) {
			const detail = error instanceof Error ? error.message.split('\n')[0] : '';
			return {
				outcome: 'local_config_error',
				reason: detail
					? `Gagal memuat halaman dari pendamping lokal (${detail.slice(0, 120)}).`
					: 'Gagal memuat halaman platform dari pendamping lokal.',
				snapshot: null
			};
		}
		const httpStatus = response?.status() ?? 0;
		const extracted = await extractBrowserPageObservation(
			page,
			httpStatus,
			options.source ?? 'browser_eksperimen',
			{
				rateLimitMessage: 'Platform membatasi akses dari browser pendamping (HTTP 429).',
				loginRequiredMessage:
					'Sesi browser lokal kedaluwarsa atau keluar; jalankan login ulang di pendamping.'
			}
		);
		if (extracted.outcome === 'ok') {
			return { outcome: 'ok', reason: null, snapshot: extracted.snapshot };
		}
		return {
			outcome: extracted.outcome,
			reason: extracted.reason,
			snapshot: null
		};
	} finally {
		await context.close();
	}
}

export type CompanionSyncOnceOptions = CompanionReadOptions & {
	fetchImpl?: typeof fetch;
};

export async function runCompanionSyncOnce(
	config: CompanionConfig,
	options: CompanionSyncOnceOptions = {}
): Promise<
	| {
			synced: false;
			reason: string;
			retryAfterSeconds?: number;
	  }
	| {
			synced: true;
			outcome: CompanionResultPayload['outcome'];
			channelStatus: string;
			checkpointReason: string | null;
			companionStatusReason: string | null;
	  }
> {
	const base = normalizeBaseUrl(config.url, Boolean(config.allowLocalhost));
	const fetchFn = options.fetchImpl ?? fetch;

	const taskRes = await fetchFn(new URL('/api/pendamping/tugas', base).toString(), {
		method: 'GET',
		headers: { Authorization: `Bearer ${config.token}` }
	});
	const taskPayload = (await taskRes.json().catch(() => null)) as {
		ok?: boolean;
		error?: string;
		due?: boolean;
		reason?: string;
		retryAfterSeconds?: number;
		task?: {
			channelId: string;
			platform: SocialPlatform;
			handle: string;
			targetUrl: string;
		};
	} | null;

	if (!taskRes.ok || !taskPayload?.ok) {
		throw new Error(
			taskPayload?.error ?? `Gagal mengambil tugas pendamping (HTTP ${taskRes.status}).`
		);
	}
	if (!taskPayload.due || !taskPayload.task) {
		return {
			synced: false,
			reason: taskPayload.reason ?? 'not_due',
			retryAfterSeconds: taskPayload.retryAfterSeconds
		};
	}

	const outcomePayload = await readCompanionChannelWithBrowser(
		config,
		taskPayload.task.targetUrl,
		options
	);

	const resultRes = await fetchFn(new URL('/api/pendamping/hasil', base).toString(), {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${config.token}`
		},
		body: JSON.stringify({
			channelId: taskPayload.task.channelId,
			...outcomePayload
		})
	});
	const resultPayload = (await resultRes.json().catch(() => null)) as {
		ok?: boolean;
		error?: string;
		status?: string;
		checkpointReason?: string | null;
		companionStatusReason?: string | null;
	} | null;

	if (!resultRes.ok || !resultPayload?.ok) {
		throw new Error(
			resultPayload?.error ?? `Gagal mengirim hasil pendamping (HTTP ${resultRes.status}).`
		);
	}

	return {
		synced: true,
		outcome: outcomePayload.outcome,
		channelStatus: resultPayload.status ?? 'aktif',
		checkpointReason: resultPayload.checkpointReason ?? null,
		companionStatusReason: resultPayload.companionStatusReason ?? null
	};
}

function parseCliArgs(argv: string[]) {
	const map = new Map<string, string>();
	let allowLocalhost = false;
	let loginOnly = false;
	let noLogin = false;
	let syncOnce = false;
	let watch = false;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--allow-localhost') {
			allowLocalhost = true;
			continue;
		}
		if (arg === '--login') {
			loginOnly = true;
			continue;
		}
		if (arg === '--no-login') {
			noLogin = true;
			continue;
		}
		if (arg === '--once') {
			syncOnce = true;
			continue;
		}
		if (arg === '--watch') {
			watch = true;
			continue;
		}
		if (arg.startsWith('--') && i + 1 < argv.length) {
			map.set(arg.slice(2), argv[i + 1]);
			i += 1;
		}
	}
	return {
		url: map.get('url') ?? '',
		code: map.get('code') ?? '',
		label: map.get('label'),
		loginUrl: map.get('login-url'),
		executablePath: map.get('executable-path'),
		configPath: map.get('config'),
		profileDir: map.get('profile-dir'),
		allowLocalhost,
		loginOnly,
		noLogin,
		syncOnce,
		watch
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const args = parseCliArgs(process.argv.slice(2));
	const configPath = args.configPath ?? defaultCompanionConfigPath();
	const main = async () => {
		if (args.url && args.code) {
			const res = await runCompanionPairing(args);
			console.log(
				`Pendamping terhubung (${res.config.platform}: ${res.config.handle}, token ${res.tokenPrefix}...). Konfigurasi disimpan di ${res.configPath} (0600).`
			);
			if (!args.noLogin) {
				await openCompanionLoginBrowser(res.config, {
					loginUrl: args.loginUrl,
					executablePath: args.executablePath
				});
				console.log(`Sesi login tersimpan lokal di profil khusus ${res.config.profileDir}.`);
			}
			return;
		}
		if (args.loginOnly) {
			const cfg = await loadCompanionConfig(configPath);
			await openCompanionLoginBrowser(cfg, {
				loginUrl: args.loginUrl,
				executablePath: args.executablePath
			});
			console.log(`Sesi login diperbarui di profil khusus ${cfg.profileDir}.`);
			return;
		}
		if (args.syncOnce) {
			const cfg = await loadCompanionConfig(configPath);
			const res = await runCompanionSyncOnce(cfg, { executablePath: args.executablePath });
			console.log(
				res.synced
					? `Sinkronisasi selesai (${res.outcome}, status=${res.channelStatus}).`
					: `Belum ada tugas jatuh tempo (${res.reason}).`
			);
			return;
		}
		if (args.watch) {
			const cfg = await loadCompanionConfig(configPath);
			for (;;) {
				const res = await runCompanionSyncOnce(cfg, { executablePath: args.executablePath });
				const waitSec = res.synced ? 60 : Math.max(30, res.retryAfterSeconds ?? 60);
				console.log(
					res.synced
						? `Sinkronisasi selesai (${res.outcome}, status=${res.channelStatus}). Jeda ${waitSec}s.`
						: `Belum ada tugas (${res.reason}). Jeda ${waitSec}s.`
				);
				await new Promise((resolveDelay) => setTimeout(resolveDelay, waitSec * 1000));
			}
		}
		throw new Error(
			'Pemakaian: node scripts/nacel-companion.ts --url <alamat> --code <kode> | --login | --once | --watch [--config <file>]'
		);
	};
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : 'Gagal menjalankan pendamping.');
		process.exit(1);
	});
}
