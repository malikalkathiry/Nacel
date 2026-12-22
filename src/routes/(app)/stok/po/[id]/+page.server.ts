import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { getPurchaseOrder, listLocations } from '#lib/server/catalog/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	if (!z.uuid().safeParse(params.id).success) error(404, 'PO tidak ditemukan');
	const order = await locals.withWorkspace((db) => getPurchaseOrder(db, params.id));
	if (!order) error(404, 'PO tidak ditemukan');
	return { order, locations: await locals.withWorkspace(listLocations) };
};

export const actions: Actions = {
	place: (event) => handleUserForm(event, 'po.place', () => ({ poId: event.params.id })),
	receive: (event) =>
		handleUserForm(event, 'po.receive', (_params, data) => {
			const column = (name: string) => data.getAll(name).map(String);
			const [quantities, batches, expiries, locations] = [
				column('qty'),
				column('batch'),
				column('expiresOn'),
				column('locationId')
			];
			const at = (values: string[], index: number) => (values[index] ?? '').trim();
			return {
				poId: event.params.id,
				lines: column('lineId')
					.map((lineId, index) => ({
						lineId,
						qty: at(quantities, index).replace(',', '.'),
						...(at(locations, index) ? { locationId: at(locations, index) } : {}),
						...(at(batches, index) ? { batch: at(batches, index) } : {}),
						...(at(expiries, index) ? { expiresOn: at(expiries, index) } : {})
					}))
					.filter((line) => line.qty && Number(line.qty) > 0)
			};
		})
};
