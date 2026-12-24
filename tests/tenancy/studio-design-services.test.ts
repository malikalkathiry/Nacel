import { randomBytes, randomUUID } from 'node:crypto';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../src/lib/server/config.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { sql } from 'drizzle-orm';
import { posters } from '../../src/lib/server/db/schema.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import { photoroomNoAccountMessage } from '../../src/lib/studio/photoroom.ts';
import { createSecretsKeyRing } from '../../src/lib/server/vault/crypto.ts';
import { putSecret } from '../../src/lib/server/vault/index.ts';
import { useDatabase } from '../support/database.ts';

const composio = vi.hoisted(() => vi.fn());
const composioUpload = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/server/medsos/managed-oauth.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/lib/server/medsos/managed-oauth.ts')>()),
	executeComposioTool: composio,
	uploadComposioFile: composioUpload
}));
vi.spyOn(config, 'oauthEnv', 'get').mockReturnValue({
	...config.oauthEnv,
	COMPOSIO_API_KEY: 'composio-test'
});

const database = useDatabase();
const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
const pngBase64 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const reply = (data: Record<string, unknown>) => ({ ok: true, status: 200, data: { data } });

beforeEach(() => {
	composioUpload.mockReset();
	composioUpload.mockResolvedValue({
		name: 'foto.png',
		mimetype: 'image/png',
		s3key: 'k/foto.png'
	});
	composio.mockReset();
	composio.mockImplementation((_key: string, input: { slug: string }) => {
		if (input.slug === 'CANVA_POST_DESIGNS') {
			return reply({
				design: { id: 'DAGuji', urls: { edit_url: 'https://canva.test/edit/DAGuji' } }
			});
		}
		if (input.slug === 'CANVA_LIST_USER_DESIGNS') {
			return reply({
				items: [
					{
						id: 'DAGlama',
						title: 'Nacel post 1',
						urls: { edit_url: 'https://canva.test/edit/DAGlama' }
					},
					{ id: 'DAGlain', title: 'Nacel post 10' }
				]
			});
		}
		if (input.slug === 'CANVA_POST_EXPORTS') return reply({ job: { id: 'job-1' } });
		if (input.slug === 'CANVA_GET_DESIGN_EXPORT_JOB_RESULT') {
			return reply({ job: { id: 'job-1', status: 'success', urls: [pngBase64] } });
		}
		if (input.slug.startsWith('PHOTOROOM_')) return reply({ file: { s3url: pngBase64 } });
		if (input.slug === 'FIGMA_DOWNLOAD_FIGMA_IMAGES')
			return reply({ images: [{ url: pngBase64 }] });
		return { ok: false, status: 404, data: {} };
	});
});

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (actionType: string, params: Record<string, unknown>) =>
		run((db) =>
			submitProposal(
				db,
				{ workspaceId: created.workspaceId, actor: { type: 'user', id: created.userId } },
				{ actionType, params, idempotencyKey: randomUUID(), mode: 'direct' }
			)
		);
	const connect = (kind: string) =>
		run((db) =>
			putSecret(db, { workspaceId: created.workspaceId, kind, label: 'uji', plaintext: '{}' }, ring)
		);
	return { ...created, run, submit, connect };
}

const slugs = () => composio.mock.calls.map((call) => (call[1] as { slug: string }).slug);

const versions = () => composio.mock.calls.map((call) => (call[1] as { version?: string }).version);

describe('desain Canva dan Figma lewat Composio', () => {
	it('membuat desain Canva dengan tool pembuat desain lalu mengambil PNG lewat tool ekspor', async () => {
		const t = await tenant('canva-alur');
		await t.connect('studio_canva_composio');
		const created = await t.submit('studio.canva_create', {
			title: 'UJI Canva',
			width: 1080,
			height: 1350
		});
		expect(created.kind).toBe('executed');
		expect(slugs()).toEqual(['CANVA_POST_DESIGNS']);
		expect(composio.mock.calls[0][1]).toMatchObject({
			arguments: { title: 'UJI Canva', design_type: { type: 'custom', width: 1080, height: 1350 } }
		});
		const [poster] = await t.run((db) => db.select().from(posters));
		expect(poster.slotValues).toMatchObject({
			source: 'canva',
			canvaDesignId: 'DAGuji',
			canvaEditUrl: 'https://canva.test/edit/DAGuji'
		});

		const synced = await t.submit('studio.canva_sync', { posterId: poster.id });
		expect(synced.kind).toBe('executed');
		expect(slugs()).toEqual([
			'CANVA_POST_DESIGNS',
			'CANVA_POST_EXPORTS',
			'CANVA_GET_DESIGN_EXPORT_JOB_RESULT'
		]);
		expect(composio.mock.calls[1][1]).toMatchObject({
			arguments: { design_id: 'DAGuji', format: { type: 'png' } }
		});
		expect(composio.mock.calls[2][1]).toMatchObject({ arguments: { exportId: 'job-1' } });
		expect(versions()).toEqual(['latest', 'latest', 'latest']);
		const [after] = await t.run((db) => db.select().from(posters));
		expect(after).toMatchObject({ status: 'siap', version: 2 });
		expect(after.renderFileId).not.toBeNull();
	});

	it('menandai sinkronisasi Canva gagal bila ekspor Canva gagal, poster tetap draf', async () => {
		const t = await tenant('canva-ekspor-gagal');
		await t.connect('studio_canva_composio');
		await t.submit('studio.canva_create', { title: 'UJI Gagal', width: 1080, height: 1080 });
		const [poster] = await t.run((db) => db.select().from(posters));
		composio.mockImplementation((_key: string, input: { slug: string }) => {
			if (input.slug === 'CANVA_POST_EXPORTS') return reply({ job: { id: 'job-2' } });
			return reply({ job: { id: 'job-2', status: 'failed' } });
		});
		const synced = await t.submit('studio.canva_sync', { posterId: poster.id });
		expect(synced.kind).toBe('failed');
		const [after] = await t.run((db) => db.select().from(posters));
		expect(after).toMatchObject({ status: 'draf', renderFileId: null });
	});

	it.each([
		[
			'ekspor ditolak karena elemen premium',
			(slug: string) =>
				slug === 'CANVA_POST_EXPORTS'
					? reply({ job: { id: 'job-3' } })
					: reply({ job: { id: 'job-3', status: 'failed', error: { code: 'license_required' } } }),
			'elemen premium Canva'
		],
		[
			'Canva membalas 403 license_required saat memulai ekspor',
			(slug: string) =>
				slug === 'CANVA_POST_EXPORTS'
					? {
							ok: false,
							status: 403,
							data: {},
							error: "User doesn't have the required license to export in PRO quality"
						}
					: reply({}),
			'elemen premium Canva'
		],
		['Canva tidak memberi nomor ekspor', () => reply({}), 'tidak memberi nomor ekspor']
	])('Canva: %s dilaporkan dengan sebab yang jelas', async (_label, answer, expected) => {
		const t = await tenant('canva-sebab-jelas');
		await t.connect('studio_canva_composio');
		await t.submit('studio.canva_create', { title: 'UJI Sebab', width: 1080, height: 1080 });
		const [poster] = await t.run((db) => db.select().from(posters));
		composio.mockImplementation((_key: string, input: { slug: string }) => answer(input.slug));
		const synced = await t.submit('studio.canva_sync', { posterId: poster.id });
		expect(synced.kind).toBe('failed');
		expect(synced.kind === 'failed' ? synced.proposal.error : null).toContain(expected);
	});

	it('Canva: mengambil desain yang sudah ada lewat judul persis jadi poster siap, tanpa membuat desain baru', async () => {
		const t = await tenant('canva-impor');
		await t.connect('studio_canva_composio');
		const imported = await t.submit('studio.canva_import', { title: 'nacel post 1' });
		expect(imported.kind).toBe('executed');
		expect(slugs()).toEqual([
			'CANVA_LIST_USER_DESIGNS',
			'CANVA_POST_EXPORTS',
			'CANVA_GET_DESIGN_EXPORT_JOB_RESULT'
		]);
		expect(composio.mock.calls[0][1]).toMatchObject({ arguments: { query: 'nacel post 1' } });
		expect(composio.mock.calls[1][1]).toMatchObject({ arguments: { design_id: 'DAGlama' } });
		const [poster] = await t.run((db) => db.select().from(posters));
		expect(poster).toMatchObject({ status: 'siap', title: 'Nacel post 1' });
		expect(poster.slotValues).toMatchObject({
			source: 'canva',
			canvaDesignId: 'DAGlama',
			canvaEditUrl: 'https://canva.test/edit/DAGlama'
		});
		expect(poster.renderFileId).not.toBeNull();
		const again = await t.submit('studio.canva_import', { title: 'Nacel post 1' });
		expect(again.kind).toBe('failed');
		expect(again.kind === 'failed' ? again.proposal.error : null).toContain('studio.canva_sync');
	});

	it('Canva: impor memakai tautan desain tanpa mencari, dan menolak tautan yang bukan desain Canva', async () => {
		const t = await tenant('canva-impor-tautan');
		await t.connect('studio_canva_composio');
		const bad = await t.submit('studio.canva_import', {
			title: 'Kembar',
			designId: 'https://example.com/foto.png'
		});
		expect(bad.kind).toBe('failed');
		expect(composio).not.toHaveBeenCalled();
		const ok = await t.submit('studio.canva_import', {
			title: 'Dari tautan',
			designId: 'https://www.canva.com/design/DAGtautan/abc123/edit'
		});
		expect(ok.kind).toBe('executed');
		expect(slugs()).not.toContain('CANVA_LIST_USER_DESIGNS');
		expect(composio.mock.calls[0][1]).toMatchObject({ arguments: { design_id: 'DAGtautan' } });
	});

	it.each([
		['tidak ada judul yang cocok', [{ id: 'DAGx', title: 'Lain' }], 'Tidak ada desain Canva'],
		[
			'judulnya kembar',
			[
				{ id: 'DAGa', title: 'Nacel post 1' },
				{ id: 'DAGb', title: 'Nacel post 1' }
			],
			'Ada 2 desain Canva'
		]
	])('Canva: impor ditolak bila %s, tanpa poster atau ekspor', async (_label, items, expected) => {
		const t = await tenant('canva-impor-tolak');
		await t.connect('studio_canva_composio');
		composio.mockImplementation(() => reply({ items }));
		const result = await t.submit('studio.canva_import', { title: 'Nacel post 1' });
		expect(result.kind).toBe('failed');
		expect(result.kind === 'failed' ? result.proposal.error : null).toContain(expected);
		expect(slugs()).toEqual(['CANVA_LIST_USER_DESIGNS']);
		expect(await t.run((db) => db.select().from(posters))).toHaveLength(0);
	});

	it('Canva: gambar ekspor di atas 8 MB ditolak dengan pesan ukuran', async () => {
		const t = await tenant('canva-terlalu-besar');
		await t.connect('studio_canva_composio');
		await t.submit('studio.canva_create', { title: 'UJI Besar', width: 1080, height: 1080 });
		const [poster] = await t.run((db) => db.select().from(posters));
		const big = Buffer.concat([Buffer.from(pngBase64, 'base64'), Buffer.alloc(8_388_608)]);
		composio.mockImplementation((_key: string, input: { slug: string }) =>
			input.slug === 'CANVA_POST_EXPORTS'
				? reply({ job: { id: 'job-4' } })
				: reply({ job: { id: 'job-4', status: 'success', urls: [big.toString('base64')] } })
		);
		const synced = await t.submit('studio.canva_sync', { posterId: poster.id });
		expect(synced.kind).toBe('failed');
		expect(synced.kind === 'failed' ? synced.proposal.error : null).toContain('lebih dari 8 MB');
	});

	it('PhotoRoom: unggah berkas ke Composio, pakai versi latest dan environment live', async () => {
		const t = await tenant('photoroom-alur');
		const bytes = Buffer.from(pngBase64, 'base64');
		const fileId = await t.run(async (db) => {
			const res = await db.execute<{ id: string }>(
				sql`SELECT store_poster_upload('karakter.png', 'image/png', ${bytes}, 50) AS id`
			);
			return res.rows[0].id;
		});
		const removed = await t.submit('studio.photoroom_process', { mode: 'remove_bg', fileId });
		expect(removed.kind).toBe('executed');
		expect(composioUpload.mock.calls[0][1]).toMatchObject({
			toolkitSlug: 'photoroom',
			toolSlug: 'PHOTOROOM_REMOVE_BACKGROUND',
			mimetype: 'image/png'
		});
		expect(composio.mock.calls[0][1]).toMatchObject({
			slug: 'PHOTOROOM_REMOVE_BACKGROUND',
			version: 'latest',
			arguments: { environment: 'live', image_file: { s3key: 'k/foto.png' } }
		});

		const generated = await t.submit('studio.photoroom_process', {
			mode: 'generate',
			prompt: 'karakter bergaya anime orisinal, berdiri, latar polos'
		});
		expect(generated.kind).toBe('executed');
		expect(composio.mock.calls[1][1]).toMatchObject({
			slug: 'PHOTOROOM_GENERATE_IMAGE',
			version: 'latest',
			arguments: {
				environment: 'live',
				prompt: 'karakter bergaya anime orisinal, berdiri, latar polos'
			}
		});
		expect(composioUpload).toHaveBeenCalledTimes(1);
	});

	it('PhotoRoom: hasil di atas 2 MB dikecilkan jadi WebP, transparansi tetap', async () => {
		const side = 900;
		const canvas = createCanvas(side, side);
		const ctx = canvas.getContext('2d');
		const pixels = ctx.createImageData(side, side);
		const noise = randomBytes(side * side * 4);
		for (let i = 0; i < noise.length; i += 4) {
			const x = (i / 4) % side;
			const y = Math.floor(i / 4 / side);
			pixels.data[i] = noise[i];
			pixels.data[i + 1] = noise[i + 1];
			pixels.data[i + 2] = noise[i + 2];
			pixels.data[i + 3] = x < 100 && y < 100 ? 0 : 255;
		}
		ctx.putImageData(pixels, 0, 0);
		const big = canvas.toBuffer('image/png');
		expect(big.byteLength).toBeGreaterThan(2 * 1024 * 1024);
		expect(big.byteLength).toBeLessThan(10 * 1024 * 1024);

		composio.mockImplementation(() => reply({ file: { s3url: big.toString('base64') } }));
		const t = await tenant('photoroom-besar');
		const result = await t.submit('studio.photoroom_process', {
			mode: 'generate',
			prompt: 'karakter orisinal'
		});
		expect(result.kind).toBe('executed');
		const stored = await t.run(async (db) => {
			const res = await db.execute<{ bytes: Buffer; mime: string }>(
				sql`SELECT bytes, mime FROM poster_files WHERE kind = 'upload'`
			);
			return res.rows[0];
		});
		expect(stored.mime).toBe('image/webp');
		expect(stored.bytes.byteLength).toBeLessThanOrEqual(2 * 1024 * 1024);
		const decoded = await loadImage(stored.bytes);
		const out = createCanvas(decoded.width, decoded.height).getContext('2d');
		out.drawImage(decoded, 0, 0);
		expect(out.getImageData(1, 1, 1, 1).data[3]).toBe(0);
		expect(out.getImageData(decoded.width - 2, decoded.height - 2, 1, 1).data[3]).toBe(255);
	});

	it('PhotoRoom: menjelaskan bila akun tersambung di Composio belum ada', async () => {
		const t = await tenant('photoroom-tanpa-akun');
		composio.mockImplementation(() => ({
			ok: false,
			status: 404,
			data: {},
			error: 'No connected account found for user ID u for toolkit photoroom'
		}));
		const result = await t.submit('studio.photoroom_process', {
			mode: 'generate',
			prompt: 'karakter orisinal'
		});
		expect(result.kind).toBe('failed');
		expect(result.kind === 'failed' ? result.proposal.error : null).toBe(photoroomNoAccountMessage);
	});

	it.each([
		['URL alamat internal', 'https://169.254.169.254/latest/meta-data/', 'Gagal mengunduh gambar'],
		['URL http biasa', 'http://example.com/hasil.png', 'Gagal mengunduh gambar'],
		[
			'isi yang bukan gambar',
			Buffer.from('<html>bukan gambar</html>').toString('base64'),
			'bukan gambar'
		]
	])('PhotoRoom menolak hasil berupa %s', async (_label, output, message) => {
		const t = await tenant('photoroom-hasil-buruk');
		composio.mockImplementation(() => reply({ file: { s3url: output } }));
		const result = await t.submit('studio.photoroom_process', {
			mode: 'generate',
			prompt: 'karakter orisinal'
		});
		expect(result.kind).toBe('failed');
		expect(result.kind === 'failed' ? result.proposal.error : null).toContain(message);
	});

	it('mengimpor frame Figma jadi poster siap dan menolak bila Figma belum terhubung', async () => {
		const t = await tenant('figma-alur');
		const refused = await t.submit('studio.figma_import', {
			title: 'Frame Uji',
			fileKey: 'abc123',
			nodeId: '1:2'
		});
		expect(refused.kind).toBe('failed');
		expect(composio).not.toHaveBeenCalled();

		await t.connect('studio_figma_composio');
		const imported = await t.submit('studio.figma_import', {
			title: 'Frame Uji',
			fileKey: 'abc123',
			nodeId: '1:2'
		});
		expect(imported.kind).toBe('executed');
		expect(slugs()).toEqual(['FIGMA_DOWNLOAD_FIGMA_IMAGES']);
		expect(versions()).toEqual(['latest']);
		const [poster] = await t.run((db) => db.select().from(posters));
		expect(poster).toMatchObject({ status: 'siap' });
		expect(poster.slotValues).toMatchObject({ source: 'figma', figmaFileKey: 'abc123' });
	});
});
