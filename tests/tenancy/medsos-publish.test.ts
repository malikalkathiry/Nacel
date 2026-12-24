import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { medsosOAuthSecretKind } from '../../src/lib/medsos/posts.ts';
import { config } from '../../src/lib/server/config.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import {
	failClaimedPost,
	publishClaimedPost,
	publishSocialPost
} from '../../src/lib/server/medsos/publish.ts';
import { createSecretsKeyRing } from '../../src/lib/server/vault/crypto.ts';
import { putSecret } from '../../src/lib/server/vault/index.ts';
import { useDatabase } from '../support/database.ts';

const composio = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/server/medsos/managed-oauth.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/lib/server/medsos/managed-oauth.ts')>()),
	executeComposioTool: composio
}));

const fetchMock = vi.fn();
const database = useDatabase();
const imageUrl = 'https://example.invalid/poster.png';
const onePixelPng = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

vi.spyOn(config, 'oauthEnv', 'get').mockReturnValue({
	...config.oauthEnv,
	COMPOSIO_API_KEY: 'composio-test',
	ZERNIO_API_KEY: 'zernio-test'
});
vi.stubGlobal('fetch', fetchMock);
afterAll(() => vi.unstubAllGlobals());

type Tenant = Awaited<ReturnType<typeof setupTenant>>;

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	return {
		...created,
		run: <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
			withWorkspace(database.app, created, work)
	};
}

async function seedChannel(
	t: Tenant,
	platform: string,
	name: string,
	options: { status?: string; accountId?: string | null } = {}
) {
	const { rows } = await database.admin.query<{ id: string }>(
		`INSERT INTO social_channels
		   (workspace_id, platform, display_name, handle, page_name, status, external_account_id)
		 VALUES ($1, $2, $3, $4, $3, $5, $6) RETURNING id`,
		[
			t.workspaceId,
			platform,
			name,
			`@${name.toLowerCase().replace(/\W+/g, '')}`,
			options.status ?? 'aktif',
			options.accountId === undefined ? `acct-${platform}` : options.accountId
		]
	);
	return rows[0].id;
}

async function seedPoster(t: Tenant, options: { render?: boolean } = {}) {
	if (options.render === false) {
		const bare = await database.admin.query<{ id: string }>(
			`INSERT INTO posters (workspace_id, title, template_key, slot_values, status)
			 VALUES ($1, 'Poster Belum Render', 'canvas-v1', '{}'::jsonb, 'disetujui') RETURNING id`,
			[t.workspaceId]
		);
		return bare.rows[0].id;
	}
	const file = await database.admin.query<{ id: string }>(
		`INSERT INTO poster_files (workspace_id, kind, mime, name, bytes, sha256)
		 VALUES ($1, 'render', 'image/png', 'poster.png', $2, 'uji') RETURNING id`,
		[t.workspaceId, onePixelPng]
	);
	const poster = await database.admin.query<{ id: string }>(
		`INSERT INTO posters (workspace_id, title, template_key, slot_values, status, render_file_id)
		 VALUES ($1, 'Poster Uji', 'canvas-v1', '{}'::jsonb, 'disetujui', $2) RETURNING id`,
		[t.workspaceId, file.rows[0].id]
	);
	return poster.rows[0].id;
}

async function seedPost(
	t: Tenant,
	channelIds: string[],
	options: {
		caption?: string;
		status?: string;
		posterId?: string | null;
		scheduledAt?: string | null;
		updatedAt?: string;
	} = {}
) {
	const { rows } = await database.admin.query<{ id: string }>(
		`INSERT INTO social_posts
		   (workspace_id, title, caption, status, poster_id, scheduled_at, updated_at)
		 VALUES ($1, 'Posting Uji', $2, $3, $4, $5, COALESCE($6::timestamptz, now())) RETURNING id`,
		[
			t.workspaceId,
			options.caption ?? 'Caption uji',
			options.status ?? 'draf',
			options.posterId ?? null,
			options.scheduledAt ?? null,
			options.updatedAt ?? null
		]
	);
	for (const channelId of channelIds) {
		await database.admin.query(
			'INSERT INTO social_post_targets (workspace_id, post_id, channel_id) VALUES ($1, $2, $3)',
			[t.workspaceId, rows[0].id, channelId]
		);
	}
	return rows[0].id;
}

async function readPost(postId: string) {
	const post = await database.admin.query<{
		status: string;
		error_reason: string | null;
		version: number;
	}>('SELECT status, error_reason, version FROM social_posts WHERE id = $1', [postId]);
	const targets = await database.admin.query<{
		channel_id: string;
		status: string;
		external_id: string | null;
		provider_post_id: string | null;
		error_reason: string | null;
		published_at: Date | null;
	}>(
		'SELECT channel_id, status, external_id, provider_post_id, error_reason, published_at FROM social_post_targets WHERE post_id = $1',
		[postId]
	);
	return {
		...post.rows[0],
		byChannel: new Map(targets.rows.map((row) => [row.channel_id, row]))
	};
}

function composioHappyPath(slug: string) {
	if (slug === 'FACEBOOK_CREATE_PHOTO_POST') {
		return { ok: true, status: 200, data: { data: { id: 'photo-1', post_id: 'page_post-1' } } };
	}
	if (slug === 'INSTAGRAM_GET_USER_INFO') {
		return {
			ok: true,
			status: 200,
			data: { data: { id: 'app-scoped-1', user_id: '17841400008460056' } }
		};
	}
	if (slug === 'INSTAGRAM_POST_IG_USER_MEDIA') {
		return { ok: true, status: 200, data: { data: { id: 'container-9' } } };
	}
	return { ok: true, status: 200, data: { data: { id: 'media-777' } } };
}

function zernioResponse(status: number, body: unknown) {
	return new Response(JSON.stringify(body), { status });
}

const zernioPublished = (platform: string, id: string) =>
	zernioResponse(201, {
		post: { _id: `zp-${id}`, platforms: [{ platform, status: 'published', platformPostId: id }] }
	});

beforeEach(() => {
	composio.mockReset();
	fetchMock.mockReset();
	composio.mockImplementation((_key: string, input: { slug: string }) =>
		Promise.resolve(composioHappyPath(input.slug))
	);
});

describe('penerbitan medsos per kanal', () => {
	it('menyimpan hasil tiap kanal, ID terbit sungguhan, dan hanya mengulang kanal yang gagal', async () => {
		const t = await setupTenant('pub-partial');
		const fb = await seedChannel(t, 'facebook', 'FB Toko');
		const ig = await seedChannel(t, 'instagram', 'IG Toko');
		const th = await seedChannel(t, 'threads', 'Threads Toko');
		const postId = await seedPost(t, [fb, ig, th]);

		fetchMock.mockResolvedValueOnce(zernioResponse(500, { error: 'gangguan' }));
		const first = await t.run((db) =>
			publishSocialPost(db, { workspaceId: t.workspaceId, postId, imageUrl })
		);
		expect(first.status).toBe('gagal');
		const afterFirst = await readPost(postId);
		expect(afterFirst.status).toBe('gagal');
		expect(afterFirst.error_reason).toContain('Terbit di 2 dari 3 kanal');
		expect(afterFirst.byChannel.get(fb)).toMatchObject({
			status: 'terbit',
			external_id: 'page_post-1'
		});
		expect(afterFirst.byChannel.get(fb)?.published_at).toBeInstanceOf(Date);
		expect(afterFirst.byChannel.get(ig)).toMatchObject({
			status: 'terbit',
			external_id: 'media-777'
		});
		expect(afterFirst.byChannel.get(th)?.status).toBe('gagal');
		expect(afterFirst.byChannel.get(th)?.error_reason).toContain('500');

		composio.mockClear();
		fetchMock.mockResolvedValueOnce(zernioPublished('threads', 'th-42'));
		const retry = await t.run((db) =>
			publishSocialPost(db, { workspaceId: t.workspaceId, postId, imageUrl })
		);
		expect(retry.status).toBe('terbit');
		expect(composio).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		const afterRetry = await readPost(postId);
		expect(afterRetry.status).toBe('terbit');
		expect(afterRetry.error_reason).toBeNull();
		expect(afterRetry.byChannel.get(th)).toMatchObject({
			status: 'terbit',
			external_id: 'th-42',
			provider_post_id: 'zp-th-42'
		});
		expect(afterRetry.byChannel.get(fb)?.provider_post_id).toBeNull();
		expect(afterRetry.byChannel.get(fb)?.external_id).toBe('page_post-1');
	});

	it('memvalidasi semua kanal sebelum panggilan keluar pertama', async () => {
		const t = await setupTenant('pub-validate');
		const fb = await seedChannel(t, 'facebook', 'FB Valid');
		const th = await seedChannel(t, 'threads', 'Threads Panjang');
		const longPost = await seedPost(t, [fb, th], { caption: 'a'.repeat(501) });
		await expect(
			t.run((db) =>
				publishSocialPost(db, { workspaceId: t.workspaceId, postId: longPost, imageUrl })
			)
		).rejects.toThrow(/Threads maksimal 500/);

		const inactive = await seedChannel(t, 'tiktok', 'TikTok Mati', { status: 'nonaktif' });
		const noAccount = await seedChannel(t, 'threads', 'Threads Kosong', { accountId: null });
		const badPost = await seedPost(t, [fb, inactive, noAccount]);
		await expect(
			t.run((db) =>
				publishSocialPost(db, { workspaceId: t.workspaceId, postId: badPost, imageUrl })
			)
		).rejects.toThrow(/^(?=.*belum aktif)(?=.*belum memiliki ID akun)/);

		const ig = await seedChannel(t, 'instagram', 'IG Tanpa Gambar');
		const noImagePost = await seedPost(t, [fb, ig]);
		await expect(
			t.run((db) => publishSocialPost(db, { workspaceId: t.workspaceId, postId: noImagePost }))
		).rejects.toThrow(/Instagram wajib punya gambar/);

		expect(composio).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
		for (const id of [longPost, badPost, noImagePost]) {
			const row = await readPost(id);
			expect(row.status).toBe('draf');
			expect([...row.byChannel.values()].every((target) => target.status === 'menunggu')).toBe(
				true
			);
		}
	});

	it('menganggap balasan Zernio 207 sebagai gagal dan tidak menyimpan ID kontainer Instagram', async () => {
		const t = await setupTenant('pub-zernio');
		const th = await seedChannel(t, 'threads', 'Threads Uji');
		const postId = await seedPost(t, [th]);
		fetchMock.mockResolvedValueOnce(
			zernioResponse(207, {
				post: {
					platforms: [{ platform: 'threads', status: 'failed', error: 'token kedaluwarsa' }]
				},
				platformResults: [{ platform: 'threads', status: 'failed', error: 'token kedaluwarsa' }]
			})
		);
		await expect(
			t.run((db) => publishSocialPost(db, { workspaceId: t.workspaceId, postId }))
		).rejects.toThrow(/token kedaluwarsa/);
		expect((await readPost(postId)).status).toBe('draf');

		const ig = await seedChannel(t, 'instagram', 'IG Uji');
		const igPost = await seedPost(t, [ig]);
		composio.mockImplementation((_key: string, input: { slug: string }) =>
			Promise.resolve(
				input.slug === 'INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH'
					? { ok: true, status: 200, data: { data: {} } }
					: composioHappyPath(input.slug)
			)
		);
		await t.run((db) =>
			publishSocialPost(db, { workspaceId: t.workspaceId, postId: igPost, imageUrl })
		);
		const row = await readPost(igPost);
		expect(row.status).toBe('terbit');
		expect(row.byChannel.get(ig)?.external_id).toBeNull();
	});

	it('menerbitkan Instagram dengan tool Composio pengganti dan ID akun Instagram nyata, bukan ID akun tersambung', async () => {
		const t = await setupTenant('pub-ig-id');
		const ig = await seedChannel(t, 'instagram', 'IG Id', { accountId: 'ca_tersambung' });
		const postId = await seedPost(t, [ig]);

		await t.run((db) => publishSocialPost(db, { workspaceId: t.workspaceId, postId, imageUrl }));

		const calls = composio.mock.calls.map(
			([, input]) => input as { slug: string; arguments: Record<string, unknown> }
		);
		expect(calls.map((call) => call.slug)).toEqual([
			'INSTAGRAM_GET_USER_INFO',
			'INSTAGRAM_POST_IG_USER_MEDIA',
			'INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH'
		]);
		expect(calls[0].arguments.ig_user_id).toBe('me');
		expect(calls[1].arguments).toMatchObject({
			ig_user_id: '17841400008460056',
			image_url: imageUrl
		});
		expect(calls[2].arguments).toEqual({
			ig_user_id: '17841400008460056',
			creation_id: 'container-9'
		});
		expect(JSON.stringify(calls)).not.toContain('ca_tersambung');
		expect((await readPost(postId)).byChannel.get(ig)).toMatchObject({
			status: 'terbit',
			external_id: 'media-777'
		});
	});

	it('menggagalkan Instagram tanpa membuat kontainer bila ID akun Instagram tidak terbaca', async () => {
		const t = await setupTenant('pub-ig-noid');
		const ig = await seedChannel(t, 'instagram', 'IG Tanpa Id');
		const postId = await seedPost(t, [ig]);
		composio.mockImplementation((_key: string, input: { slug: string }) =>
			Promise.resolve(
				input.slug === 'INSTAGRAM_GET_USER_INFO'
					? { ok: false, status: 400, data: {}, error: 'Akun Instagram bukan Business' }
					: composioHappyPath(input.slug)
			)
		);

		await expect(
			t.run((db) => publishSocialPost(db, { workspaceId: t.workspaceId, postId, imageUrl }))
		).rejects.toThrow(/bukan Business/);

		expect(composio.mock.calls.map(([, input]) => (input as { slug: string }).slug)).toEqual([
			'INSTAGRAM_GET_USER_INFO'
		]);
	});

	it('menjelaskan bahwa posting mungkin sudah tayang bila Zernio tidak menjawab tepat waktu', async () => {
		const t = await setupTenant('pub-zernio-timeout');
		const th = await seedChannel(t, 'threads', 'Threads Uji');
		const postId = await seedPost(t, [th]);
		fetchMock.mockRejectedValueOnce(
			Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
		);
		await expect(
			t.run((db) => publishSocialPost(db, { workspaceId: t.workspaceId, postId }))
		).rejects.toThrow(/mungkin sudah tayang di Threads/);
		expect((await readPost(postId)).status).toBe('draf');
	});

	it('mengembalikan hasil sebagian lewat gateway tanpa membatalkan kanal yang sudah terbit', async () => {
		const t = await setupTenant('pub-gateway');
		const fb = await seedChannel(t, 'facebook', 'FB Gateway');
		const th = await seedChannel(t, 'threads', 'Threads Gateway');
		const postId = await seedPost(t, [fb, th]);
		fetchMock.mockResolvedValueOnce(zernioResponse(500, { error: 'gangguan' }));
		const outcome = await t.run((db) =>
			submitProposal(
				db,
				{ workspaceId: t.workspaceId, actor: { type: 'user', id: t.userId } },
				{
					actionType: 'social_post.publish',
					params: { postId, imageUrl },
					idempotencyKey: crypto.randomUUID(),
					mode: 'direct'
				}
			)
		);
		expect(outcome.kind).toBe('executed');
		const row = await readPost(postId);
		expect(row.status).toBe('gagal');
		expect(row.byChannel.get(fb)?.status).toBe('terbit');
		expect(row.byChannel.get(th)?.status).toBe('gagal');
	});

	it('menyimpan kegagalan pada jalur terklaim dan tidak menimpa posting yang sudah terbit', async () => {
		const t = await setupTenant('pub-claimed');
		const posterId = await seedPoster(t);
		const ig = await seedChannel(t, 'instagram', 'IG Terklaim');
		const th = await seedChannel(t, 'threads', 'Threads Terklaim');
		const postId = await seedPost(t, [ig, th], { status: 'menerbitkan', posterId });
		fetchMock.mockResolvedValueOnce(zernioResponse(500, { error: 'gangguan' }));

		const outcome = await publishClaimedPost(database.app, {
			workspaceId: t.workspaceId,
			postId
		});
		expect(outcome.status).toBe('gagal');
		const row = await readPost(postId);
		expect(row.status).toBe('gagal');
		expect(row.byChannel.get(ig)).toMatchObject({ status: 'terbit', external_id: 'media-777' });
		expect(row.byChannel.get(th)?.status).toBe('gagal');

		const doneId = await seedPost(t, [th], { status: 'terbit' });
		await expect(
			publishClaimedPost(database.app, { workspaceId: t.workspaceId, postId: doneId })
		).rejects.toThrow(/tidak sedang diantrekan/);
		const failed = await t.run((db) => failClaimedPost(db, t.workspaceId, doneId, 'galat'));
		expect(failed).toBe(false);
		expect((await readPost(doneId)).status).toBe('terbit');

		const noTargets = await seedPost(t, [], { status: 'menerbitkan' });
		await expect(
			publishClaimedPost(database.app, { workspaceId: t.workspaceId, postId: noTargets })
		).rejects.toThrow(/minimal satu kanal/);
		expect(await t.run((db) => failClaimedPost(db, t.workspaceId, noTargets, 'galat'))).toBe(true);
		expect((await readPost(noTargets)).status).toBe('gagal');
	});
});

describe('jalur langsung dalam transaksi', () => {
	it('melonggarkan batas idle transaksi selama panggilan keluar', async () => {
		const t = await setupTenant('pub-idle');
		const fb = await seedChannel(t, 'facebook', 'FB Idle');
		const postId = await seedPost(t, [fb]);
		const idle = await t.run(async (db) => {
			await publishSocialPost(db, { workspaceId: t.workspaceId, postId, imageUrl });
			const { rows } = await db.execute<{ idle_in_transaction_session_timeout: string }>(
				sql`SHOW idle_in_transaction_session_timeout`
			);
			return rows[0].idle_in_transaction_session_timeout;
		});
		expect(idle).toBe('90s');
	});
});

describe('klaim dan pembersihan posting terjadwal', () => {
	it('mengklaim posting jatuh tempo sekali saja sebagai nacel_worker', async () => {
		const t = await setupTenant('pub-claim');
		const th = await seedChannel(t, 'threads', 'Threads Klaim');
		const due = [
			await seedPost(t, [th], { status: 'terjadwal', scheduledAt: '2020-01-01T00:00:00Z' }),
			await seedPost(t, [th], { status: 'terjadwal', scheduledAt: '2020-01-02T00:00:00Z' }),
			await seedPost(t, [th], { status: 'terjadwal', scheduledAt: '2020-01-03T00:00:00Z' })
		];
		const future = await seedPost(t, [th], {
			status: 'terjadwal',
			scheduledAt: '2099-01-01T00:00:00Z'
		});

		const visible = await database.worker.query(
			"SELECT id FROM social_posts WHERE status = 'terjadwal' AND scheduled_at <= now()"
		);
		expect(visible.rowCount).toBe(0);

		const claims = await Promise.all([
			database.worker.query<{ post_id: string; workspace_id: string }>(
				'SELECT post_id, workspace_id FROM claim_due_social_posts(10)'
			),
			database.worker.query<{ post_id: string; workspace_id: string }>(
				'SELECT post_id, workspace_id FROM claim_due_social_posts(10)'
			)
		]);
		const mine = claims.map((result) =>
			result.rows.filter((row) => row.workspace_id === t.workspaceId).map((row) => row.post_id)
		);
		expect([...mine[0], ...mine[1]].sort()).toEqual([...due].sort());
		expect(mine[0].filter((id) => mine[1].includes(id))).toEqual([]);
		for (const id of due) expect((await readPost(id)).status).toBe('menerbitkan');
		expect((await readPost(future)).status).toBe('terjadwal');
	});

	it('menggagalkan klaim yang macet dan menandai kanal yang tidak pasti', async () => {
		const t = await setupTenant('pub-reap');
		const th = await seedChannel(t, 'threads', 'Threads Macet');
		const fb = await seedChannel(t, 'facebook', 'FB Macet');
		const stale = await seedPost(t, [th, fb], {
			status: 'menerbitkan',
			updatedAt: new Date(Date.now() - 20 * 60_000).toISOString()
		});
		await database.admin.query(
			"UPDATE social_post_targets SET status = 'menerbitkan' WHERE post_id = $1 AND channel_id = $2",
			[stale, th]
		);
		await database.admin.query(
			"UPDATE social_post_targets SET status = 'terbit', external_id = 'x-1' WHERE post_id = $1 AND channel_id = $2",
			[stale, fb]
		);
		const fresh = await seedPost(t, [th], { status: 'menerbitkan' });

		await database.worker.query('SELECT reap_stale_social_posts()');

		const row = await readPost(stale);
		expect(row.status).toBe('gagal');
		expect(row.error_reason).toContain('Penerbitan terhenti');
		expect(row.byChannel.get(th)?.status).toBe('gagal');
		expect(row.byChannel.get(th)?.error_reason).toContain('Tidak diketahui apakah sudah terbit');
		expect(row.byChannel.get(fb)).toMatchObject({ status: 'terbit', external_id: 'x-1' });
		expect((await readPost(fresh)).status).toBe('menerbitkan');
	});
});

describe('aturan platform saat draf dan jadwal', () => {
	const submit = (t: Tenant, actionType: string, params: unknown) =>
		t.run((db) =>
			submitProposal(
				db,
				{ workspaceId: t.workspaceId, actor: { type: 'user', id: t.userId } },
				{ actionType, params, idempotencyKey: crypto.randomUUID(), mode: 'direct' }
			)
		);

	it('menolak caption terlalu panjang saat draf, tetapi draf Instagram tanpa gambar masih boleh', async () => {
		const t = await setupTenant('rules-draft');
		const th = await seedChannel(t, 'threads', 'Threads Aturan');
		const ig = await seedChannel(t, 'instagram', 'IG Aturan');
		const fb = await seedChannel(t, 'facebook', 'FB Aturan');

		const tooLong = await submit(t, 'social_post.create_draft', {
			title: 'Panjang',
			caption: 'a'.repeat(501),
			channelIds: [th]
		});
		expect(tooLong.kind).toBe('failed');
		if (tooLong.kind === 'failed') expect(tooLong.proposal.error).toContain('maksimal 500');

		const sameOnFacebook = await submit(t, 'social_post.create_draft', {
			title: 'Panjang FB',
			caption: 'a'.repeat(501),
			channelIds: [fb]
		});
		expect(sameOnFacebook.kind).toBe('executed');

		const igDraft = await submit(t, 'social_post.create_draft', {
			title: 'IG polos',
			caption: 'Halo',
			channelIds: [ig]
		});
		expect(igDraft.kind).toBe('executed');
		const { rows } = await database.admin.query<{ id: string }>(
			"SELECT id FROM social_posts WHERE workspace_id = $1 AND title = 'IG polos'",
			[t.workspaceId]
		);

		const blocked = await submit(t, 'social_post.schedule', {
			postId: rows[0].id,
			scheduledAt: '2099-12-25T12:00:00.000Z'
		});
		expect(blocked.kind).toBe('failed');
		if (blocked.kind === 'failed') expect(blocked.proposal.error).toContain('wajib punya gambar');

		const published = await submit(t, 'social_post.publish', { postId: rows[0].id, imageUrl });
		expect(published.kind).toBe('executed');
		expect((await readPost(rows[0].id)).status).toBe('terbit');
	});

	it('menolak jadwal Instagram bila poster belum punya gambar terender', async () => {
		const t = await setupTenant('rules-schedule');
		const ig = await seedChannel(t, 'instagram', 'IG Jadwal');
		const unrendered = await seedPoster(t, { render: false });
		const unrenderedPost = await seedPost(t, [ig], { posterId: unrendered });
		const blocked = await submit(t, 'social_post.schedule', {
			postId: unrenderedPost,
			scheduledAt: '2099-12-25T12:00:00.000Z'
		});
		expect(blocked.kind).toBe('failed');
		if (blocked.kind === 'failed') expect(blocked.proposal.error).toContain('wajib punya gambar');

		const rendered = await seedPoster(t);
		const renderedPost = await seedPost(t, [ig], { posterId: rendered });
		const allowed = await submit(t, 'social_post.schedule', {
			postId: renderedPost,
			scheduledAt: '2099-12-25T12:00:00.000Z'
		});
		expect(allowed.kind).toBe('executed');
		expect((await readPost(renderedPost)).status).toBe('terjadwal');
	});
});

describe('tarik posting dan hapus kanal', () => {
	const submit = (t: Tenant, actionType: string, params: unknown) =>
		t.run((db) =>
			submitProposal(
				db,
				{ workspaceId: t.workspaceId, actor: { type: 'user', id: t.userId } },
				{ actionType, params, idempotencyKey: crypto.randomUUID(), mode: 'direct' }
			)
		);

	async function seedLive(
		t: Tenant,
		targets: Array<{ channelId: string; externalId: string; providerPostId?: string }>
	) {
		const postId = await seedPost(
			t,
			targets.map((target) => target.channelId),
			{ status: 'terbit' }
		);
		for (const target of targets) {
			await database.admin.query(
				`UPDATE social_post_targets
				 SET status = 'terbit', external_id = $3, provider_post_id = $4, published_at = now()
				 WHERE post_id = $1 AND channel_id = $2`,
				[postId, target.channelId, target.externalId, target.providerPostId ?? null]
			);
		}
		return postId;
	}

	it('menarik posting Threads lewat Zernio dengan ID posting Zernio dan menandai target ditarik', async () => {
		const t = await setupTenant('unpub-threads');
		const th = await seedChannel(t, 'threads', 'Threads Tarik');
		const postId = await seedLive(t, [
			{ channelId: th, externalId: 'th-1', providerPostId: 'zp-1' }
		]);
		fetchMock.mockResolvedValueOnce(zernioResponse(200, { success: true, message: 'ok' }));

		const outcome = await submit(t, 'social_post.unpublish', { postId, channelId: th });

		expect(outcome.kind).toBe('executed');
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('https://zernio.com/api/v1/posts/zp-1/unpublish');
		expect(JSON.parse(init.body as string)).toEqual({
			platform: 'threads',
			accountId: 'acct-threads'
		});
		const after = await readPost(postId);
		expect(after.status).toBe('dibatalkan');
		expect(after.byChannel.get(th)?.status).toBe('ditarik');
	});

	it('menarik posting Facebook lewat Composio FACEBOOK_DELETE_POST dan menjaga status posting bila kanal lain masih tayang', async () => {
		const t = await setupTenant('unpub-facebook');
		const fb = await seedChannel(t, 'facebook', 'FB Tarik');
		const th = await seedChannel(t, 'threads', 'Threads Tetap');
		const postId = await seedLive(t, [
			{ channelId: fb, externalId: 'page_post-9' },
			{ channelId: th, externalId: 'th-9', providerPostId: 'zp-9' }
		]);
		composio.mockResolvedValueOnce({ ok: true, status: 200, data: { data: { success: true } } });

		const outcome = await submit(t, 'social_post.unpublish', { postId, channelId: fb });

		expect(outcome.kind).toBe('executed');
		expect(composio).toHaveBeenCalledWith('composio-test', {
			slug: 'FACEBOOK_DELETE_POST',
			userId: t.workspaceId,
			arguments: { post_id: 'page_post-9' }
		});
		const after = await readPost(postId);
		expect(after.status).toBe('terbit');
		expect(after.byChannel.get(fb)?.status).toBe('ditarik');
		expect(after.byChannel.get(th)?.status).toBe('terbit');
	});

	it.each([
		['instagram', 'Instagram tidak mengizinkan'],
		['tiktok', 'TikTok tidak mengizinkan']
	])(
		'menolak %s dengan alasan batasan platform tanpa panggilan keluar',
		async (platform, message) => {
			const t = await setupTenant(`unpub-${platform}`);
			const channel = await seedChannel(t, platform, `Kanal ${platform}`);
			const postId = await seedLive(t, [
				{ channelId: channel, externalId: 'x-1', providerPostId: 'zp-x' }
			]);

			const outcome = await submit(t, 'social_post.unpublish', { postId, channelId: channel });

			expect(outcome.kind).toBe('failed');
			if (outcome.kind === 'failed') expect(outcome.proposal.error).toContain(message);
			expect(fetchMock).not.toHaveBeenCalled();
			expect(composio).not.toHaveBeenCalled();
			expect((await readPost(postId)).byChannel.get(channel)?.status).toBe('terbit');
		}
	);

	it('gagal tanpa mengubah status bila ID Zernio tidak tersimpan, target belum terbit, atau Zernio menolak', async () => {
		const t = await setupTenant('unpub-fail');
		const th = await seedChannel(t, 'threads', 'Threads Gagal');
		const noId = await seedLive(t, [{ channelId: th, externalId: 'th-lama' }]);
		const withId = await seedLive(t, [
			{ channelId: th, externalId: 'th-baru', providerPostId: 'zp-2' }
		]);
		const draft = await seedPost(t, [th]);

		const missing = await submit(t, 'social_post.unpublish', { postId: noId, channelId: th });
		expect(missing.kind).toBe('failed');
		if (missing.kind === 'failed') {
			expect(missing.proposal.error).toContain('ID posting Zernio tidak tersimpan');
		}

		const notLive = await submit(t, 'social_post.unpublish', { postId: draft, channelId: th });
		expect(notLive.kind).toBe('failed');
		if (notLive.kind === 'failed') expect(notLive.proposal.error).toContain('belum terbit');

		fetchMock.mockResolvedValueOnce(zernioResponse(400, { error: 'Post not on platform' }));
		const refused = await submit(t, 'social_post.unpublish', { postId: withId, channelId: th });
		expect(refused.kind).toBe('failed');
		if (refused.kind === 'failed') expect(refused.proposal.error).toContain('(400)');
		expect((await readPost(withId)).byChannel.get(th)?.status).toBe('terbit');
		expect((await readPost(noId)).status).toBe('terbit');
	});

	it('menghapus kanal beserta token, status OAuth, dan target; menolak bila ada posting terjadwal', async () => {
		const t = await setupTenant('chan-remove');
		const other = await setupTenant('chan-remove-other');
		const th = await seedChannel(t, 'threads', 'Threads Hapus');
		const keep = await seedChannel(t, 'facebook', 'FB Tetap');
		const foreign = await seedChannel(other, 'threads', 'Threads Orang Lain');
		const livePost = await seedLive(t, [
			{ channelId: th, externalId: 'th-3', providerPostId: 'zp-3' }
		]);
		const scheduled = await seedPost(t, [th], {
			status: 'terjadwal',
			scheduledAt: '2099-12-25T12:00:00.000Z'
		});
		const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
		await t.run((db) =>
			putSecret(
				db,
				{
					workspaceId: t.workspaceId,
					kind: medsosOAuthSecretKind(th),
					label: 'Token uji',
					plaintext: 'token-uji'
				},
				ring
			)
		);

		const blocked = await submit(t, 'social_channel.remove', { channelId: th });
		expect(blocked.kind).toBe('failed');
		if (blocked.kind === 'failed') expect(blocked.proposal.error).toContain('terjadwal');
		expect(
			(await database.admin.query('SELECT 1 FROM social_channels WHERE id = $1', [th])).rowCount
		).toBe(1);

		await database.admin.query("UPDATE social_posts SET status = 'dibatalkan' WHERE id = $1", [
			scheduled
		]);
		const crossTenant = await submit(t, 'social_channel.remove', { channelId: foreign });
		expect(crossTenant.kind).not.toBe('executed');
		const removed = await submit(t, 'social_channel.remove', { channelId: th });
		expect(removed.kind).toBe('executed');

		const rows = async (table: string, channelId: string) =>
			(await database.admin.query(`SELECT 1 FROM ${table} WHERE channel_id = $1`, [channelId]))
				.rowCount;
		expect(await rows('social_post_targets', th)).toBe(0);
		expect(
			(await database.admin.query('SELECT 1 FROM social_channels WHERE id = $1', [th])).rowCount
		).toBe(0);
		expect(
			(
				await database.admin.query('SELECT 1 FROM workspace_secrets WHERE kind = $1', [
					`medsos_oauth:${th}`
				])
			).rowCount
		).toBe(0);
		expect(
			(await database.admin.query('SELECT 1 FROM social_channels WHERE id = $1', [keep])).rowCount
		).toBe(1);
		expect(
			(await database.admin.query('SELECT 1 FROM social_channels WHERE id = $1', [foreign]))
				.rowCount
		).toBe(1);
		expect((await readPost(livePost)).status).toBe('terbit');

		const audit = await database.admin.query<{ before: { removedTargets: number } }>(
			`SELECT before FROM audit_events WHERE workspace_id = $1 AND event_type = 'dieksekusi'
			   AND entity_type = 'social_channel' AND entity_id = $2`,
			[t.workspaceId, th]
		);
		expect(audit.rows[0]?.before.removedTargets).toBe(2);
	});
});
