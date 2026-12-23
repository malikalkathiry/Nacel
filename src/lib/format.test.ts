import { describe, expect, it } from 'vitest';
import { formatElapsed, formatFileSize, formatRupiah } from './format.js';

describe('formatElapsed', () => {
	it('memakai detik di bawah satu menit', () => {
		expect(formatElapsed(0)).toBe('0 detik');
		expect(formatElapsed(59)).toBe('59 detik');
	});

	it('membulatkan ke bawah ke menit dan jam', () => {
		expect(formatElapsed(60)).toBe('1 menit');
		expect(formatElapsed(742)).toBe('12 menit');
		expect(formatElapsed(3599)).toBe('59 menit');
		expect(formatElapsed(3600)).toBe('1 jam');
		expect(formatElapsed(90_000)).toBe('25 jam');
	});
});

describe('formatFileSize', () => {
	it('memakai KB di bawah 1 MB dan tidak pernah 0 KB', () => {
		expect(formatFileSize(1)).toBe('1 KB');
		expect(formatFileSize(150 * 1024)).toBe('150 KB');
	});

	it('memakai MB dengan satu desimal koma', () => {
		expect(formatFileSize(1024 * 1024)).toBe('1,0 MB');
		expect(formatFileSize(1.5 * 1024 * 1024)).toBe('1,5 MB');
	});
});

describe('formatRupiah', () => {
	it('menulis tanda minus sebelum Rp untuk nilai negatif', () => {
		expect(formatRupiah(1_500_000)).toBe('Rp1.500.000');
		expect(formatRupiah(0)).toBe('Rp0');
		expect(formatRupiah(-277_500)).toBe('-Rp277.500');
	});
});
