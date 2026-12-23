import { describe, expect, it } from 'vitest';
import {
	channelHref,
	isValidChannelValue,
	normalizeChannelValue,
	normalizePhone
} from './contact-channels.js';

describe('kanal kontak', () => {
	it('hanya menormalkan nomor pada jenis telepon, handle tidak dirusak', () => {
		expect(normalizePhone('0812-3456 7890')).toBe('+6281234567890');
		expect(normalizePhone('budi.shop')).toBe('budi.shop');
		expect(normalizePhone('0budi')).toBe('0budi');
		expect(normalizeChannelValue('instagram', ' @Budi.Shop ')).toBe('budi.shop');
		expect(normalizeChannelValue('telepon', '(021) 5000 1234')).toBe('+622150001234');
		expect(normalizeChannelValue('email', ' Budi@Toko.ID ')).toBe('budi@toko.id');
		expect(normalizeChannelValue('shopee', '@Budi_Shop')).toBe('budi_shop');
	});

	it('memvalidasi tiap jenis dengan aturannya sendiri', () => {
		expect(isValidChannelValue('whatsapp', '+6281234567890')).toBe(true);
		expect(isValidChannelValue('whatsapp', '081234567890')).toBe(false);
		expect(isValidChannelValue('email', 'budi@toko.id')).toBe(true);
		expect(isValidChannelValue('email', 'budi@')).toBe(false);
		expect(isValidChannelValue('tiktok', 'budi_tt')).toBe(true);
		expect(isValidChannelValue('instagram', 'budi shop')).toBe(false);
		expect(isValidChannelValue('tokopedia', 'Budi Shop Official')).toBe(true);
	});

	it('membuat tautan aksi per jenis kanal', () => {
		expect(channelHref('whatsapp', '+6281234567890')).toBe('https://wa.me/6281234567890');
		expect(channelHref('email', 'budi@toko.id')).toBe('mailto:budi@toko.id');
		expect(channelHref('threads', 'budi')).toBe('https://www.threads.net/@budi');
		expect(channelHref('shopee', 'budi')).toBeNull();
	});
});
