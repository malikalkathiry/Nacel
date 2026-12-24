import { describe, expect, it } from 'vitest';
import { csvTemplates } from './csv-templates.js';
import { faqSections } from './faq.js';
import { navigation } from './navigation.js';

describe('FAQ', () => {
	it('punya bagian untuk setiap menu di sidebar dan untuk agen', () => {
		const titles = faqSections.map((section) => section.title);
		for (const group of navigation) {
			for (const item of group.items) {
				if (item.label === 'FAQ') continue;
				expect(titles, item.label).toContain(item.label);
			}
		}
		expect(titles).toContain('Agen AI');
	});

	it('tidak ada bagian kosong dan setiap template CSV menyebut menunya di FAQ', () => {
		for (const section of faqSections)
			expect(section.items.length, section.title).toBeGreaterThan(0);
		const titles = faqSections.map((section) => section.title);
		for (const template of csvTemplates) expect(titles, template.key).toContain(template.menu);
	});
});
