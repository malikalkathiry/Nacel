import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	getCashImportBatch,
	listCashAccounts,
	listCashImportBatches,
	listCashTransactions
} from '../../src/lib/server/cash/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import {
	cashAccounts,
	cashImportBatches,
	cashImportRows,
	proposals
} from '../../src/lib/server/db/schema.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import type { GatewayOutcome } from '../../src/lib/server/gateway/types.ts';
import { actions as imporActions } from '../../src/routes/(app)/kas/impor/+page.server.ts';
import { useDatabase } from '../support/database.ts';
import { failureCode } from '../support/errors.ts';

const database = useDatabase();

function entityIdOf(outcome: GatewayOutcome) {
	if (outcome.kind !== 'executed') throw new Error(`Expected executed, got ${outcome.kind}`);
	return (outcome.proposal.result as { entityId: string }).entityId;
}

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const gateway = (
		actionType: string,
		params: unknown,
		options: { actor?: 'user' | 'agent'; mode?: 'direct' | 'propose' } = {}
	) =>
		run((db) =>
			submitProposal(
				db,
				{
					workspaceId: created.workspaceId,
					actor:
						options.actor === 'agent'
							? { type: 'agent', id: null }
							: { type: 'user', id: created.userId }
				},
				{
					actionType,
					params,
					idempotencyKey: crypto.randomUUID(),
					mode: options.mode ?? (options.actor === 'agent' ? 'propose' : 'direct')
				}
			)
		);
	const approve = (proposalId: string, payloadHash: string) =>
		decideAndExecute(
			(work) => run(work),
			{ workspaceId: created.workspaceId, actor: { type: 'user', id: created.userId } },
			{ proposalId, decision: 'setuju', payloadHash }
		);
	const submitForm = (action: (event: never) => unknown, fields: [string, string][]) => {
		const body = new FormData();
		for (const [k, v] of fields) body.append(k, v);
		body.set('idempotencyKey', crypto.randomUUID());
		return action({
			request: new Request('http://localhost/kas/impor', { method: 'POST', body }),
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			}
		} as never) as Promise<{ done?: string; status?: number }>;
	};
	return { ...created, run, gateway, approve, submitForm };
}

describe('impor mutasi kas', () => {
	it('mengisolasi batch antar workspace, menolak unggah oleh agen, serta menegakkan GRANT dan FK', async () => {
		const a = await tenant('kas-imp-a');
		const b = await tenant('kas-imp-b');

		const accA = await a.gateway('cash_account.create', {
			name: 'BCA A',
			accountType: 'bank',
			openingBalanceIdr: 100000
		});
		const accAId = entityIdOf(accA);

		const agentCreate = await a.gateway(
			'cash_import.create',
			{
				accountId: accAId,
				fileName: 'mutasi.csv',
				fileSha256: 'a'.repeat(64),
				rows: [{ rowNo: 1, trxDateRaw: '2026-12-10', description: 'TRF', amountRaw: '50000' }]
			},
			{ actor: 'agent', mode: 'propose' }
		);
		expect(agentCreate).toMatchObject({ kind: 'rejected', code: 'forbidden' });

		const csv =
			'Tanggal,Keterangan,Masuk,Keluar\n10/12/2026,TRF A,50000,\n31/02/2026,Tanggal salah,10000,';
		const uploaded = await a.submitForm(imporActions.create, [
			['accountId', accAId],
			['fileName', 'bca.csv'],
			['csvText', csv],
			['colTrxDate', 'Tanggal'],
			['colDescription', 'Keterangan'],
			['colCreditIn', 'Masuk'],
			['colDebitOut', 'Keluar']
		]);
		expect(uploaded.done).toContain('bca.csv');

		const batchesA = await a.run((db) => listCashImportBatches(db));
		expect(batchesA).toHaveLength(1);
		expect(batchesA[0]).toMatchObject({ validRows: 1, errorRows: 1, status: 'draf' });
		expect(await b.run((db) => listCashImportBatches(db))).toEqual([]);

		expect(
			await failureCode(() =>
				b.run((db) =>
					db.insert(cashImportBatches).values({
						workspaceId: b.workspaceId,
						accountId: accAId,
						fileName: 'silang.csv',
						fileSha256: 'c'.repeat(64)
					})
				)
			)
		).toBe('23503');

		expect(
			await failureCode(() =>
				a.run((db) =>
					db
						.update(cashImportBatches)
						.set({ fileSha256: 'd'.repeat(64) })
						.where(sql`id = ${batchesA[0].id}`)
				)
			)
		).toBe('42501');

		expect(
			await failureCode(() =>
				a.run((db) => db.delete(cashImportRows).where(sql`batch_id = ${batchesA[0].id}`))
			)
		).toBe('42501');

		const dupFile = await a.submitForm(imporActions.create, [
			['accountId', accAId],
			['fileName', 'bca-ulang.csv'],
			['csvText', csv],
			['colTrxDate', 'Tanggal'],
			['colDescription', 'Keterangan'],
			['colCreditIn', 'Masuk'],
			['colDebitOut', 'Keluar']
		]);
		expect(dupFile.status).toBe(422);

		await a.submitForm(imporActions.cancel, [['batchId', batchesA[0].id]]);
		const reupload = await a.submitForm(imporActions.create, [
			['accountId', accAId],
			['fileName', 'bca-2.csv'],
			['csvText', csv],
			['colTrxDate', 'Tanggal'],
			['colDescription', 'Keterangan'],
			['colCreditIn', 'Masuk'],
			['colDebitOut', 'Keluar']
		]);
		expect(reupload.done).toContain('bca-2.csv');
	});

	it('mengimpor ke Belum dikategorikan tanpa mengubah saldo, aman saat komit paralel bertabrakan, dan mendeteksi approval basi', async () => {
		const t = await tenant('kas-imp-race');
		const acc = await t.gateway('cash_account.create', {
			name: 'Mandiri Race',
			accountType: 'bank',
			openingBalanceIdr: 200000
		});
		const accId = entityIdOf(acc);

		const b1Res = await t.gateway('cash_import.create', {
			accountId: accId,
			fileName: 'batch1.csv',
			fileSha256: createHash('sha256').update('b1').digest('hex'),
			rows: [
				{ rowNo: 1, trxDateRaw: '2026-12-15', description: 'TRF SAMA', amountRaw: '45000' },
				{ rowNo: 2, trxDateRaw: '2026-12-15', description: 'TRF UNIK 1', amountRaw: '-12000' }
			]
		});
		const b1Id = entityIdOf(b1Res);

		const b2Res = await t.gateway('cash_import.create', {
			accountId: accId,
			fileName: 'batch2.csv',
			fileSha256: createHash('sha256').update('b2').digest('hex'),
			rows: [
				{ rowNo: 1, trxDateRaw: '2026-12-15', description: 'TRF SAMA', amountRaw: '45000' },
				{ rowNo: 2, trxDateRaw: '2026-12-15', description: 'TRF UNIK 2', amountRaw: '30000' }
			]
		});
		const b2Id = entityIdOf(b2Res);

		const settled = await Promise.allSettled([
			t.gateway('cash_import.commit', { batchId: b1Id }),
			t.gateway('cash_import.commit', { batchId: b2Id })
		]);
		expect(settled.every((s) => s.status === 'fulfilled' && s.value.kind === 'executed')).toBe(
			true
		);

		const trxs = await t.run((db) => listCashTransactions(db, { accountId: accId }));
		expect(trxs).toHaveLength(3);
		expect(trxs.every((x) => x.status === 'draf' && x.trxKind === 'impor_mutasi')).toBe(true);

		const accAfter = await t.run((db) => listCashAccounts(db));
		expect(accAfter[0].balanceIdr).toBe(200000);
		expect(accAfter[0].uncategorizedCount).toBe(3);

		const detail1 = await t.run((db) => getCashImportBatch(db, b1Id));
		const detail2 = await t.run((db) => getCashImportBatch(db, b2Id));
		expect((detail1?.importedCount ?? 0) + (detail2?.importedCount ?? 0)).toBe(3);
		expect((detail1?.skippedRows ?? 0) + (detail2?.skippedRows ?? 0)).toBe(1);

		const b3Res = await t.gateway('cash_import.create', {
			accountId: accId,
			fileName: 'batch3.csv',
			fileSha256: createHash('sha256').update('b3').digest('hex'),
			rows: [{ rowNo: 1, trxDateRaw: '2026-12-16', description: 'TRF BARU', amountRaw: '90000' }]
		});
		const b3Id = entityIdOf(b3Res);

		const proposed = await t.gateway(
			'cash_import.commit',
			{ batchId: b3Id },
			{ actor: 'agent', mode: 'propose' }
		);
		expect(proposed.kind).toBe('pending');
		const proposalId = proposed.kind === 'pending' ? proposed.proposal.id : '';
		const payloadHash = proposed.kind === 'pending' ? proposed.proposal.payloadHash : '';

		await t.run((db) =>
			db
				.update(cashAccounts)
				.set({ version: sql`${cashAccounts.version} + 1` })
				.where(sql`id = ${accId}`)
		);

		const decided = await t.approve(proposalId, payloadHash);
		expect(decided).toMatchObject({ kind: 'rejected', code: 'stale' });
		const [storedProposal] = await t.run((db) =>
			db
				.select({ status: proposals.status })
				.from(proposals)
				.where(sql`id = ${proposalId}`)
		);
		expect(storedProposal.status).toBe('digantikan');
	});
});
