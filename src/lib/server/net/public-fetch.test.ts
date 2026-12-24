import { describe, expect, it } from 'vitest';
import {
	fetchPublicBytes,
	isPublicAddress,
	PublicFetchError,
	sniffImageMime
} from './public-fetch.ts';

describe('isPublicAddress', () => {
	it.each([
		'127.0.0.1',
		'10.1.2.3',
		'172.16.0.5',
		'172.31.255.255',
		'192.168.1.1',
		'169.254.169.254',
		'100.64.0.1',
		'0.0.0.0',
		'224.0.0.1',
		'::1',
		'::',
		'fe80::1',
		'fc00::1',
		'fd12:3456::1',
		'::ffff:127.0.0.1',
		'::ffff:10.0.0.1',
		'64:ff9b::7f00:1',
		'2002:7f00:1::1',
		'bukan-ip'
	])('menolak %s', (address) => {
		expect(isPublicAddress(address)).toBe(false);
	});

	it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111'])(
		'mengizinkan %s',
		(address) => {
			expect(isPublicAddress(address)).toBe(true);
		}
	);
});

describe('fetchPublicBytes', () => {
	const options = { maxBytes: 1024, timeoutMs: 2000 };

	it.each([
		'http://example.com/a.png',
		'https://127.0.0.1/a.png',
		'https://[::1]/a.png',
		'https://169.254.169.254/latest/meta-data/',
		'https://10.0.0.5/a.png',
		'https://user:pass@example.com/a.png',
		'https://example.com:8443/a.png',
		'file:///etc/passwd',
		'bukan url'
	])('menolak %s sebelum menghubungi jaringan', async (url) => {
		await expect(fetchPublicBytes(url, options)).rejects.toBeInstanceOf(PublicFetchError);
	});

	it('menolak nama host yang beralamat privat', async () => {
		await expect(fetchPublicBytes('https://localhost/a.png', options)).rejects.toThrow();
	});
});

describe('sniffImageMime', () => {
	it('mengenali PNG, JPEG, dan WebP dari isi berkas', () => {
		expect(sniffImageMime(Buffer.from('89504e470d0a1a0a0000', 'hex'))).toBe('image/png');
		expect(sniffImageMime(Buffer.from('ffd8ffe000104a46', 'hex'))).toBe('image/jpeg');
		expect(sniffImageMime(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp');
	});

	it('menolak isi yang bukan gambar', () => {
		expect(sniffImageMime(Buffer.from('<html>halo</html>'))).toBeNull();
		expect(sniffImageMime(Buffer.alloc(0))).toBeNull();
	});
});
