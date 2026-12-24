import { describe, expect, it } from 'vitest';
import { shrinkToUploadLimit } from './shrink-image.ts';

describe('shrinkToUploadLimit', () => {
	it('mengembalikan gambar yang sudah di bawah 2 MB apa adanya', async () => {
		const image = { bytes: Buffer.alloc(1024), mime: 'image/png' };
		expect(await shrinkToUploadLimit(image)).toBe(image);
	});

	it('menolak PNG besar yang header dimensinya terlalu raksasa tanpa mendekode', async () => {
		const bytes = Buffer.alloc(2.5 * 1024 * 1024);
		bytes.writeUInt32BE(0x89504e47, 0);
		bytes.writeUInt32BE(20_000, 16);
		bytes.writeUInt32BE(20_000, 20);
		expect(await shrinkToUploadLimit({ bytes, mime: 'image/png' })).toBeNull();
	});

	it('mengembalikan null bila berkas besar bukan gambar yang bisa didekode', async () => {
		const bytes = Buffer.alloc(2.5 * 1024 * 1024, 7);
		expect(await shrinkToUploadLimit({ bytes, mime: 'image/png' })).toBeNull();
	});
});
