import { describe, expect, it } from 'vitest';
import {
	channelButtonLabels,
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

describe('label tombol saluran', () => {
	const wa = (id: string, value: string) => ({ id, kind: 'whatsapp' as const, value });

	it('memakai nama jenis saja bila tiap jenis hanya satu', () => {
		const labels = channelButtonLabels([
			wa('a', '+6281234567890'),
			{ id: 'b', kind: 'email', value: 'budi@toko.id' }
		]);
		expect(labels.get('a')).toBe('WhatsApp');
		expect(labels.get('b')).toBe('Email');
	});

	it('menambahkan nilai saluran bila ada dua tombol sejenis', () => {
		const labels = channelButtonLabels([
			wa('a', '+6281234567890'),
			wa('b', '+6281111222233'),
			{ id: 'c', kind: 'email', value: 'budi@toko.id' }
		]);
		expect(labels.get('a')).toBe('WhatsApp · +6281234567890');
		expect(labels.get('b')).toBe('WhatsApp · +6281111222233');
		expect(labels.get('c')).toBe('Email');
	});

	it('memotong nilai yang panjang', () => {
		const labels = channelButtonLabels([
			{ id: 'a', kind: 'email', value: 'pembelian.besar@perusahaan-contoh.co.id' },
			{ id: 'b', kind: 'email', value: 'a@b.id' }
		]);
		expect(labels.get('a')).toBe('Email · pembelian.besar@p…');
		expect(labels.get('b')).toBe('Email · a@b.id');
	});
});
