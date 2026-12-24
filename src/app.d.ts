import type { Session } from '#lib/server/auth/service.js';
import type { Database } from '#lib/server/db/context.js';

declare global {
	namespace App {
		interface PageData {
			timezone?: string;
			crm?: { tasks: number; newLeads: number; replies: number };
		}
		interface PageState {
			dibuat?: boolean;
			dihapus?: boolean;
		}
		interface Locals {
			session: Session | null;
			secureCookies: boolean;
			withWorkspace: <T>(work: (db: Database) => Promise<T>) => Promise<T>;
		}
	}
}

export {};
