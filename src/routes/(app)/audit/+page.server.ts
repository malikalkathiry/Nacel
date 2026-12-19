import { auditOverview } from '#lib/server/gateway/read.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals }) => locals.withWorkspace((db) => auditOverview(db));
