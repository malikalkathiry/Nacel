import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	listCashAccounts,
	listCashCategories,
	listCashPageData,
	listCashTransactions
} from '../../src/lib/server/cash/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import {
	cashAccountBalances,
	cashCategories,
	cashTransactions,
	proposals
} from '../../src/lib/server/db/schema.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import type { GatewayOutcome } from '../../src/lib/server/gateway/types.ts';
import { actions as kasActions } from '../../src/routes/(app)/kas/+page.server.ts';
import { actions as koneksiActions } from '../../src/routes/(app)/koneksi/+page.server.ts';
import { actions as kategoriActions } from '../../src/routes/(app)/kas/kategori/+page.server.ts';
import { useDatabase } from '../support/database.ts';
import { failureCode } from '../support/errors.ts';

const database = useDatabase();

function entityIdOf(outcome: GatewayOutcome) {
	if (outcome.kind !== 'executed') throw new Error(`Expected executed, got ${outcome.kind}`);
	return (outcome.proposal.result as { entityId: string }).entityId;
}

type Fields = [string, string][];

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (action: (event: never) => unknown, fields: Fields, key?: string) => {
		const body = new FormData();
		for (const [name, value] of fields) body.append(name, value);
		body.set('idempotencyKey', key ?? crypto.randomUUID());
		const event = {
			request: new Request('http://localhost/kas', { method: 'POST', body }),
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			}
		};
		return action(event as never) as Promise<{ done?: string; status?: number }>;
	};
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
	return { ...created, run, submit, gateway, approve };
}

describe('modul kas (rekening, kategori, transaksi)', () => {
	it('mengisolasi rekening, kategori, transaksi, dan view saldo antar workspace serta menolak FK silang/salah arah', async () => {
		const a = await tenant('kas-iso-a');
		const b = await tenant('kas-iso-b');

		const accARes = await a.gateway('cash_account.create', {
			name: 'BCA Utama',
			accountType: 'bank',
			accountNumberLast4: '1234',
			openingBalanceIdr: 500000
		});
		expect(accARes.kind).toBe('executed');
		const accAId = entityIdOf(accARes);

		const catMasukA = await a.gateway('cash_category.create', {
			name: 'Penjualan Tunai',
			kind: 'masuk'
		});
		const catMasukAId = entityIdOf(catMasukA);

		const catKeluarA = await a.gateway('cash_category.create', {
			name: 'Listrik',
			kind: 'keluar'
		});
		const catKeluarAId = entityIdOf(catKeluarA);

		const inA = await a.gateway('cash_transaction.record_in', {
			accountId: accAId,
			trxKind: 'pendapatan_lain',
			categoryId: catMasukAId,
			amountIdr: 250000,
			description: 'Penjualan pagi'
		});
		expect(inA.kind).toBe('executed');

		expect(await b.run((db) => listCashAccounts(db))).toEqual([]);
		expect(await b.run((db) => listCashCategories(db))).toEqual([]);
		expect(await b.run((db) => listCashTransactions(db))).toEqual([]);
		expect(await b.run((db) => db.select().from(cashAccountBalances))).toEqual([]);

		const noCtx = await database.app.query('SELECT * FROM cash_account_balances');
		expect(noCtx.rows).toHaveLength(0);

		const accBRes = await b.gateway('cash_account.create', {
			name: 'Kas Toko B',
			accountType: 'kas',
			openingBalanceIdr: 0
		});
		const accBId = entityIdOf(accBRes);

		expect(
			await failureCode(() =>
				b.run((db) =>
					db.insert(cashTransactions).values({
						workspaceId: b.workspaceId,
						seq: 1,
						number: 'KAS-0001',
						accountId: accAId,
						direction: 'masuk',
						trxKind: 'pendapatan_lain',
						amountIdr: 10000,
						description: 'Silang'
					})
				)
			)
		).toBe('23503');

		expect(
			await failureCode(() =>
				a.run((db) =>
					db.insert(cashTransactions).values({
						workspaceId: a.workspaceId,
						seq: 99,
						number: 'KAS-0099',
						accountId: accAId,
						categoryId: catKeluarAId,
						direction: 'masuk',
						trxKind: 'pendapatan_lain',
						amountIdr: 10000,
						description: 'Kategori salah arah'
					})
				)
			)
		).toBe('23503');

		expect(
			await failureCode(() =>
				a.run((db) =>
					db.execute(
						sql`UPDATE cash_transactions SET amount_idr = 999 WHERE account_id = ${accAId}`
					)
				)
			)
		).toBe('42501');

		expect(
			await failureCode(() =>
				b.run((db) =>
					db.insert(cashTransactions).values({
						workspaceId: b.workspaceId,
						seq: 2,
						number: 'KAS-0002',
						accountId: accBId,
						categoryId: catMasukAId,
						direction: 'masuk',
						trxKind: 'pendapatan_lain',
						amountIdr: 10000,
						description: 'Kategori silang'
					})
				)
			)
		).toBe('23503');
	});

	it('menghitung saldo berjalan benar, menolak perubahan kategori salah arah, mendukung pencocokan & pembatalan, serta idempoten form', async () => {
		const t = await tenant('kas-saldo');

		expect('createAccount' in kasActions).toBe(false);
		const key = crypto.randomUUID();
		const r1 = await t.submit(
			koneksiActions.createAccount,
			[
				['name', 'Kas Utama'],
				['accountType', 'kas'],
				['openingBalanceIdr', '100000']
			],
			key
		);
		expect(r1.done).toContain('Kas Utama');
		const r2 = await t.submit(
			koneksiActions.createAccount,
			[
				['name', 'Kas Utama'],
				['accountType', 'kas'],
				['openingBalanceIdr', '100000']
			],
			key
		);
		expect(r2.done).toContain('Kas Utama');
		const accounts = await t.run((db) => listCashAccounts(db));
		expect(accounts).toHaveLength(1);
		const accId = accounts[0].id;

		await t.submit(kategoriActions.createCategory, [
			['name', 'Ongkir'],
			['kind', 'keluar']
		]);
		await t.submit(kategoriActions.createCategory, [
			['name', 'Omzet'],
			['kind', 'masuk']
		]);
		const cats = await t.run((db) => listCashCategories(db));
		const catIn = cats.find((c) => c.kind === 'masuk')!;
		const catOut = cats.find((c) => c.kind === 'keluar')!;

		const inRes = await t.submit(kasActions.recordIn, [
			['accountId', accId],
			['trxKind', 'pendapatan_lain'],
			['categoryId', catIn.id],
			['trxDate', '2026-12-10'],
			['amountIdr', 'Rp 250.000'],
			['description', 'Penjualan toko']
		]);
		expect(inRes.done).toContain('Rp250.000');

		const outRes = await t.submit(kasActions.recordOut, [
			['accountId', accId],
			['trxKind', 'beban_lain'],
			['categoryId', catOut.id],
			['trxDate', '2026-12-11'],
			['amountIdr', '400000'],
			['description', 'Bayar listrik besar']
		]);
		expect(outRes.done).toContain('Rp400.000');

		const afterOut = await t.run((db) => listCashAccounts(db));
		expect(afterOut[0].balanceIdr).toBe(-50000);

		const draftRes = await t.gateway('cash_transaction.create_draft', {
			accountId: accId,
			direction: 'masuk',
			amountIdr: 250000,
			trxDate: '2026-12-10',
			description: 'Mutasi masuk belum dikategorikan'
		});
		const draftId = entityIdOf(draftRes);

		const draftOutRes = await t.gateway('cash_transaction.create_draft', {
			accountId: accId,
			direction: 'keluar',
			amountIdr: 30000,
			trxDate: '2026-12-12',
			description: 'Biaya admin'
		});
		const draftOutId = entityIdOf(draftOutRes);

		const withDrafts = await t.run((db) => listCashPageData(db, { accountId: accId }));
		expect(withDrafts.accounts[0].balanceIdr).toBe(-50000);
		expect(withDrafts.uncategorizedCount).toBe(2);

		const postedInTrx = withDrafts.transactions.find(
			(x) => x.status === 'terbit' && x.direction === 'masuk'
		)!;
		const postedOutTrx = withDrafts.transactions.find(
			(x) => x.status === 'terbit' && x.direction === 'keluar'
		)!;
		expect(postedInTrx.runningBalanceIdr).toBe(350000);
		expect(postedOutTrx.runningBalanceIdr).toBe(-50000);

		const wrongMatch = await t.gateway('cash_transaction.match', {
			draftTransactionId: draftId,
			targetTransactionId: postedOutTrx.id
		});
		expect(wrongMatch.kind).toBe('failed');

		const goodMatch = await t.gateway('cash_transaction.match', {
			draftTransactionId: draftId,
			targetTransactionId: postedInTrx.id
		});
		expect(goodMatch.kind).toBe('executed');

		const voidParentRef = await t.gateway('cash_transaction.void', {
			transactionId: postedInTrx.id
		});
		expect(voidParentRef.kind).toBe('failed');

		const badCategorize = await t.gateway('cash_transaction.categorize', {
			transactionId: draftOutId,
			categoryId: catIn.id
		});
		expect(badCategorize.kind).toBe('failed');

		const goodCategorize = await t.gateway('cash_transaction.categorize', {
			transactionId: draftOutId,
			categoryId: catOut.id
		});
		expect(goodCategorize.kind).toBe('executed');

		const afterCat = await t.run((db) => listCashAccounts(db));
		expect(afterCat[0].balanceIdr).toBe(-80000);
		expect(afterCat[0].uncategorizedCount).toBe(0);

		const voidOut = await t.gateway('cash_transaction.void', {
			transactionId: draftOutId
		});
		expect(voidOut.kind).toBe('executed');

		const afterVoid = await t.run((db) => listCashAccounts(db));
		expect(afterVoid[0].balanceIdr).toBe(-50000);
	});

	it('usulan R2 agen menjadi digantikan (basi) bila versi transaksi atau rekening berubah sebelum disetujui', async () => {
		const t = await tenant('kas-stale');

		const acc = await t.gateway('cash_account.create', {
			name: 'Bank Mandiri',
			accountType: 'bank',
			openingBalanceIdr: 0
		});
		const accId = entityIdOf(acc);

		const cat = await t.gateway('cash_category.create', {
			name: 'Pendapatan Agen',
			kind: 'masuk'
		});
		const catId = entityIdOf(cat);

		const draft = await t.gateway('cash_transaction.create_draft', {
			accountId: accId,
			direction: 'masuk',
			amountIdr: 75000,
			description: 'Transfer masuk'
		});
		const draftId = entityIdOf(draft);

		const proposed = await t.gateway(
			'cash_transaction.categorize',
			{ transactionId: draftId, categoryId: catId },
			{ actor: 'agent', mode: 'propose' }
		);
		expect(proposed.kind).toBe('pending');
		const proposalId = proposed.kind === 'pending' ? proposed.proposal.id : '';
		const payloadHash = proposed.kind === 'pending' ? proposed.proposal.payloadHash : '';

		await t.run((db) =>
			db
				.update(cashCategories)
				.set({ version: sql`${cashCategories.version} + 1` })
				.where(sql`id = ${catId}`)
		);

		const decided = await t.approve(proposalId, payloadHash);
		expect(decided).toMatchObject({ kind: 'rejected', code: 'stale' });
		const [stored] = await t.run((db) =>
			db
				.select({ status: proposals.status })
				.from(proposals)
				.where(sql`id = ${proposalId}`)
		);
		expect(stored.status).toBe('digantikan');

		const accounts = await t.run((db) => listCashAccounts(db));
		expect(accounts[0].balanceIdr).toBe(0);
	});
});
