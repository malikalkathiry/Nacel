import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	getCashReconciliationDetail,
	listCashAccounts,
	listCashReconciliations
} from '../../src/lib/server/cash/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import {
	cashReconciliationItems,
	cashReconciliations,
	cashTransactions,
	proposals
} from '../../src/lib/server/db/schema.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import type { GatewayOutcome } from '../../src/lib/server/gateway/types.ts';
import { actions as recActions } from '../../src/routes/(app)/kas/rekonsiliasi/+page.server.ts';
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
			request: new Request('http://localhost/kas/rekonsiliasi', { method: 'POST', body }),
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			}
		} as never) as Promise<{ done?: string; status?: number }>;
	};
	return { ...created, run, gateway, approve, submitForm };
}

describe('rekonsiliasi manual kas', () => {
	it('mengisolasi rekonsiliasi antar workspace, menolak pencampuran rekening silang di DB & handler, dan menjaga arsip/void', async () => {
		const a = await tenant('kas-rec-a');
		const b = await tenant('kas-rec-b');

		const acc1 = entityIdOf(
			await a.gateway('cash_account.create', {
				name: 'BCA 1',
				accountType: 'bank',
				openingBalanceIdr: 100000
			})
		);
		const acc2 = entityIdOf(
			await a.gateway('cash_account.create', {
				name: 'BCA 2',
				accountType: 'bank',
				openingBalanceIdr: 50000
			})
		);

		const trx1 = entityIdOf(
			await a.gateway('cash_transaction.record_in', {
				accountId: acc1,
				trxKind: 'pendapatan_lain',
				amountIdr: 25000,
				trxDate: '2026-12-10',
				description: 'Masuk BCA 1'
			})
		);
		const trx2 = entityIdOf(
			await a.gateway('cash_transaction.record_in', {
				accountId: acc2,
				trxKind: 'pendapatan_lain',
				amountIdr: 15000,
				trxDate: '2026-12-10',
				description: 'Masuk BCA 2'
			})
		);

		const recRes = await a.submitForm(recActions.start, [
			['accountId', acc1],
			['periodStart', '2026-12-01'],
			['periodEnd', '2026-12-31'],
			['statementEndingBalanceIdr', 'Rp 125.000']
		]);
		expect(recRes.done).toContain('Mulai rekonsiliasi');
		const recsA = await a.run((db) => listCashReconciliations(db, acc1));
		expect(recsA).toHaveLength(1);
		const recId = recsA[0].id;
		expect(await b.run((db) => listCashReconciliations(db))).toEqual([]);

		expect(
			await failureCode(() =>
				a.run((db) =>
					db.insert(cashReconciliationItems).values({
						workspaceId: a.workspaceId,
						reconciliationId: recId,
						transactionId: trx2,
						accountId: acc1
					})
				)
			)
		).toBe('23503');

		expect(
			await failureCode(() =>
				a.run((db) =>
					db.insert(cashReconciliationItems).values({
						workspaceId: a.workspaceId,
						reconciliationId: recId,
						transactionId: trx2,
						accountId: acc2
					})
				)
			)
		).toBe('23503');

		expect(
			await failureCode(() =>
				a.run((db) =>
					db
						.update(cashTransactions)
						.set({ reconciliationId: recId })
						.where(sql`id = ${trx2}`)
				)
			)
		).toBe('23503');

		const handlerCrossAccount = await a.gateway('cash_reconciliation.toggle', {
			reconciliationId: recId,
			transactionId: trx2,
			checked: true
		});
		expect(handlerCrossAccount.kind).toBe('failed');

		const archiveBlocked = await a.gateway('cash_account.archive', { accountId: acc1 });
		expect(archiveBlocked.kind).toBe('failed');

		const incomplete = await a.gateway('cash_reconciliation.complete', { reconciliationId: recId });
		expect(incomplete.kind).toBe('failed');

		await a.gateway('cash_reconciliation.toggle', {
			reconciliationId: recId,
			transactionId: trx1,
			checked: true
		});
		const detail = await a.run((db) => getCashReconciliationDetail(db, recId));
		expect(detail?.diffIdr).toBe(0);

		const completed = await a.gateway('cash_reconciliation.complete', { reconciliationId: recId });
		expect(completed.kind).toBe('executed');

		const voidReconciled = await a.gateway('cash_transaction.void', { transactionId: trx1 });
		expect(voidReconciled.kind).toBe('failed');

		const [accRow] = await a.run((db) => listCashAccounts(db));
		expect(accRow.version).toBeGreaterThanOrEqual(3);

		const archiveAfter = await a.gateway('cash_account.archive', { accountId: acc1 });
		expect(archiveAfter.kind).toBe('executed');

		expect(
			await failureCode(() =>
				b.run((db) =>
					db.insert(cashReconciliations).values({
						workspaceId: b.workspaceId,
						accountId: acc2,
						periodStart: '2026-12-01',
						periodEnd: '2026-12-31',
						statementEndingBalanceIdr: 0
					})
				)
			)
		).toBe('23503');
	});

	it('membatalkan persetujuan R2 complete bila ada transaksi baru, toggle item, atau void saat menunggu', async () => {
		const t = await tenant('kas-rec-stale');
		const accId = entityIdOf(
			await t.gateway('cash_account.create', {
				name: 'Kas Stale',
				accountType: 'bank',
				openingBalanceIdr: 100000
			})
		);
		const trxId = entityIdOf(
			await t.gateway('cash_transaction.record_in', {
				accountId: accId,
				trxKind: 'pendapatan_lain',
				amountIdr: 50000,
				trxDate: '2026-12-05',
				description: 'Setoran'
			})
		);
		const recId = entityIdOf(
			await t.gateway('cash_reconciliation.start', {
				accountId: accId,
				periodStart: '2026-12-01',
				periodEnd: '2026-12-31',
				statementEndingBalanceIdr: 150000
			})
		);
		await t.gateway('cash_reconciliation.toggle', {
			reconciliationId: recId,
			transactionId: trxId,
			checked: true
		});

		const p1 = await t.gateway(
			'cash_reconciliation.complete',
			{ reconciliationId: recId },
			{ actor: 'agent', mode: 'propose' }
		);
		expect(p1.kind).toBe('pending');
		await t.gateway('cash_transaction.record_in', {
			accountId: accId,
			trxKind: 'pendapatan_lain',
			amountIdr: 10000,
			trxDate: '2026-12-06',
			description: 'Setoran baru'
		});
		const d1 = await t.approve(
			p1.kind === 'pending' ? p1.proposal.id : '',
			p1.kind === 'pending' ? p1.proposal.payloadHash : ''
		);
		expect(d1).toMatchObject({ kind: 'rejected', code: 'stale' });

		const p2 = await t.gateway(
			'cash_reconciliation.complete',
			{ reconciliationId: recId },
			{ actor: 'agent', mode: 'propose' }
		);
		expect(p2.kind).toBe('pending');
		await t.gateway('cash_reconciliation.toggle', {
			reconciliationId: recId,
			transactionId: trxId,
			checked: false
		});
		const d2 = await t.approve(
			p2.kind === 'pending' ? p2.proposal.id : '',
			p2.kind === 'pending' ? p2.proposal.payloadHash : ''
		);
		expect(d2).toMatchObject({ kind: 'rejected', code: 'stale' });

		await t.gateway('cash_reconciliation.toggle', {
			reconciliationId: recId,
			transactionId: trxId,
			checked: true
		});
		const p3 = await t.gateway(
			'cash_reconciliation.complete',
			{ reconciliationId: recId },
			{ actor: 'agent', mode: 'propose' }
		);
		expect(p3.kind).toBe('pending');
		const voidChecked = await t.gateway('cash_transaction.void', { transactionId: trxId });
		expect(voidChecked.kind).toBe('executed');
		const p3Id = p3.kind === 'pending' ? p3.proposal.id : '';
		const d3 = await t.approve(p3Id, p3.kind === 'pending' ? p3.proposal.payloadHash : '');
		expect(d3).toMatchObject({ kind: 'rejected', code: 'stale' });
		const [storedP3] = await t.run((db) =>
			db
				.select({ status: proposals.status })
				.from(proposals)
				.where(sql`id = ${p3Id}`)
		);
		expect(storedP3.status).toBe('digantikan');
	});
});
