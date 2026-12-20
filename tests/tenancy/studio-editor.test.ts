import { isRedirect } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import { getPoster, listPosters } from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { createStarterScene, type StudioScene } from '../../src/lib/studio/scene.ts';
import {
	actions as editorActions,
	load as editorLoad
} from '../../src/routes/(app)/studio/[id]/+page.server.ts';
import {
	actions as newActions,
	load as newLoad
} from '../../src/routes/(app)/studio/baru/+page.server.ts';
import { executeRender } from '../../worker/render.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

const onePixelPng = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

type Entry = [string, string | Blob];

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (
		action: (event: never) => unknown,
		fields: Entry[],
		options: { id?: string } = {}
	) => {
		const body = new FormData();
		for (const [name, value] of fields) body.append(name, value);
		if (!body.has('idempotencyKey')) body.set('idempotencyKey', crypto.randomUUID());
		const event = {
			request: new Request('http://localhost/form', { method: 'POST', body }),
			params: { id: options.id ?? '' },
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			}
		};
		return action(event as never) as Promise<{
			status?: number;
			data?: { message?: string };
			done?: string;
			revisionId?: string | null;
			version?: number;
			uploadedId?: string;
		}>;
	};
	return { ...created, run, submit };
}

describe('studio editor rute dan aksi browser', () => {
	it('membuat kanvas bebas tanpa produk di Stok dan memuat editor canvas-v1 tanpa 404', async () => {
		const t = await tenant('editor-noproduct');
		const baruData = (await newLoad({
			locals: {
				session: { userId: t.userId, workspaceId: t.workspaceId },
				withWorkspace: t.run
			}
		} as never)) as { products: unknown[] };
		expect(baruData.products).toEqual([]);

		let redirectLocation = '';
		try {
			await t.submit(newActions.buatKanvas, [
				['title', 'Banner Bebas Tanpa Stok'],
				['width', '1080'],
				['height', '1080'],
				['backgroundColor', '#EEF4F8'],
				['templateKey', 'canvas-v1']
			]);
		} catch (err) {
			if (isRedirect(err)) {
				redirectLocation = err.location;
			} else {
				throw err;
			}
		}
		expect(redirectLocation).toMatch(/^\/studio\/[0-9a-f-]+$/);

		const [poster] = await t.run(listPosters);
		expect(poster.status).toBe('draf');
		expect(poster.sceneWidth).toBe(1080);
		expect(poster.sceneHeight).toBe(1080);

		const detail = (await editorLoad({
			locals: {
				session: { userId: t.userId, workspaceId: t.workspaceId },
				withWorkspace: t.run
			},
			params: { id: poster.id },
			depends: () => undefined
		} as never)) as unknown as {
			template: unknown;
			poster: { scene: StudioScene | null };
			uploads: unknown[];
		};
		expect(detail.template).toBeNull();
		expect(detail.poster.scene?.width).toBe(1080);
		expect(detail.uploads).toEqual([]);
	});

	it('mendukung unggahFoto, simpanScene (undo/konflik/revisi R2), dan renderScene', async () => {
		const t = await tenant('editor-save');
		let posterId = '';
		try {
			await t.submit(newActions.buatKanvas, [
				['title', 'Poster Editor'],
				['width', '1080'],
				['height', '1350'],
				['templateKey', 'promo-feed']
			]);
		} catch (err) {
			if (isRedirect(err)) {
				posterId = err.location.split('/').pop()!;
			} else {
				throw err;
			}
		}

		const uploadRes = await t.submit(
			editorActions.unggahFoto,
			[['foto', new File([onePixelPng], 'produk.png', { type: 'image/png' })]],
			{ id: posterId }
		);
		expect(uploadRes.uploadedId).toMatch(/^[0-9a-f-]+$/);

		const v1 = await t.run((db) => getPoster(db, posterId));
		if (!v1?.scene) throw new Error('Scene awal tidak ditemukan');
		const scene1 = structuredClone<StudioScene>(v1.scene);
		const editedScene: StudioScene = {
			...createStarterScene('promo-feed', { width: 1080, height: 1350, title: 'Baru' }),
			background: { color: '#FFFFFF' },
			layers: [
				...scene1.layers,
				{
					id: crypto.randomUUID(),
					type: 'image',
					x: 100,
					y: 100,
					width: 300,
					height: 300,
					rotation: 0,
					opacity: 1,
					locked: false,
					visible: true,
					fileId: uploadRes.uploadedId!,
					fit: 'cover',
					cornerRadius: 16
				}
			]
		};

		const saveRes = await t.submit(
			editorActions.simpanScene,
			[
				['expectedVersion', '1'],
				['title', 'Poster Editor v2'],
				['scene', JSON.stringify(editedScene)]
			],
			{ id: posterId }
		);
		expect(saveRes.version).toBe(2);

		const staleSave = await t.submit(
			editorActions.simpanScene,
			[
				['expectedVersion', '1'],
				['scene', JSON.stringify(scene1)]
			],
			{ id: posterId }
		);
		expect(staleSave.status).toBe(422);

		const undoSave = await t.submit(
			editorActions.simpanScene,
			[
				['expectedVersion', '2'],
				['scene', JSON.stringify(scene1)]
			],
			{ id: posterId }
		);
		expect(undoSave.version).toBe(3);

		const queued = await t.submit(editorActions.renderScene, [['expectedVersion', '3']], {
			id: posterId
		});
		expect(queued.done).toContain('render');

		const outcome = await executeRender({
			pool: database.worker,
			posterId,
			workerId: 'worker-editor-ui',
			figcraftBin: 'tidak-ada'
		});
		expect(outcome).toBe('selesai');

		const ready = await t.run((db) => getPoster(db, posterId));
		if (!ready) throw new Error('Poster siap tidak ditemukan');
		expect(ready.status).toBe('siap');

		const approved = await t.submit(editorActions.setujui, [['version', String(ready.version)]], {
			id: posterId
		});
		expect(approved.done).toContain('Setujui');

		const revRes = await t.submit(
			editorActions.simpanScene,
			[
				['expectedVersion', String(ready.version + 1)],
				['title', 'Poster Editor Revisi'],
				['scene', JSON.stringify(editedScene)]
			],
			{ id: posterId }
		);
		expect(revRes.revisionId).toMatch(/^[0-9a-f-]+$/);
		expect(revRes.revisionId).not.toBe(posterId);

		const original = await t.run((db) => getPoster(db, posterId));
		expect(original?.status).toBe('disetujui');
		const revision = await t.run((db) => getPoster(db, revRes.revisionId!));
		expect(revision?.status).toBe('draf');
		expect(revision?.revisionOf).toBe(posterId);
	});
});
