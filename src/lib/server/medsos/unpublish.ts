import { socialPlatformLabels, type SocialPlatform } from '../../medsos/posts.js';
import { ActionError } from '../gateway/types.js';
import { executeComposioTool, type ManagedOAuthEnv } from './managed-oauth.js';

const zernioBase = 'https://zernio.com/api/v1';
const zernioTimeoutMs = 15_000;
const errorLimit = 280;

export const platformUnpublishLimits: Partial<Record<SocialPlatform, string>> = {
	instagram:
		'Instagram tidak mengizinkan aplikasi pihak ketiga menghapus posting lewat API. Hapus posting itu langsung di aplikasi Instagram.',
	tiktok:
		'TikTok tidak mengizinkan aplikasi pihak ketiga menghapus posting lewat API. Hapus posting itu langsung di aplikasi TikTok.'
};

export type UnpublishInput = {
	workspaceId: string;
	platform: SocialPlatform;
	accountId: string;
	pageId: string | null;
	externalId: string | null;
	providerPostId: string | null;
};

async function unpublishFromZernio(
	apiKey: string,
	input: UnpublishInput & { providerPostId: string }
) {
	const res = await fetch(
		`${zernioBase}/posts/${encodeURIComponent(input.providerPostId)}/unpublish`,
		{
			method: 'POST',
			headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ platform: input.platform, accountId: input.accountId }),
			signal: AbortSignal.timeout(zernioTimeoutMs)
		}
	).catch((error: unknown) => {
		throw new ActionError(
			error instanceof Error && error.name === 'TimeoutError'
				? 'Zernio belum menjawab; cek di platform apakah posting sudah terhapus sebelum mencoba lagi.'
				: 'Zernio tidak bisa dihubungi; coba lagi nanti.'
		);
	});
	if (res.ok) return;
	const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
	const reason = typeof body?.error === 'string' ? body.error : 'tanpa keterangan';
	throw new ActionError(
		`Zernio menolak menarik posting (${res.status}): ${reason}`.slice(0, errorLimit)
	);
}

export async function unpublishFromPlatform(env: ManagedOAuthEnv, input: UnpublishInput) {
	const limit = platformUnpublishLimits[input.platform];
	if (limit) throw new ActionError(limit);
	const label = socialPlatformLabels[input.platform];

	if (input.platform === 'facebook') {
		const apiKey = env.COMPOSIO_API_KEY?.trim();
		if (!apiKey) throw new ActionError('COMPOSIO_API_KEY belum dikonfigurasi');
		if (!input.externalId) {
			throw new ActionError(
				'ID posting Facebook tidak tersimpan; hapus posting langsung di Facebook.'
			);
		}
		const res = await executeComposioTool(apiKey, {
			slug: 'FACEBOOK_DELETE_POST',
			userId: input.workspaceId,
			arguments: {
				post_id: input.externalId,
				...(input.pageId ? { page_id: input.pageId } : {})
			}
		}).catch(() => null);
		if (!res?.ok) {
			throw new ActionError(
				(res?.error ?? `Composio tidak menjawab saat menarik posting ${label}`).slice(0, errorLimit)
			);
		}
		return;
	}

	const apiKey = env.ZERNIO_API_KEY?.trim();
	if (!apiKey) throw new ActionError('ZERNIO_API_KEY belum dikonfigurasi');
	if (!input.providerPostId) {
		throw new ActionError(
			`ID posting Zernio tidak tersimpan (diterbitkan sebelum penarikan tersedia); hapus posting langsung di ${label}.`
		);
	}
	await unpublishFromZernio(apiKey, { ...input, providerPostId: input.providerPostId });
}
