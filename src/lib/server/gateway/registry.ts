import { cashActions } from './actions/cash.js';
import { catalogStudioActions } from './actions/catalog-studio.js';
import { connectionActions } from './actions/connections.js';
import { crmActions } from './actions/crm.js';
import { crmActivityActions } from './actions/crm-activity.js';
import { marketplaceActions } from './actions/marketplace.js';
import { medsosActions } from './actions/medsos.js';
import { purchasingStockActions } from './actions/purchasing-stock.js';
import { salesActions } from './actions/sales.js';
import { shiftActions } from './actions/shift.js';
import type { ActionDefinition } from './types.js';

export const forbiddenActions = new Set([
	'payment.transfer',
	'payment.refund',
	'payout.release',
	'erp.restructure',
	'data.purge'
]);

const registry = new Map<string, ActionDefinition>(
	[
		...crmActions,
		...crmActivityActions,
		...catalogStudioActions,
		...purchasingStockActions,
		...shiftActions,
		...salesActions,
		...cashActions,
		...connectionActions,
		...medsosActions,
		...marketplaceActions
	].map((definition) => [definition.type, definition])
);

export function findAction(type: string) {
	return registry.get(type);
}

export function registeredActionTypes() {
	return [...registry.keys()];
}
