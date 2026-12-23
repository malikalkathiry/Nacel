import { describe, expect, it } from 'vitest';
import { scopeRules, systemPrompt } from '../../worker/prompt.ts';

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
	it('mengarahkan total dan periode ke tool ringkasan dan tanggal ke konteks', () => {
		expect(systemPrompt).toContain('get_business_summary');
		expect(systemPrompt).toContain('get_agent_context (today)');
	});
});
