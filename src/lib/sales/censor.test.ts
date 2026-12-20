import { describe, expect, it } from 'vitest';
import { hasCensoredBuyer, isCensoredText, maskTail, normalizeChannelHandle } from './censor.js';

describe('detektor pembeli tersensor', () => {
	it('mendeteksi tanda bintang dan x berulang', () => {
		expect(isCensoredText('Bu S***')).toBe(true);
		expect(isCensoredText('0812****89')).toBe(true);
		expect(isCensoredText('xxx')).toBe(true);
		expect(isCensoredText('0812xxxx89')).toBe(true);
		expect(isCensoredText('XXX_user')).toBe(true);
	});

	it('meloloskan nama dan handle sah tanpa pola sensor', () => {
		expect(isCensoredText('budi.santoso_01')).toBe(false);
		expect(isCensoredText('Rina Aulia')).toBe(false);
		expect(isCensoredText('max_store')).toBe(false);
		expect(isCensoredText('alexx_shop')).toBe(false);
		expect(isCensoredText('')).toBe(false);
		expect(isCensoredText(null)).toBe(false);
	});

	it('memeriksa gabungan nama, telepon, dan handle pembeli', () => {
		expect(
			hasCensoredBuyer({
				buyerName: 'Budi',
				buyerPhone: '0812****89',
				buyerHandle: 'budi.santoso_01'
			})
		).toBe(true);
		expect(
			hasCensoredBuyer({
				buyerName: 'Budi Santoso',
				buyerPhone: '081234567890',
				buyerHandle: 'budi.santoso_01'
			})
		).toBe(false);
		expect(normalizeChannelHandle('  @Budi.Santoso_01 ')).toBe('budi.santoso_01');
		expect(maskTail('budi.santoso_01')).toBe('****o_01');
		expect(maskTail('abcd')).toBe('***');
		expect(maskTail('081234567890')).toBe('****7890');
	});
});
