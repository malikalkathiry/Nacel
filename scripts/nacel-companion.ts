import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { browserConnectCodePattern } from '../src/lib/medsos/browser.ts';
import {
	assertIsolatedCompanionProfileDir,
	companionTokenPattern
} from '../src/lib/medsos/companion.ts';
import type { SocialPlatform } from '../src/lib/medsos/posts.ts';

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

function parseCliArgs(argv: string[]) {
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
	return {
		url: map.get('url') ?? '',
		code: map.get('code') ?? '',
		label: map.get('label'),
		configPath: map.get('config'),
		profileDir: map.get('profile-dir'),
		allowLocalhost
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const args = parseCliArgs(process.argv.slice(2));
	if (!args.url || !args.code) {
		console.error(
			'Pemakaian: node scripts/nacel-companion.ts --url <alamat> --code <kode> [--profile-dir <dir>] [--config <file>]'
		);
		process.exit(1);
	}
	runCompanionPairing(args)
		.then((res) => {
			console.log(
				`Pendamping terhubung (${res.config.platform}: ${res.config.handle}, token ${res.tokenPrefix}...). Konfigurasi disimpan di ${res.configPath} (0600).`
			);
		})
		.catch((error: unknown) => {
			console.error(error instanceof Error ? error.message : 'Gagal menjalankan pendamping.');
			process.exit(1);
		});
}
