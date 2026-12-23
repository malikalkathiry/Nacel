import { afterEach, describe, expect, it, vi } from 'vitest';
import { completeComposioGmailOAuth, completeManagedSocialOAuth } from './managed-oauth.ts';

const env = {
	COMPOSIO_API_KEY: 'kunci-uji',
	COMPOSIO_GMAIL_AUTH_CONFIG_ID: 'ac_gmail',
	COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID: 'ac_ig',
	ZERNIO_API_KEY: 'zernio-uji'
};
const workspaceId = '11111111-1111-4111-8111-111111111111';

type Route = { status?: number; body: unknown };

function stubFetch(routes: Record<string, Route>) {
	vi.stubGlobal(
		'fetch',
		vi.fn((input: string | URL | Request) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const key = Object.keys(routes).find((candidate) => url.includes(candidate));
			const hit: Route = key ? routes[key] : { status: 404, body: {} };
			return Promise.resolve(new Response(JSON.stringify(hit.body), { status: hit.status ?? 200 }));
		})
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('sambungan Composio dan Zernio hanya sah untuk akun aktif milik workspace', () => {
	it('menolak callback tanpa akun dan tidak mengarang ID', async () => {
		stubFetch({ '/connected_accounts?': { body: { items: [] } } });
		await expect(completeComposioGmailOAuth(env, { workspaceId })).rejects.toThrow(
			/belum tersambung/
		);
	});

	it('menolak akun di daftar yang belum ACTIVE', async () => {
		stubFetch({
			'/connected_accounts?': { body: { items: [{ id: 'ca_9', status: 'INITIATED' }] } }
		});
		await expect(completeComposioGmailOAuth(env, { workspaceId })).rejects.toThrow(
			/belum tersambung/
		);
	});

	it('menolak bila verifikasi di Composio gagal', async () => {
		stubFetch({ '/connected_accounts/ca_1': { status: 404, body: {} } });
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).rejects.toThrow(/belum bisa diverifikasi/);
	});

	it('menolak akun yang belum ACTIVE', async () => {
		stubFetch({ '/connected_accounts/ca_1': { body: { id: 'ca_1', status: 'INITIATED' } } });
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).rejects.toThrow(/belum aktif/);
	});

	it('menolak akun milik workspace lain', async () => {
		stubFetch({
			'/connected_accounts/ca_1': {
				body: { id: 'ca_1', status: 'ACTIVE', user_id: 'workspace-lain' }
			}
		});
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).rejects.toThrow(/bukan milik/);
	});

	it('menerima akun ACTIVE milik workspace dan membaca email-nya', async () => {
		stubFetch({
			'/connected_accounts/ca_1': {
				body: {
					id: 'ca_1',
					status: 'ACTIVE',
					user_id: workspaceId,
					data: { email: 'toko@gmail.com' }
				}
			}
		});
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).resolves.toMatchObject({ connectedAccountId: 'ca_1', email: 'toko@gmail.com' });
	});

	it('kanal Instagram via Composio tidak dibuat dari akun karangan', async () => {
		stubFetch({ '/connected_accounts?': { body: { items: [] } } });
		await expect(
			completeManagedSocialOAuth('instagram', env, { workspaceId, via: 'composio' })
		).rejects.toThrow(/belum tersambung/);
	});

	it('Zernio tidak memakai akun platform lain atau ID karangan', async () => {
		stubFetch({
			'/profiles': { body: { profiles: [{ _id: 'p1', isDefault: true }] } },
			'/accounts?': { body: { accounts: [{ _id: 'a1', platform: 'threads' }] } }
		});
		await expect(completeManagedSocialOAuth('tiktok', env, { workspaceId })).rejects.toThrow(
			/belum tersambung di Zernio/
		);
	});
});
