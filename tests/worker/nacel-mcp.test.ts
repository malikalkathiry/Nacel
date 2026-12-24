import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';

type Reply = { id: number; result?: Record<string, unknown>; error?: { code: number } };

async function withMcp(
	run: (ask: (message: object) => Promise<Reply>, seen: object[]) => Promise<void>
) {
	const seen: object[] = [];
	const web = createServer((request, response) => {
		let body = '';
		request.on('data', (chunk: Buffer) => (body += chunk.toString()));
		request.on('end', () => {
			seen.push({
				path: request.url,
				auth: request.headers.authorization,
				key: request.headers['x-nacel-tool-key'],
				body: JSON.parse(body) as unknown
			});
			response.setHeader('Content-Type', 'application/json');
			response.end(JSON.stringify({ ok: true, data: { x: 1 } }));
		});
	});
	await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve));
	const port = (web.address() as AddressInfo).port;
	const child = spawn(process.execPath, ['worker/nacel-mcp.ts'], {
		env: {
			PATH: process.env.PATH,
			NACEL_WEB_URL: `http://127.0.0.1:${port}`,
			NACEL_TOOL_KEY: 'kunci-uji',
			NACEL_RUN_TOKEN: `api-${'a'.repeat(40)}`
		},
		stdio: ['pipe', 'pipe', 'inherit']
	});
	const waiting = new Map<number, (reply: Reply) => void>();
	createInterface({ input: child.stdout }).on('line', (line) => {
		const reply = JSON.parse(line) as Reply;
		waiting.get(reply.id)?.(reply);
	});
	let nextId = 1;
	const ask = (message: object) =>
		new Promise<Reply>((resolve) => {
			const id = nextId++;
			waiting.set(id, resolve);
			child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...message })}\n`);
		});
	try {
		await run(ask, seen);
	} finally {
		child.kill();
		web.close();
	}
}

describe('server MCP nacel', () => {
	it('menyajikan daftar tool dan meneruskan panggilan dengan token run', async () => {
		await withMcp(async (ask, seen) => {
			const init = await ask({ method: 'initialize', params: { protocolVersion: '2025-06-18' } });
			expect(init.result).toMatchObject({ serverInfo: { name: 'nacel' } });

			const list = await ask({ method: 'tools/list' });
			const names = (list.result?.tools as { name: string }[]).map((tool) => tool.name);
			expect(names).toEqual(expect.arrayContaining(['get_agent_context', 'submit_proposal']));

			const call = await ask({
				method: 'tools/call',
				params: { name: 'list_products', arguments: { search: 'kopi' } }
			});
			expect(call.result?.isError).toBe(false);
			expect(seen).toEqual([
				{
					path: '/api/agent/tools/list_products',
					auth: `Bearer api-${'a'.repeat(40)}`,
					key: 'kunci-uji',
					body: { search: 'kopi' }
				}
			]);
		});
	});

	it('menolak tool yang tidak ada di daftar tanpa menghubungi Nacel', async () => {
		await withMcp(async (ask, seen) => {
			const call = await ask({
				method: 'tools/call',
				params: { name: 'hapus_semua', arguments: {} }
			});
			expect(call.result?.isError).toBe(true);
			expect(seen).toEqual([]);
		});
	});

	it('menjawab metode tak dikenal dengan galat JSON-RPC', async () => {
		await withMcp(async (ask) => {
			const reply = await ask({ method: 'tidak/ada' });
			expect(reply.error?.code).toBe(-32601);
		});
	});
});
