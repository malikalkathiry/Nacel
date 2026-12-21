import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import {
	browserObservationSchema,
	type BrowserObservationSnapshot,
	validateBrowserSessionPayload
} from '../src/lib/medsos/browser.ts';
import type { SocialPlatform } from '../src/lib/medsos/posts.ts';
import { decryptSecret, type SecretsKeyRing } from '../src/lib/server/vault/crypto.ts';

export class BrowserWorkerError extends Error {
	readonly code: string;

	constructor(code: string, message?: string) {
		super(message ?? code);
		this.code = code;
	}
}

export const BROWSER_READER_INACTIVE_REASON = 'Pembaca belum aktif di server ini.';

export function isBrowserNoSandboxAllowed(
	value = process.env.MEDSOS_BROWSER_ALLOW_NO_SANDBOX
): boolean {
	return value === 'true';
}

export function buildWorkerBrowserLaunchArgs(allowNoSandbox: boolean): string[] {
	if (allowNoSandbox) {
		return ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'];
	}
	return ['--disable-gpu', '--disable-dev-shm-usage'];
}

export type BrowserChildRequest = {
	workspaceId: string;
	kind: string;
	encrypted: {
		ciphertextBase64: string;
		nonceBase64: string;
		keyVersion: number;
	};
	decryptionKeyBase64: string;
	platform: SocialPlatform;
	targetUrl: string;
	executablePath?: string;
	timeoutMs?: number;
	allowLocalhostForTest?: boolean;
	allowNoSandbox?: boolean;
	source?: 'browser_eksperimen' | 'situs_tiruan';
};

export type BrowserChildSuccess = {
	ok: true;
	status: 'aktif' | 'perlu_verifikasi' | 'perlu_sambung_ulang';
	checkpointReason: string | null;
	snapshot: BrowserObservationSnapshot | null;
};

const defaultBrowsers = [
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/brave'
];

function findExecutable(explicit?: string): string | undefined {
	if (explicit) return explicit;
	if (process.env.PLAYWRIGHT_EXECUTABLE_PATH) return process.env.PLAYWRIGHT_EXECUTABLE_PATH;
	for (const candidate of defaultBrowsers) {
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

function parseIntAttr(value: string | null): number | null {
	if (!value) return null;
	const n = Number(value.replace(/[^\d]/g, ''));
	return Number.isInteger(n) && n >= 0 ? n : null;
}

export async function runIsolatedBrowserExtraction(
	req: BrowserChildRequest
): Promise<BrowserChildSuccess> {
	if (req.allowNoSandbox !== true) {
		throw new BrowserWorkerError('sandbox_tidak_tersedia', BROWSER_READER_INACTIVE_REASON);
	}

	const keyRing: SecretsKeyRing = {
		activeVersion: req.encrypted.keyVersion,
		keys: new Map([[req.encrypted.keyVersion, Buffer.from(req.decryptionKeyBase64, 'base64')]])
	};

	const plaintext = decryptSecret(
		{
			workspaceId: req.workspaceId,
			kind: req.kind,
			ciphertext: Buffer.from(req.encrypted.ciphertextBase64, 'base64'),
			nonce: Buffer.from(req.encrypted.nonceBase64, 'base64'),
			keyVersion: req.encrypted.keyVersion
		},
		keyRing
	);

	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(plaintext);
	} catch {
		throw new BrowserWorkerError('sesi_tidak_valid', 'Data sesi terenkripsi rusak.');
	}

	const checked = validateBrowserSessionPayload(
		parsedJson,
		req.platform,
		Boolean(req.allowLocalhostForTest)
	);
	if (!checked.ok) {
		throw new BrowserWorkerError('sesi_tidak_valid', checked.message);
	}

	const timeoutMs = req.timeoutMs ?? 25_000;
	const executablePath = findExecutable(req.executablePath);
	const browser = await chromium.launch({
		headless: true,
		...(executablePath ? { executablePath } : {}),
		args: buildWorkerBrowserLaunchArgs(req.allowNoSandbox)
	});

	try {
		const context = await browser.newContext();
		await context.addCookies(checked.state.cookies);
		const page = await context.newPage();
		const response = await page.goto(req.targetUrl, {
			waitUntil: 'domcontentloaded',
			timeout: timeoutMs
		});

		const status = response?.status() ?? 0;
		if (status === 429) {
			return {
				ok: true,
				status: 'perlu_verifikasi',
				checkpointReason: 'Platform membatasi akses dari IP worker (HTTP 429).',
				snapshot: null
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
				ok: true,
				status: 'perlu_verifikasi',
				checkpointReason: (
					probe.checkpointText ?? 'Platform meminta verifikasi atau checkpoint keamanan.'
				).slice(0, 300),
				snapshot: null
			};
		}

		if (
			probe.hasLoginForm ||
			currentUrl.includes('/accounts/login') ||
			currentUrl.endsWith('/login')
		) {
			return {
				ok: true,
				status: 'perlu_sambung_ulang',
				checkpointReason: 'Sesi browser kedaluwarsa atau keluar; sambungkan ulang lewat komputer.',
				snapshot: null
			};
		}

		const snapshot = browserObservationSchema.parse({
			capturedAt: new Date().toISOString(),
			source: req.source ?? 'browser_eksperimen',
			profileHandle: probe.profileHandle ? probe.profileHandle.slice(0, 120) : null,
			followerCount: parseIntAttr(probe.followersRaw),
			postCount: parseIntAttr(probe.postsRaw),
			comments: probe.comments,
			mentions: probe.mentions
		});

		return {
			ok: true,
			status: 'aktif',
			checkpointReason: null,
			snapshot
		};
	} finally {
		await browser.close();
	}
}

function replyAndExit(payload: unknown, code: number): never {
	if (typeof process.send === 'function') {
		process.send(payload, undefined, undefined, () => {
			process.exit(code);
		});
		setTimeout(() => process.exit(code), 500).unref();
	} else {
		process.exit(code);
	}
	return undefined as never;
}

async function readStdin(): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) {
		chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
	}
	return Buffer.concat(chunks).toString('utf8');
}

if (import.meta.main) {
	const run = async () => {
		const maxRssMb = Number(process.env.NACEL_BROWSER_MAX_RSS_MB ?? 512);
		const raw = await readStdin();
		const request = JSON.parse(raw) as BrowserChildRequest;
		const result = await runIsolatedBrowserExtraction(request);
		if (Number.isFinite(maxRssMb) && process.memoryUsage().rss > maxRssMb * 1024 * 1024) {
			throw new BrowserWorkerError('browser_memori', 'Memori browser anak melebihi batas');
		}
		replyAndExit(result, 0);
	};

	run().catch((error: unknown) => {
		if (error instanceof BrowserWorkerError) {
			replyAndExit({ ok: false, code: error.code, message: error.message }, 1);
		}
		replyAndExit({ ok: false, code: 'browser_gagal', message: 'Pembacaan browser gagal.' }, 1);
	});
}
