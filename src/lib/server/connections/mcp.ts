import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { checkRateLimit } from '../auth/service.js';
import { hashToken, hashWithPepper } from '../auth/tokens.js';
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
export const mcpRateLimits = {
	tokenLimit: 60,
	ipLimit: 240,
	invalidAuthIpLimit: 20,
	windowSeconds: 60
} as const;

export function newMcpToken() {
	const bytes = randomBytes(40);
	let body = '';
	for (const byte of bytes) body += alphabet[byte & 31];
	return `nmcp_${body}`;
}

export function hashMcpToken(token: string) {
	return hashToken(token);
}

export function extractMcpBearerToken(authorizationHeader: string | null): string | null {
	if (!authorizationHeader) return null;
	const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
	if (!match) return null;
	const raw = match[1];
	return mcpTokenPattern.test(raw) ? raw : null;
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
	const raw = extractMcpBearerToken(authorizationHeader);
	if (!raw) return null;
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

function jsonRpcErrorResponse(
	status: number,
	code: number,
	message: string,
	extraHeaders: Record<string, string> = {}
) {
	return {
		status,
		headers: { 'Cache-Control': 'no-store', ...extraHeaders },
		body: {
			jsonrpc: '2.0',
			id: null,
			error: { code, message }
		}
	};
}

export async function handleMcpHttpRequest(
	pool: pg.Pool,
	input: {
		authorizationHeader: string | null;
		clientAddress: string;
		rateLimitPepper: string;
		parseBody: () => Promise<unknown>;
		limits?: {
			tokenLimit?: number;
			ipLimit?: number;
			invalidAuthIpLimit?: number;
			windowSeconds?: number;
		};
	}
): Promise<{ status: number; headers: Record<string, string>; body: Record<string, unknown> }> {
	const limits = { ...mcpRateLimits, ...input.limits };
	const ipHash = hashWithPepper(input.clientAddress || 'unknown', input.rateLimitPepper);
	const rawToken = extractMcpBearerToken(input.authorizationHeader);

	if (!rawToken) {
		const invalidIpLimit = await checkRateLimit(pool, {
			scope: 'mcp-invalid-ip',
			keyHash: ipHash,
			limit: limits.invalidAuthIpLimit,
			windowSeconds: limits.windowSeconds
		});
		if (!invalidIpLimit.allowed) {
			return jsonRpcErrorResponse(429, -32029, 'Terlalu banyak permintaan MCP. Coba lagi nanti.', {
				'Retry-After': String(invalidIpLimit.retryAfter)
			});
		}
		return jsonRpcErrorResponse(401, -32000, 'Token MCP tidak valid atau sudah dicabut.');
	}

	const preAuthRules = [
		{ scope: 'mcp-ip', keyHash: ipHash, limit: limits.ipLimit },
		{ scope: 'mcp-token', keyHash: hashMcpToken(rawToken), limit: limits.tokenLimit }
	];
	for (const rule of preAuthRules) {
		const check = await checkRateLimit(pool, {
			scope: rule.scope,
			keyHash: rule.keyHash,
			limit: rule.limit,
			windowSeconds: limits.windowSeconds
		});
		if (!check.allowed) {
			return jsonRpcErrorResponse(429, -32029, 'Terlalu banyak permintaan MCP. Coba lagi nanti.', {
				'Retry-After': String(check.retryAfter)
			});
		}
	}

	const auth = await authenticateMcpBearer(pool, input.authorizationHeader);
	if (!auth) {
		return jsonRpcErrorResponse(401, -32000, 'Token MCP tidak valid atau sudah dicabut.');
	}

	let rawBody: unknown;
	try {
		rawBody = await input.parseBody();
	} catch {
		return jsonRpcErrorResponse(400, -32700, 'Body JSON tidak valid.');
	}

	const reply = await handleMcpRpcRequest(pool, auth, rawBody);
	return {
		status: reply.status,
		headers: { 'Cache-Control': 'no-store' },
		body: reply.body
	};
}
