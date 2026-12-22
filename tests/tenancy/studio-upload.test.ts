import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { posterFiles, posters } from '../../src/lib/server/db/schema.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import { uploadLimits } from '../../src/lib/studio/templates.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

const png = (marker: number) =>
	Buffer.concat([
		Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
			'base64'
		),
		Buffer.from([marker])
	]);

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const upload = async (marker: number) => {
		const result = await run((db) =>
			db.execute<{ id: string }>(
				sql`SELECT store_poster_upload(${`poster-${marker}.png`}, 'image/png', ${png(marker)}, ${uploadLimits.maxFilesPerWorkspace}) AS id`
			)
		);
		return result.rows[0].id;
	};
	const submit = (actionType: string, params: unknown) =>
		run((db) =>
			submitProposal(
				db,
				{ workspaceId: created.workspaceId, actor: { type: 'user', id: created.userId } },
				{ actionType, params, idempotencyKey: crypto.randomUUID(), mode: 'direct' }
			)
		);
	return { ...created, run, upload, submit };
}

describe('unggah poster jadi', () => {
	it('tetap bisa mengunggah setelah ada poster yang memakai gambar unggahan sebagai hasilnya', async () => {
		const tenant = await setupTenant('Unggah Poster Medsos');
		const usedFileId = await tenant.upload(1);
		await database.admin.query(
			`INSERT INTO posters (workspace_id, title, template_key, slot_values, status, render_file_id, created_by_type, created_by_id)
			 VALUES ($1, 'Poster Medsos', 'canvas-v1', jsonb_build_object('source', 'upload', 'fileId', $2::text), 'disetujui', $4::uuid, 'user', $3)`,
			[tenant.workspaceId, usedFileId, tenant.userId, usedFileId]
		);
		await database.admin.query(
			"UPDATE poster_files SET created_at = now() - interval '5 minutes' WHERE id = $1",
			[usedFileId]
		);

		const nextFileId = await tenant.upload(2);

		expect(nextFileId).not.toBe(usedFileId);
		const kept = await tenant.run((db) =>
			db.select({ id: posterFiles.id }).from(posterFiles).where(eq(posterFiles.id, usedFileId))
		);
		expect(kept).toHaveLength(1);
	});

	it('membuat poster siap dari gambar unggahan lalu bisa disetujui', async () => {
		const tenant = await setupTenant('Unggah Poster Studio');
		const fileId = await tenant.upload(3);

		const outcome = await tenant.submit('studio.upload_poster', { title: 'Promo Lebaran', fileId });
		if (outcome.kind !== 'executed') throw new Error(JSON.stringify(outcome));
		const { entityId } = outcome.proposal.result as { entityId: string };

		const [poster] = await tenant.run((db) =>
			db.select().from(posters).where(eq(posters.id, entityId))
		);
		expect(poster).toMatchObject({
			title: 'Promo Lebaran',
			status: 'siap',
			slotValues: { source: 'upload' }
		});
		expect(poster.renderFileId).not.toBe(fileId);
		const render = await tenant.run((db) =>
			db.execute<{ kind: string; bytes: Buffer }>(
				sql`SELECT kind, bytes FROM poster_files WHERE id = ${poster.renderFileId}::uuid`
			)
		);
		expect(render.rows[0].kind).toBe('render');
		expect(render.rows[0].bytes.equals(png(3))).toBe(true);

		const copied = await tenant.submit('studio.from_legacy', { posterId: entityId });
		expect(copied).toMatchObject({ kind: 'failed' });

		const approved = await tenant.submit('poster.approve', {
			posterId: entityId,
			version: poster.version
		});
		expect(approved.kind).toBe('executed');
	});

	it('menolak berkas dari workspace lain', async () => {
		const owner = await setupTenant('Unggah Poster Pemilik');
		const other = await setupTenant('Unggah Poster Lain');
		const fileId = await owner.upload(4);

		const outcome = await other.submit('studio.upload_poster', { title: 'Curian', fileId });

		expect(outcome).toMatchObject({ kind: 'failed' });
		expect(await other.run((db) => db.select().from(posters))).toEqual([]);
	});
});
