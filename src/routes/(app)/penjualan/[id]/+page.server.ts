import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { listLocations } from '#lib/server/catalog/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import { getSalesOrder } from '#lib/server/sales/read.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	if (!z.uuid().safeParse(params.id).success) error(404, 'Pesanan tidak ditemukan');
	const order = await locals.withWorkspace((db) => getSalesOrder(db, params.id));
	if (!order) error(404, 'Pesanan tidak ditemukan');
	return { order, locations: await locals.withWorkspace(listLocations) };
};

function parseMovementLines(data: FormData) {
	const column = (name: string) => data.getAll(name).map(String);
	const [quantities, locations, batches, expiries, conditions] = [
		column('qty'),
		column('locationId'),
		column('batch'),
		column('expiresOn'),
		column('condition')
	];
	const at = (values: string[], index: number) => (values[index] ?? '').trim();
	return column('lineId')
		.map((lineId, index) => ({
			lineId,
			qty: at(quantities, index).replace(',', '.'),
			...(at(locations, index) ? { locationId: at(locations, index) } : {}),
			...(at(batches, index) ? { batch: at(batches, index) } : {}),
			...(at(expiries, index) ? { expiresOn: at(expiries, index) } : {}),
			...(at(conditions, index) ? { condition: at(conditions, index) } : {})
		}))
		.filter((line) => line.qty && Number(line.qty) > 0);
}

export const actions: Actions = {
	setStatus: (event) =>
		handleUserForm(event, 'sales_order.set_status', ({ status }) => ({
			orderId: event.params.id,
			status
		})),
	ship: (event) =>
		handleUserForm(event, 'sales_order.ship', (_params, data) => ({
			orderId: event.params.id,
			lines: parseMovementLines(data)
		})),
	cancelRemaining: (event) =>
		handleUserForm(event, 'sales_order.cancel_remaining', () => ({ orderId: event.params.id })),
	returnOrder: (event) =>
		handleUserForm(event, 'sales_order.return', (_params, data) => ({
			orderId: event.params.id,
			lines: parseMovementLines(data)
		}))
};
