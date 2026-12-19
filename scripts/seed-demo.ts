import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { withWorkspace } from '../src/lib/server/db/context.ts';
import { submitProposal, type GatewayContext } from '../src/lib/server/gateway/service.ts';
import type { Actor, GatewayOutcome } from '../src/lib/server/gateway/types.ts';

const port = 54329;
const database = 'nacel_dev';
const state = JSON.parse(
	await readFile(join(import.meta.dirname, '..', '.embedded-postgres', 'state.json'), 'utf8')
) as { app: string };

const admin = new pg.Client(`postgres://postgres:postgres@127.0.0.1:${port}/${database}`);
await admin.connect();
const found = await admin.query<{ workspace_id: string; user_id: string }>(
	`SELECT w.id AS workspace_id, m.user_id FROM workspaces w
	 JOIN workspace_members m ON m.workspace_id = w.id
	 WHERE w.slug = 'toko-demo' AND w.is_demo LIMIT 1`
);
await admin.end();
if (!found.rows[0])
	throw new Error('Workspace demo tidak ditemukan. Jalankan npm run db:dev dulu.');

const pool = new pg.Pool({
	connectionString: `postgres://nacel_app:${state.app}@127.0.0.1:${port}/${database}`
});
const scope = { userId: found.rows[0].user_id, workspaceId: found.rows[0].workspace_id };
const user: Actor = { type: 'user', id: scope.userId };
const agent: Actor = { type: 'agent', id: null };
const context = (actor: Actor): GatewayContext => ({ workspaceId: scope.workspaceId, actor });
const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) => withWorkspace(pool, scope, work);

function submit(actor: Actor, key: string, actionType: string, params: unknown) {
	return run((db) =>
		submitProposal(db, context(actor), { idempotencyKey: `seed-demo-${key}`, actionType, params })
	);
}

function entityId(outcome: GatewayOutcome) {
	if (outcome.kind !== 'executed') return null;
	return (outcome.proposal.result as { entityId: string }).entityId;
}

const kain = entityId(
	await submit(agent, 'produk-kain', 'product.create', {
		name: 'Kain rayon hitam',
		sku: 'RYN-HTM',
		unit: 'meter',
		minStock: '20',
		reorderQty: '50'
	})
);
const benang = entityId(
	await submit(agent, 'produk-benang', 'product.create', {
		name: 'Benang jahit putih',
		sku: 'BNG-PTH',
		unit: 'roll',
		minStock: '10',
		reorderQty: '30'
	})
);
await submit(agent, 'kontak-rina', 'contact.create', {
	name: 'Bu Rina',
	businessName: 'Butik Rina',
	source: 'WhatsApp'
});
await submit(agent, 'organisasi-sari', 'organization.create', { name: 'Konveksi Sari Jaya' });

if (kain && benang) {
	const masuk = await run((db) =>
		submitProposal(db, context(user), {
			idempotencyKey: 'seed-demo-stok-awal-kain',
			actionType: 'stock.adjust',
			mode: 'direct',
			params: { productId: kain, qtyDelta: '120', reason: 'penyesuaian', note: 'Stok awal' }
		})
	);
	console.log('Stok awal kain:', masuk.kind);
}

await pool.end();
console.log('Data demo siap lewat gerbang aksi yang sama.');
