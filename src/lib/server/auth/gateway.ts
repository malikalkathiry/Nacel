import { getPool } from '../db/index.js';
import * as service from './service.js';

type Rest<F> = F extends (pool: never, ...rest: infer R) => unknown ? R : never;

export const auth = {
	exchangeDemoToken: (...args: Rest<typeof service.exchangeDemoToken>) =>
		service.exchangeDemoToken(getPool(), ...args),
	loginWithPassword: (...args: Rest<typeof service.loginWithPassword>) =>
		service.loginWithPassword(getPool(), ...args),
	resolveSession: (...args: Rest<typeof service.resolveSession>) =>
		service.resolveSession(getPool(), ...args),
	revokeSession: (...args: Rest<typeof service.revokeSession>) =>
		service.revokeSession(getPool(), ...args),
	renameUser: (...args: Rest<typeof service.renameUser>) => service.renameUser(getPool(), ...args),
	changePassword: (...args: Rest<typeof service.changePassword>) =>
		service.changePassword(getPool(), ...args),
	checkRateLimit: (...args: Rest<typeof service.checkRateLimit>) =>
		service.checkRateLimit(getPool(), ...args)
};
