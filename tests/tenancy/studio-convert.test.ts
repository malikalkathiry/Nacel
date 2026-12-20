import { execFileSync } from 'node:child_process';
import { isRedirect } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { getPoster } from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import { convertLegacyPosterToScene } from '../../src/lib/studio/convert.ts';
import { validateStudioScene } from '../../src/lib/studio/scene.ts';
import { findTemplate } from '../../src/lib/studio/templates.ts';
import { actions as editorActions } from '../../src/routes/(app)/studio/[id]/+page.server.ts';
import { executeRender } from '../../worker/render.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();
const figcraftBin = process.env.FIGCRAFT_BIN ?? 'figcraft-cli';
const hasFigcraft = (() => {
	try {
		execFileSync(figcraftBin, ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
})();

const onePixelPng = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

async function setupTenant(suffix: string) {
	const created = await database.createTenant(`Studio Convert ${suffix}`);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (
		action: (event: never) => unknown,
		pairs: [string, string][],
		params: Record<string, string>
	) => {
		const fd = new FormData();
		for (const [k, v] of pairs) fd.append(k, v);
		if (!fd.has('idempotencyKey')) fd.set('idempotencyKey', crypto.randomUUID());
		return action({
			request: new Request('http://test.local/studio', { method: 'POST', body: fd }),
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			},
			params
		} as never) as Promise<Record<string, unknown>>;
	};
	return { ...created, run, submit };
}

describe('studio konversi poster template lama ke scene kanvas', () => {
	it('mengonversi promo-feed dan promo-story ke scene valid tanpa menyentuh poster lama', () => {
		const feed = findTemplate('promo-feed');
		const story = findTemplate('promo-story');
		if (!feed || !story) throw new Error('Template studio tidak ditemukan');
		const productId = '11111111-1111-4111-8111-111111111111';
		const fileId = '22222222-2222-4222-8222-222222222222';
		const sceneFeed = convertLegacyPosterToScene(
			feed,
			{
				judul: 'Kopi Susu Gula Aren',
				subjudul: 'Diskon spesial akhir pekan',
				harga: { productId },
				foto: { fileId },
				warnaLatar: '#f6f1e7',
				warnaAksen: '#b3261e'
			},
			{ priceIdr: 18000 }
		);
		expect(validateStudioScene(sceneFeed).ok).toBe(true);
		expect(sceneFeed.width).toBe(1080);
		expect(sceneFeed.height).toBe(1350);
		expect(sceneFeed.layers.map((l) => l.type)).toEqual(['shape', 'image', 'text', 'text', 'text']);
		const priceLayer = sceneFeed.layers.find((l) => l.name === 'Harga');
		expect(priceLayer?.type === 'text' ? priceLayer.text : '').toContain('18.000');
		expect(priceLayer?.type === 'text' ? priceLayer.productId : '').toBe(productId);

		const sceneStory = convertLegacyPosterToScene(
			story,
			{
				judul: 'Paket Hemat',
				harga: { productId }
			},
			{ priceIdr: 25000 }
		);
		expect(validateStudioScene(sceneStory).ok).toBe(true);
		expect(sceneStory.height).toBe(1920);
		expect(sceneStory.layers.map((l) => l.type)).toEqual(['shape', 'text', 'text']);
	});

	it('aksi studio.from_legacy dan salinKanvas membuat salinan baru tanpa mengubah poster lama dan figcraft-cli tetap berjalan', async () => {
		const t = await setupTenant('copy');
		const prod = await t.run((db) =>
			submitProposal(
				db,
				{ workspaceId: t.workspaceId, actor: { type: 'user', id: t.userId } },
				{
					actionType: 'product.create',
					params: { name: 'Kopi Tubruk', unit: 'cup' },
					idempotencyKey: crypto.randomUUID(),
					mode: 'direct'
				}
			)
		);
		const prodEntityId =
			prod.kind === 'executed'
				? (prod.proposal.result as { entityId?: string } | null)?.entityId
				: undefined;
		if (!prodEntityId) {
			throw new Error('Produk gagal dibuat');
		}
		const productId = prodEntityId;
		await t.run((db) =>
			submitProposal(
				db,
				{ workspaceId: t.workspaceId, actor: { type: 'user', id: t.userId } },
				{
					actionType: 'product.set_price',
					params: { productId, sellPriceIdr: 15000 },
					idempotencyKey: crypto.randomUUID(),
					mode: 'direct'
				}
			)
		);
		const uploadId = await t.run(async (db) => {
			const res = await db.execute<{ id: string }>(
				sql`SELECT store_poster_upload('kopi.png', 'image/png', ${onePixelPng}, 10) AS id`
			);
			return res.rows[0].id;
		});

		const legacy = await t.run((db) =>
			submitProposal(
				db,
				{ workspaceId: t.workspaceId, actor: { type: 'user', id: t.userId } },
				{
					actionType: 'poster.create_draft',
					params: {
						title: 'Promo Kopi Lama',
						templateKey: 'promo-feed',
						slotValues: {
							judul: 'Kopi Tubruk',
							subjudul: 'Hangat setiap pagi',
							harga: { productId },
							foto: { fileId: uploadId }
						}
					},
					idempotencyKey: crypto.randomUUID(),
					mode: 'direct'
				}
			)
		);
		const legacyEntityId =
			legacy.kind === 'executed'
				? (legacy.proposal.result as { entityId?: string } | null)?.entityId
				: undefined;
		if (!legacyEntityId) {
			throw new Error('Poster lama gagal dibuat');
		}
		const legacyId = legacyEntityId;

		if (hasFigcraft) {
			const legacyRenderOutcome = await executeRender({
				pool: database.worker,
				posterId: legacyId,
				workerId: 'worker-legacy-fallback',
				figcraftBin
			});
			expect(legacyRenderOutcome).toBe('selesai');
		}

		let copyLocation = '';
		try {
			await t.submit(editorActions.salinKanvas as never, [], { id: legacyId });
		} catch (err) {
			if (isRedirect(err)) {
				copyLocation = err.location;
			} else {
				throw err;
			}
		}
		expect(copyLocation).toMatch(/^\/studio\/[0-9a-f-]+$/);
		const copyId = copyLocation.split('/').pop() ?? '';
		expect(copyId).not.toBe(legacyId);

		const origAfter = await t.run((db) => getPoster(db, legacyId));
		expect(origAfter?.scene).toBeNull();
		if (hasFigcraft) {
			expect(origAfter?.status).toBe('siap');
			expect(origAfter?.renderFileId).toBeTruthy();
		}

		const copyRow = await t.run((db) => getPoster(db, copyId));
		expect(copyRow?.status).toBe('draf');
		expect(copyRow?.revisionOf).toBe(legacyId);
		expect(copyRow?.scene?.width).toBe(1080);
		expect(copyRow?.scene?.height).toBe(1350);
		expect(copyRow?.scene?.layers.some((l) => l.type === 'image' && l.fileId === uploadId)).toBe(
			true
		);
		expect(copyRow?.scene?.layers.some((l) => l.type === 'text' && l.text.includes('15.000'))).toBe(
			true
		);
	});
});
