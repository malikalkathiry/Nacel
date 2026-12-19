import { createHash, randomBytes } from 'node:crypto';

const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
const bodyLength = 40;

export const runTokenPattern = /^api-[a-z2-7]{40}$/;

export function newRunToken() {
	const bytes = randomBytes(bodyLength);
	let body = '';
	for (const byte of bytes) body += alphabet[byte & 31];
	return `api-${body}`;
}

export function hashRunToken(token: string) {
	return createHash('sha256').update(token).digest('hex');
}
