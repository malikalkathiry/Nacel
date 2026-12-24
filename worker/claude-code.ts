import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
	HermesProviderError,
	type HermesClient,
	type HermesContentPart,
	type HermesMessage
} from './hermes.ts';

export type ClaudeCodeConfig = {
	claudeBin: string;
	pluginDir: string;
	mcpScript: string;
	webUrl: string;
	toolKey: string;
	maxTurns?: number;
};

type InputBlock =
	| { type: 'text'; text: string }
	| { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };

type StreamLine = {
	type?: string;
	event?: { type?: string; delta?: { type?: string; text?: string } };
	subtype?: string;
	is_error?: boolean;
	result?: string;
	api_error_status?: number | null;
	usage?: {
		input_tokens?: number;
		output_tokens?: number;
		cache_creation_input_tokens?: number;
		cache_read_input_tokens?: number;
	};
};

const stderrTailChars = 2000;
const limitWords = /limit|quota|overloaded|429|529/i;

const textOf = (content: string | HermesContentPart[]) =>
	typeof content === 'string'
		? content
		: content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');

function blockOf(part: HermesContentPart): InputBlock | null {
	if (part.type === 'text') return { type: 'text', text: part.text };
	const image = /^data:([^;]+);base64,(.+)$/s.exec(part.image_url.url);
	return image
		? { type: 'image', source: { type: 'base64', media_type: image[1], data: image[2] } }
		: null;
}

export function toClaudeInput(messages: HermesMessage[]) {
	const system = messages
		.filter((message) => message.role === 'system')
		.map((message) => textOf(message.content))
		.join('\n\n');
	const turns = messages.filter((message) => message.role !== 'system');
	const last = turns.at(-1);
	const blocks: InputBlock[] = [];
	if (turns.length > 1) {
		const earlier = turns
			.slice(0, -1)
			.map((turn) => `${turn.role === 'assistant' ? 'Agen' : 'Pengguna'}: ${textOf(turn.content)}`);
		blocks.push({
			type: 'text',
			text: `Riwayat percakapan sebelumnya:\n${earlier.join('\n')}\n\nPesan terbaru:`
		});
	}
	const parts =
		typeof last?.content === 'string'
			? [{ type: 'text' as const, text: last.content }]
			: (last?.content ?? []);
	for (const part of parts) {
		const block = blockOf(part);
		if (block) blocks.push(block);
	}
	return { system, blocks };
}

export function createClaudeCodeClient(config: ClaudeCodeConfig): HermesClient {
	return ({ messages, sessionToken, signal, onText }) =>
		new Promise((resolve, reject) => {
			const { system, blocks } = toClaudeInput(messages);
			const mcpConfig = {
				mcpServers: {
					nacel: {
						command: process.execPath,
						args: [config.mcpScript],
						env: {
							NACEL_WEB_URL: config.webUrl,
							NACEL_TOOL_KEY: config.toolKey,
							NACEL_RUN_TOKEN: sessionToken
						}
					}
				}
			};
			const child = spawn(
				config.claudeBin,
				[
					'-p',
					'--input-format',
					'stream-json',
					'--output-format',
					'stream-json',
					'--verbose',
					'--include-partial-messages',
					'--system-prompt',
					system,
					'--plugin-dir',
					config.pluginDir,
					'--settings',
					join(config.pluginDir, 'settings.json'),
					'--tools',
					'Skill',
					'--strict-mcp-config',
					'--mcp-config',
					JSON.stringify(mcpConfig),
					'--max-turns',
					String(config.maxTurns ?? 30)
				],
				{
					cwd: config.pluginDir,
					env: { PATH: process.env.PATH, HOME: process.env.HOME },
					stdio: ['pipe', 'pipe', 'pipe']
				}
			);

			let final: StreamLine | null = null;
			let stderrTail = '';
			const stop = () => child.kill('SIGTERM');
			signal.addEventListener('abort', stop, { once: true });
			if (signal.aborted) stop();

			child.stderr.on('data', (chunk: Buffer) => {
				stderrTail = (stderrTail + chunk.toString()).slice(-stderrTailChars);
			});
			createInterface({ input: child.stdout }).on('line', (line) => {
				let event: StreamLine;
				try {
					event = JSON.parse(line) as StreamLine;
				} catch {
					return;
				}
				const delta = event.event?.delta;
				if (event.type === 'stream_event' && delta?.type === 'text_delta' && delta.text) {
					onText(delta.text);
				} else if (event.type === 'result') {
					final = event;
				}
			});
			child.on('error', reject);
			child.on('close', (code) => {
				signal.removeEventListener('abort', stop);
				if (signal.aborted) return reject(new Error('run dibatalkan'));
				if (!final) {
					return reject(
						new Error(`claude berhenti tanpa hasil (kode ${code}): ${stderrTail.trim()}`)
					);
				}
				const usage = final.usage;
				const tokensIn =
					(usage?.input_tokens ?? 0) +
					(usage?.cache_creation_input_tokens ?? 0) +
					(usage?.cache_read_input_tokens ?? 0);
				const tokensOut = usage?.output_tokens ?? 0;
				const text = final.result ?? '';
				if (final.is_error) {
					const status = final.api_error_status ?? (limitWords.test(text) ? 429 : 0);
					return reject(
						new HermesProviderError(status ? `HTTP ${status} ${text}` : text, tokensIn, tokensOut)
					);
				}
				resolve({ text, tokensIn, tokensOut });
			});

			child.stdin.end(
				`${JSON.stringify({ type: 'user', message: { role: 'user', content: blocks } })}\n`
			);
		});
}
