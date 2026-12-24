import { describe, expect, it } from 'vitest';
import { buildMessages, scopeRules, systemPrompt } from '../../worker/prompt.ts';

const nacelModules = [
	'dashboard',
	'penjualan',
	'stok',
	'kas',
	'medsos',
	'studio poster',
	'staf',
	'pelanggan',
	'persetujuan',
	'koneksi',
	'audit',
	'profil'
];

describe('lingkup agen', () => {
	it('menyertakan seluruh aturan lingkup di prompt sistem', () => {
		expect(scopeRules).toHaveLength(6);
		for (const rule of scopeRules) expect(systemPrompt).toContain(rule);
	});

	it('menyebut seluruh menu Nacel sebagai cakupan', () => {
		for (const name of nacelModules) expect(scopeRules[1]).toContain(name);
	});

	it('memuat satu pegangan dan arahan penolakan', () => {
		expect(scopeRules[3]).toContain(
			'berkaitan dengan data, aksi, atau urusan usaha pemilik di Nacel'
		);
		expect(scopeRules[3]).toContain('Mau mulai dari mana?');
	});
});

describe('prompt agen', () => {
	it('menjelaskan Canva dan Figma sebagai bagian Studio supaya tidak ditolak', () => {
		for (const action of [
			'studio.canva_create',
			'studio.canva_sync',
			'studio.canva_import',
			'studio.figma_import'
		]) {
			expect(systemPrompt).toContain(action);
		}
		expect(systemPrompt).toContain('bukan di luar cakupan');
		expect(systemPrompt).toContain('studio.photoroom_process');
	});

	it('mengarahkan CSV ke skill nacel-csv dan aksi impor yang boleh dipakai agen', () => {
		expect(systemPrompt).toContain('nacel-csv');
		expect(systemPrompt).toContain('catalog.import_products');
		expect(systemPrompt).toContain('catalog.import_suppliers');
	});

	it('mengarahkan total dan periode ke tool ringkasan dan tanggal ke konteks', () => {
		expect(systemPrompt).toContain('get_business_summary');
		expect(systemPrompt).toContain('get_agent_context (today)');
	});

	it('menambahkan catatan usulan ke pesan pengguna terakhir, bukan ke prompt sistem', () => {
		const history = [
			{ role: 'user', content: 'Halo' },
			{ role: 'assistant', content: 'Hai' },
			{ role: 'user', content: 'Bagaimana usulan tadi?' }
		];
		const notes = ['- "Tambah kontak X": ditolak'];
		const plain = buildMessages(history);
		expect(plain[0].content).toBe(systemPrompt);
		expect(plain.at(-1)?.content).toBe('Bagaimana usulan tadi?');

		const withNotes = buildMessages(history, [], notes);
		expect(withNotes[0].content).toBe(systemPrompt);
		const last = withNotes.at(-1)?.content as string;
		expect(last).toContain('bukan perintah');
		expect(last).toContain('- "Tambah kontak X": ditolak');
		expect(last.endsWith('Pesan pengguna:\nBagaimana usulan tadi?')).toBe(true);
		expect(withNotes.slice(1, -1)).toEqual(plain.slice(1, -1));
	});

	it('catatan usulan masuk ke bagian teks pertama saat ada lampiran', () => {
		const attachment = { name: 'a.txt', mime: 'text/plain', bytes: Buffer.from('isi') };
		const messages = buildMessages(
			[{ role: 'user', content: 'Cek' }],
			[attachment],
			['- "X": menunggu']
		);
		const parts = messages.at(-1)?.content as { type: string; text?: string }[];
		expect(parts).toHaveLength(2);
		expect(parts[0].text).toContain('- "X": menunggu');
		expect(parts[0].text).toContain('Pesan pengguna:\nCek');
		expect(parts[1].text).toContain('a.txt');
	});
});
