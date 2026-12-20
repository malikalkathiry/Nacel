import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';

const algorithm = 'aes-256-gcm';
const nonceLength = 12;
const authTagLength = 16;
const maxPlaintextBytes = 16368;
const base64KeyPattern = /^[A-Za-z0-9+/]{43}=$/;
const uuidSchema = z.uuid();

export type SecretsKeyRing = {
	activeVersion: number;
	keys: ReadonlyMap<number, Buffer>;
};

export type EncryptedSecret = {
	ciphertext: Buffer;
	nonce: Buffer;
	keyVersion: number;
};

export type DecryptSecretInput = {
	workspaceId: string;
	kind: string;
	ciphertext: Buffer | Uint8Array;
	nonce: Buffer | Uint8Array;
	keyVersion: number;
};

function hasControlChars(value: string): boolean {
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i);
		if (code < 32 || code === 127) return true;
	}
	return false;
}

export function parseSecretKind(kind: string): string {
	if (typeof kind !== 'string') {
		throw new Error('Jenis rahasia tidak valid');
	}
	const trimmed = kind.trim();
	if (trimmed !== kind || trimmed.length < 1 || trimmed.length > 80 || hasControlChars(trimmed)) {
		throw new Error('Jenis rahasia tidak valid');
	}
	return trimmed;
}

export function parseSecretsKey(raw: string): Buffer {
	if (typeof raw !== 'string') {
		throw new Error('Kunci brankas harus berupa string base64 32 byte');
	}
	const trimmed = raw.trim();
	if (!base64KeyPattern.test(trimmed)) {
		throw new Error('Kunci brankas harus berupa 32 byte base64 yang valid');
	}
	const key = Buffer.from(trimmed, 'base64');
	if (key.length !== 32) {
		throw new Error('Kunci brankas harus tepat 32 byte');
	}
	return key;
}

export function parseKeyVersion(raw: string | number | undefined, fallback = 1): number {
	if (raw === undefined || raw === '') return fallback;
	const parsed = typeof raw === 'number' ? raw : Number(raw.trim());
	if (!Number.isInteger(parsed) || parsed < 1 || parsed > 2147483647) {
		throw new Error('Versi kunci brankas tidak valid');
	}
	return parsed;
}

export function createSecretsKeyRing(input: {
	key: string;
	version?: number;
	previousKeys?: Record<number, string> | string;
}): SecretsKeyRing {
	const activeVersion = parseKeyVersion(input.version, 1);
	const keys = new Map<number, Buffer>();
	keys.set(activeVersion, parseSecretsKey(input.key));

	if (typeof input.previousKeys === 'string') {
		for (const part of input.previousKeys.split(',')) {
			const entry = part.trim();
			if (!entry) continue;
			const sep = entry.indexOf(':');
			if (sep <= 0) {
				throw new Error('Format daftar kunci lama tidak valid');
			}
			const version = parseKeyVersion(entry.slice(0, sep));
			if (keys.has(version)) {
				throw new Error('Versi kunci brankas duplikat');
			}
			keys.set(version, parseSecretsKey(entry.slice(sep + 1)));
		}
	} else if (input.previousKeys) {
		for (const [rawVersion, rawKey] of Object.entries(input.previousKeys)) {
			const version = parseKeyVersion(rawVersion);
			if (keys.has(version)) {
				throw new Error('Versi kunci brankas duplikat');
			}
			keys.set(version, parseSecretsKey(rawKey));
		}
	}

	return { activeVersion, keys };
}

export function createSecretsKeyRingFromEnv(env: {
	SECRETS_KEY?: string;
	SECRETS_KEY_VERSION?: string;
	SECRETS_PREVIOUS_KEYS?: string;
}): SecretsKeyRing {
	if (!env.SECRETS_KEY) {
		throw new Error('SECRETS_KEY belum diisi');
	}
	return createSecretsKeyRing({
		key: env.SECRETS_KEY,
		version: parseKeyVersion(env.SECRETS_KEY_VERSION, 1),
		previousKeys: env.SECRETS_PREVIOUS_KEYS
	});
}

export function buildSecretAad(workspaceId: string, kind: string): Buffer {
	const normalizedWorkspaceId = uuidSchema.parse(workspaceId).toLowerCase();
	const normalizedKind = parseSecretKind(kind);
	return Buffer.from(`${normalizedWorkspaceId}:${normalizedKind}`, 'utf8');
}

export function encryptSecret(
	input: { workspaceId: string; kind: string; plaintext: string },
	keyRing: SecretsKeyRing
): EncryptedSecret {
	const key = keyRing.keys.get(keyRing.activeVersion);
	if (!key || key.length !== 32) {
		throw new Error('Kunci aktif brankas tidak tersedia');
	}
	if (typeof input.plaintext !== 'string') {
		throw new Error('Nilai rahasia harus berupa teks');
	}
	const plainBytes = Buffer.from(input.plaintext, 'utf8');
	if (plainBytes.length < 1 || plainBytes.length > maxPlaintextBytes) {
		throw new Error('Ukuran rahasia tidak valid');
	}
	const aad = buildSecretAad(input.workspaceId, input.kind);
	const nonce = randomBytes(nonceLength);
	const cipher = createCipheriv(algorithm, key, nonce, { authTagLength });
	cipher.setAAD(aad);
	const encrypted = Buffer.concat([cipher.update(plainBytes), cipher.final()]);
	const tag = cipher.getAuthTag();
	return {
		ciphertext: Buffer.concat([encrypted, tag]),
		nonce,
		keyVersion: keyRing.activeVersion
	};
}

export function decryptSecret(input: DecryptSecretInput, keyRing: SecretsKeyRing): string {
	const key = keyRing.keys.get(input.keyVersion);
	if (!key || key.length !== 32) {
		throw new Error('Versi kunci brankas tidak tersedia');
	}
	const ciphertext = Buffer.isBuffer(input.ciphertext)
		? input.ciphertext
		: Buffer.from(input.ciphertext);
	const nonce = Buffer.isBuffer(input.nonce) ? input.nonce : Buffer.from(input.nonce);
	if (nonce.length !== nonceLength || ciphertext.length < authTagLength + 1) {
		throw new Error('Payload terenkripsi tidak valid');
	}
	const aad = buildSecretAad(input.workspaceId, input.kind);
	const encrypted = ciphertext.subarray(0, ciphertext.length - authTagLength);
	const tag = ciphertext.subarray(ciphertext.length - authTagLength);
	const decipher = createDecipheriv(algorithm, key, nonce, { authTagLength });
	decipher.setAAD(aad);
	decipher.setAuthTag(tag);
	const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
	return decrypted.toString('utf8');
}
