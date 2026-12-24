import pg from 'pg';
import { createAccount } from './lib/account.ts';

const [email, name, workspaceName] = process.argv.slice(2);
const adminUrl = process.env.ADMIN_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
const password = process.env.NACEL_NEW_PASSWORD ?? '';

if (!email || !name || !workspaceName || !adminUrl || !appUrl) {
	console.error(
		'Pemakaian: NACEL_NEW_PASSWORD=... node scripts/create-account.ts <email> <nama> <nama-toko> (butuh ADMIN_DATABASE_URL dan DATABASE_URL)'
	);
	process.exit(1);
}

const admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
const app = new pg.Pool({ connectionString: appUrl, max: 1 });
try {
	const created = await createAccount(admin, app, { email, name, workspaceName, password });
	console.log(`Akun ${email} dibuat dengan workspace "${workspaceName}" (slug ${created.slug})`);
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
} finally {
	await Promise.all([admin.end(), app.end()]);
}
