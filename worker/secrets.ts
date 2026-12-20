import type pg from 'pg';
import { z } from 'zod';
import {
	createSecretsKeyRingFromEnv,
	decryptSecret,
	parseSecretKind,
	type SecretsKeyRing
} from '../src/lib/server/vault/crypto.ts';

const uuidSchema = z.uuid();

export type WorkerDecryptedSecret = {
	kind: string;
	label: string | null;
	plaintext: string;
	keyVersion: number;
	createdAt: Date;
	rotatedAt: Date | null;
};

export function getWorkerSecretsKeyRing(
	env: Record<string, string | undefined> = process.env
): SecretsKeyRing {
	return createSecretsKeyRingFromEnv(env);
}

export async function readSecretForWorker(
	pool: pg.Pool,
	input: { workspaceId: string; kind: string },
	keyRing: SecretsKeyRing = getWorkerSecretsKeyRing()
): Promise<WorkerDecryptedSecret | null> {
	const workspaceId = uuidSchema.parse(input.workspaceId);
	const kind = parseSecretKind(input.kind);

	const { rows } = await pool.query<{
		kind: string;
		label: string | null;
		ciphertext: Buffer;
		nonce: Buffer;
		key_version: number;
		created_at: Date;
		rotated_at: Date | null;
	}>(
		'SELECT kind, label, ciphertext, nonce, key_version, created_at, rotated_at FROM read_workspace_secret($1, $2)',
		[workspaceId, kind]
	);

	const row = rows[0];
	if (!row) return null;

	const plaintext = decryptSecret(
		{
			workspaceId,
			kind: row.kind,
			ciphertext: row.ciphertext,
			nonce: row.nonce,
			keyVersion: row.key_version
		},
		keyRing
	);

	return {
		kind: row.kind,
		label: row.label,
		plaintext,
		keyVersion: row.key_version,
		createdAt: row.created_at,
		rotatedAt: row.rotated_at
	};
}
