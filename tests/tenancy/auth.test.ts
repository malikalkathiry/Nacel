import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { createAccount } from '../../scripts/lib/account.ts';
import { isCrossSiteMutation, isJsonRequest } from '../../src/lib/server/auth/request.ts';
import { hashPassword, verifyPassword } from '../../src/lib/server/auth/password.ts';
import {
	checkRateLimit,
	exchangeDemoToken,
	loginWithPassword,
	maxActiveSessionsPerDemoToken,
	resolveSession,
	revokeSession
} from '../../src/lib/server/auth/service.ts';
import { hashToken, newToken, tokenSchema } from '../../src/lib/server/auth/tokens.ts';
import { createWorkspaceForUser, withWorkspace } from '../../src/lib/server/db/context.ts';
import { products } from '../../src/lib/server/db/schema.ts';
import { failureCode } from '../support/errors.ts';
import { useDatabase } from '../support/database.ts';

const { app, admin, migrator, createDemoTenant } = useDatabase();

function enter(token: string) {
	return exchangeDemoToken(app, { token, userAgent: 'vitest' });
}

describe('penukaran token QR demo', () => {
	it('dua workspace demo mendapat sesi yang terpisah dan tidak saling melihat data', async () => {
		const a = await createDemoTenant('a');
		const b = await createDemoTenant('b');
		const sessionA = await enter(a.token);
		const sessionB = await enter(b.token);
		const resolvedA = await resolveSession(app, sessionA!.token);
		const resolvedB = await resolveSession(app, sessionB!.token);

		expect(resolvedA!.workspaceId).toBe(a.workspaceId);
		expect(resolvedB!.workspaceId).toBe(b.workspaceId);
		expect(resolvedA!.isDemo).toBe(true);

		await withWorkspace(
			app,
			{ userId: resolvedA!.userId, workspaceId: resolvedA!.workspaceId },
			(db) =>
				db.insert(products).values({ workspaceId: a.workspaceId, sku: 'A-1', name: 'Barang A' })
		);
		const seenByB = await withWorkspace(
			app,
			{ userId: resolvedB!.userId, workspaceId: resolvedB!.workspaceId },
			(db) => db.select().from(products)
		);
		expect(seenByB).toHaveLength(0);
	});

	it('sesi dari workspace A tidak bisa dipakai untuk workspace B', async () => {
		const a = await createDemoTenant('lintas-a');
		const b = await createDemoTenant('lintas-b');
		const resolvedA = await resolveSession(app, (await enter(a.token))!.token);
		await expect(
			withWorkspace(app, { userId: resolvedA!.userId, workspaceId: b.workspaceId }, () =>
				Promise.resolve(1)
			)
		).rejects.toThrow();
	});

	it('token salah, tidak dikenal, atau berbentuk tidak sah ditolak', async () => {
		expect(await enter(newToken())).toBeNull();
		expect(tokenSchema.safeParse('pendek').success).toBe(false);
		expect(tokenSchema.safeParse(newToken()).success).toBe(true);
	});

	it('token yang dicabut menolak penukaran baru dan menggugurkan sesi yang sudah ada', async () => {
		const tenant = await createDemoTenant('cabut');
		const issued = (await enter(tenant.token))!;
		expect(await resolveSession(app, issued.token)).not.toBeNull();

		await migrator.query('SELECT admin_revoke_demo_token($1)', [tenant.id]);

		expect(await resolveSession(app, issued.token)).toBeNull();
		expect(await enter(tenant.token)).toBeNull();
	});

	it('token kedaluwarsa ditolak dan umur sesi tidak melewati kedaluwarsa token', async () => {
		const shortLived = await createDemoTenant('pendek', 600);
		const issued = (await enter(shortLived.token))!;
		const tokenExpiry = Date.now() + 600 * 1000;
		expect(issued.expiresAt.getTime()).toBeLessThanOrEqual(tokenExpiry + 2000);

		await admin.query(
			"UPDATE demo_access_tokens SET expires_at = now() - interval '1 second' WHERE id = $1",
			[shortLived.id]
		);
		expect(await enter(shortLived.token)).toBeNull();
		expect(await resolveSession(app, issued.token)).toBeNull();
	});

	it('workspace yang diarsipkan tidak bisa dimasuki', async () => {
		const tenant = await createDemoTenant('arsip');
		const issued = (await enter(tenant.token))!;
		await admin.query('UPDATE workspaces SET archived_at = now() WHERE id = $1', [
			tenant.workspaceId
		]);
		expect(await resolveSession(app, issued.token)).toBeNull();
		expect(await enter(tenant.token)).toBeNull();
	});

	it('jumlah sesi aktif per token dibatasi dan yang paling lama dicabut', async () => {
		const tenant = await createDemoTenant('batas');
		const first = (await enter(tenant.token))!;
		for (let i = 0; i < maxActiveSessionsPerDemoToken + 2; i++) await enter(tenant.token);
		const { rows } = await admin.query<{ active: string }>(
			'SELECT count(*) AS active FROM sessions WHERE demo_token_id = $1 AND revoked_at IS NULL',
			[tenant.id]
		);
		expect(Number(rows[0].active)).toBeLessThanOrEqual(maxActiveSessionsPerDemoToken);
		expect(await resolveSession(app, first.token)).toBeNull();
	});

	it('penukaran paralel pada satu token tidak melewati batas sesi aktif', async () => {
		const tenant = await createDemoTenant('paralel');
		await Promise.all(Array.from({ length: 40 }, () => enter(tenant.token)));
		const { rows } = await admin.query<{ n: string }>(
			'SELECT count(*) AS n FROM sessions WHERE demo_token_id = $1 AND revoked_at IS NULL',
			[tenant.id]
		);
		expect(Number(rows[0].n)).toBeLessThanOrEqual(maxActiveSessionsPerDemoToken);
		expect(Number(rows[0].n)).toBeGreaterThan(0);
	});

	it('hanya hash token yang tersimpan', async () => {
		const tenant = await createDemoTenant('hash');
		const issued = (await enter(tenant.token))!;
		const stored = await admin.query<{ token_hash: string }>(
			'SELECT token_hash FROM sessions WHERE token_hash = $1',
			[hashToken(issued.token)]
		);
		expect(stored.rowCount).toBe(1);
		const leaked = await admin.query('SELECT 1 FROM sessions WHERE token_hash = $1', [
			issued.token
		]);
		expect(leaked.rowCount).toBe(0);
	});

	it('keluar mencabut sesi di basis data', async () => {
		const tenant = await createDemoTenant('keluar');
		const issued = (await enter(tenant.token))!;
		await revokeSession(app, issued.token);
		expect(await resolveSession(app, issued.token)).toBeNull();
	});
});

describe('login email dan kata sandi', () => {
	it('kata sandi benar membuat sesi, salah atau tidak dikenal ditolak', async () => {
		const tenant = await createDemoTenant('sandi');
		const { rows } = await admin.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [
			tenant.userId
		]);
		const email = rows[0].email;

		const ok = await loginWithPassword(app, {
			email: email.toUpperCase(),
			password: tenant.password,
			userAgent: 'vitest',
			allowDemo: true
		});
		expect(ok).not.toBeNull();
		expect((await resolveSession(app, ok!.token))!.workspaceId).toBe(tenant.workspaceId);

		expect(
			await loginWithPassword(app, {
				email,
				password: 'salah-sekali',
				userAgent: 'vitest',
				allowDemo: true
			})
		).toBeNull();
		expect(
			await loginWithPassword(app, {
				email: 'tidak-ada@example.invalid',
				password: tenant.password,
				userAgent: 'vitest',
				allowDemo: true
			})
		).toBeNull();
	});

	it('akun baru dari skrip admin bukan demo dan login ke workspace-nya sendiri', async () => {
		const email = `pemilik-${crypto.randomUUID()}@example.invalid`;
		const password = newToken();
		const created = await createAccount(admin, app, {
			email,
			name: 'Pemilik Uji',
			workspaceName: 'Usaha Uji',
			password
		});
		expect(created.slug).toMatch(/^usaha-uji-[0-9a-f]{6}$/);
		const issued = await loginWithPassword(app, {
			email,
			password,
			userAgent: 'vitest',
			allowDemo: false
		});
		const session = (await resolveSession(app, issued!.token))!;
		expect(session).toMatchObject({ workspaceId: created.workspaceId, isDemo: false });

		await expect(
			createAccount(admin, app, {
				email: `pendek-${crypto.randomUUID()}@example.invalid`,
				name: 'Pendek',
				workspaceName: 'Pendek',
				password: 'pendek'
			})
		).rejects.toThrow('minimal');

		const cli = spawnSync(process.execPath, ['scripts/create-account.ts'], {
			env: { PATH: process.env.PATH },
			encoding: 'utf8'
		});
		expect(cli.status).toBe(1);
		expect(cli.stderr).toContain('Pemakaian');
	});

	it('pengguna tanpa kredensial tidak bisa login dengan kata sandi', async () => {
		const { userId } = await useTenantWithoutCredentials();
		const { rows } = await admin.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [
			userId
		]);
		expect(
			await loginWithPassword(app, {
				email: rows[0].email,
				password: 'apa-saja',
				userAgent: 'x',
				allowDemo: true
			})
		).toBeNull();
	});

	it('akun demo ditolak saat masuk demo dimatikan', async () => {
		const tenant = await createDemoTenant('demo-mati');
		const { rows } = await admin.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [
			tenant.userId
		]);
		const input = { email: rows[0].email, password: tenant.password, userAgent: 'x' };
		expect(await loginWithPassword(app, { ...input, allowDemo: false })).toBeNull();
		expect(await loginWithPassword(app, { ...input, allowDemo: true })).not.toBeNull();
	});

	it('pengguna dengan beberapa workspace masuk ke workspace non-demo lebih dulu', async () => {
		const tenant = await createDemoTenant('banyak');
		const second = await createWorkspaceForUser(app, tenant.userId, {
			name: 'Usaha Asli',
			slug: `asli-${crypto.randomUUID().slice(0, 8)}`
		});
		const { rows } = await admin.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [
			tenant.userId
		]);
		const issued = await loginWithPassword(app, {
			email: rows[0].email,
			password: tenant.password,
			userAgent: 'x',
			allowDemo: false
		});
		expect((await resolveSession(app, issued!.token))!.workspaceId).toBe(second);
	});

	it('semua workspace terarsip menolak login', async () => {
		const tenant = await createDemoTenant('terarsip');
		await admin.query('UPDATE workspaces SET archived_at = now() WHERE id = $1', [
			tenant.workspaceId
		]);
		const { rows } = await admin.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [
			tenant.userId
		]);
		expect(
			await loginWithPassword(app, {
				email: rows[0].email,
				password: tenant.password,
				userAgent: 'x',
				allowDemo: true
			})
		).toBeNull();
	});

	it('sesi kata sandi dibatasi 20 aktif per pengguna', async () => {
		const tenant = await createDemoTenant('banyak-sesi');
		const { rows } = await admin.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [
			tenant.userId
		]);
		const login = () =>
			loginWithPassword(app, {
				email: rows[0].email,
				password: tenant.password,
				userAgent: 'x',
				allowDemo: true
			});
		for (let i = 0; i < 22; i++) await login();
		const active = await admin.query<{ n: string }>(
			'SELECT count(*) AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL',
			[tenant.userId]
		);
		expect(Number(active.rows[0].n)).toBe(20);
	});

	it('hash scrypt dapat diverifikasi dan membawa parameternya', async () => {
		const stored = await hashPassword('rahasia panjang');
		expect(stored.startsWith('scrypt$')).toBe(true);
		expect(await verifyPassword('rahasia panjang', stored)).toBe(true);
		expect(await verifyPassword('rahasia pendek', stored)).toBe(false);
		expect(await verifyPassword('apa saja', 'bukan-hash')).toBe(false);
		expect(await verifyPassword('x', 'scrypt$999999999$8$1$YQ$YQ')).toBe(false);
		expect(await verifyPassword('x', 'scrypt$32768$8$1$YQ$YQ$tambahan')).toBe(false);
	});
});

async function useTenantWithoutCredentials() {
	const { rows } = await admin.query<{ id: string }>(
		'INSERT INTO users (email) VALUES ($1) RETURNING id',
		[`tanpa-${crypto.randomUUID()}@example.invalid`]
	);
	return { userId: rows[0].id };
}

describe('pembatas laju', () => {
	it('mengizinkan sampai batas lalu menolak dengan Retry-After, dan jendela berputar', async () => {
		const keyHash = hashToken(crypto.randomUUID());
		const rule = { scope: 'uji', keyHash, limit: 3, windowSeconds: 1 };
		for (let i = 0; i < 3; i++) expect((await checkRateLimit(app, rule)).allowed).toBe(true);
		const blocked = await checkRateLimit(app, rule);
		expect(blocked.allowed).toBe(false);
		expect(blocked.retryAfter).toBeGreaterThanOrEqual(1);
		await new Promise((resolve) => setTimeout(resolve, 1200));
		expect((await checkRateLimit(app, rule)).allowed).toBe(true);
	});

	it('permintaan paralel tidak melewati batas', async () => {
		const rule = {
			scope: 'uji-paralel',
			keyHash: hashToken(crypto.randomUUID()),
			limit: 5,
			windowSeconds: 60
		};
		const results = await Promise.all(Array.from({ length: 20 }, () => checkRateLimit(app, rule)));
		expect(results.filter((result) => result.allowed)).toHaveLength(5);
	});

	it('kunci yang berbeda tidak saling memengaruhi', async () => {
		const base = { scope: 'uji-2', limit: 1, windowSeconds: 60 };
		expect((await checkRateLimit(app, { ...base, keyHash: hashToken('x') })).allowed).toBe(true);
		expect((await checkRateLimit(app, { ...base, keyHash: hashToken('y') })).allowed).toBe(true);
	});
});

describe('hak minimal nacel_app', () => {
	it.each(['sessions', 'demo_access_tokens', 'rate_limits', 'user_credentials', 'users'])(
		'nacel_app tidak bisa membaca atau menulis langsung ke %s',
		async (table) => {
			expect(await failureCode(() => app.query(`SELECT * FROM ${table}`))).toBe('42501');
			expect(await failureCode(() => app.query(`DELETE FROM ${table}`))).toBe('42501');
		}
	);

	it.each([
		"admin_create_demo_account('a@b.invalid', 'n', 'w', 'slug-x', 'hash')",
		"admin_issue_demo_token(gen_random_uuid(), gen_random_uuid(), 'h', 'l', now())",
		'admin_revoke_demo_token(gen_random_uuid())'
	])('fungsi admin %s tidak bisa dijalankan nacel_app', async (call) => {
		expect(await failureCode(() => app.query(`SELECT ${call}`))).toBe('42501');
	});
});

describe('penjaga permintaan', () => {
	const origin = 'https://nacel.example';
	const make = (method: string, headers: Record<string, string>) =>
		new Request(`${origin}/x`, { method, headers });

	it('menolak mutasi lintas situs dan tanpa Origin yang sama', () => {
		expect(isCrossSiteMutation(make('POST', { origin: 'https://jahat.example' }), origin)).toBe(
			true
		);
		expect(isCrossSiteMutation(make('POST', {}), origin)).toBe(true);
		expect(
			isCrossSiteMutation(make('POST', { origin, 'sec-fetch-site': 'cross-site' }), origin)
		).toBe(true);
	});

	it('mengizinkan permintaan baca dan mutasi dari asal sendiri', () => {
		expect(isCrossSiteMutation(make('GET', {}), origin)).toBe(false);
		expect(
			isCrossSiteMutation(make('POST', { origin, 'sec-fetch-site': 'same-origin' }), origin)
		).toBe(false);
	});

	it('hanya menerima isi JSON pada endpoint penukaran', () => {
		expect(isJsonRequest(make('POST', { 'content-type': 'application/json' }))).toBe(true);
		expect(isJsonRequest(make('POST', { 'content-type': 'text/plain' }))).toBe(false);
	});
});
