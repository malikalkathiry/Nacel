import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { enqueueRun } from '../../src/lib/server/agent/enqueue.ts';
import { hashRunToken, newRunToken } from '../../src/lib/server/agent/run-token.ts';
import { callTool } from '../../src/lib/server/agent/tool-call.ts';
import { listConnectionsOverview } from '../../src/lib/server/connections/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { auditEvents, cashAccounts, workspaceSecrets } from '../../src/lib/server/db/schema.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import {
	createSecretsKeyRing,
	createSecretsKeyRingFromEnv,
	decryptSecret,
	encryptSecret,
	parseSecretsKey
} from '../../src/lib/server/vault/crypto.ts';
import {
	deleteSecret,
	getSecretMeta,
	hasSecret,
	putSecret
} from '../../src/lib/server/vault/index.ts';
import { readSecretForWorker } from '../../worker/secrets.ts';
import { useDatabase } from '../support/database.ts';
import { failureCode } from '../support/errors.ts';

const database = useDatabase();

function makeBase64Key() {
	return randomBytes(32).toString('base64');
}

describe('brankas kredensial terenkripsi', () => {
	it('memvalidasi kunci, roundtrip AES-256-GCM, rotasi versi kunci, serta menolak AAD/kunci/payload salah', () => {
		const keyV1 = makeBase64Key();
		const keyV2 = makeBase64Key();
		const ringV1 = createSecretsKeyRing({ key: keyV1, version: 1 });
		const ringV2 = createSecretsKeyRing({
			key: keyV2,
			version: 2,
			previousKeys: { 1: keyV1 }
		});
		const ringWrongKey = createSecretsKeyRing({ key: makeBase64Key(), version: 1 });
		const ringOnlyV2 = createSecretsKeyRing({ key: keyV2, version: 2 });

		expect(() => parseSecretsKey('bukan-base64')).toThrow();
		expect(() => parseSecretsKey(randomBytes(16).toString('base64'))).toThrow();
		expect(() => createSecretsKeyRingFromEnv({})).toThrow('SECRETS_KEY belum diisi');
		expect(parseSecretsKey(keyV1)).toHaveLength(32);

		const wsA = crypto.randomUUID();
		const wsB = crypto.randomUUID();
		const plaintext = 'sandi-palsu-uji-βeta-123';

		const encrypted = encryptSecret({ workspaceId: wsA, kind: 'kas_imap:test', plaintext }, ringV1);
		expect(encrypted.keyVersion).toBe(1);
		expect(encrypted.nonce).toHaveLength(12);
		expect(encrypted.ciphertext.toString('utf8')).not.toContain(plaintext);

		expect(
			decryptSecret(
				{
					workspaceId: wsA,
					kind: 'kas_imap:test',
					ciphertext: encrypted.ciphertext,
					nonce: encrypted.nonce,
					keyVersion: encrypted.keyVersion
				},
				ringV1
			)
		).toBe(plaintext);

		expect(
			decryptSecret(
				{
					workspaceId: wsA,
					kind: 'kas_imap:test',
					ciphertext: encrypted.ciphertext,
					nonce: encrypted.nonce,
					keyVersion: encrypted.keyVersion
				},
				ringV2
			)
		).toBe(plaintext);

		expect(() =>
			decryptSecret(
				{
					workspaceId: wsB,
					kind: 'kas_imap:test',
					ciphertext: encrypted.ciphertext,
					nonce: encrypted.nonce,
					keyVersion: encrypted.keyVersion
				},
				ringV1
			)
		).toThrow();

		expect(() =>
			decryptSecret(
				{
					workspaceId: wsA,
					kind: 'kas_imap:lain',
					ciphertext: encrypted.ciphertext,
					nonce: encrypted.nonce,
					keyVersion: encrypted.keyVersion
				},
				ringV1
			)
		).toThrow();

		expect(() =>
			decryptSecret(
				{
					workspaceId: wsA,
					kind: 'kas_imap:test',
					ciphertext: encrypted.ciphertext,
					nonce: encrypted.nonce,
					keyVersion: encrypted.keyVersion
				},
				ringWrongKey
			)
		).toThrow();

		expect(() =>
			decryptSecret(
				{
					workspaceId: wsA,
					kind: 'kas_imap:test',
					ciphertext: encrypted.ciphertext,
					nonce: encrypted.nonce,
					keyVersion: encrypted.keyVersion
				},
				ringOnlyV2
			)
		).toThrow();

		const tampered = Buffer.from(encrypted.ciphertext);
		tampered[0] ^= 0xff;
		expect(() =>
			decryptSecret(
				{
					workspaceId: wsA,
					kind: 'kas_imap:test',
					ciphertext: tampered,
					nonce: encrypted.nonce,
					keyVersion: encrypted.keyVersion
				},
				ringV1
			)
		).toThrow();

		const encryptedV2 = encryptSecret(
			{ workspaceId: wsA, kind: 'kas_imap:test', plaintext: 'sandi-baru-v2' },
			ringV2
		);
		expect(encryptedV2.keyVersion).toBe(2);
		expect(
			decryptSecret(
				{
					workspaceId: wsA,
					kind: 'kas_imap:test',
					ciphertext: encryptedV2.ciphertext,
					nonce: encryptedV2.nonce,
					keyVersion: encryptedV2.keyVersion
				},
				ringV2
			)
		).toBe('sandi-baru-v2');
	});

	it('menegakkan RLS, pembatasan kolom nacel_app, dekripsi hanya lewat fungsi SECURITY DEFINER worker, dan isolasi tenant', async () => {
		const a = await database.createTenant('sec-a');
		const b = await database.createTenant('sec-b');
		const keyV1 = makeBase64Key();
		const keyV2 = makeBase64Key();
		const ringV1 = createSecretsKeyRing({ key: keyV1, version: 1 });
		const ringV2 = createSecretsKeyRing({
			key: keyV2,
			version: 2,
			previousKeys: `1:${keyV1}`
		});
		const ringWrong = createSecretsKeyRing({ key: makeBase64Key(), version: 1 });

		const kind = 'kas_imap:utama';
		const secretOne = 'rahasia-dummy-pertama-xyz';
		const secretTwo = 'rahasia-dummy-kedua-rotasi';

		const saved = await withWorkspace(database.app, a, (db) =>
			putSecret(
				db,
				{
					workspaceId: a.workspaceId,
					kind,
					label: 'Mailbox BCA Uji',
					plaintext: secretOne
				},
				ringV1
			)
		);
		expect(saved.kind).toBe(kind);
		expect(saved.label).toBe('Mailbox BCA Uji');
		expect(saved.keyVersion).toBe(1);
		expect(saved.rotatedAt).toBeNull();
		expect(JSON.stringify(saved)).not.toContain(secretOne);

		expect(
			await withWorkspace(database.app, a, (db) =>
				hasSecret(db, { workspaceId: a.workspaceId, kind })
			)
		).toBe(true);
		expect(
			await withWorkspace(database.app, b, (db) =>
				hasSecret(db, { workspaceId: a.workspaceId, kind })
			)
		).toBe(false);
		expect(
			await withWorkspace(database.app, b, (db) =>
				getSecretMeta(db, { workspaceId: a.workspaceId, kind })
			)
		).toBeNull();

		const appSelectAll = await failureCode(() =>
			withWorkspace(database.app, a, (db) => db.select().from(workspaceSecrets))
		);
		const appSelectCiphertext = await failureCode(() =>
			withWorkspace(database.app, a, (db) =>
				db.select({ ciphertext: workspaceSecrets.ciphertext }).from(workspaceSecrets)
			)
		);
		const appSelectNonce = await failureCode(() =>
			withWorkspace(database.app, a, (db) =>
				db.select({ nonce: workspaceSecrets.nonce }).from(workspaceSecrets)
			)
		);
		const appUpdate = await failureCode(() =>
			withWorkspace(database.app, a, (db) => db.update(workspaceSecrets).set({ label: 'diubah' }))
		);
		const appCallDefiner = await failureCode(() =>
			database.app.query('SELECT * FROM read_workspace_secret($1, $2)', [a.workspaceId, kind])
		);
		const workerDirectCiphertext = await failureCode(() =>
			database.worker.query('SELECT ciphertext FROM workspace_secrets WHERE workspace_id = $1', [
				a.workspaceId
			])
		);
		const crossInsert = await failureCode(() =>
			withWorkspace(database.app, b, (db) =>
				putSecret(
					db,
					{ workspaceId: a.workspaceId, kind: 'palsu', plaintext: 'tidak-boleh' },
					ringV1
				)
			)
		);

		expect([
			appSelectAll,
			appSelectCiphertext,
			appSelectNonce,
			appUpdate,
			appCallDefiner,
			workerDirectCiphertext,
			crossInsert
		]).toEqual(Array(7).fill('42501'));

		const decryptedOne = await readSecretForWorker(
			database.worker,
			{ workspaceId: a.workspaceId, kind },
			ringV1
		);
		expect(decryptedOne).toMatchObject({
			kind,
			label: 'Mailbox BCA Uji',
			plaintext: secretOne,
			keyVersion: 1
		});

		await expect(
			readSecretForWorker(database.worker, { workspaceId: a.workspaceId, kind }, ringWrong)
		).rejects.toThrow();

		const deletedByB = await withWorkspace(database.app, b, (db) =>
			deleteSecret(db, { workspaceId: a.workspaceId, kind })
		);
		expect(deletedByB).toBe(false);
		expect(
			await withWorkspace(database.app, a, (db) =>
				hasSecret(db, { workspaceId: a.workspaceId, kind })
			)
		).toBe(true);

		const rotated = await withWorkspace(database.app, a, (db) =>
			putSecret(
				db,
				{
					workspaceId: a.workspaceId,
					kind,
					label: 'Mailbox BCA Uji v2',
					plaintext: secretTwo
				},
				ringV2
			)
		);
		expect(rotated.keyVersion).toBe(2);
		expect(rotated.createdAt.getTime()).toBe(saved.createdAt.getTime());
		expect(rotated.rotatedAt).not.toBeNull();

		const decryptedTwo = await readSecretForWorker(
			database.worker,
			{ workspaceId: a.workspaceId, kind },
			ringV2
		);
		expect(decryptedTwo?.plaintext).toBe(secretTwo);
		expect(decryptedTwo?.keyVersion).toBe(2);

		await database.admin.query(
			`INSERT INTO workspace_secrets (workspace_id, kind, label, ciphertext, nonce, key_version)
			 SELECT $1, kind, label, ciphertext, nonce, key_version
			 FROM workspace_secrets WHERE workspace_id = $2 AND kind = $3`,
			[b.workspaceId, a.workspaceId, kind]
		);
		await expect(
			readSecretForWorker(database.worker, { workspaceId: b.workspaceId, kind }, ringV2)
		).rejects.toThrow();

		const deletedByA = await withWorkspace(database.app, a, (db) =>
			deleteSecret(db, { workspaceId: a.workspaceId, kind })
		);
		expect(deletedByA).toBe(true);
		expect(
			await withWorkspace(database.app, a, (db) =>
				hasSecret(db, { workspaceId: a.workspaceId, kind })
			)
		).toBe(false);
		expect(
			await readSecretForWorker(database.worker, { workspaceId: a.workspaceId, kind }, ringV2)
		).toBeNull();
	});

	it('tidak membocorkan rahasia ke audit, log konsol, atau keluaran list_connections', async () => {
		const a = await database.createTenant('sec-leak');
		const ring = createSecretsKeyRing({ key: makeBase64Key(), version: 1 });
		const canarySecret = 'canary-rahasia-tidak-boleh-bocor-998877';

		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

		try {
			await withWorkspace(database.app, a, async (db) => {
				const [acc] = await db
					.insert(cashAccounts)
					.values({
						workspaceId: a.workspaceId,
						name: 'Rekening Kas Uji',
						accountType: 'bank',
						accountNumberLast4: '4321',
						openingBalanceIdr: 0,
						createdByType: 'user',
						createdById: a.userId
					})
					.returning({ id: cashAccounts.id });

				await submitProposal(
					db,
					{ workspaceId: a.workspaceId, actor: { type: 'user', id: a.userId } },
					{
						actionType: 'connector.configure_bank_email',
						params: {
							cashAccountId: acc.id,
							senderFilter: '@bca.co.id',
							mailboxHint: 'Kas Toko',
							effectiveFrom: '2026-12-01'
						},
						idempotencyKey: crypto.randomUUID(),
						mode: 'direct'
					}
				);

				await putSecret(
					db,
					{
						workspaceId: a.workspaceId,
						kind: `kas_imap:${acc.id}`,
						label: 'BCA Kas Toko',
						plaintext: canarySecret
					},
					ring
				);
			});

			const decrypted = await readSecretForWorker(
				database.worker,
				{
					workspaceId: a.workspaceId,
					kind: await withWorkspace(database.app, a, async (db) => {
						const [row] = await db
							.select({ kind: workspaceSecrets.kind })
							.from(workspaceSecrets)
							.limit(1);
						return row.kind;
					})
				},
				ring
			);
			expect(decrypted?.plaintext).toBe(canarySecret);

			const overview = await withWorkspace(database.app, a, (db) => listConnectionsOverview(db));
			expect(JSON.stringify(overview)).not.toContain(canarySecret);

			const auditRows = await withWorkspace(database.app, a, (db) =>
				db
					.select({
						eventType: auditEvents.eventType,
						before: auditEvents.before,
						after: auditEvents.after
					})
					.from(auditEvents)
					.orderBy(sql`${auditEvents.seq} ASC`)
			);
			expect(JSON.stringify(auditRows)).not.toContain(canarySecret);

			const queued = await withWorkspace(database.app, a, (db) =>
				enqueueRun(db, {
					workspaceId: a.workspaceId,
					userId: a.userId,
					threadId: null,
					prompt: 'Cek koneksi',
					workspaceDailyLimit: 100,
					globalDailyLimit: 1000
				})
			);
			if (!queued.ok) throw new Error('enqueue gagal');

			const token = newRunToken();
			await database.worker.query('SELECT * FROM claim_agent_run($1, $2, $3, 180)', [
				queued.runId,
				'w-sec',
				hashRunToken(token)
			]);

			const toolRes = await callTool(database.app, {
				token,
				tool: 'list_connections',
				body: {}
			});
			expect(toolRes.status).toBe(200);
			expect(JSON.stringify(toolRes.body)).not.toContain(canarySecret);
			expect(JSON.stringify(toolRes.body)).not.toContain('ciphertext');

			for (const spy of [logSpy, errorSpy, warnSpy]) {
				for (const call of spy.mock.calls) {
					expect(JSON.stringify(call)).not.toContain(canarySecret);
				}
			}
		} finally {
			logSpy.mockRestore();
			errorSpy.mockRestore();
			warnSpy.mockRestore();
		}
	});
	it('simpan kedua menunggu simpan pertama selesai lalu berhasil menimpanya', async () => {
		const tenant = await database.createTenant('sec-paralel');
		const ring = createSecretsKeyRing({ key: makeBase64Key(), version: 1 });
		const save = (db: Parameters<typeof putSecret>[0], plaintext: string) =>
			putSecret(db, { workspaceId: tenant.workspaceId, kind: 'kas_imap:paralel', plaintext }, ring);
		let firstSaved!: () => void;
		let releaseFirst!: () => void;
		const firstSavedSignal = new Promise<void>((resolve) => (firstSaved = resolve));
		const releaseSignal = new Promise<void>((resolve) => (releaseFirst = resolve));

		const first = withWorkspace(database.app, tenant, async (db) => {
			await save(db, 'rahasia-uji-satu');
			firstSaved();
			await releaseSignal;
		});
		await firstSavedSignal;
		const second = withWorkspace(database.app, tenant, (db) => save(db, 'rahasia-uji-dua'));
		await new Promise((resolve) => setTimeout(resolve, 300));
		releaseFirst();

		await expect(Promise.all([first, second])).resolves.toBeDefined();
		const rows = await withWorkspace(database.app, tenant, (db) =>
			db.select({ kind: workspaceSecrets.kind }).from(workspaceSecrets)
		);
		expect(rows).toHaveLength(1);
	});
});
