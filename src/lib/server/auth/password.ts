import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const cost = 32768;
const blockSize = 8;
const parallelism = 1;
const keyLength = 64;
const maxMemory = 128 * cost * blockSize * 2;

function derive(password: string, salt: Buffer, n: number, r: number, p: number) {
	return new Promise<Buffer>((resolve, reject) => {
		scrypt(
			password.normalize('NFKC'),
			salt,
			keyLength,
			{ N: n, r, p, maxmem: maxMemory },
			(error, key) => (error ? reject(error) : resolve(key))
		);
	});
}

export async function hashPassword(password: string) {
	const salt = randomBytes(16);
	const key = await derive(password, salt, cost, blockSize, parallelism);
	return [
		'scrypt',
		cost,
		blockSize,
		parallelism,
		salt.toString('base64url'),
		key.toString('base64url')
	].join('$');
}

export async function verifyPassword(password: string, stored: string) {
	const parts = stored.split('$');
	if (parts.length !== 6) return false;
	const [scheme, n, r, p, salt, key] = parts;
	const bounded = (value: string, min: number, max: number) =>
		Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max;
	if (scheme !== 'scrypt' || !bounded(n, 1024, cost) || !bounded(r, 1, 16) || !bounded(p, 1, 4)) {
		return false;
	}
	const expected = Buffer.from(key, 'base64url');
	const actual = await derive(
		password,
		Buffer.from(salt, 'base64url'),
		Number(n),
		Number(r),
		Number(p)
	);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export const placeholderHash = await hashPassword('placeholder-for-unknown-accounts');
