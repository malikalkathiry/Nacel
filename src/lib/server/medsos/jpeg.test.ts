import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { jpegVariantUrl, toJpeg } from './jpeg.ts';

describe('jpegVariantUrl', () => {
	it('menambah format=jpeg hanya pada URL berkas medsos Nacel', () => {
		expect(jpegVariantUrl('https://x.test/api/medsos/media/abc')).toBe(
			'https://x.test/api/medsos/media/abc?format=jpeg'
		);
		expect(jpegVariantUrl('https://cdn.test/poster.png')).toBe('https://cdn.test/poster.png');
		expect(jpegVariantUrl('https://x.test/api/medsos/media/abc?format=jpeg')).toBe(
			'https://x.test/api/medsos/media/abc?format=jpeg'
		);
	});
});

describe('toJpeg', () => {
	it('mengubah PNG transparan menjadi JPEG berlatar putih dengan ukuran sama', async () => {
		const canvas = createCanvas(40, 20);
		const png = await canvas.encode('png');
		const jpeg = await toJpeg(png);
		expect(jpeg).not.toBeNull();
		expect([...jpeg!.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
		const { loadImage } = await import('@napi-rs/canvas');
		const decoded = await loadImage(jpeg!);
		expect([decoded.width, decoded.height]).toEqual([40, 20]);
		const probe = createCanvas(40, 20);
		const context = probe.getContext('2d');
		context.drawImage(decoded, 0, 0);
		const [r, g, b] = context.getImageData(5, 5, 1, 1).data;
		expect([r, g, b].every((channel) => channel > 250)).toBe(true);
	});

	it('mengembalikan null untuk PNG dengan header dimensi raksasa tanpa mendekode', async () => {
		const bytes = Buffer.alloc(64);
		bytes.writeUInt32BE(0x89504e47, 0);
		bytes.writeUInt32BE(20_000, 16);
		bytes.writeUInt32BE(20_000, 20);
		expect(await toJpeg(bytes)).toBeNull();
	});

	it('mengembalikan null untuk data yang bukan gambar', async () => {
		expect(await toJpeg(Buffer.alloc(32, 7))).toBeNull();
	});
});
