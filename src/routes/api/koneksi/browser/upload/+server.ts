import { json } from '@sveltejs/kit';
import { browserConnectCodePattern, MEDSOS_BROWSER_LIMITS } from '#lib/medsos/browser.js';
import { auth } from '#lib/server/auth/gateway.js';
import { isJsonRequest } from '#lib/server/auth/request.js';
import { hashToken, hashWithPepper } from '#lib/server/auth/tokens.js';
import { config } from '#lib/server/config.js';
import {
	BrowserConnectError,
	completeBrowserSessionUploadFromServer
} from '#lib/server/medsos/browser.js';
import type { RequestHandler } from './$types';

const noStore = { 'Cache-Control': 'no-store' };
const maxUploadEnvelopeBytes = 32_768;

function reject(status: number, error: string, headers: Record<string, string> = {}) {
	return json({ ok: false, error }, { status, headers: { ...noStore, ...headers } });
}

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	if (!config.medsosBrowserEnabled) {
		return reject(503, 'Eksperimen browser medsos sedang dinonaktifkan oleh server.');
	}

	const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? null;
	const ipHash = hashWithPepper(getClientAddress(), config.rateLimitPepper);
	const ipLimit = await auth.checkRateLimit({
		scope: 'medsos-browser-upload-ip',
		keyHash: ipHash,
		limit: MEDSOS_BROWSER_LIMITS.uploadRateLimitPerIpPerMinute,
		windowSeconds: 60
	});
	if (!ipLimit.allowed) {
		return reject(429, 'Terlalu banyak percobaan unggah sesi.', {
			'Retry-After': String(ipLimit.retryAfter)
		});
	}

	if (!bearer || !browserConnectCodePattern.test(bearer)) {
		return reject(401, 'Kode sambung sekali pakai tidak valid.');
	}

	const codeLimit = await auth.checkRateLimit({
		scope: 'medsos-browser-upload-code',
		keyHash: hashToken(bearer),
		limit: MEDSOS_BROWSER_LIMITS.uploadRateLimitPerCodePerMinute,
		windowSeconds: 60
	});
	if (!codeLimit.allowed) {
		return reject(429, 'Terlalu banyak percobaan untuk kode ini.', {
			'Retry-After': String(codeLimit.retryAfter)
		});
	}

	if (!isJsonRequest(request)) {
		return reject(415, 'Permintaan harus memakai Content-Type application/json.');
	}

	const contentLength = Number(request.headers.get('content-length') ?? '0');
	if (contentLength > maxUploadEnvelopeBytes) {
		return reject(413, 'Payload sesi melebihi batas ukuran.');
	}

	const raw = await request.text();
	if (Buffer.byteLength(raw, 'utf8') > maxUploadEnvelopeBytes) {
		return reject(413, 'Payload sesi melebihi batas ukuran.');
	}

	let parsedBody: unknown;
	try {
		parsedBody = JSON.parse(raw);
	} catch {
		return reject(400, 'JSON payload sesi tidak valid.');
	}

	const rawState =
		typeof parsedBody === 'object' &&
		parsedBody !== null &&
		!Array.isArray(parsedBody) &&
		'storageState' in parsedBody
			? parsedBody.storageState
			: parsedBody;

	try {
		const saved = await completeBrowserSessionUploadFromServer({
			code: bearer,
			rawState,
			keyRing: config.secretsKeyRing,
			allowLocalhostForTest: false
		});
		return json({ ok: true, ...saved }, { headers: noStore });
	} catch (error) {
		if (error instanceof BrowserConnectError) {
			return reject(error.status, error.message);
		}
		return reject(500, 'Gagal menyimpan sesi browser eksperimen.');
	}
};
