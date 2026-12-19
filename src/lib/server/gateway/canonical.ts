import { createHash } from 'node:crypto';

export const policyVersion = 1;

function canonicalize(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalize);
	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>)
				.filter(([, entry]) => entry !== undefined)
				.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
				.map(([key, entry]) => [key, canonicalize(entry)])
		);
	}
	return value;
}

export function canonicalJson(value: unknown) {
	return JSON.stringify(canonicalize(value));
}

function digest(value: unknown) {
	return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export function requestHash(input: { workspaceId: string; actionType: string; params: unknown }) {
	return digest(input);
}

export function payloadHash(input: {
	workspaceId: string;
	actionType: string;
	params: unknown;
	baseVersions: Record<string, number>;
	policyVersion: number;
}) {
	return digest(input);
}
