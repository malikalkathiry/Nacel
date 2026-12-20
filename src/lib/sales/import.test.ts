import { describe, expect, it } from 'vitest';
import {
	classifyImportRows,
	parseDelimitedText,
	parseUnitPrice,
	suggestColumnMapping
} from './import.js';

describe('parser dan klasifikasi impor penjualan', () => {
	it('mem-parsing CSV/TSV dengan BOM, kutip ganda, dan mendeteksi pemisah', () => {
		const csv =
			'\uFEFFNo. Pesanan,Pembeli,SKU,Jumlah,Harga\r\n"SHP-1","Bu ""S""***",KAOS-1,2,50000\r\n';
		const parsed = parseDelimitedText(csv);
		expect(parsed.delimiter).toBe(',');
		expect(parsed.headers).toEqual(['No. Pesanan', 'Pembeli', 'SKU', 'Jumlah', 'Harga']);
		expect(parsed.rows).toEqual([['SHP-1', 'Bu "S"***', 'KAOS-1', '2', '50000']]);

		const tsv = 'order_id\tbuyer_name\tsku\tqty\tprice\nTK-1\tBudi\tKAOS-1\t1\t45000';
		const parsedTsv = parseDelimitedText(tsv);
		expect(parsedTsv.delimiter).toBe('\t');
		expect(parsedTsv.rows).toHaveLength(1);

		const mapped = suggestColumnMapping(parsed.headers);
		expect(mapped).toMatchObject({
			externalRef: 'No. Pesanan',
			buyerName: 'Pembeli',
			sku: 'SKU',
			qty: 'Jumlah',
			unitPriceIdr: 'Harga'
		});
	});

	it('menjaga baris tanpa external_ref tetap terpisah sebagai galat dan menggabung SKU identik', () => {
		const pidA = '00000000-0000-4000-8000-000000000001';
		const pidB = '00000000-0000-4000-8000-000000000002';
		const out = classifyImportRows(
			[
				{
					rowNo: 1,
					externalRef: '',
					buyerName: 'A',
					skuRaw: 'SKU-A',
					qty: '1',
					unitPriceIdr: 10000
				},
				{
					rowNo: 2,
					externalRef: '   ',
					buyerName: 'B',
					skuRaw: 'SKU-A',
					qty: '2',
					unitPriceIdr: 10000
				},
				{
					rowNo: 3,
					externalRef: 'ORD-1',
					buyerName: 'C',
					skuRaw: 'SKU-A',
					qty: '1',
					unitPriceIdr: 10000
				},
				{
					rowNo: 4,
					externalRef: 'ord-1',
					buyerName: 'C',
					skuRaw: 'SKU-A',
					qty: '2',
					unitPriceIdr: 10000
				},
				{
					rowNo: 5,
					externalRef: 'ORD-2',
					buyerName: 'D',
					skuRaw: 'SKU-A',
					qty: '1',
					unitPriceIdr: 10000
				},
				{
					rowNo: 6,
					externalRef: 'ORD-2',
					buyerName: 'D',
					skuRaw: 'SKU-A',
					qty: '1',
					unitPriceIdr: 12000
				},
				{
					rowNo: 7,
					externalRef: 'ORD-OLD',
					buyerName: 'E',
					skuRaw: 'SKU-A',
					qty: '1',
					unitPriceIdr: 10000
				},
				{
					rowNo: 8,
					externalRef: 'ORD-OLD',
					buyerName: 'E',
					skuRaw: 'SKU-B',
					qty: '1',
					unitPriceIdr: 20000
				}
			],
			{
				existingExternalRefs: new Set(['ord-old']),
				activeProductIds: new Set([pidA, pidB]),
				skuToProductId: new Map([
					['sku-a', pidA],
					['sku-b', pidB]
				])
			}
		);

		expect(out.rows[0]).toMatchObject({ rowNo: 1, rowStatus: 'galat', externalRef: null });
		expect(out.rows[1]).toMatchObject({ rowNo: 2, rowStatus: 'galat', externalRef: null });
		expect(out.rows[2].rowStatus).toBe('siap');
		expect(out.rows[3].rowStatus).toBe('siap');
		expect(out.rows[4].rowStatus).toBe('galat');
		expect(out.rows[5].rowStatus).toBe('galat');
		expect(out.rows[6].rowStatus).toBe('duplikat');
		expect(out.rows[7].rowStatus).toBe('duplikat');

		expect(out.groups).toHaveLength(1);
		expect(out.groups[0]).toMatchObject({
			externalRef: 'ORD-1',
			lines: [{ productId: pidA, qty: '3', unitPriceIdr: 10000 }]
		});
	});

	it('menolak harga negatif atau cacat dan menandai galat bila jumlah gabungan melampaui numeric(14,3)', () => {
		expect(parseUnitPrice('-500')).toBeNull();
		expect(parseUnitPrice('-Rp 500')).toBeNull();
		expect(parseUnitPrice('(500)')).toBeNull();
		expect(parseUnitPrice('12abc34')).toBeNull();
		expect(parseUnitPrice('12.34.56')).toBeNull();
		expect(parseUnitPrice('Rp 50.000')).toBe(50000);
		expect(parseUnitPrice('50.000,00')).toBe(50000);
		expect(parseUnitPrice('50,000')).toBe(50000);
		expect(parseUnitPrice('0')).toBe(0);

		const pidA = '00000000-0000-4000-8000-000000000001';
		const out = classifyImportRows(
			[
				{
					rowNo: 1,
					externalRef: 'OVER-1',
					buyerName: 'A',
					skuRaw: 'SKU-A',
					qty: '60000000000',
					unitPriceIdr: 1
				},
				{
					rowNo: 2,
					externalRef: 'OVER-1',
					buyerName: 'A',
					skuRaw: 'SKU-A',
					qty: '50000000000',
					unitPriceIdr: 1
				},
				{
					rowNo: 3,
					externalRef: 'OK-1',
					buyerName: 'B',
					skuRaw: 'SKU-A',
					qty: '2',
					unitPriceIdr: 1000
				}
			],
			{
				existingExternalRefs: new Set(),
				activeProductIds: new Set([pidA]),
				skuToProductId: new Map([['sku-a', pidA]])
			}
		);

		expect(out.rows[0].rowStatus).toBe('galat');
		expect(out.rows[1].rowStatus).toBe('galat');
		expect(out.rows[2].rowStatus).toBe('siap');
		expect(out.groups).toHaveLength(1);
		expect(out.groups[0].externalRef).toBe('OK-1');
	});
});
