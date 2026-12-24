import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

export type NacelTool = { name: string; description: string; inputSchema: Record<string, unknown> };

export type NacelMcpConfig = {
	webUrl: string;
	toolKey: string;
	runToken: string;
	tools: NacelTool[];
};

type RpcRequest = { id?: number | string; method: string; params?: Record<string, unknown> };

const callTimeoutMs = 20_000;

async function callNacelTool(config: NacelMcpConfig, name: string, args: unknown) {
	const response = await fetch(`${config.webUrl}/api/agent/tools/${name}`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${config.runToken}`,
			'X-Nacel-Tool-Key': config.toolKey
		},
		body: JSON.stringify(args ?? {}),
		signal: AbortSignal.timeout(callTimeoutMs)
	}).catch(() => null);
	if (!response) return { ok: false, error: 'Nacel tidak dapat dihubungi' };
	const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
	if (!payload || typeof payload !== 'object') {
		return { ok: false, error: `Nacel menolak panggilan (HTTP ${response.status})` };
	}
	return payload;
}

export async function handleRpc(config: NacelMcpConfig, request: RpcRequest) {
	const reply = (result: unknown) => ({ jsonrpc: '2.0', id: request.id, result });
	switch (request.method) {
		case 'initialize':
			return reply({
				protocolVersion: request.params?.protocolVersion ?? '2025-06-18',
				capabilities: { tools: {} },
				serverInfo: { name: 'nacel', version: '0.1.0' }
			});
		case 'ping':
			return reply({});
		case 'tools/list':
			return reply({ tools: config.tools });
		case 'tools/call': {
			const requested = request.params?.name;
			const name = typeof requested === 'string' ? requested : '';
			if (!config.tools.some((tool) => tool.name === name)) {
				return reply({
					content: [
						{ type: 'text', text: JSON.stringify({ ok: false, error: 'tool tidak dikenal' }) }
					],
					isError: true
				});
			}
			const payload = await callNacelTool(config, name, request.params?.arguments);
			return reply({
				content: [{ type: 'text', text: JSON.stringify(payload) }],
				isError: payload.ok !== true
			});
		}
		default:
			if (request.id === undefined) return null;
			return {
				jsonrpc: '2.0',
				id: request.id,
				error: { code: -32601, message: `metode tidak dikenal: ${request.method}` }
			};
	}
}

if (import.meta.main) {
	const required = (name: string) => {
		const value = process.env[name];
		if (!value) throw new Error(`${name} belum diisi`);
		return value;
	};
	const config: NacelMcpConfig = {
		webUrl: required('NACEL_WEB_URL').replace(/\/$/, ''),
		toolKey: required('NACEL_TOOL_KEY'),
		runToken: required('NACEL_RUN_TOKEN'),
		tools: JSON.parse(
			readFileSync(new URL('../claude-agent/tools.json', import.meta.url), 'utf8')
		) as NacelTool[]
	};
	createInterface({ input: process.stdin }).on('line', (line) => {
		let request: RpcRequest;
		try {
			request = JSON.parse(line) as RpcRequest;
		} catch {
			return;
		}
		void handleRpc(config, request).then((response) => {
			if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
		});
	});
}
