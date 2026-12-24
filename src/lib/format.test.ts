import { describe, expect, it } from 'vitest';
import {
	formatDateTime,
	formatElapsed,
	formatFileSize,
	formatQty,
	formatRupiah,
	formatTime,
	timezoneZone,
	workspaceTimezones
} from './format.js';
import { parseDatetimeLocal, toDateKey, toDatetimeLocal } from './medsos/posts.js';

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

describe('zona waktu workspace', () => {
	const instant = '2026-12-24T16:30:00Z';

	it('menampilkan jam lokal WIB, WITA, dan WIT', () => {
		expect(formatDateTime(instant, 'Asia/Jakarta')).toContain('23.30');
		expect(formatDateTime(instant, 'Asia/Makassar')).toContain('00.30');
		expect(formatDateTime(instant, 'Asia/Jayapura')).toContain('01.30');
	});

	it('menampilkan hanya jam lokal untuk jadwal harian', () => {
		expect(formatTime(instant, 'Asia/Jakarta')).toBe('23.30');
		expect(formatTime(instant, 'Asia/Makassar')).toBe('00.30');
	});

	it('mengubah jam lokal ke instan yang sama di ketiga zona', () => {
		for (const [zone, { offset }] of Object.entries(workspaceTimezones)) {
			const parsed = parseDatetimeLocal('2026-12-25T08:00', zone);
			expect(parsed).toBe(`2026-12-25T08:00:00${offset}`);
			expect(toDatetimeLocal(parsed, zone)).toBe('2026-12-25T08:00');
		}
		expect(toDateKey(instant, 'Asia/Jakarta')).toBe('2026-12-24');
		expect(toDateKey(instant, 'Asia/Makassar')).toBe('2026-12-25');
		expect(timezoneZone('Eropa/Lain').label).toBe('WIB');
	});
});

describe('formatQty', () => {
	it('menulis bilangan bulat tanpa nol di belakang koma', () => {
		expect(formatQty('2.000')).toBe('2');
		expect(formatQty('1.000')).toBe('1');
		expect(formatQty(12)).toBe('12');
	});

	it('memakai koma desimal dan titik ribuan gaya Indonesia', () => {
		expect(formatQty('1.500')).toBe('1,5');
		expect(formatQty('2.250')).toBe('2,25');
		expect(formatQty('1500.000')).toBe('1.500');
	});
});
