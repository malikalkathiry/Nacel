import type pg from 'pg';
import {
	fetchTransport,
	runMarketplacePass,
	type RunnerDeps
} from '../src/lib/server/marketplace/runner.ts';
import { createSimulationTransport } from '../src/lib/server/marketplace/simulation.ts';
import {
	shopSecretKind,
	type ApplyInput,
	type ApplyResult,
	type PartnerEnv,
	type ShopCredentials
} from '../src/lib/server/marketplace/types.ts';
import { readSecretForWorker } from './secrets.ts';

const partnerEnv = (env: NodeJS.ProcessEnv): PartnerEnv => ({
	SHOPEE_PARTNER_ID: env.SHOPEE_PARTNER_ID,
	SHOPEE_PARTNER_KEY: env.SHOPEE_PARTNER_KEY,
	TIKTOK_APP_KEY: env.TIKTOK_APP_KEY,
	TIKTOK_APP_SECRET: env.TIKTOK_APP_SECRET,
	MARKETPLACE_PUBLIC_ORIGIN: env.MARKETPLACE_PUBLIC_ORIGIN
});

async function applyViaWeb(webUrl: string, toolKey: string, input: ApplyInput) {
	const res = await fetch(`${webUrl}/api/marketplace/apply`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'x-nacel-tool-key': toolKey },
		body: JSON.stringify(input),
		signal: AbortSignal.timeout(50_000)
	});
	const body = (await res.json().catch(() => null)) as {
		ok?: boolean;
		error?: string;
		result?: ApplyResult;
	} | null;
	if (!res.ok || !body?.ok || !body.result) {
		throw new Error(body?.error ?? `Web menjawab ${res.status}`);
	}
	return body.result;
}

export function marketplaceDeps(
	pool: pg.Pool,
	webUrl: string,
	toolKey: string,
	env: NodeJS.ProcessEnv = process.env
): RunnerDeps {
	return {
		pool,
		env: partnerEnv(env),
		readShopCredentials: async (workspaceId, shopId): Promise<ShopCredentials | null> => {
			const secret = await readSecretForWorker(pool, {
				workspaceId,
				kind: shopSecretKind(shopId)
			});
			return secret ? (JSON.parse(secret.plaintext) as ShopCredentials) : null;
		},
		simulationTransport: (provider) => createSimulationTransport(provider).transport,
		realTransport: fetchTransport,
		apply: (input) => applyViaWeb(webUrl, toolKey, input),
		now: () => Date.now()
	};
}

let running = false;

export async function runMarketplaceForWorkspaces(pool: pg.Pool) {
	const webUrl = process.env.NACEL_WEB_URL?.replace(/\/$/, '');
	const toolKey = process.env.NACEL_TOOL_KEY;
	if (!webUrl || !toolKey || running) return;
	running = true;
	try {
		const deps = marketplaceDeps(pool, webUrl, toolKey);
		const due = await pool.query<{ workspace_id: string }>(
			'SELECT workspace_id FROM list_marketplace_workspaces()'
		);
		for (const row of due.rows) {
			await runMarketplacePass(deps, row.workspace_id).catch((e: Error) =>
				console.error('marketplace pass', row.workspace_id, e.message)
			);
		}
	} finally {
		running = false;
	}
}
