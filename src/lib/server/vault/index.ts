import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/context.js';
import { workspaceSecrets } from '../db/schema.js';
import { encryptSecret, parseSecretKind, type SecretsKeyRing } from './crypto.js';

const uuidSchema = z.uuid();

export type SecretMetadata = {
	kind: string;
	label: string | null;
	keyVersion: number;
	createdAt: Date;
	rotatedAt: Date | null;
};

function parseLabel(label?: string | null): string | null {
	if (label === undefined || label === null) return null;
	const trimmed = label.trim();
	if (trimmed.length < 1 || trimmed.length > 160) {
		throw new Error('Label rahasia harus 1 sampai 160 karakter');
	}
	return trimmed;
}

export async function putSecret(
	db: Database,
	input: { workspaceId: string; kind: string; label?: string | null; plaintext: string },
	keyRing: SecretsKeyRing
): Promise<SecretMetadata> {
	const workspaceId = uuidSchema.parse(input.workspaceId);
	const kind = parseSecretKind(input.kind);
	const label = parseLabel(input.label);
	const encrypted = encryptSecret({ workspaceId, kind, plaintext: input.plaintext }, keyRing);
	await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`secret:${workspaceId}:${kind}`}))`);

	const removed = await db
		.delete(workspaceSecrets)
		.where(and(eq(workspaceSecrets.workspaceId, workspaceId), eq(workspaceSecrets.kind, kind)))
		.returning({ createdAt: workspaceSecrets.createdAt });

	const previousCreatedAt = removed[0]?.createdAt ?? null;
	const [saved] = await db
		.insert(workspaceSecrets)
		.values({
			workspaceId,
			kind,
			label,
			ciphertext: encrypted.ciphertext,
			nonce: encrypted.nonce,
			keyVersion: encrypted.keyVersion,
			...(previousCreatedAt ? { createdAt: previousCreatedAt, rotatedAt: sql`now()` } : {})
		})
		.returning({
			kind: workspaceSecrets.kind,
			label: workspaceSecrets.label,
			keyVersion: workspaceSecrets.keyVersion,
			createdAt: workspaceSecrets.createdAt,
			rotatedAt: workspaceSecrets.rotatedAt
		});

	return saved;
}

export async function deleteSecret(
	db: Database,
	input: { workspaceId: string; kind: string }
): Promise<boolean> {
	const workspaceId = uuidSchema.parse(input.workspaceId);
	const kind = parseSecretKind(input.kind);
	await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`secret:${workspaceId}:${kind}`}))`);
	const deleted = await db
		.delete(workspaceSecrets)
		.where(and(eq(workspaceSecrets.workspaceId, workspaceId), eq(workspaceSecrets.kind, kind)))
		.returning({ kind: workspaceSecrets.kind });
	return deleted.length > 0;
}

export async function hasSecret(
	db: Database,
	input: { workspaceId: string; kind: string }
): Promise<boolean> {
	const workspaceId = uuidSchema.parse(input.workspaceId);
	const kind = parseSecretKind(input.kind);
	const rows = await db
		.select({ kind: workspaceSecrets.kind })
		.from(workspaceSecrets)
		.where(and(eq(workspaceSecrets.workspaceId, workspaceId), eq(workspaceSecrets.kind, kind)))
		.limit(1);
	return rows.length > 0;
}

export async function getSecretMeta(
	db: Database,
	input: { workspaceId: string; kind: string }
): Promise<SecretMetadata | null> {
	const workspaceId = uuidSchema.parse(input.workspaceId);
	const kind = parseSecretKind(input.kind);
	const [row] = await db
		.select({
			kind: workspaceSecrets.kind,
			label: workspaceSecrets.label,
			keyVersion: workspaceSecrets.keyVersion,
			createdAt: workspaceSecrets.createdAt,
			rotatedAt: workspaceSecrets.rotatedAt
		})
		.from(workspaceSecrets)
		.where(and(eq(workspaceSecrets.workspaceId, workspaceId), eq(workspaceSecrets.kind, kind)))
		.limit(1);
	return row ?? null;
}
