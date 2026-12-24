import { describe, expect, it } from 'vitest';
import { createAccount, createFirstOwner, defaultOwner } from '../../scripts/lib/account.ts';
import { passwordChangeRedirect } from '../../src/lib/server/auth/request.ts';
import {
	changePassword,
	loginWithPassword,
	renameUser,
	resolveSession
} from '../../src/lib/server/auth/service.ts';
import { useDatabase } from '../support/database.ts';

const { app, admin, createDemoTenant, createTenant } = useDatabase();

async function accountWithTwoSessions(label: string) {
	const tenant = await createDemoTenant(label);
	const { rows } = await admin.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [
		tenant.userId
	]);
	const login = () =>
		loginWithPassword(app, {
			email: rows[0].email,
			password: tenant.password,
			userAgent: 'vitest',
			allowDemo: true
		});
	return { tenant, email: rows[0].email, first: (await login())!, second: (await login())! };
}

describe('profil: ganti nama dan kata sandi', () => {
	it('mengganti nama pengguna dan menolak nama kosong', async () => {
		const { tenant, first } = await accountWithTwoSessions('rename');
		expect(await renameUser(app, tenant.userId, '  Budi Santoso ')).toBe(true);
		expect((await resolveSession(app, first.token))!.userName).toBe('Budi Santoso');
		await expect(renameUser(app, tenant.userId, '   ')).rejects.toThrow();
	});

	it('menolak kata sandi lama yang salah tanpa mengubah apa pun', async () => {
		const { tenant, first, second } = await accountWithTwoSessions('salah');
		const result = await changePassword(app, {
			userId: tenant.userId,
			currentPassword: 'bukan-kata-sandi-ini',
			newPassword: 'kata-sandi-baru-panjang',
			keepSessionToken: first.token
		});
		expect(result).toBe('wrong_password');
		expect(await resolveSession(app, second.token)).not.toBeNull();
	});

	it('mengganti kata sandi, mempertahankan sesi ini, dan mencabut sesi lain', async () => {
		const { tenant, email, first, second } = await accountWithTwoSessions('ganti');
		const result = await changePassword(app, {
			userId: tenant.userId,
			currentPassword: tenant.password,
			newPassword: 'kata-sandi-baru-panjang',
			keepSessionToken: first.token
		});
		expect(result).toBe('changed');
		expect(await resolveSession(app, first.token)).not.toBeNull();
		expect(await resolveSession(app, second.token)).toBeNull();
		const base = { email, userAgent: 'vitest', allowDemo: true };
		expect(await loginWithPassword(app, { ...base, password: tenant.password })).toBeNull();
		expect(
			await loginWithPassword(app, { ...base, password: 'kata-sandi-baru-panjang' })
		).not.toBeNull();
	});

	it('pengguna tanpa kata sandi tidak bisa mengganti kata sandi', async () => {
		const { userId } = await createTenant('tanpa-sandi');
		const result = await changePassword(app, {
			userId,
			currentPassword: 'apa-saja',
			newPassword: 'kata-sandi-baru-panjang',
			keepSessionToken: 'x'
		});
		expect(result).toBe('no_password');
	});
});

describe('akun pemilik pertama dan wajib ganti kata sandi', () => {
	it('tidak membuat pemilik pertama bila database sudah punya akun', async () => {
		await createTenant('sudah-ada');
		expect(await createFirstOwner(admin, app, {})).toBeNull();
	});

	it('kata sandi bawaan mengalihkan semua halaman ke Profil sampai diganti', async () => {
		const email = `bawaan-${crypto.randomUUID()}@example.invalid`;
		const created = await createAccount(admin, app, {
			email,
			name: 'Pemilik',
			workspaceName: 'Toko Saya',
			password: defaultOwner.password,
			mustChangePassword: true
		});
		const login = await loginWithPassword(app, {
			email,
			password: defaultOwner.password,
			userAgent: 'vitest',
			allowDemo: false
		});
		const before = await resolveSession(app, login!.token);
		expect(before!.mustChangePassword).toBe(true);
		expect(passwordChangeRedirect(before, '/stok')).toBe('/profil#ganti-sandi');
		expect(passwordChangeRedirect(before, '/profil')).toBeNull();
		expect(passwordChangeRedirect(before, '/logout')).toBeNull();

		const result = await changePassword(app, {
			userId: created.userId,
			currentPassword: defaultOwner.password,
			newPassword: 'kata-sandi-baru-panjang',
			keepSessionToken: login!.token
		});
		expect(result).toBe('changed');
		const after = await resolveSession(app, login!.token);
		expect(after!.mustChangePassword).toBe(false);
		expect(passwordChangeRedirect(after, '/stok')).toBeNull();
	});
});
