import type { PgBoss } from 'pg-boss';
import type pg from 'pg';
import { attachmentNoteRoom, promptMaxLength } from '../src/lib/server/agent/limits.ts';

export const digestQueue = 'automation-digest';

export const automationLimits = {
	workspaceDailyLimit: Number(process.env.AGENT_DAILY_LIMIT_WORKSPACE) || 40,
	globalDailyLimit: Number(process.env.AGENT_DAILY_LIMIT_GLOBAL) || 300,
	promptMax: promptMaxLength + attachmentNoteRoom,
	runsPerDay: 8,
	cooldownSeconds: 15 * 60
};

export type DigestJob = { workspaceId: string; kind: 'ringkasan_harian' | 'ringkasan_mingguan' };

type DigestRow = {
	workspace_id: string;
	timezone: string;
	digest_hour: number;
	daily_digest: boolean;
	weekly_digest: boolean;
};

export async function syncDigestSchedules(boss: PgBoss, pool: pg.Pool) {
	const { rows } = await pool.query<DigestRow>('SELECT * FROM list_automation_digests()');
	const wanted = new Map<string, { cron: string; tz: string; job: DigestJob }>();
	for (const row of rows) {
		if (row.daily_digest) {
			wanted.set(`${row.workspace_id}/harian`, {
				cron: `0 ${row.digest_hour} * * *`,
				tz: row.timezone,
				job: { workspaceId: row.workspace_id, kind: 'ringkasan_harian' }
			});
		}
		if (row.weekly_digest) {
			wanted.set(`${row.workspace_id}/mingguan`, {
				cron: `0 ${row.digest_hour} * * 1`,
				tz: row.timezone,
				job: { workspaceId: row.workspace_id, kind: 'ringkasan_mingguan' }
			});
		}
	}
	const existing = await boss.getSchedules(digestQueue);
	for (const schedule of existing) {
		if (!wanted.has(schedule.key)) await boss.unschedule(digestQueue, schedule.key);
	}
	for (const [key, { cron, tz, job }] of wanted) {
		const current = existing.find((schedule) => schedule.key === key);
		if (current?.cron === cron && current.timezone === tz) continue;
		await boss.schedule(digestQueue, cron, job, { tz, key, missed: 'once', retryLimit: 0 });
	}
}

export async function recordDigest(pool: pg.Pool, job: DigestJob) {
	await pool.query('SELECT record_automation_digest($1, $2)', [job.workspaceId, job.kind]);
}

export async function startAutomationRuns(pool: pg.Pool, limits = automationLimits) {
	const { rows } = await pool.query<{ started: number }>(
		'SELECT start_automation_runs($1, $2, $3, $4, $5) AS started',
		[
			limits.workspaceDailyLimit,
			limits.globalDailyLimit,
			limits.promptMax,
			limits.runsPerDay,
			limits.cooldownSeconds
		]
	);
	return Number(rows[0].started);
}
