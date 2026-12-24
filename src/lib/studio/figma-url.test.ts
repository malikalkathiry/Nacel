import { describe, expect, it } from 'vitest';
import { figmaNeedsFrameMessage, figmaOpenUrl, parseFigmaUrl } from './figma-url.ts';

const key = 'AbCdEf1234567890xyZ012';

describe('parseFigmaUrl', () => {
	it('membaca fileKey dan nodeId dari tautan design dan file', () => {
		expect(
			parseFigmaUrl(`https://www.figma.com/design/${key}/Poster-Promo?node-id=12-34&t=abc`)
		).toEqual({
			ok: true,
			link: { fileKey: key, nodeId: '12:34' }
		});
		expect(parseFigmaUrl(`https://figma.com/file/${key}/Poster?node-id=1%3A2`)).toEqual({
			ok: true,
			link: { fileKey: key, nodeId: '1:2' }
		});
		expect(parseFigmaUrl(`  https://www.figma.com/proto/${key}/Demo?node-id=7-8  `)).toMatchObject({
			ok: true,
			link: { nodeId: '7:8' }
		});
	});

	it('memakai kunci cabang untuk tautan branch', () => {
		expect(
			parseFigmaUrl(`https://www.figma.com/design/${key}/branch/BranchKey99/Nama?node-id=3-4`)
		).toEqual({ ok: true, link: { fileKey: 'BranchKey99', nodeId: '3:4' } });
	});

	it('menerima id simpul instance bertingkat', () => {
		expect(
			parseFigmaUrl(`https://www.figma.com/design/${key}/x?node-id=I5666-180910%3B1-10515`)
		).toEqual({ ok: true, link: { fileKey: key, nodeId: 'I5666:180910;1:10515' } });
	});

	it('menolak tautan tanpa node-id dan menunjukkan cara menyalin tautan frame', () => {
		expect(parseFigmaUrl(`https://www.figma.com/design/${key}/Poster`)).toEqual({
			ok: false,
			error: figmaNeedsFrameMessage
		});
		expect(parseFigmaUrl(`https://www.figma.com/design/${key}/Poster?node-id=abc`)).toEqual({
			ok: false,
			error: figmaNeedsFrameMessage
		});
	});

	it('menolak host lain, skema bukan https, jalur bukan berkas, dan teks biasa', () => {
		for (const bad of [
			`https://evil.example/design/${key}/x?node-id=1-2`,
			`https://figma.com.evil.example/design/${key}/x?node-id=1-2`,
			`http://www.figma.com/design/${key}/x?node-id=1-2`,
			`https://www.figma.com/board/${key}/x?node-id=1-2`,
			`https://www.figma.com/design/ab/x?node-id=1-2`,
			'figma poster saya',
			''
		]) {
			expect(parseFigmaUrl(bad).ok, bad).toBe(false);
		}
	});
});

describe('figmaOpenUrl', () => {
	it('membangun tautan buka dan kembali ke nodeId yang sama (bolak-balik)', () => {
		const url = figmaOpenUrl(key, '12:34');
		expect(url).toBe(`https://www.figma.com/design/${key}?node-id=12-34`);
		expect(parseFigmaUrl(url as string)).toEqual({
			ok: true,
			link: { fileKey: key, nodeId: '12:34' }
		});
	});

	it('mengembalikan null untuk data tersimpan yang tidak valid', () => {
		expect(figmaOpenUrl(undefined, '1:2')).toBeNull();
		expect(figmaOpenUrl(key, undefined)).toBeNull();
		expect(figmaOpenUrl('a/b', '1:2')).toBeNull();
		expect(figmaOpenUrl(key, '1:2"><script>')).toBeNull();
	});
});
