import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	channelMonitoringCapabilities,
	medsosOAuthSecretKind
} from '../../src/lib/medsos/posts.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import {
	posters,
	products,
	proposals,
	socialChannels,
	socialPosts,
	socialPostTargets
} from '../../src/lib/server/db/schema.ts';
import { createSecretsKeyRing } from '../../src/lib/server/vault/crypto.ts';
import { putSecret } from '../../src/lib/server/vault/index.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import {
	getSocialPost,
	listSocialChannels,
	listSocialPosts
} from '../../src/lib/server/medsos/read.ts';
import { actions as koneksiActions } from '../../src/routes/(app)/koneksi/+page.server.ts';
import { actions as medsosActions } from '../../src/routes/(app)/medsos/+page.server.ts';
import { actions as medsosDetailActions } from '../../src/routes/(app)/medsos/[id]/+page.server.ts';
import { useDatabase } from '../support/database.ts';
import { failureCode } from '../support/errors.ts';

const database = useDatabase();
const onePixelPng = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const user = { type: 'user' as const, id: created.userId };
	const agent = { type: 'agent' as const, id: null };
	const context = (actor: typeof user | typeof agent) => ({
		workspaceId: created.workspaceId,
		actor
	});
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);

	return {
		...created,
		user,
		agent,
		run,
		submit: (actor: typeof user | typeof agent, actionType: string, params: unknown) =>
			run((db) =>
				submitProposal(db, context(actor), {
					actionType,
					params,
					idempotencyKey: crypto.randomUUID(),
					mode: actor.type === 'user' ? 'direct' : 'propose'
				})
			),
		approve: (proposalId: string, payloadHash: string) =>
			decideAndExecute(run, context(user), {
				proposalId,
				decision: 'setuju',
				payloadHash
			}),
		postList: (handler: (event: never) => unknown, pairs: [string, string | File][]) => {
			const form = new FormData();
			form.set('idempotencyKey', crypto.randomUUID());
			for (const [k, v] of pairs) form.append(k, v);
			return handler({
				request: new Request('http://localhost/medsos', { method: 'POST', body: form }),
				locals: { session: created, withWorkspace: run }
			} as never);
		},
		postDetail: (handler: (event: never) => unknown, id: string, pairs: [string, string][]) => {
			const form = new FormData();
			form.set('idempotencyKey', crypto.randomUUID());
			for (const [k, v] of pairs) form.append(k, v);
			return handler({
				request: new Request(`http://localhost/medsos/${id}`, { method: 'POST', body: form }),
				params: { id },
				locals: { session: created, withWorkspace: run }
			} as never);
		}
	};
}

type Tenant = Awaited<ReturnType<typeof setupTenant>>;

async function storeOAuthToken(t: Tenant, channelId: string) {
	const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
	await t.run((db) =>
		putSecret(
			db,
			{
				workspaceId: t.workspaceId,
				kind: medsosOAuthSecretKind(channelId),
				label: 'Token uji',
				plaintext: 'token-uji'
			},
			ring
		)
	);
}

async function activateChannel(t: Tenant, channelId: string) {
	await storeOAuthToken(t, channelId);
	const activated = await t.submit(t.user, 'social_channel.set_status', {
		channelId,
		status: 'aktif'
	});
	expect(activated.kind).toBe('executed');
}

async function createApprovedPoster(t: Awaited<ReturnType<typeof setupTenant>>, title: string) {
	const [prod] = await t.run((db) =>
		db
			.insert(products)
			.values({
				workspaceId: t.workspaceId,
				name: 'Kopi Sachet',
				sellPriceIdr: 15000,
				createdByType: 'user',
				createdById: t.userId
			})
			.returning()
	);
	const [poster] = await t.run((db) =>
		db
			.insert(posters)
			.values({
				workspaceId: t.workspaceId,
				title,
				templateKey: 'promo-feed',
				slotValues: { judul: title, harga: { productId: prod.id } },
				status: 'siap',
				renderedPrices: { harga: 15000 },
				createdByType: 'user',
				createdById: t.userId
			})
			.returning()
	);
	const approved = await t.submit(t.user, 'poster.approve', {
		posterId: poster.id,
		version: poster.version
	});
	expect(approved.kind).toBe('executed');
	return { prod, poster };
}

describe('medsos kanal dan jadwal posting', () => {
	it('mengisolasi tenant, menolak FK silang workspace, dan menegakkan GRANT sempit', async () => {
		const a = await setupTenant('medsos-iso-a');
		const b = await setupTenant('medsos-iso-b');

		expect('createChannel' in medsosActions).toBe(false);
		const chA = await a.submit(a.user, 'social_channel.create', {
			platform: 'threads',
			displayName: 'Threads Toko A',
			handle: '@tokoa'
		});
		expect(chA.kind).toBe('executed');

		const chB = await b.submit(b.user, 'social_channel.create', {
			platform: 'tiktok',
			displayName: 'TikTok Toko B',
			handle: '@tokob'
		});
		expect(chB.kind).toBe('executed');

		const channelsA = await a.run((db) => listSocialChannels(db));
		const channelsB = await b.run((db) => listSocialChannels(db));
		expect(channelsA).toHaveLength(1);
		expect(channelsB).toHaveLength(1);
		expect(channelsA[0].handle).toBe('@tokoa');
		expect(channelsB[0].handle).toBe('@tokob');

		const { poster: posterB } = await createApprovedPoster(b, 'Poster B');

		const crossPosterErr = await failureCode(() =>
			a.run((db) =>
				db.insert(socialPosts).values({
					workspaceId: a.workspaceId,
					title: 'Selundup Poster',
					caption: 'Coba tautkan poster B',
					posterId: posterB.id
				})
			)
		);
		expect(crossPosterErr).toBe('23503');

		const postA = await a.postList(medsosActions.createPost, [
			['title', 'Posting A'],
			['caption', 'Caption internal A'],
			['channelIds', channelsA[0].id]
		]);
		expect((postA as { done?: string }).done).toContain('Posting A');
		const [rowA] = await a.run((db) => listSocialPosts(db));

		const crossTargetErr = await failureCode(() =>
			a.run((db) =>
				db.insert(socialPostTargets).values({
					workspaceId: a.workspaceId,
					postId: rowA.id,
					channelId: channelsB[0].id
				})
			)
		);
		expect(crossTargetErr).toBe('23503');

		const updatePlatformErr = await failureCode(() =>
			a.run((db) =>
				db.execute(
					sql`UPDATE social_channels SET platform = 'tiktok' WHERE id = ${channelsA[0].id}`
				)
			)
		);
		expect(updatePlatformErr).toBe('42501');

		const deletePostErr = await failureCode(() =>
			a.run((db) => db.delete(socialPosts).where(eq(socialPosts.id, rowA.id)))
		);
		expect(deletePostErr).toBe('42501');
	});

	it('menegakkan Pilih Page (isBetweenSteps), duplikat handle, jadwal fail-closed, dan poster disetujui', async () => {
		const t = await setupTenant('medsos-flow');

		const fbPending = await t.submit(t.user, 'social_channel.create', {
			platform: 'facebook',
			displayName: 'FB Toko',
			handle: '@fb.toko'
		});
		expect(fbPending.kind).toBe('executed');

		const dupFb = await t.submit(t.user, 'social_channel.create', {
			platform: 'facebook',
			displayName: 'FB Duplikat',
			handle: '  @FB.TOKO '
		});
		expect(dupFb.kind).toBe('failed');

		const [fb] = await t.run((db) => listSocialChannels(db));
		expect(fb.status).toBe('pilih_halaman');

		const blockedStatus = await t.submit(t.user, 'social_channel.set_status', {
			channelId: fb.id,
			status: 'aktif'
		});
		expect(blockedStatus.kind).toBe('failed');

		const igDirect = await t.submit(t.user, 'social_channel.create', {
			platform: 'instagram',
			displayName: 'IG Bisnis',
			handle: '@ig.bisnis'
		});
		expect(igDirect.kind).toBe('executed');
		const channelsNow = await t.run((db) => listSocialChannels(db));
		const ig = channelsNow.find((c) => c.platform === 'instagram');
		expect(ig?.status).toBe('perlu_sambung_ulang');
		if (!ig) throw new Error('kanal instagram tidak ditemukan');

		const activateWithoutToken = await t.submit(t.user, 'social_channel.set_status', {
			channelId: ig.id,
			status: 'aktif'
		});
		expect(activateWithoutToken.kind).toBe('failed');
		if (activateWithoutToken.kind === 'failed') {
			expect(activateWithoutToken.proposal.error).toContain('Sambungkan OAuth');
		}
		await activateChannel(t, ig.id);
		const igActive = await t.run((db) => listSocialChannels(db));
		expect(igActive.find((c) => c.platform === 'instagram')?.status).toBe('aktif');

		const [siapProd] = await t.run((db) =>
			db
				.insert(products)
				.values({
					workspaceId: t.workspaceId,
					name: 'Teh Tarik',
					sellPriceIdr: 12000,
					createdByType: 'user',
					createdById: t.userId
				})
				.returning()
		);
		const [unapprovedPoster] = await t.run((db) =>
			db
				.insert(posters)
				.values({
					workspaceId: t.workspaceId,
					title: 'Poster Belum Disetujui',
					templateKey: 'promo-feed',
					slotValues: { judul: 'Teh Tarik', harga: { productId: siapProd.id } },
					status: 'siap',
					renderedPrices: { harga: 12000 },
					createdByType: 'user',
					createdById: t.userId
				})
				.returning()
		);

		await t.postList(medsosActions.createPost, [
			['title', 'Promo Teh'],
			['caption', 'Diskon sore hari'],
			['channelIds', fb.id],
			['posterId', unapprovedPoster.id],
			['scheduledLocal', '2099-12-25T19:00']
		]);
		const [post] = await t.run((db) => listSocialPosts(db));

		const schedWhilePilihPage = await t.submit(t.user, 'social_post.schedule', {
			postId: post.id
		});
		expect(schedWhilePilihPage.kind).toBe('failed');

		const selectWithoutToken = await t.submit(t.user, 'social_channel.select_page', {
			channelId: fb.id,
			pageName: 'FB Bisnis Toko'
		});
		expect(selectWithoutToken.kind).toBe('failed');
		await storeOAuthToken(t, fb.id);

		const selectedPage = await t.postList(koneksiActions.selectPage, [
			['channelId', fb.id],
			['pageName', 'FB Bisnis Toko']
		]);
		expect((selectedPage as { done?: string }).done).toContain('FB Bisnis Toko');

		const schedUnapprovedPoster = await t.submit(t.user, 'social_post.schedule', {
			postId: post.id
		});
		expect(schedUnapprovedPoster.kind).toBe('failed');
		if (schedUnapprovedPoster.kind === 'failed') {
			expect(schedUnapprovedPoster.proposal.error).toContain('Disetujui');
		}

		const approvedPoster = await t.submit(t.user, 'poster.approve', {
			posterId: unapprovedPoster.id,
			version: unapprovedPoster.version
		});
		expect(approvedPoster.kind).toBe('executed');

		const schedPast = await t.submit(t.user, 'social_post.schedule', {
			postId: post.id,
			scheduledAt: '2020-01-01T10:00:00+07:00'
		});
		expect(schedPast.kind).toBe('failed');

		const schedOk = await t.postDetail(medsosDetailActions.schedule, post.id, [
			['scheduledLocal', '2099-12-26T18:30']
		]);
		expect((schedOk as { done?: string }).done).toContain('Promo Teh');

		const updatedPost = await t.run((db) => getSocialPost(db, post.id));
		expect(updatedPost).toMatchObject({ status: 'terjadwal' });
		expect(updatedPost?.approvedAt).not.toBeNull();

		const editScheduled = await t.submit(t.user, 'social_post.update_draft', {
			postId: post.id,
			title: 'Coba Ubah'
		});
		expect(editScheduled.kind).toBe('failed');
	});

	it('membatalkan persetujuan R2 menjadi digantikan saat draf, kanal, atau poster berubah, dan menerapkan riskFor cancel', async () => {
		const t = await setupTenant('medsos-stale');
		const { prod, poster } = await createApprovedPoster(t, 'Poster R2');

		await t.submit(t.user, 'social_channel.create', {
			platform: 'threads',
			displayName: 'Threads R2',
			handle: '@r2'
		});
		const [ch] = await t.run((db) => listSocialChannels(db));
		await activateChannel(t, ch.id);

		await t.postList(medsosActions.createPost, [
			['title', 'Posting R2'],
			['caption', 'Siap tayang'],
			['channelIds', ch.id],
			['posterId', poster.id],
			['scheduledLocal', '2099-12-28T10:00']
		]);
		const [post] = await t.run((db) => listSocialPosts(db));

		const propEdit = await t.submit(t.agent, 'social_post.schedule', { postId: post.id });
		expect(propEdit.kind).toBe('pending');
		if (propEdit.kind !== 'pending') throw new Error('expected pending');

		await t.postDetail(medsosDetailActions.updateDraft, post.id, [
			['title', 'Posting R2 Diubah'],
			['caption', 'Caption diubah'],
			['channelIds', ch.id],
			['posterId', poster.id],
			['scheduledLocal', '2099-12-28T11:00']
		]);
		const staleByDraft = await t.approve(propEdit.proposal.id, propEdit.proposal.payloadHash);
		expect(staleByDraft).toMatchObject({ kind: 'rejected', code: 'stale' });

		const propChannel = await t.submit(t.agent, 'social_post.schedule', { postId: post.id });
		expect(propChannel.kind).toBe('pending');
		if (propChannel.kind !== 'pending') throw new Error('expected pending');

		const disableChannel = await t.submit(t.user, 'social_channel.set_status', {
			channelId: ch.id,
			status: 'perlu_sambung_ulang'
		});
		expect(disableChannel.kind).toBe('executed');
		const staleByChannel = await t.approve(
			propChannel.proposal.id,
			propChannel.proposal.payloadHash
		);
		expect(staleByChannel).toMatchObject({ kind: 'rejected', code: 'stale' });

		await t.submit(t.user, 'social_channel.set_status', { channelId: ch.id, status: 'aktif' });

		const propPoster = await t.submit(t.agent, 'social_post.schedule', { postId: post.id });
		expect(propPoster.kind).toBe('pending');
		if (propPoster.kind !== 'pending') throw new Error('expected pending');

		const [latestPoster] = await t.run((db) =>
			db.select().from(posters).where(eq(posters.id, poster.id))
		);
		const updatedPoster = await t.submit(t.user, 'poster.update_slots', {
			posterId: poster.id,
			version: latestPoster.version,
			title: 'Poster Diubah',
			templateKey: 'promo-feed',
			slotValues: { judul: 'Judul Baru', harga: { productId: prod.id } }
		});
		expect(updatedPoster.kind).toBe('executed');

		const staleByPoster = await t.approve(propPoster.proposal.id, propPoster.proposal.payloadHash);
		expect(staleByPoster).toMatchObject({ kind: 'rejected', code: 'stale' });

		const [propRow] = await t.run((db) =>
			db
				.select({ status: proposals.status })
				.from(proposals)
				.where(eq(proposals.id, propPoster.proposal.id))
		);
		expect(propRow.status).toBe('digantikan');

		const agentCancelDraft = await t.submit(t.agent, 'social_post.cancel', { postId: post.id });
		expect(agentCancelDraft.kind).toBe('executed');

		await t.postList(medsosActions.createPost, [
			['title', 'Posting Terjadwal'],
			['caption', 'Siap dibatalkan operator'],
			['channelIds', ch.id],
			['scheduledLocal', '2099-12-29T10:00']
		]);
		const allPosts = await t.run((db) => listSocialPosts(db));
		const schedTarget = allPosts.find((p) => p.title === 'Posting Terjadwal')!;

		const scheduledDirect = await t.submit(t.user, 'social_post.schedule', {
			postId: schedTarget.id
		});
		expect(scheduledDirect.kind).toBe('executed');

		const agentCancelScheduled = await t.submit(t.agent, 'social_post.cancel', {
			postId: schedTarget.id
		});
		expect(agentCancelScheduled.kind).toBe('pending');
		if (agentCancelScheduled.kind !== 'pending') throw new Error('expected pending');

		const approvedCancel = await t.approve(
			agentCancelScheduled.proposal.id,
			agentCancelScheduled.proposal.payloadHash
		);
		expect(approvedCancel.kind).toBe('executed');

		const cancelledView = await t.run((db) => getSocialPost(db, schedTarget.id));
		expect(cancelledView?.status).toBe('dibatalkan');
		expect(await t.run((db) => verifyAuditChain(db))).toMatchObject({ valid: true });
	});

	it('memvalidasi scope pantauan per kanal secara jujur, menolak pantauan tanpa izin, dan menjaga jadwal R2', async () => {
		const a = await setupTenant('medsos-mon-a');
		const b = await setupTenant('medsos-mon-b');

		expect(
			channelMonitoringCapabilities({
				platform: 'facebook',
				status: 'aktif',
				hasOAuthToken: true,
				oauthScopes: 'pages_show_list,pages_read_engagement'
			}).weeklyInsights.available
		).toBe(false);

		expect(
			channelMonitoringCapabilities({
				platform: 'facebook',
				status: 'aktif',
				hasOAuthToken: true,
				oauthScopes: 'pages_show_list,pages_read_engagement,read_insights'
			}).weeklyInsights.available
		).toBe(true);

		expect(
			channelMonitoringCapabilities({
				platform: 'instagram',
				status: 'aktif',
				hasOAuthToken: true,
				oauthScopes: 'instagram_basic,instagram_manage_insights'
			}).weeklyInsights.available
		).toBe(true);

		expect(
			channelMonitoringCapabilities({
				platform: 'tiktok',
				status: 'aktif',
				hasOAuthToken: true,
				oauthScopes: 'user.info.basic,video.list'
			}).weeklyInsights.available
		).toBe(true);

		for (const oauthScopes of ['zernio_managed', 'composio_managed']) {
			expect(
				channelMonitoringCapabilities({
					platform: 'threads',
					status: 'aktif',
					hasOAuthToken: true,
					oauthScopes
				}).weeklyInsights.available
			).toBe(true);
			expect(
				channelMonitoringCapabilities({
					platform: 'threads',
					status: 'perlu_sambung_ulang',
					hasOAuthToken: true,
					oauthScopes
				}).weeklyInsights.available
			).toBe(false);
		}

		await a.submit(a.user, 'social_channel.create', {
			platform: 'facebook',
			displayName: 'Page Tanpa Insight',
			handle: 'toko.fb.1',
			pageName: 'Toko FB 1'
		});
		const [ch] = await a.run((db) => listSocialChannels(db));

		const rejectComments = await a.submit(a.user, 'social_channel.update_monitoring', {
			channelId: ch.id,
			monitorComments: true,
			monitorMentions: false,
			monitorWeeklyInsights: false,
			allowSchedulePosts: true
		});
		expect(rejectComments.kind).toBe('failed');

		const rejectInsights = await a.submit(a.user, 'social_channel.update_monitoring', {
			channelId: ch.id,
			monitorComments: false,
			monitorMentions: false,
			monitorWeeklyInsights: true,
			allowSchedulePosts: true
		});
		expect(rejectInsights.kind).toBe('failed');

		const crossTenantUpdate = await b.submit(b.user, 'social_channel.update_monitoring', {
			channelId: ch.id,
			monitorComments: false,
			monitorMentions: false,
			monitorWeeklyInsights: false,
			allowSchedulePosts: false
		});
		expect(crossTenantUpdate.kind).toBe('rejected');

		const disableSchedule = (await a.postList(medsosActions.updateMonitoring, [
			['channelId', ch.id],
			['allowSchedulePosts', 'false']
		])) as { done?: string };
		expect(disableSchedule.done).toContain('Atur pantauan');

		await a.postList(medsosActions.createPost, [
			['title', 'Posting Diblokir Kanal'],
			['caption', 'Kanal menolak penjadwalan'],
			['channelIds', ch.id],
			['scheduledLocal', '2099-12-30T10:00']
		]);
		const createdPost = (await a.run((db) => listSocialPosts(db)))[0];
		const scheduleBlocked = await a.submit(a.user, 'social_post.schedule', {
			postId: createdPost.id
		});
		expect(scheduleBlocked.kind).toBe('failed');

		const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
		await a.run(async (db) => {
			await putSecret(
				db,
				{
					workspaceId: a.workspaceId,
					kind: medsosOAuthSecretKind(ch.id),
					label: 'FB Insight Test',
					plaintext: JSON.stringify({ platform: 'facebook', accessToken: 'fb-tok-1' })
				},
				ring
			);
			await db
				.update(socialChannels)
				.set({ oauthScopes: 'pages_show_list,pages_read_engagement,read_insights' })
				.where(eq(socialChannels.id, ch.id));
		});
		const activatedFb = await a.submit(a.user, 'social_channel.set_status', {
			channelId: ch.id,
			status: 'aktif'
		});
		expect(activatedFb.kind).toBe('executed');

		const enableInsightsAndSchedule = (await a.postList(koneksiActions.updateMonitoring, [
			['channelId', ch.id],
			['monitorWeeklyInsights', 'true'],
			['allowSchedulePosts', 'true']
		])) as { done?: string };
		expect(enableInsightsAndSchedule.done).toContain('Atur pantauan');

		const [updatedCh] = await a.run((db) => listSocialChannels(db));
		expect(updatedCh.monitorWeeklyInsights).toBe(true);
		expect(updatedCh.monitorComments).toBe(false);
		expect(updatedCh.allowSchedulePosts).toBe(true);

		const schedulePending = await a.submit(a.agent, 'social_post.schedule', {
			postId: createdPost.id
		});
		expect(schedulePending.kind).toBe('pending');
		if (schedulePending.kind !== 'pending') throw new Error('expected pending');
		const approved = await a.approve(
			schedulePending.proposal.id,
			schedulePending.proposal.payloadHash
		);
		expect(approved.kind).toBe('executed');
		expect(await a.run((db) => verifyAuditChain(db))).toMatchObject({ valid: true });
	});

	it('gambar unggahan jadi satu poster terlampir, dan isian salah tidak meninggalkan poster', async () => {
		const t = await setupTenant('medsos-unggah');
		await t.submit(t.user, 'social_channel.create', {
			platform: 'threads',
			displayName: 'Threads Unggah',
			handle: '@unggah'
		});
		const [channel] = await t.run((db) => listSocialChannels(db));
		const image = () => new File([onePixelPng], 'promo.png', { type: 'image/png' });
		const posterCount = async () =>
			(await t.run((db) => db.select({ id: posters.id }).from(posters))).length;

		const created = await t.postList(medsosActions.createPost, [
			['title', 'Promo Unggah'],
			['caption', 'Gambar sendiri'],
			['channelIds', channel.id],
			['mediaFile', image()]
		]);
		expect((created as { done?: string }).done).toContain('Promo Unggah');
		const [post] = await t.run((db) => listSocialPosts(db));
		expect(post.posterId).toEqual(expect.any(String));
		expect(await posterCount()).toBe(1);

		const rejected = await t.postList(medsosActions.createPost, [
			['title', 'U'.repeat(130)],
			['caption', 'Judul kepanjangan'],
			['channelIds', channel.id],
			['mediaFile', image()]
		]);
		expect(rejected).toMatchObject({ status: 400, data: { fields: ['title'] } });
		expect(await posterCount()).toBe(1);
	});
});
