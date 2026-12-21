import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	authenticateMcpBearer,
	handleMcpHttpRequest,
	handleMcpRpcRequest,
	mcpTokenPattern
} from '../../src/lib/server/connections/mcp.ts';
import { listConnectionsOverview } from '../../src/lib/server/connections/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import {
	auditEvents,
	products,
	proposals,
	workspaceMcpTokens,
	workspaces
} from '../../src/lib/server/db/schema.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { decideAndExecute } from '../../src/lib/server/gateway/service.ts';
import { actions as koneksiActions } from '../../src/routes/(app)/koneksi/+page.server.ts';
import { useDatabase } from '../support/database.ts';
import { failureCode } from '../support/errors.ts';

const database = useDatabase();

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const user = { type: 'user' as const, id: created.userId };
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);

	return {
		...created,
		user,
		run,
		postKoneksi: (handler: (event: never) => unknown, fields: Record<string, string>) => {
			const form = new FormData();
			form.set('idempotencyKey', crypto.randomUUID());
			for (const [k, v] of Object.entries(fields)) form.set(k, v);
			return handler({
				request: new Request('http://localhost/koneksi', { method: 'POST', body: form }),
				locals: { session: created, withWorkspace: run }
			} as never);
		}
	};
}

describe('konektor MCP webapp (token scoped, RLS, gerbang R2)', () => {
	it('menyimpan hash SHA-256 tanpa token mentah, menegakkan scope read/propose, dan isolasi tenant', async () => {
		const a = await setupTenant('mcp-a');
		const b = await setupTenant('mcp-b');

		await a.run((db) =>
			db.insert(products).values({
				workspaceId: a.workspaceId,
				name: 'Kopi Arabika A',
				sku: 'KOPI-A',
				sellPriceIdr: 45000,
				createdByType: 'user',
				createdById: a.userId
			})
		);
		await b.run((db) =>
			db.insert(products).values({
				workspaceId: b.workspaceId,
				name: 'Rahasia Tenant B',
				sku: 'RAHASIA-B',
				sellPriceIdr: 99000,
				createdByType: 'user',
				createdById: b.userId
			})
		);

		const directInsertErr = await failureCode(() =>
			a.run((db) =>
				db.insert(workspaceMcpTokens).values({
					workspaceId: a.workspaceId,
					label: 'Bypass',
					scope: 'read',
					tokenPrefix: 'nmcp_test',
					tokenHash: '0'.repeat(64),
					createdBy: a.userId,
					expiresAt: new Date(Date.now() + 86_400_000)
				})
			)
		);
		expect(directInsertErr).toBe('42501');

		const readRes = (await a.postKoneksi(koneksiActions.createMcpToken, {
			label: 'Claude Read',
			scope: 'read'
		})) as { createdToken?: string };
		const readToken = readRes.createdToken!;
		expect(readToken).toMatch(mcpTokenPattern);

		const proposeRes = (await a.postKoneksi(koneksiActions.createMcpToken, {
			label: 'Claude Propose',
			scope: 'propose'
		})) as { createdToken?: string };
		const proposeToken = proposeRes.createdToken!;
		expect(proposeToken).toMatch(mcpTokenPattern);

		const overviewA = await a.run(listConnectionsOverview);
		const overviewB = await b.run(listConnectionsOverview);
		expect(overviewA.mcpTokens).toHaveLength(2);
		expect(overviewB.mcpTokens).toHaveLength(0);

		const auditsA = await a.run((db) => db.select().from(auditEvents));
		const auditText = JSON.stringify(auditsA);
		expect(auditText).not.toContain(readToken);
		expect(auditText).not.toContain(proposeToken);

		const authRead = await authenticateMcpBearer(database.app, `Bearer ${readToken}`);
		expect(authRead?.workspaceId).toBe(a.workspaceId);
		expect(authRead?.scope).toBe('read');

		expect(await authenticateMcpBearer(database.app, 'Bearer nmcp_invalid')).toBeNull();

		const listTools = await handleMcpRpcRequest(database.app, authRead!, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/list'
		});
		const readTools = (
			listTools.body.result as {
				tools: Array<{
					name: string;
					description?: string;
					inputSchema?: {
						type?: string;
						properties?: Record<string, unknown>;
						required?: string[];
					};
				}>;
			}
		).tools;
		const readToolNames = readTools.map((t) => t.name);
		expect(readToolNames).toContain('list_products');
		expect(readToolNames).not.toContain('submit_proposal');
		expect(readToolNames).not.toContain('studio_delete_design');
		for (const tool of readTools) {
			expect(typeof tool.description).toBe('string');
			expect((tool.description ?? '').length).toBeGreaterThan(5);
			expect(tool.inputSchema?.type).toBe('object');
			expect(tool.inputSchema?.properties).toBeTypeOf('object');
		}
		const getStockSchema = readTools.find((t) => t.name === 'get_stock')?.inputSchema;
		expect(getStockSchema?.required).toContain('productId');

		const callRead = await handleMcpRpcRequest(database.app, authRead!, {
			jsonrpc: '2.0',
			id: 2,
			method: 'tools/call',
			params: { name: 'list_products', arguments: {} }
		});
		expect(callRead.status).toBe(200);
		const listText = JSON.stringify(callRead.body.result);
		expect(listText).toContain('Kopi Arabika A');
		expect(listText).not.toContain('Rahasia Tenant B');

		const blockedMutate = await handleMcpRpcRequest(database.app, authRead!, {
			jsonrpc: '2.0',
			id: 3,
			method: 'tools/call',
			params: {
				name: 'submit_proposal',
				arguments: { actionType: 'organization.create', params: { name: 'Mitra X' } }
			}
		});
		expect(blockedMutate.status).toBe(403);

		const authPropose = await authenticateMcpBearer(database.app, `Bearer ${proposeToken}`);
		expect(authPropose?.scope).toBe('propose');

		const listProposeTools = await handleMcpRpcRequest(database.app, authPropose!, {
			jsonrpc: '2.0',
			id: 31,
			method: 'tools/list'
		});
		const proposeTools = (
			listProposeTools.body.result as {
				tools: Array<{
					name: string;
					inputSchema?: {
						type?: string;
						properties?: Record<string, unknown>;
						required?: string[];
					};
				}>;
			}
		).tools;
		expect(proposeTools.length).toBeGreaterThan(readTools.length);
		for (const tool of proposeTools) {
			expect(tool.inputSchema?.type).toBe('object');
			expect(tool.inputSchema?.properties).toBeTypeOf('object');
		}
		const studioApplySchema = proposeTools.find((t) => t.name === 'studio_apply_ops')?.inputSchema;
		expect(studioApplySchema?.required).toEqual(
			expect.arrayContaining(['posterId', 'expectedVersion', 'ops'])
		);

		const propCall = await handleMcpRpcRequest(database.app, authPropose!, {
			jsonrpc: '2.0',
			id: 4,
			method: 'tools/call',
			params: {
				name: 'submit_proposal',
				arguments: {
					actionType: 'mcp_token.create',
					params: {
						label: 'Eskalasi',
						scope: 'propose',
						tokenPrefix: 'nmcp_test',
						tokenHash: 'a'.repeat(64)
					}
				}
			}
		});
		const propStruct = (
			propCall.body.result as {
				structuredContent: {
					ok: boolean;
					error?: string;
					data?: { status?: string; proposalId?: string };
				};
			}
		).structuredContent;
		expect(propStruct.ok).toBe(false);
		expect(propStruct.error).toContain('pengguna');

		const r2Call = await handleMcpRpcRequest(database.app, authPropose!, {
			jsonrpc: '2.0',
			id: 5,
			method: 'tools/call',
			params: {
				name: 'submit_proposal',
				arguments: {
					actionType: 'lead.create',
					params: { name: 'Prospek Dari MCP' }
				}
			}
		});
		const r2Struct = (
			r2Call.body.result as {
				structuredContent: { ok: boolean; data?: { status: string; proposalId: string } };
			}
		).structuredContent;
		expect(r2Struct.ok).toBe(true);
		expect(r2Struct.data?.status).toBe('berhasil');

		const createPosterCall = await handleMcpRpcRequest(database.app, authPropose!, {
			jsonrpc: '2.0',
			id: 6,
			method: 'tools/call',
			params: {
				name: 'studio_create_design',
				arguments: { title: 'Poster Dari MCP' }
			}
		});
		const createdPosterId = (
			createPosterCall.body.result as { structuredContent: { ok: boolean; proposalId: string } }
		).structuredContent.proposalId;
		const [createdPosterProp] = await a.run((db) =>
			db.select().from(proposals).where(eq(proposals.id, createdPosterId))
		);
		const posterEntityId = (createdPosterProp.result as { entityId: string }).entityId;

		const orgR2Call = await handleMcpRpcRequest(database.app, authPropose!, {
			jsonrpc: '2.0',
			id: 7,
			method: 'tools/call',
			params: {
				name: 'studio_delete_design',
				arguments: { posterId: posterEntityId, expectedVersion: 1 }
			}
		});
		const orgStruct = (
			orgR2Call.body.result as {
				structuredContent: { ok: boolean; data?: { status: string; proposalId: string } };
			}
		).structuredContent;
		expect(orgStruct.ok).toBe(true);
		expect(orgStruct.data?.status).toBe('menunggu');

		const [pendingProp] = await a.run((db) =>
			db.select().from(proposals).where(eq(proposals.id, orgStruct.data!.proposalId))
		);
		expect(pendingProp.riskClass).toBe('R2');
		const approved = await decideAndExecute(
			a.run,
			{ workspaceId: a.workspaceId, actor: a.user },
			{
				proposalId: pendingProp.id,
				decision: 'setuju',
				payloadHash: pendingProp.payloadHash
			}
		);
		expect(approved.kind).toBe('executed');

		await a.run((db) =>
			db.update(workspaces).set({ agentPaused: true }).where(eq(workspaces.id, a.workspaceId))
		);
		const pausedCall = await handleMcpRpcRequest(database.app, authPropose!, {
			jsonrpc: '2.0',
			id: 7,
			method: 'tools/call',
			params: {
				name: 'submit_proposal',
				arguments: { actionType: 'lead.create', params: { name: 'Saat Jeda' } }
			}
		});
		const pausedStruct = (
			pausedCall.body.result as { structuredContent: { ok: boolean; error?: string } }
		).structuredContent;
		expect(pausedStruct.ok).toBe(false);
		expect(pausedStruct.error).toContain('dijeda');

		const crossRevoke = await b.postKoneksi(koneksiActions.revokeMcpToken, {
			tokenId: overviewA.mcpTokens[0].id
		});
		expect((crossRevoke as { status?: number }).status).toBe(422);

		const revoked = await a.postKoneksi(koneksiActions.revokeMcpToken, {
			tokenId: authRead!.tokenId
		});
		expect((revoked as { done?: string }).done).toContain('Cabut');
		expect(await authenticateMcpBearer(database.app, `Bearer ${readToken}`)).toBeNull();

		const expiredId = await a.run(async (db) => {
			const past = new Date(Date.now() - 60_000);
			const res = await db.execute<{ id: string }>(
				sql`SELECT id FROM create_mcp_token('Expired', 'read', 'nmcp_exp', ${'b'.repeat(64)}, ${a.userId}, ${past})`
			);
			return res.rows[0].id;
		});
		expect(expiredId).toBeTruthy();

		expect((await a.run(verifyAuditChain)).valid).toBe(true);
	});

	it('membatasi laju per token MCP dengan 429 sebelum DB/alat, mengisolasi antar token, reset jendela, dan menolak token dicabut', async () => {
		const rl = await setupTenant('mcp-rl');
		const createTok = async (label: string) => {
			const res = (await rl.postKoneksi(koneksiActions.createMcpToken, {
				label,
				scope: 'read'
			})) as { createdToken: string };
			return res.createdToken;
		};

		const token1 = await createTok('Token Satu');
		const token2 = await createTok('Token Dua');
		const tokenRevoked = await createTok('Token Cabut');

		const overview = await rl.run(listConnectionsOverview);
		const revokedRow = overview.mcpTokens.find((t) => t.label === 'Token Cabut');
		await rl.postKoneksi(koneksiActions.revokeMcpToken, { tokenId: revokedRow!.id });

		const observedSql: string[] = [];
		let connectCount = 0;
		const trackedPool = {
			query: (...args: unknown[]) => {
				observedSql.push(String(args[0]));
				return (database.app.query as (...a: unknown[]) => Promise<unknown>)(...args);
			},
			connect: () => {
				connectCount += 1;
				return database.app.connect();
			}
		} as unknown as typeof database.app;

		const limits = { tokenLimit: 2, ipLimit: 50, invalidAuthIpLimit: 2, windowSeconds: 1 };
		const pepper = 'test-pepper';
		const clientIp = '198.51.100.42';

		const callHttp = (
			authHeader: string | null,
			bodyObj: Record<string, unknown>,
			onParse?: () => void
		) =>
			handleMcpHttpRequest(trackedPool, {
				authorizationHeader: authHeader,
				clientAddress: clientIp,
				rateLimitPepper: pepper,
				limits,
				parseBody: () => {
					onParse?.();
					return Promise.resolve(bodyObj);
				}
			});

		const r1 = await callHttp(`Bearer ${token1}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
		expect(r1.status).toBe(200);
		const r2 = await callHttp(`Bearer ${token1}`, {
			jsonrpc: '2.0',
			id: 2,
			method: 'tools/call',
			params: { name: 'list_products', arguments: {} }
		});
		expect(r2.status).toBe(200);

		const [t1Before] = await rl.run((db) =>
			db.select().from(workspaceMcpTokens).where(eq(workspaceMcpTokens.label, 'Token Satu'))
		);

		observedSql.length = 0;
		connectCount = 0;
		let bodyParsedOn429 = false;

		const limitedList = await callHttp(
			`Bearer ${token1}`,
			{ jsonrpc: '2.0', id: 3, method: 'tools/list' },
			() => {
				bodyParsedOn429 = true;
			}
		);
		expect(limitedList.status).toBe(429);
		expect(Number(limitedList.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
		expect((limitedList.body.error as { code: number }).code).toBe(-32029);

		const limitedTool = await callHttp(
			`Bearer ${token1}`,
			{
				jsonrpc: '2.0',
				id: 4,
				method: 'tools/call',
				params: { name: 'list_products', arguments: {} }
			},
			() => {
				bodyParsedOn429 = true;
			}
		);
		expect(limitedTool.status).toBe(429);
		expect(bodyParsedOn429).toBe(false);
		expect(connectCount).toBe(0);
		expect(observedSql.some((q) => q.includes('resolve_mcp_token'))).toBe(false);

		const [t1After] = await rl.run((db) =>
			db.select().from(workspaceMcpTokens).where(eq(workspaceMcpTokens.label, 'Token Satu'))
		);
		expect(t1After.lastUsedAt?.getTime()).toBe(t1Before.lastUsedAt?.getTime());

		const token2Ok = await callHttp(`Bearer ${token2}`, {
			jsonrpc: '2.0',
			id: 5,
			method: 'tools/call',
			params: { name: 'list_products', arguments: {} }
		});
		expect(token2Ok.status).toBe(200);

		const revokedRes = await callHttp(`Bearer ${tokenRevoked}`, {
			jsonrpc: '2.0',
			id: 6,
			method: 'tools/list'
		});
		expect(revokedRes.status).toBe(401);

		const badIp = '198.51.100.99';
		const callBadIp = (authHeader: string | null) =>
			handleMcpHttpRequest(trackedPool, {
				authorizationHeader: authHeader,
				clientAddress: badIp,
				rateLimitPepper: pepper,
				limits,
				parseBody: () => Promise.resolve({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
			});
		observedSql.length = 0;
		expect((await callBadIp('Bearer salah-format')).status).toBe(401);
		expect((await callBadIp('Bearer salah-format')).status).toBe(401);
		const spam429 = await callBadIp('Bearer salah-format');
		expect(spam429.status).toBe(429);
		expect(Number(spam429.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
		expect(observedSql.some((q) => q.includes('resolve_mcp_token'))).toBe(false);

		await new Promise((resolve) => setTimeout(resolve, 1200));
		const afterReset = await callHttp(`Bearer ${token1}`, {
			jsonrpc: '2.0',
			id: 7,
			method: 'tools/list'
		});
		expect(afterReset.status).toBe(200);
	});
});
