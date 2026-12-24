import { describe, expect, it } from 'vitest';
import { designGuide, designThemes } from './design-guide.ts';
import { STUDIO_FONT_FILES } from './fonts.ts';

const luminance = (hex: string) => {
	const [r, g, b] = [1, 3, 5].map((start) => {
		const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
		return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string) => {
	const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (high + 0.05) / (low + 0.05);
};

describe('panduan desain', () => {
	it('setiap tema memakai font yang ada di Studio dan teksnya terbaca di latar tema', () => {
		const families = new Set(STUDIO_FONT_FILES.map((spec) => spec.family));
		expect(designThemes).toHaveLength(10);
		for (const theme of designThemes) {
			expect(families.has(theme.fonts.heading), theme.key).toBe(true);
			expect(families.has(theme.fonts.body), theme.key).toBe(true);
			expect(
				contrast(theme.colors.text, theme.colors.background),
				theme.key
			).toBeGreaterThanOrEqual(4.5);
		}
	});

	it('mengembalikan satu tema bila diminta', () => {
		expect(designGuide({ theme: 'golden-hour' }).themes.map((theme) => theme.key)).toEqual([
			'golden-hour'
		]);
		expect(designGuide().themes).toHaveLength(10);
		expect(designGuide().principles.length).toBeGreaterThan(5);
		const principles = designGuide().principles.join(' ');
		expect(principles).toContain('satu kata sendirian');
		expect(principles).toContain('Pesan sekarang');
	});
});
