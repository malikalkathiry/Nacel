import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { createHermesClient } from '../../worker/hermes.ts';
import { startWorker } from '../../worker/index.ts';
import { executeRender } from '../../worker/render.ts';
import { listPosters, listProducts, readPosterFile } from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import {
	buildCreateCommand,
	invalidSlotKeys,
	posterTemplates,
	readableOn,
	readCreatedIds
} from '../../src/lib/studio/templates.ts';
import { actions as posterActions } from '../../src/routes/(app)/studio/[id]/+page.server.ts';
import { actions as newPosterActions } from '../../src/routes/(app)/studio/baru/+page.server.ts';
import { actions as stokActions } from '../../src/routes/(app)/stok/+page.server.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

const onePixelPng = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

const figcraftBin = process.env.FIGCRAFT_BIN ?? 'figcraft-cli';
const hasFigcraft = (() => {
	try {
		execFileSync(figcraftBin, ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
})();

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
		body.set('idempotencyKey', crypto.randomUUID());
		const event = {
			request: new Request('http://localhost/form', { method: 'POST', body }),
			params: { id: options.id ?? '' },
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			}
		};
		return action(event as never) as Promise<{
			done?: string;
			status?: number;
			data?: { message?: string; fields?: string[] };
		}>;
	};
	return { ...created, run, submit };
}

async function setup(label: string) {
	const t = await tenant(label);
	await t.submit(stokActions.createProduct, [
		['name', 'Kopi Susu'],
		['sellPriceIdr', '18.500']
	]);
	await t.submit(stokActions.createProduct, [['name', 'Teh Tarik']]);
	const products = await t.run(listProducts);
	const kopi = products.find((p) => p.name === 'Kopi Susu')!;
	const teh = products.find((p) => p.name === 'Teh Tarik')!;
	return { t, kopi, teh };
}

const posterFields = (productId: string, extra: Entry[] = []): Entry[] => [
	['templateKey', 'promo-feed'],
	['title', 'Promo Kopi'],
	['judul', 'Kopi Susu Gula Aren'],
	['harga', productId],
	...extra
];

async function createPoster(t: Awaited<ReturnType<typeof tenant>>, productId: string) {
	const result = await t.submit(newPosterActions.buat, posterFields(productId));
	const [poster] = await t.run(listPosters);
	return { result, poster };
}

type Claim = { prices: Record<string, number>; version: number };
type Finished = { ok: boolean };

const asWorker = <Row extends object = object>(sql: string, values: unknown[]) =>
	database.worker.query<Row>(sql, values);

describe('harga jual produk', () => {
	it('disimpan saat produk dibuat dan bisa diubah lewat aksi R1', async () => {
		const { t, kopi, teh } = await setup('hjual');
		expect(kopi.sellPriceIdr).toBe(18500);
		expect(teh.sellPriceIdr).toBeNull();
		const changed = await t.submit(stokActions.setSellPrice, [
			['productId', teh.id],
			['sellPriceIdr', 'Rp 12.000']
		]);
		expect(changed.done).toContain('Rp12.000');
		const after = (await t.run(listProducts)).find((p) => p.id === teh.id)!;
		expect(after.sellPriceIdr).toBe(12000);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});
});

describe('template poster', () => {
	it('memvalidasi slot: wajib, tak dikenal, warna, dan bentuk nilai', () => {
		const template = posterTemplates[0];
		const id = crypto.randomUUID();
		expect(invalidSlotKeys(template, { judul: 'A', harga: { productId: id } })).toEqual([]);
		expect(invalidSlotKeys(template, {})).toEqual(['judul', 'harga']);
		expect(
			invalidSlotKeys(template, {
				judul: 'A',
				harga: { productId: id },
				asing: 'x',
				warnaAksen: 'merah',
				foto: { fileId: 'bukan-uuid' }
			})
		).toEqual(['asing', 'foto', 'warnaAksen']);
		expect(invalidSlotKeys(template, { judul: 'A', harga: 'langsung' })).toEqual(['harga']);
	});

	it('resep memuat harga terformat dan id anak dibaca sesuai urutan', () => {
		const template = posterTemplates[1];
		const input = { values: { judul: 'Promo' }, prices: { harga: 18500 } };
		const command = buildCreateCommand(template, input);
		expect(JSON.stringify(command)).toContain('Rp 18.500');
		const ids = readCreatedIds(template, input, {
			id: 2,
			children: [{ id: 3 }, { id: 4 }, { id: 5 }]
		});
		expect(ids.children).toEqual({ 'slot:foto': 3, 'slot:judul': 4, 'slot:harga': 5 });
	});
});

describe('keterbacaan teks poster', () => {
	it('teks terang di latar gelap dan gelap di latar terang', () => {
		expect(readableOn('#101010', '#FFFFFF', '#1B1B1B')).toBe('#FFFFFF');
		expect(readableOn('#F6F1E7', '#FFFFFF', '#1B1B1B')).toBe('#1B1B1B');
		const template = posterTemplates[0];
		const dark = buildCreateCommand(template, {
			values: { judul: 'A', warnaLatar: '#101010' },
			prices: { harga: 1000 }
		});
		expect(JSON.stringify(dark)).toContain('#FFFFFF');
	});
});

describe('aksi poster', () => {
	it('draf dibuat lewat gerbang, berstatus antre, dan tercatat di audit', async () => {
		const { t, kopi } = await setup('draf');
		const { result, poster } = await createPoster(t, kopi.id);
		expect(result.done).toContain('Promo Kopi');
		expect(poster).toMatchObject({
			status: 'antre',
			templateKey: 'promo-feed',
			renderFileId: null
		});
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('menolak produk tanpa harga jual, template asing, dan isian tak valid', async () => {
		const { t, teh } = await setup('tolak');
		const noPrice = await t.submit(newPosterActions.buat, posterFields(teh.id));
		expect(noPrice.status).toBe(422);
		const badTemplate = await t.submit(newPosterActions.buat, [
			['templateKey', 'tak-ada'],
			['title', 'X']
		]);
		expect(badTemplate.status).toBe(400);
		const missing = await t.submit(newPosterActions.buat, [
			['templateKey', 'promo-feed'],
			['title', 'X']
		]);
		expect(missing.status).toBe(400);
		expect(missing.data?.fields).toEqual(expect.arrayContaining(['judul', 'harga']));
		expect(await t.run(listPosters)).toHaveLength(0);
	});

	it('unggah foto: simpan, dedupe isi sama, tolak jenis salah dan terlalu besar', async () => {
		const { t, kopi } = await setup('unggah');
		const photo = new File([onePixelPng], 'foto.png', { type: 'image/png' });
		const first = await t.submit(newPosterActions.buat, posterFields(kopi.id, [['foto', photo]]));
		expect(first.done).toBeDefined();
		const second = await t.submit(
			newPosterActions.buat,
			posterFields(kopi.id, [['foto', new File([onePixelPng], 'lagi.png', { type: 'image/png' })]])
		);
		expect(second.done).toBeDefined();
		const uploads = await database.admin.query<{ n: number }>(
			"SELECT count(*)::int AS n FROM poster_files WHERE workspace_id = $1 AND kind = 'upload'",
			[t.workspaceId]
		);
		expect(uploads.rows[0].n).toBe(1);

		const fake = new File([Buffer.from('bukan gambar')], 'x.png', { type: 'image/png' });
		const wrongKind = await t.submit(
			newPosterActions.buat,
			posterFields(kopi.id, [['foto', fake]])
		);
		expect(wrongKind.status).toBe(400);
		expect(wrongKind.data?.fields).toEqual(['foto']);
		const huge = new File([Buffer.alloc(2 * 1024 * 1024 + 1)], 'besar.png', { type: 'image/png' });
		const tooBig = await t.submit(newPosterActions.buat, posterFields(kopi.id, [['foto', huge]]));
		expect(tooBig.status).toBe(400);
	});

	it('hapus foto, ganti foto, dan unggahan yatim dibersihkan tanpa menyentuh yang dipakai', async () => {
		const { t, kopi } = await setup('yatim');
		const png = (n: number) =>
			new File([Buffer.concat([onePixelPng, Buffer.from([n])])], `f${n}.png`, {
				type: 'image/png'
			});
		const uploads = async () =>
			(
				await database.admin.query<{ id: string; fresh: boolean }>(
					"SELECT id, created_at > now() - interval '1 minute' AS fresh FROM poster_files WHERE workspace_id = $1 AND kind = 'upload' ORDER BY created_at",
					[t.workspaceId]
				)
			).rows;
		const age = () =>
			database.admin.query(
				"UPDATE poster_files SET created_at = now() - interval '5 minutes' WHERE workspace_id = $1 AND kind = 'upload'",
				[t.workspaceId]
			);
		const photoOf = async (title: string) =>
			(
				await database.admin.query<{ slot_values: { foto?: { fileId: string } } }>(
					'SELECT slot_values FROM posters WHERE workspace_id = $1 AND title = $2',
					[t.workspaceId, title]
				)
			).rows[0].slot_values.foto?.fileId;
		const edit = async (title: string, extra: Entry[]) => {
			const poster = (await t.run(listPosters)).find((p) => p.title === title)!;
			return t.submit(
				posterActions.ubah,
				[
					['templateKey', 'promo-feed'],
					['title', title],
					['judul', 'Kopi Susu Gula Aren'],
					['harga', kopi.id],
					['version', String(poster.version)],
					...extra
				],
				{ id: poster.id }
			);
		};
		const create = (title: string, extra: Entry[]) =>
			t.submit(newPosterActions.buat, [
				...posterFields(kopi.id, extra).filter(([name]) => name !== 'title'),
				['title', title]
			]);

		await create('A', [['foto', png(1)]]);
		const first = await photoOf('A');
		await edit('A', [['foto', png(2)]]);
		const second = await photoOf('A');
		expect(second).not.toBe(first);
		expect(await uploads()).toHaveLength(2);

		await edit('A', [
			['foto', png(3)],
			['fotoLama', second!],
			['hapusFoto', 'on']
		]);
		expect(await photoOf('A')).not.toBe(second);
		await edit('A', [
			['fotoLama', (await photoOf('A'))!],
			['hapusFoto', 'on']
		]);
		expect(await photoOf('A')).toBeUndefined();

		await age();
		const invalid = await t.submit(newPosterActions.buat, [
			['templateKey', 'promo-feed'],
			['title', ''],
			['foto', png(4)]
		]);
		expect(invalid.status).toBe(400);
		expect(await uploads()).toHaveLength(1);

		await age();
		await create('B', [['foto', png(5)]]);
		await create('C', [['foto', png(5)]]);
		const shared = await photoOf('B');
		expect(await photoOf('C')).toBe(shared);
		await edit('B', [
			['fotoLama', shared!],
			['hapusFoto', 'on']
		]);
		await age();
		await create('D', [['foto', png(6)]]);
		const remaining = (await uploads()).map((row) => row.id);
		expect(remaining).toContain(shared);
		expect(remaining).toHaveLength(2);

		await create('E', [['foto', png(5)]]);
		expect((await uploads()).find((row) => row.id === shared)!.fresh).toBe(true);
	});

	it('setujui hanya dari status siap, memeriksa harga dan versi, dan ubah membatalkan persetujuan', async () => {
		const { t, kopi } = await setup('setuju');
		const { poster } = await createPoster(t, kopi.id);

		const tooEarly = await t.submit(posterActions.setujui, [['version', String(poster.version)]], {
			id: poster.id
		});
		expect(tooEarly.status).toBe(422);

		const claimed = await asWorker<Claim>('SELECT * FROM claim_poster_render($1, $2)', [
			poster.id,
			'w1'
		]);
		expect(claimed.rows[0].prices).toEqual({ harga: 18500 });
		const stored = await asWorker<Finished>(
			'SELECT finish_poster_render($1, $2, $3, $4, $5) AS ok',
			[poster.id, claimed.rows[0].version, 'w1', onePixelPng, JSON.stringify({ harga: 18500 })]
		);
		expect(stored.rows[0].ok).toBe(true);

		await t.submit(stokActions.setSellPrice, [
			['productId', kopi.id],
			['sellPriceIdr', '20000']
		]);
		const stalePrice = await t.submit(
			posterActions.setujui,
			[['version', String(poster.version)]],
			{ id: poster.id }
		);
		expect(stalePrice.status).toBe(422);

		await t.submit(stokActions.setSellPrice, [
			['productId', kopi.id],
			['sellPriceIdr', '18500']
		]);
		const wrongVersion = await t.submit(posterActions.setujui, [['version', '99']], {
			id: poster.id
		});
		expect(wrongVersion.status).toBe(422);
		const approved = await t.submit(posterActions.setujui, [['version', String(poster.version)]], {
			id: poster.id
		});
		expect(approved.done).toContain('Promo Kopi');
		const [after] = await t.run(listPosters);
		expect(after.status).toBe('disetujui');

		const [current] = await database.admin
			.query<{ version: number }>('SELECT version FROM posters WHERE id = $1', [poster.id])
			.then((r) => r.rows);
		const edited = await t.submit(
			posterActions.ubah,
			posterFields(kopi.id, [['version', String(current.version)]]),
			{ id: poster.id }
		);
		expect(edited.done).toBeDefined();
		const [reset] = await t.run(listPosters);
		expect(reset.status).toBe('antre');
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});
});

describe('render worker', () => {
	it('render basi tidak menimpa isi yang lebih baru', async () => {
		const { t, kopi } = await setup('basi');
		const { poster } = await createPoster(t, kopi.id);
		const claimed = await asWorker<Claim>('SELECT * FROM claim_poster_render($1, $2)', [
			poster.id,
			'w1'
		]);
		await t.submit(
			posterActions.ubah,
			posterFields(kopi.id, [['version', String(claimed.rows[0].version)]]),
			{ id: poster.id }
		);
		const late = await asWorker<Finished>('SELECT finish_poster_render($1, $2, $3, $4, $5) AS ok', [
			poster.id,
			claimed.rows[0].version,
			'w1',
			onePixelPng,
			'{}'
		]);
		expect(late.rows[0].ok).toBe(false);
		const [row] = await t.run(listPosters);
		expect(row).toMatchObject({ status: 'antre', renderFileId: null });
	});

	it('pembersih menggagalkan render macet dan antrean kedaluwarsa', async () => {
		const { t, kopi } = await setup('reap');
		const { poster } = await createPoster(t, kopi.id);
		await database.admin.query(
			"UPDATE posters SET updated_at = now() - interval '10 minutes' WHERE id = $1",
			[poster.id]
		);
		await asWorker('SELECT reap_stale_posters()', []);
		const row = await database.admin.query('SELECT status, error_code FROM posters WHERE id = $1', [
			poster.id
		]);
		expect(row.rows[0]).toEqual({ status: 'gagal', error_code: 'antre_kedaluwarsa' });
	});

	it('tenant lain tidak melihat poster atau berkasnya', async () => {
		const { t, kopi } = await setup('milikku');
		const { poster } = await createPoster(t, kopi.id);
		const claimed = await asWorker<Claim>('SELECT * FROM claim_poster_render($1, $2)', [
			poster.id,
			'w1'
		]);
		await asWorker<Finished>('SELECT finish_poster_render($1, $2, $3, $4, $5) AS ok', [
			poster.id,
			claimed.rows[0].version,
			'w1',
			onePixelPng,
			'{"harga":18500}'
		]);
		const [rendered] = await t.run(listPosters);
		const other = await tenant('orang-lain');
		expect(await other.run(listPosters)).toHaveLength(0);
		expect(await other.run((db) => readPosterFile(db, rendered.renderFileId!))).toBeNull();
		expect(await t.run((db) => readPosterFile(db, rendered.renderFileId!))).toMatchObject({
			mime: 'image/png'
		});
	});

	it.skipIf(!hasFigcraft)(
		'figcraft-cli sungguhan merender poster dari antrean ke berkas PNG',
		async () => {
			const { t, kopi } = await setup('render');
			const photo = new File([onePixelPng], 'foto.png', { type: 'image/png' });
			await t.submit(newPosterActions.buat, posterFields(kopi.id, [['foto', photo]]));
			const [poster] = await t.run(listPosters);
			const outcome = await executeRender({
				pool: database.worker,
				posterId: poster.id,
				workerId: 'uji',
				figcraftBin
			});
			expect(outcome).toBe('selesai');
			const [done] = await t.run(listPosters);
			expect(done.status).toBe('siap');
			const file = await t.run((db) => readPosterFile(db, done.renderFileId!));
			expect(file.bytes.subarray(0, 4).toString('hex')).toBe('89504e47');
			expect(file.bytes.length).toBeGreaterThan(1000);
			const prices = await database.admin.query<{ rendered_prices: Record<string, number> }>(
				'SELECT rendered_prices FROM posters WHERE id = $1',
				[poster.id]
			);
			expect(prices.rows[0].rendered_prices).toEqual({ harga: 18500 });
		}
	);

	it.skipIf(!hasFigcraft)(
		'worker pg-boss sungguhan mengambil poster dari antrean sampai siap',
		async () => {
			const { t, kopi } = await setup('boss');
			await t.submit(newPosterActions.buat, posterFields(kopi.id));
			const worker = await startWorker({
				databaseUrl: database.urls.worker,
				hermes: createHermesClient({ url: 'http://127.0.0.1:9/v1', apiKey: 'tidak-dipakai' }),
				figcraftBin,
				enabled: () => false,
				pollMs: 150,
				reapMs: 60_000
			});
			try {
				const deadline = Date.now() + 20_000;
				let [poster] = await t.run(listPosters);
				while (poster.status !== 'siap' && Date.now() < deadline) {
					await new Promise((resolve) => setTimeout(resolve, 200));
					[poster] = await t.run(listPosters);
				}
				expect(poster.status).toBe('siap');
				expect(poster.renderFileId).not.toBeNull();
			} finally {
				await worker.stop();
			}
		}
	);

	it('mesin render rusak menjadi status gagal dengan kode', async () => {
		const { t, kopi } = await setup('rusak');
		const { poster } = await createPoster(t, kopi.id);
		const outcome = await executeRender({
			pool: database.worker,
			posterId: poster.id,
			workerId: 'uji',
			figcraftBin: '/tidak/ada/figcraft-cli'
		});
		expect(outcome).toBe('gagal');
		const row = await database.admin.query('SELECT status, error_code FROM posters WHERE id = $1', [
			poster.id
		]);
		expect(row.rows[0]).toEqual({ status: 'gagal', error_code: 'figcraft_gagal' });
	});
});
