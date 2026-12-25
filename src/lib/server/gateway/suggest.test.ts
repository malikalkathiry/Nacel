import { describe, expect, it } from 'vitest';
import { suggestActionTypes } from './suggest.js';

const types = [
	'cash_category.create',
	'cash_category.archive',
	'cash_transaction.categorize',
	'po.create_draft',
	'po.place',
	'po.receive',
	'product.create',
	'poster.create_draft',
	'crm_task.create',
	'social_post.publish',
	'social_post.schedule'
];

describe('suggestActionTypes', () => {
	it('membetulkan salah ketik pemisah dan huruf', () => {
		expect(suggestActionTypes('cash.category.create', types)).toEqual(['cash_category.create']);
		expect(suggestActionTypes('crm.task.create', types)).toEqual(['crm_task.create']);
		expect(suggestActionTypes('social_post.publsh', types)).toEqual(['social_post.publish']);
	});

	it('mengenali tebakan nama PO dari gladi agen', () => {
		for (const guess of ['purchase_order.create', 'po.create', 'purchase_order.draft']) {
			expect(suggestActionTypes(guess, types)[0]).toBe('po.create_draft');
		}
		expect(suggestActionTypes('purchase.create', types)).toContain('po.create_draft');
	});

	it('tidak menyarankan apa pun untuk nama yang jauh', () => {
		expect(suggestActionTypes('aksi.ngarang', types)).toEqual([]);
		expect(suggestActionTypes('', types)).toEqual([]);
	});

	it('paling banyak tiga saran', () => {
		expect(suggestActionTypes('po.create', types).length).toBeLessThanOrEqual(3);
	});
});
