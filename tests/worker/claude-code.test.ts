import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createClaudeCodeClient, toClaudeInput } from '../../worker/claude-code.ts';
import { classifyProviderFailure, HermesProviderError } from '../../worker/hermes.ts';

function fakeClaude(script: string) {
	const dir = mkdtempSync(join(tmpdir(), 'fake-claude-'));
	const bin = join(dir, 'claude');
	writeFileSync(bin, `#!/usr/bin/env node\n${script}`);
	chmodSync(bin, 0o755);
	return bin;
}

const echoScript = `
let input = '';
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', () => {
	const out = (value) => console.log(JSON.stringify(value));
	out({ type: 'system', subtype: 'init' });
	out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Ha' } } });
	out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'lo' } } });
	out({ type: 'result', subtype: 'success', is_error: false,
		result: JSON.stringify({ argv: process.argv.slice(2), input: JSON.parse(input) }),
		usage: { input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 7 } });
});
`;

const base = {
	pluginDir: '/tmp',
	mcpScript: '/srv/nacel-mcp.ts',
	webUrl: 'https://nacel.test',
	toolKey: 'kunci'
};

const run = (client: ReturnType<typeof createClaudeCodeClient>, chunks: string[] = []) =>
	client({
		messages: [
			{ role: 'system', content: 'SISTEM' },
			{ role: 'user', content: 'halo' },
			{ role: 'assistant', content: 'hai' },
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'lihat ini' },
					{ type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }
				]
			}
		],
		sessionToken: `api-${'a'.repeat(40)}`,
		signal: new AbortController().signal,
		onText: (chunk) => chunks.push(chunk)
	});

describe('klien Claude Code', () => {
	it('mengalirkan teks, menjumlahkan token, dan memakai flag pengaman', async () => {
		const chunks: string[] = [];
		const result = await run(
			createClaudeCodeClient({ ...base, claudeBin: fakeClaude(echoScript) }),
			chunks
		);
		expect(chunks).toEqual(['Ha', 'lo']);
		expect(result.tokensIn).toBe(17);
		expect(result.tokensOut).toBe(7);
		const echoed = JSON.parse(result.text) as {
			argv: string[];
			input: { message: { content: unknown[] } };
		};
		const flag = (name: string) => echoed.argv[echoed.argv.indexOf(name) + 1];
		expect(flag('--tools')).toBe('Skill');
		expect(echoed.argv).toContain('--strict-mcp-config');
		expect(flag('--system-prompt')).toBe('SISTEM');
		expect(flag('--settings')).toBe('/tmp/settings.json');
		const mcp = JSON.parse(flag('--mcp-config')) as {
			mcpServers: { nacel: { env: Record<string, string> } };
		};
		expect(mcp.mcpServers.nacel.env).toEqual({
			NACEL_WEB_URL: 'https://nacel.test',
			NACEL_TOOL_KEY: 'kunci',
			NACEL_RUN_TOKEN: `api-${'a'.repeat(40)}`
		});
		expect(echoed.input.message.content).toEqual([
			{
				type: 'text',
				text: 'Riwayat percakapan sebelumnya:\nPengguna: halo\nAgen: hai\n\nPesan terbaru:'
			},
			{ type: 'text', text: 'lihat ini' },
			{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }
		]);
	});

	it('mengubah hasil galat batas pemakaian menjadi galat penyedia yang membuka sirkuit', async () => {
		const bin = fakeClaude(`
process.stdin.resume();
process.stdin.on('end', () => console.log(JSON.stringify({ type: 'result', is_error: true, result: "You've hit your usage limit", usage: { output_tokens: 1 } })));
`);
		const error = await run(createClaudeCodeClient({ ...base, claudeBin: bin })).catch(
			(e: unknown) => e
		);
		expect(error).toBeInstanceOf(HermesProviderError);
		expect(classifyProviderFailure((error as HermesProviderError).detail)).toEqual({
			code: 'penyedia_penuh',
			circuit: true
		});
	});

	it('gagal jelas bila proses berhenti tanpa hasil', async () => {
		const bin = fakeClaude("console.error('belum login'); process.exit(1);");
		await expect(run(createClaudeCodeClient({ ...base, claudeBin: bin }))).rejects.toThrow(
			/tanpa hasil \(kode 1\): belum login/
		);
	});

	it('menghentikan proses saat dibatalkan', async () => {
		const bin = fakeClaude('setTimeout(() => {}, 60000); process.stdin.resume();');
		const controller = new AbortController();
		const pending = createClaudeCodeClient({ ...base, claudeBin: bin })({
			messages: [{ role: 'user', content: 'x' }],
			sessionToken: 't',
			signal: controller.signal,
			onText: () => undefined
		});
		setTimeout(() => controller.abort(), 150);
		await expect(pending).rejects.toThrow('run dibatalkan');
	});
});

describe('toClaudeInput', () => {
	it('satu pesan pengguna tanpa riwayat tidak menambah blok riwayat', () => {
		expect(toClaudeInput([{ role: 'user', content: 'tes' }]).blocks).toEqual([
			{ type: 'text', text: 'tes' }
		]);
	});
});
