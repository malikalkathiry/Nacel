import { describe, expect, it } from 'vitest';
import { findAction } from '../registry.js';
import { quantity, signedQuantity } from './shared.js';

const supplierId = '11111111-1111-4111-8111-111111111111';
const productId = '22222222-2222-4222-8222-222222222222';

function parseDraft(line: Record<string, unknown>) {
	return findAction('po.create_draft')!.parse({ supplierId, lines: [line] });
}

describe('quantity', () => {
	it('menerima angka dari agen dan mengubahnya jadi teks desimal yang sama', () => {
		expect(quantity.parse(9)).toBe('9');
		expect(quantity.parse(9.5)).toBe('9.5');
		expect(quantity.parse(0.125)).toBe('0.125');
		expect(quantity.parse('9')).toBe('9');
		expect(quantity.parse('9.500')).toBe('9.500');
	});

	it('tidak melonggarkan format', () => {
		const rejected = [
			-1,
			0.0001,
			0.1 + 0.2,
			1e21,
			1e-7,
			100_000_000_000,
			NaN,
			Infinity,
			'',
			'9 pcs',
			'9,5',
			'-1',
			' 9',
			'1e3',
			true,
			null,
			[9],
			{ value: 9 }
		];
		for (const value of rejected) expect(quantity.safeParse(value).success).toBe(false);
	});

	it('signedQuantity ikut menerima angka, termasuk negatif, tetapi bukan nol', () => {
		expect(signedQuantity.parse(-3)).toBe('-3');
		expect(signedQuantity.parse(2.5)).toBe('2.5');
		expect(signedQuantity.parse('-3')).toBe('-3');
		for (const value of [0, '0', '', 'tiga', null]) {
			expect(signedQuantity.safeParse(value).success).toBe(false);
		}
	});

	it('tetap mengizinkan bawaan dan kolom opsional', () => {
		expect(quantity.default('0').parse(undefined)).toBe('0');
		expect(quantity.optional().parse(undefined)).toBeUndefined();
		expect(quantity.nullable().optional().parse(null)).toBeNull();
	});
});

describe('po.create_draft', () => {
	it('menerima qty angka seperti yang dikirim agen', () => {
		const parsed = parseDraft({ productId, qty: 9, unitPriceIdr: 32000 });
		expect(parsed).toEqual({
			success: true,
			data: { supplierId, lines: [{ productId, qty: '9', unitPriceIdr: 32000 }] }
		});
	});

	it('hasil qty angka dan qty teks sama persis', () => {
		const fromNumber = parseDraft({ productId, qty: 9, unitPriceIdr: 32000 });
		const fromText = parseDraft({ productId, qty: '9', unitPriceIdr: 32000 });
		expect(fromNumber).toEqual(fromText);
	});

	it('tetap menolak jumlah nol, negatif, dan bukan angka, dengan nama kolom qty', () => {
		for (const qty of [0, '0', -3, 'sembilan', null]) {
			expect(parseDraft({ productId, qty, unitPriceIdr: 32000 })).toEqual({
				success: false,
				fields: ['qty']
			});
		}
	});

	it('tetap menolak nama kolom yang salah', () => {
		expect(parseDraft({ productId, quantity: 9, unitPriceIdr: 32000 })).toEqual({
			success: false,
			fields: ['qty', 'quantity']
		});
	});
});
