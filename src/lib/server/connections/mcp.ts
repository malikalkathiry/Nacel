import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { withWorkspace } from '../db/context.js';
import {
	getToolDefinition,
	isToolName,
	mcpReadOnlyToolNames,
	runTool,
	toolNames,
	type ToolName
} from '../agent/tools.js';

const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';

export const mcpTokenPattern = /^nmcp_[a-z2-7]{40}$/;
export const mcpScopes = ['read', 'propose'] as const;
export type McpScope = (typeof mcpScopes)[number];

export function newMcpToken() {
	const bytes = randomBytes(40);
	let body = '';
	for (const byte of bytes) body += alphabet[byte & 31];
	return `nmcp_${body}`;
}

export function hashMcpToken(token: string) {
	return createHash('sha256').update(token, 'utf8').digest('hex');
}

export type ResolvedMcpToken = {
	tokenId: string;
	workspaceId: string;
	userId: string;
	scope: McpScope;
};

export async function authenticateMcpBearer(
	pool: pg.Pool,
	authorizationHeader: string | null
): Promise<ResolvedMcpToken | null> {
	if (!authorizationHeader) return null;
	const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
	if (!match) return null;
	const raw = match[1];
	if (!mcpTokenPattern.test(raw)) return null;
	const hash = hashMcpToken(raw);
	const res = await pool.query<{
		token_id: string;
		workspace_id: string;
		user_id: string;
		scope: string;
	}>(`SELECT token_id, workspace_id, user_id, scope FROM resolve_mcp_token($1)`, [hash]);
	const row = res.rows[0];
	if (!row || (row.scope !== 'read' && row.scope !== 'propose')) return null;
	return {
		tokenId: row.token_id,
		workspaceId: row.workspace_id,
		userId: row.user_id,
		scope: row.scope
	};
}

export function allowedMcpTools(scope: McpScope): ToolName[] {
	return scope === 'read' ? [...mcpReadOnlyToolNames] : [...toolNames];
}

const jsonRpcRequestSchema = z
	.object({
		jsonrpc: z.literal('2.0'),
		id: z.union([z.string(), z.number(), z.null()]).optional(),
		method: z.string().trim().min(1).max(80),
		params: z.unknown().optional()
	})
	.strict();

const callToolParamsSchema = z
	.object({
		name: z.string().trim().min(1).max(80),
		arguments: z.unknown().optional()
	})
	.strict();

export async function handleMcpRpcRequest(
	pool: pg.Pool,
	auth: ResolvedMcpToken,
	rawBody: unknown
): Promise<{ status: number; body: Record<string, unknown> }> {
	const parsed = jsonRpcRequestSchema.safeParse(rawBody);
	if (!parsed.success) {
		return {
			status: 400,
			body: {
				jsonrpc: '2.0',
				id: null,
				error: { code: -32600, message: 'Permintaan JSON-RPC 2.0 tidak valid.' }
			}
		};
	}

	const { id = null, method, params } = parsed.data;

	if (method === 'initialize') {
		return {
			status: 200,
			body: {
				jsonrpc: '2.0',
				id,
				result: {
					protocolVersion: '2025-03-26',
					serverInfo: { name: 'nacel-mcp', version: '0.1.0' },
					capabilities: { tools: {} },
					scope: auth.scope
				}
			}
		};
	}

	if (method === 'tools/list') {
		return {
			status: 200,
			body: {
				jsonrpc: '2.0',
				id,
				result: {
					tools: allowedMcpTools(auth.scope).map((name) => getToolDefinition(name))
				}
			}
		};
	}

	if (method === 'tools/call') {
		const callParsed = callToolParamsSchema.safeParse(params ?? {});
		if (!callParsed.success) {
			return {
				status: 400,
				body: {
					jsonrpc: '2.0',
					id,
					error: { code: -32602, message: 'Parameter tools/call tidak valid.' }
				}
			};
		}
		const toolName = callParsed.data.name;
		if (!isToolName(toolName)) {
			return {
				status: 404,
				body: {
					jsonrpc: '2.0',
					id,
					error: { code: -32601, message: 'Tool tidak dikenal.' }
				}
			};
		}
		const allowed = new Set(allowedMcpTools(auth.scope));
		if (!allowed.has(toolName)) {
			return {
				status: 403,
				body: {
					jsonrpc: '2.0',
					id,
					error: {
						code: -32001,
						message: 'Cakupan token read-only tidak mengizinkan usulan perubahan.'
					}
				}
			};
		}

		const requestKey = id !== null && id !== undefined ? String(id) : crypto.randomUUID();
		const output = await withWorkspace(
			pool,
			{ workspaceId: auth.workspaceId, userId: auth.userId },
			(db) =>
				runTool(
					db,
					{
						workspaceId: auth.workspaceId,
						runId: null,
						mcpTokenId: auth.tokenId,
						mcpRequestId: requestKey
					},
					toolName,
					callParsed.data.arguments ?? {}
				)
		);

		return {
			status: 200,
			body: {
				jsonrpc: '2.0',
				id,
				result: {
					isError: !output.ok,
					content: [{ type: 'text', text: JSON.stringify(output) }],
					structuredContent: output
				}
			}
		};
	}

	return {
		status: 404,
		body: {
			jsonrpc: '2.0',
			id,
			error: { code: -32601, message: 'Metode MCP tidak dikenal.' }
		}
	};
}
