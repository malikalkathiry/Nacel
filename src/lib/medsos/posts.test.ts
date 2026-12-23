import { describe, expect, it } from 'vitest';
import { captionHasLink, captionLength, platformRuleError } from './posts.js';

describe('aturan platform medsos', () => {
	it('menghitung emoji Threads sebagai byte UTF-8 dan platform lain sebagai karakter', () => {
		expect(captionLength('threads', 'halo 😀')).toBe(5 + 4);
		expect(captionLength('instagram', 'halo 😀')).toBe(6);
	});

	it('menegakkan batas caption dan kewajiban gambar per platform', () => {
		expect(platformRuleError('threads', 'a'.repeat(500), false)).toBeNull();
		expect(platformRuleError('threads', 'a'.repeat(501), false)).toContain('maksimal 500');
		expect(platformRuleError('instagram', 'a'.repeat(2201), true)).toContain('maksimal 2200');
		expect(platformRuleError('instagram', 'halo', false)).toContain('wajib punya gambar');
		expect(platformRuleError('tiktok', 'halo', false)).toContain('wajib punya gambar');
		expect(platformRuleError('facebook', 'halo', false)).toBeNull();
	});

	it('mendeteksi tautan di caption', () => {
		expect(captionHasLink('Pesan di https://toko.id/promo ya')).toBe(true);
		expect(captionHasLink('Kunjungi www.toko.id')).toBe(true);
		expect(captionHasLink('Info di tokoku.com')).toBe(true);
		expect(captionHasLink('Diskon 20% hari ini, link di bio')).toBe(false);
	});
});
