import { describe, expect, it } from 'vitest';
import { hasActiveItem, navigation } from './navigation.js';

describe('navigation', () => {
	it('memisahkan Dashboard sebagai item mandiri tanpa label grup', () => {
		const [dashboard, operasional, pemasaran, tim, sistem] = navigation;
		expect(dashboard.label).toBeUndefined();
		expect(dashboard.items.map((item) => item.label)).toEqual(['Dashboard']);
		expect(operasional.label).toBe('Operasional');
		expect(hasActiveItem(dashboard, '/')).toBe(true);
		expect(hasActiveItem(operasional, '/')).toBe(false);
		expect(hasActiveItem(operasional, '/stok/po/123')).toBe(true);
		expect(hasActiveItem(pemasaran, '/studio/baru')).toBe(true);
		expect(hasActiveItem(tim, '/crm/kontak')).toBe(true);
		expect(hasActiveItem(sistem, '/persetujuan')).toBe(true);
		expect(hasActiveItem(sistem, '/profil')).toBe(false);
	});
});
