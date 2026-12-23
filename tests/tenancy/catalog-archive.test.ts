import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	countArchivedProducts,
	listArchivedProducts,
	listProducts
} from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { products } from '../../src/lib/server/db/schema.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import type { GatewayOutcome } from '../../src/lib/server/gateway/types.ts';
import { actions as stokActions } from '../../src/routes/(app)/stok/+page.server.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const user = { type: 'user' as const, id: created.userId };
	const agent = { type: 'agent' as const, id: null };
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (
		actor: typeof user | typeof agent,
		actionType: string,
		params: unknown,
		mode: 'direct' | 'propose' = actor.type === 'user' ? 'direct' : 'propose'
	) =>
		run((db) =>
			submitProposal(
				db,
				{ workspaceId: created.workspaceId, actor },
				{ actionType, params, idempotencyKey: crypto.randomUUID(), mode }
			)
		);
	const seed = (name: string, sku: string | null, archived: boolean) =>
		run(async (db) => {
			const [row] = await db
				.insert(products)
				.values({
					workspaceId: created.workspaceId,
					name,
					sku,
					archivedAt: archived ? sql`now()` : null
				})
				.returning({ id: products.id });
			return row.id;
		});
	return { ...created, user, agent, run, submit, seed };
}

const entityIdOf = (outcome: GatewayOutcome) => {
	if (outcome.kind !== 'executed') throw new Error(`Expected executed, got ${outcome.kind}`);
	return (outcome.proposal.result as { entityId: string }).entityId;
};

const failureOf = (outcome: GatewayOutcome) => {
	if (outcome.kind !== 'failed') throw new Error(`Expected failed, got ${outcome.kind}`);
	return outcome.proposal.error ?? '';
};

const importOf = async (
	t: Awaited<ReturnType<typeof setupTenant>>,
	duplicateMode: 'skip' | 'update',
	rows: Array<Record<string, unknown>>
) => {
	const outcome = await t.submit(t.user, 'catalog.import_products', {
		duplicateMode,
		rows: rows.map((row, index) => ({ rowNo: index + 1, unit: 'pcs', ...row }))
	});
	if (outcome.kind !== 'executed') throw new Error(`Expected executed, got ${outcome.kind}`);
	const { rows: results } = (outcome.proposal.result as { after: { rows: unknown[] } }).after;
	return {
		summary: outcome.proposal.summary,
		rows: results as Array<{ status: string; reason?: string }>
	};
};

describe('produk diarsipkan: pulihkan dan kunci SKU', () => {
	it('memulihkan produk arsip lalu SKU-nya kembali dipakai produk aktif', async () => {
		const t = await setupTenant('Arsip-pulih');
		const productId = entityIdOf(
			await t.submit(t.user, 'product.create', { name: 'Kaos Sablon', sku: 'KS-01' })
		);
		expect((await t.submit(t.user, 'product.archive', { productId })).kind).toBe('executed');
		expect(await t.run(listProducts)).toHaveLength(0);
		expect(await t.run(countArchivedProducts)).toBe(1);
		expect(await t.run(listArchivedProducts)).toMatchObject([{ id: productId, sku: 'KS-01' }]);

		const restored = await t.submit(t.user, 'product.restore', { productId });
		expect(restored.kind).toBe('executed');
		expect(await t.run(listProducts)).toMatchObject([{ id: productId, name: 'Kaos Sablon' }]);
		expect(await t.run(countArchivedProducts)).toBe(0);

		const again = await t.submit(t.user, 'product.restore', { productId });
		expect(failureOf(again)).toBe('Produk diarsipkan tidak ditemukan');

		const duplicate = await t.submit(t.user, 'product.create', { name: 'Lain', sku: 'KS-01' });
		expect(failureOf(duplicate)).toContain('sudah dipakai produk "Kaos Sablon"');
	});

	it('menolak SKU yang dikunci produk arsip dengan nama produk dan arah pulihkan', async () => {
		const t = await setupTenant('Arsip-kunci');
		await t.seed('Kaos Lama', 'KS-01', true);

		for (const sku of ['KS-01', 'ks-01']) {
			const refused = await t.submit(t.user, 'product.create', { name: 'Kaos Baru', sku });
			const message = failureOf(refused);
			expect(message).toContain('"Kaos Lama"');
			expect(message).toContain('diarsipkan');
			expect(message).toContain('Pulihkan');
		}
		expect(await t.run(listProducts)).toHaveLength(0);
	});

	it('menolak SKU yang hanya beda huruf besar kecil dan tetap menerima SKU kosong atau berbeda', async () => {
		const t = await setupTenant('Sku-huruf');
		expect((await t.submit(t.user, 'product.create', { name: 'K1', sku: 'UJPROD-K1' })).kind).toBe(
			'executed'
		);
		const variant = await t.submit(t.user, 'product.create', {
			name: 'K1 kecil',
			sku: 'ujprod-k1'
		});
		expect(failureOf(variant)).toContain('sudah dipakai produk "K1"');

		for (const params of [
			{ name: 'Tanpa SKU A' },
			{ name: 'Tanpa SKU B' },
			{ name: 'K2', sku: 'UJPROD-K2' }
		]) {
			expect((await t.submit(t.user, 'product.create', params)).kind).toBe('executed');
		}
		expect(await t.run(listProducts)).toHaveLength(4);
	});

	it('tidak membiarkan SKU pada tenant lain menghalangi', async () => {
		const a = await setupTenant('Sku-tenant-A');
		const b = await setupTenant('Sku-tenant-B');
		await a.seed('Milik A', 'SHARED-1', true);
		expect(
			(await b.submit(b.user, 'product.create', { name: 'Milik B', sku: 'shared-1' })).kind
		).toBe('executed');
		expect(await b.run(listArchivedProducts)).toHaveLength(0);
		expect(await a.run(listArchivedProducts)).toHaveLength(1);
	});

	it('menolak memulihkan produk bila SKU-nya sudah dipakai produk aktif berbeda huruf', async () => {
		const t = await setupTenant('Arsip-bentrok');
		const archivedId = await t.seed('K1 arsip', 'ujprod-k1', true);
		await t.seed('K1 aktif', 'UJPROD-K1', false);

		const refused = await t.submit(t.user, 'product.restore', { productId: archivedId });
		expect(failureOf(refused)).toContain('"K1 aktif"');
		expect(await t.run(listArchivedProducts)).toHaveLength(1);
	});

	it('agen boleh memulihkan produk otomatis karena risikonya R1', async () => {
		const t = await setupTenant('Arsip-agen');
		const productId = await t.seed('Arsip Agen', null, true);
		const outcome = await t.submit(t.agent, 'product.restore', { productId }, 'propose');
		expect(outcome.kind).toBe('executed');
		expect(await t.run(listProducts)).toHaveLength(1);
	});

	it('memulihkan lewat aksi halaman Stok dan menolak produk milik tenant lain', async () => {
		const a = await setupTenant('Arsip-form-A');
		const b = await setupTenant('Arsip-form-B');
		const productId = await a.seed('Form A', 'FA-1', true);
		const post = (t: typeof a, id: string) => {
			const body = new FormData();
			body.set('productId', id);
			body.set('idempotencyKey', crypto.randomUUID());
			return stokActions.restoreProduct({
				request: new Request('http://localhost/stok', { method: 'POST', body }),
				locals: {
					session: { userId: t.userId, workspaceId: t.workspaceId },
					withWorkspace: t.run
				}
			} as never) as Promise<{ done?: string; status?: number }>;
		};

		expect((await post(b, productId)).status).toBeGreaterThanOrEqual(400);
		expect(await a.run(listArchivedProducts)).toHaveLength(1);
		expect((await post(a, productId)).done).toContain('Form A');
		expect(await a.run(listArchivedProducts)).toHaveLength(0);
	});
});

describe('impor CSV produk dengan SKU milik produk arsip', () => {
	it('melapor galat jujur dengan nama produk, tidak memulihkan, dan tidak mengaku memperbarui', async () => {
		const t = await setupTenant('Impor-arsip');
		await t.seed('Kaos Lama', 'KS-01', true);

		for (const duplicateMode of ['update', 'skip'] as const) {
			const result = await importOf(t, duplicateMode, [
				{ sku: 'ks-01', name: 'Kaos Baru', sellPriceIdr: 50000 }
			]);
			expect(result.summary).not.toMatch(/Perbarui|Tambah/);
			expect(result.rows).toHaveLength(1);
			expect(result.rows[0].status).toBe('galat');
			expect(result.rows[0].reason).toContain('"Kaos Lama"');
			expect(result.rows[0].reason).toContain('Pulihkan');
		}
		expect(await t.run(listProducts)).toHaveLength(0);
		expect(await t.run(listArchivedProducts)).toMatchObject([{ name: 'Kaos Lama' }]);
	});

	it('memilih produk aktif bila SKU yang sama huruf-kecilnya ada di produk arsip dan aktif', async () => {
		const t = await setupTenant('Impor-kembar');
		await t.seed('K1 arsip', 'ujprod-k1', true);
		const activeId = await t.seed('K1 aktif', 'UJPROD-K1', false);

		const result = await importOf(t, 'update', [
			{ sku: 'UJPROD-K1', name: 'K1 diperbarui', sellPriceIdr: 12000 }
		]);
		expect(result.rows[0].status).toBe('diperbarui');
		expect(await t.run(listProducts)).toMatchObject([
			{ id: activeId, name: 'K1 diperbarui', sellPriceIdr: 12000 }
		]);
	});

	it('menaikkan risiko ke R2 untuk SKU duplikat beda huruf pada mode perbarui', async () => {
		const t = await setupTenant('Impor-risiko');
		await t.seed('Ada', 'AB-1', false);
		const outcome = await t.submit(t.agent, 'catalog.import_products', {
			duplicateMode: 'update',
			rows: [{ rowNo: 1, sku: 'ab-1', name: 'Ada diubah', unit: 'pcs' }]
		});
		expect(outcome.kind).toBe('pending');
		if (outcome.kind === 'pending') expect(outcome.proposal.riskClass).toBe('R2');
	});
});
