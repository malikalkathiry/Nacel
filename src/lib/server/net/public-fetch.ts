import { lookup as dnsLookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export class PublicFetchError extends Error {}

const blocked = new BlockList();
const blockedV4 = [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4]
] as const;
const blockedV6 = [
	['::', 128],
	['::1', 128],
	['64:ff9b::', 96],
	['100::', 64],
	['2001::', 32],
	['2001:db8::', 32],
	['2002::', 16],
	['fc00::', 7],
	['fe80::', 10],
	['ff00::', 8]
] as const;
for (const [network, prefix] of blockedV4) blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of blockedV6) blocked.addSubnet(network, prefix, 'ipv6');

export function isPublicAddress(address: string) {
	const family = isIP(address);
	if (family === 0) return false;
	return !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

const guardedLookup: LookupFunction = (hostname, options, callback) => {
	dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
		if (error) return callback(error, '', 4);
		if (addresses.length === 0 || addresses.some((entry) => !isPublicAddress(entry.address))) {
			return callback(new PublicFetchError('alamat tujuan bukan alamat publik'), '', 4);
		}
		if (options.all) return callback(null, addresses);
		return callback(null, addresses[0].address, addresses[0].family);
	});
};

function parseTarget(rawUrl: string) {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		throw new PublicFetchError('URL tidak valid');
	}
	if (url.protocol !== 'https:') throw new PublicFetchError('hanya https yang diizinkan');
	if (url.port !== '' && url.port !== '443') throw new PublicFetchError('port tidak diizinkan');
	if (url.username || url.password) throw new PublicFetchError('URL berisi kredensial');
	const literal = url.hostname.replace(/^\[|\]$/g, '');
	if (isIP(literal) !== 0 && !isPublicAddress(literal)) {
		throw new PublicFetchError('alamat tujuan bukan alamat publik');
	}
	return url;
}

type Hop = { redirect: string } | { bytes: Buffer; contentType: string | null };

function requestOnce(url: URL, maxBytes: number, timeoutMs: number) {
	return new Promise<Hop>((resolve, reject) => {
		const req = request(
			url,
			{ method: 'GET', lookup: guardedLookup, signal: AbortSignal.timeout(timeoutMs) },
			(response) => {
				const status = response.statusCode ?? 0;
				const location = response.headers.location;
				if (status >= 300 && status < 400 && location) {
					response.resume();
					return resolve({ redirect: location });
				}
				if (status !== 200) {
					response.resume();
					return reject(new PublicFetchError(`balasan HTTP ${status}`));
				}
				const chunks: Buffer[] = [];
				let total = 0;
				response.on('data', (chunk: Buffer) => {
					total += chunk.length;
					if (total > maxBytes) {
						req.destroy(new PublicFetchError('isi terlalu besar'));
						return;
					}
					chunks.push(chunk);
				});
				response.on('end', () =>
					resolve({
						bytes: Buffer.concat(chunks),
						contentType: response.headers['content-type'] ?? null
					})
				);
				response.on('error', reject);
			}
		);
		req.on('error', reject);
		req.end();
	});
}

export async function fetchPublicBytes(
	rawUrl: string,
	options: { maxBytes: number; timeoutMs?: number; maxRedirects?: number }
) {
	let current = rawUrl;
	for (let hop = 0; hop <= (options.maxRedirects ?? 3); hop++) {
		const target = parseTarget(current);
		const result = await requestOnce(target, options.maxBytes, options.timeoutMs ?? 20_000);
		if ('redirect' in result) {
			current = new URL(result.redirect, target).toString();
			continue;
		}
		return result;
	}
	throw new PublicFetchError('terlalu banyak pengalihan');
}

export function sniffImageMime(bytes: Buffer) {
	if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
		return 'image/png';
	}
	if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
	if (
		bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
		bytes.subarray(8, 12).toString('latin1') === 'WEBP'
	) {
		return 'image/webp';
	}
	return null;
}
