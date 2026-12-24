import { describe, expect, it } from 'vitest';
import { parseDelimitedText } from './catalog/import.js';
import { suggestCashColumnMapping } from './cash/import.js';
import { csvTemplates, findCsvTemplate } from './csv-templates.js';
import { suggestColumnMapping } from './sales/import.js';

describe('template CSV', () => {
	it('setiap template terbaca dan semua barisnya selebar header', () => {
		for (const template of csvTemplates) {
			const table = parseDelimitedText(template.csv);
			expect(table.rows.length, template.key).toBeGreaterThanOrEqual(2);
			for (const row of table.rows) expect(row.length, template.key).toBe(table.headers.length);
		}
	});

	it('kolom template kas dan penjualan dikenali pemetaan otomatis impor', () => {
		const cash = suggestCashColumnMapping(parseDelimitedText(findCsvTemplate('kas')!.csv).headers);
		expect(
			cash.trxDate && cash.description && cash.creditIn && cash.debitOut && cash.externalRef
		).toBeTruthy();
		const sales = suggestColumnMapping(
			parseDelimitedText(findCsvTemplate('penjualan')!.csv).headers
		);
		for (const [field, column] of Object.entries(sales)) expect(column, field).not.toBe('');
	});
});
