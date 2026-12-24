import { describe, expect, it } from 'vitest';
import {
	buildErrorCsv,
	escapeCsvCell,
	parseDelimitedText,
	parseProductImportRows,
	parseSupplierImportRows,
	PRODUCT_CSV_TEMPLATE,
	suggestProductColumnMapping,
	suggestSupplierColumnMapping,
	SUPPLIER_CSV_TEMPLATE
} from './import.js';

describe('impor CSV katalog (parser, pemetaan, dan pencegahan formula injection)', () => {
	it('menetralkan awalan formula berbahaya =, +, -, @, tab, cr saat membangun CSV galat', () => {
		expect(escapeCsvCell('=CMD|calc')).toBe("'=CMD|calc");
		expect(escapeCsvCell('+1+1')).toBe("'+1+1");
		expect(escapeCsvCell('-2+3')).toBe("'-2+3");
		expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
		expect(escapeCsvCell('\tcmd')).toBe("'\tcmd");
		expect(escapeCsvCell('\rcmd')).toBe('"\'\rcmd"');
		expect(escapeCsvCell('Aman, biasa')).toBe('"Aman, biasa"');

		const report = buildErrorCsv([
			{ rowNo: 2, label: '=HYPERLINK("x")', status: 'galat', reason: '+buruk' }
		]);
		expect(report).toContain('\'=HYPERLINK(""x"")');
		expect(report).toContain("'+buruk");
	});

	it('mengenali header dan memvalidasi contoh CSV produk serta mendeteksi galat dan duplikat', () => {
		const parsed = parseDelimitedText(PRODUCT_CSV_TEMPLATE);
		const map = suggestProductColumnMapping(parsed.headers);
		expect(map.sku).toBe('SKU');
		expect(map.name).toBe('Nama Produk');
		expect(map.sellPriceIdr).toBe('Harga Jual');
		expect(map.initialStock).toBe('Stok Awal');
		expect(map.locationName).toBe('Lokasi');
		expect(map.batch).toBe('Batch');
		expect(map.expiresOn).toBe('Kedaluwarsa');

		const rows = parseProductImportRows(parsed, map, new Set(['th-002']));
		expect(rows).toHaveLength(2);
		expect(rows[0]).toMatchObject({
			status: 'siap',
			data: {
				sku: 'KP-001',
				name: 'Kopi Arabika 250g',
				sellPriceIdr: 45000,
				initialStock: '24',
				locationName: 'Rak Depan',
				batch: 'B2026',
				expiresOn: '2027-06-30'
			}
		});
		expect(rows[1].status).toBe('duplikat');

		const bad = parseDelimitedText(
			'SKU,Nama Produk,Harga Jual,Kedaluwarsa\n' +
				'BAD-1,,1000,2027-01-01\n' +
				'BAD-2,Produk Tanggal Salah,-50,2027-02-31\n'
		);
		const badRows = parseProductImportRows(bad, suggestProductColumnMapping(bad.headers));
		expect(badRows[0].status).toBe('galat');
		expect(badRows[1].status).toBe('galat');

		const noSku = parseDelimitedText('Nama Produk\nGula Aren\nTeh Melati\n');
		const noSkuRows = parseProductImportRows(
			noSku,
			suggestProductColumnMapping(noSku.headers),
			new Set(),
			new Set(['gula aren'])
		);
		expect(noSkuRows.map((row) => row.status)).toEqual(['duplikat', 'siap']);
	});

	it('mengenali header dan menormalisasi telepon pada impor CSV pemasok', () => {
		const parsed = parseDelimitedText(SUPPLIER_CSV_TEMPLATE);
		const map = suggestSupplierColumnMapping(parsed.headers);
		expect(map.name).toBe('Nama Pemasok');
		expect(map.phone).toBe('Nomor WhatsApp');
		expect(map.instagram).toBe('Instagram');

		const rows = parseSupplierImportRows(parsed, map, new Set(['cv teh nusantara']));
		expect(rows[0]).toMatchObject({
			status: 'siap',
			data: {
				name: 'PT Sumber Kopi',
				phoneE164: '+6281234567890',
				leadTimeDays: 3,
				instagram: 'sumberkopi',
				tiktok: null
			}
		});
		expect(rows[1]).toMatchObject({ status: 'duplikat', data: { tiktok: 'tehnusantara' } });

		const bad = parseDelimitedText('Nama Pemasok,Instagram\nPT Salah,toko kopi!\n');
		expect(
			parseSupplierImportRows(bad, suggestSupplierColumnMapping(bad.headers))[0]
		).toMatchObject({ status: 'galat', error: expect.stringContaining('Instagram') as unknown });
	});
});
