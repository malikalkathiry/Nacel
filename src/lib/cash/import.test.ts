import { describe, expect, it } from 'vitest';
import {
	classifyCashImportRows,
	parseCashDate,
	parseCashSignedAmount,
	suggestCashColumnMapping
} from './import.js';

describe('helper impor kas', () => {
	it('mem-parsing tanggal ISO dan DD/MM/YYYY serta menolak tanggal palsu', () => {
		expect(parseCashDate('2026-12-18')).toBe('2026-12-18');
		expect(parseCashDate('18/12/2026')).toBe('2026-12-18');
		expect(parseCashDate('31/02/2026')).toBeNull();
		expect(parseCashDate('bukan-tanggal')).toBeNull();
	});

	it('mem-parsing nominal bertanda maupun pemisah ribuan serta menolak nol atau teks cacat', () => {
		expect(parseCashSignedAmount('Rp 350.000')).toBe(350000);
		expect(parseCashSignedAmount('-150000')).toBe(-150000);
		expect(parseCashSignedAmount('(75.000)')).toBe(-75000);
		expect(parseCashSignedAmount('250.000,00')).toBe(250000);
		expect(parseCashSignedAmount('1234.00')).toBe(1234);
		expect(parseCashSignedAmount('-1234.00')).toBe(-1234);
		expect(parseCashSignedAmount('1,234.00')).toBe(1234);
		expect(parseCashSignedAmount('1234,00')).toBe(1234);
		expect(parseCashSignedAmount('0')).toBeNull();
		expect(parseCashSignedAmount('1234.50')).toBeNull();
		expect(parseCashSignedAmount('Rp 12.500,50')).toBeNull();
		expect(parseCashSignedAmount('12,34.00')).toBeNull();
		expect(parseCashSignedAmount('abc')).toBeNull();
	});

	it('menyarankan pemetaan kolom dan mengklasifikasi baris dengan occurrence key per hari', () => {
		const map = suggestCashColumnMapping(['Tanggal', 'Keterangan', 'Masuk', 'Keluar', 'Referensi']);
		expect(map.trxDate).toBe('Tanggal');
		expect(map.creditIn).toBe('Masuk');
		expect(map.debitOut).toBe('Keluar');

		const classified = classifyCashImportRows(
			[
				{
					rowNo: 1,
					trxDateRaw: '18/12/2026',
					description: 'TRF BIAYA',
					creditInRaw: '50.000'
				},
				{
					rowNo: 2,
					trxDateRaw: '18/12/2026',
					description: 'TRF BIAYA',
					creditInRaw: '50.000'
				},
				{
					rowNo: 3,
					trxDateRaw: '18/12/2026',
					description: 'DOBEL',
					creditInRaw: '10000',
					debitOutRaw: '5000'
				},
				{
					rowNo: 4,
					trxDateRaw: '18/12/2026',
					description: 'KELUAR',
					amountRaw: '-25000'
				}
			],
			{ accountId: 'acc-1' }
		);

		expect(classified[0]).toMatchObject({
			rowStatus: 'siap',
			direction: 'masuk',
			amountIdr: 50000,
			dedupBase: 'acc-1|2026-12-18|masuk|50000|trf biaya|1'
		});
		expect(classified[1]).toMatchObject({
			rowStatus: 'siap',
			dedupBase: 'acc-1|2026-12-18|masuk|50000|trf biaya|2'
		});
		expect(classified[2].rowStatus).toBe('galat');
		expect(classified[3]).toMatchObject({
			rowStatus: 'siap',
			direction: 'keluar',
			amountIdr: 25000
		});
	});
});
