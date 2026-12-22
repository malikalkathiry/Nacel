import { describe, expect, it } from 'vitest';
import { formatElapsed } from './format.js';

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
