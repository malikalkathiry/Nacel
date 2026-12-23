import { describe, expect, it } from 'vitest';
import { describeParams } from './approval-params.js';

describe('describeParams', () => {
	it('shows every email field and keeps the body whole', () => {
		const body = 'Halo\nIni isi lengkap.';
		const rows = describeParams('gmail.send', {
			to: 'a@example.com',
			cc: 'b@example.com',
			subject: 'Tagihan',
			body
		});
		expect(rows.map((row) => row.label)).toEqual(['Kepada', 'Cc', 'Subjek', 'Isi email']);
		expect(rows.find((row) => row.label === 'Isi email')).toMatchObject({
			value: body,
			long: true
		});
	});

	it('shows the WhatsApp number and message', () => {
		const rows = describeParams('whatsapp.send', { toNumber: '+6281234567890', message: 'Halo' });
		expect(rows).toEqual([
			{ label: 'Nomor tujuan', value: '+6281234567890', long: false },
			{ label: 'Isi pesan', value: 'Halo', long: true }
		]);
	});

	it('clips long values and arrays in other actions', () => {
		const rows = describeParams('catalog.import_products', {
			duplicateMode: 'skip',
			rows: Array.from({ length: 40 }, (_, index) => ({ rowNo: index + 1, name: 'x'.repeat(300) })),
			note: 'y'.repeat(500)
		});
		expect(rows[1].value.startsWith('40 item: ')).toBe(true);
		expect(rows[1].value.length).toBeLessThan(600);
		expect(rows[2].value.length).toBe(160);
	});

	it('returns nothing for non-object params', () => {
		expect(describeParams('x.y', null)).toEqual([]);
		expect(describeParams('x.y', [1, 2])).toEqual([]);
	});
});
