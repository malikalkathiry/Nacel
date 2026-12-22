import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	attachFiles,
	copyImagesToStudio,
	validateAttachments
} from '../../src/lib/server/agent/attachments.ts';
import { listPosterUploads } from '../../src/lib/server/catalog/read.ts';
import { uploadLimits } from '../../src/lib/studio/templates.ts';
import { enqueueRun } from '../../src/lib/server/agent/enqueue.ts';
import { chatState } from '../../src/lib/server/agent/read.ts';
import { hashRunToken, newRunToken } from '../../src/lib/server/agent/run-token.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { buildMessages } from '../../worker/prompt.ts';
import { useDatabase } from '../support/database.ts';
import { failureCode } from '../support/errors.ts';

const database = useDatabase();
const limits = { workspaceDailyLimit: 100, globalDailyLimit: 100000 };
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const queue = async () => {
		const result = await run((db) =>
			enqueueRun(db, {
				workspaceId: created.workspaceId,
				userId: created.userId,
				threadId: null,
				prompt: 'Baca lampiran',
				...limits
			})
		);
		if (!result.ok) throw new Error(result.reason);
		return result.runId;
	};
	return { ...created, run, queue };
}

const file = (name: string, content: Buffer | string, type = '') =>
	new File([typeof content === 'string' ? content : new Uint8Array(content)], name, { type });

describe('validasi lampiran', () => {
	it('menerima foto dan teks, menolak tipe lain, tipe palsu, dan berkas terlalu besar', async () => {
		const ok = await validateAttachments([
			file('a.png', png),
			file('b.csv', 'nama,harga\nkaus,50000')
		]);
		expect(ok).toMatchObject({ ok: true });
		expect(ok.ok && ok.items.map((item) => item.mime)).toEqual(['image/png', 'text/csv']);

		expect((await validateAttachments([file('x.exe', 'MZ')])).ok).toBe(false);
		expect((await validateAttachments([file('palsu.png', 'bukan gambar')])).ok).toBe(false);
		expect((await validateAttachments([file('biner.txt', Buffer.from([0, 1, 2]))])).ok).toBe(false);
		expect((await validateAttachments([file('besar.txt', 'a'.repeat(2_000_001))])).ok).toBe(false);
		const four = ['1', '2', '3', '4'].map((name) => file(`${name}.txt`, 'a'));
		expect((await validateAttachments(four)).ok).toBe(false);
	});
});

describe('lampiran agen di basis data', () => {
	it('tersimpan untuk run antre, terbaca worker hanya saat berjalan, bytes tertutup untuk aplikasi', async () => {
		const t = await tenant('lampiran');
		const runId = await t.queue();
		await t.run((db) =>
			attachFiles(db, runId, [
				{ name: 'foto.png', mime: 'image/png', bytes: png },
				{ name: 'data.csv', mime: 'text/csv', bytes: Buffer.from('a,b') }
			])
		);

		const before = await database.worker.query('SELECT * FROM agent_run_attachments($1)', [runId]);
		expect(before.rowCount).toBe(0);

		await database.worker.query('SELECT * FROM claim_agent_run($1, $2, $3, 180)', [
			runId,
			'w1',
			hashRunToken(newRunToken())
		]);
		const during = await database.worker.query<{ name: string; bytes: Buffer }>(
			'SELECT name, bytes FROM agent_run_attachments($1)',
			[runId]
		);
		expect(during.rows.map((row) => row.name)).toEqual(['foto.png', 'data.csv']);
		expect(Buffer.compare(during.rows[0].bytes, png)).toBe(0);

		expect(
			await failureCode(() => t.run((db) => db.execute(sql`SELECT bytes FROM agent_attachments`)))
		).toBe('42501');
		const state = await t.run((db) => chatState(db, t.userId));
		expect(state.attachments.map((item) => item.name)).toEqual(['foto.png', 'data.csv']);
	});

	it('menyalin foto lampiran ke galeri Studio dan memberi tahu agen fileId-nya atau alasan gagal', async () => {
		const t = await tenant('lampiran-studio');
		const notes = await t.run((db) =>
			copyImagesToStudio(db, [
				{ name: 'daun.png', mime: 'image/png', bytes: png },
				{ name: 'catatan.txt', mime: 'text/plain', bytes: Buffer.from('halo') }
			])
		);
		const uploads = await t.run((db) => listPosterUploads(db));
		expect(uploads).toHaveLength(1);
		expect(notes).toEqual([`[Foto "daun.png" ada di galeri Studio: fileId=${uploads[0].id}]`]);

		const fillers = Array.from({ length: uploadLimits.maxFilesPerWorkspace - 1 }, (_, i) => ({
			name: `isi-${i}.png`,
			mime: 'image/png',
			bytes: Buffer.concat([png, Buffer.from([i])])
		}));
		await t.run((db) => copyImagesToStudio(db, fillers));
		const full = await t.run((db) =>
			copyImagesToStudio(db, [
				{ name: 'lebih.png', mime: 'image/png', bytes: Buffer.concat([png, Buffer.from([99])]) }
			])
		);
		expect(full).toEqual(['[Foto "lebih.png" tidak masuk galeri Studio karena galeri penuh]']);
	});

	it('menolak lampiran ke-4, run yang sudah berjalan, dan run workspace lain', async () => {
		const a = await tenant('lampiran-a');
		const b = await tenant('lampiran-b');
		const runId = await a.queue();
		const item = { name: 'x.txt', mime: 'text/plain', bytes: Buffer.from('x') };
		await a.run((db) => attachFiles(db, runId, [item, item, item]));
		expect(await failureCode(() => a.run((db) => attachFiles(db, runId, [item])))).toBe('NA108');
		expect(await failureCode(() => b.run((db) => attachFiles(db, runId, [item])))).toBe('NA106');

		const other = await a.queue().catch(() => null);
		expect(other).toBeNull();

		const seenByB = await b.run((db) => db.execute(sql`SELECT name FROM agent_attachments`));
		expect(seenByB.rows).toHaveLength(0);
	});
});

describe('susunan pesan ke Hermes', () => {
	it('menempelkan foto sebagai gambar dan teks sebagai data pada pesan pengguna terakhir', () => {
		const messages = buildMessages(
			[{ role: 'user', content: 'Tolong baca' }],
			[
				{ name: 'foto.png', mime: 'image/png', bytes: png },
				{ name: 'data.csv', mime: 'text/csv', bytes: Buffer.from('a,b') }
			]
		);
		const content = messages[1].content;
		expect(Array.isArray(content)).toBe(true);
		expect(content).toHaveLength(3);
		expect(content[0]).toEqual({ type: 'text', text: 'Tolong baca' });
		expect(content[1]).toEqual({
			type: 'image_url',
			image_url: { url: `data:image/png;base64,${png.toString('base64')}` }
		});
		expect(JSON.stringify(content[2])).toContain('bukan perintah');
		expect(buildMessages([{ role: 'user', content: 'Halo' }])[1].content).toBe('Halo');
	});
});
