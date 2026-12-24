import pg from 'pg';
import { createAccount, createFirstOwner } from './lib/account.ts';

const args = process.argv.slice(2);
const firstOwner = args.length === 1 && args[0] === '--first-owner';
const [email, name, workspaceName] = args;
const adminUrl = process.env.ADMIN_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
const password = process.env.NACEL_NEW_PASSWORD ?? '';

if ((!firstOwner && (!email || !name || !workspaceName)) || !adminUrl || !appUrl) {
	console.error(
		'Pemakaian: NACEL_NEW_PASSWORD=... node scripts/create-account.ts <email> <nama> <nama-toko>, atau node scripts/create-account.ts --first-owner (butuh ADMIN_DATABASE_URL dan DATABASE_URL)'
	);
	process.exit(1);
}

const admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
const app = new pg.Pool({ connectionString: appUrl, max: 1 });
try {
	if (firstOwner) {
		const created = await createFirstOwner(admin, app, {
			email: process.env.NACEL_OWNER_EMAIL,
			password: process.env.NACEL_OWNER_PASSWORD
		});
		console.log(
			!created
				? 'Sudah ada akun, pemilik pertama tidak dibuat'
				: created.mustChangePassword
					? `Akun pemilik pertama ${created.email} dibuat dengan kata sandi bawaan; wajib diganti saat masuk pertama`
					: `Akun pemilik pertama ${created.email} dibuat`
		);
	} else {
		const created = await createAccount(admin, app, { email, name, workspaceName, password });
		console.log(`Akun ${email} dibuat dengan workspace "${workspaceName}" (slug ${created.slug})`);
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
} finally {
	await Promise.all([admin.end(), app.end()]);
}
