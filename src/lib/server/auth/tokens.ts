import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

export const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export function newToken() {
	return randomBytes(32).toString('base64url');
}

export function hashToken(token: string) {
	return createHash('sha256').update(token).digest('hex');
}

export function hashWithPepper(value: string, pepper: string) {
	return createHash('sha256').update(`${pepper}:${value}`).digest('hex');
}
