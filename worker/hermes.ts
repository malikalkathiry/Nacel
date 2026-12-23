// Diadaptasi dari ../HECTIC/web/src/lib/server/hermes.ts (kode milik pemilik yang sama): POST SSE ke API Hermes, header X-Hermes-Session-Id, baca sampai [DONE].
// Perbedaan: teks dialirkan lewat callback, usage dibaca, token run dikirim sebagai id sesi.
export type HermesContentPart =
	{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export type HermesMessage = {
	role: 'system' | 'user' | 'assistant';
	content: string | HermesContentPart[];
};

export type HermesConfig = { url: string; apiKey: string; portCookie?: string };

export type HermesResult = { text: string; tokensIn: number | null; tokensOut: number | null };

export class HermesHttpError extends Error {
	readonly status: number;

	constructor(status: number) {
		super(`Hermes HTTP ${status}`);
		this.status = status;
	}
}

export type HermesClient = (input: {
	messages: HermesMessage[];
	sessionToken: string;
	signal: AbortSignal;
	onText: (chunk: string) => void;
}) => Promise<HermesResult>;

type StreamChunk = {
	choices?: { delta?: { content?: string } }[];
	usage?: { prompt_tokens?: number; completion_tokens?: number };
};

export function createHermesClient(config: HermesConfig): HermesClient {
	return async ({ messages, sessionToken, signal, onText }) => {
		const headers: Record<string, string> = {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${config.apiKey}`,
			'X-Hermes-Session-Id': sessionToken
		};
		if (config.portCookie) headers.Cookie = `__Host-instabox_port_auth=${config.portCookie}`;

		const response = await fetch(config.url, {
			method: 'POST',
			headers,
			body: JSON.stringify({ model: 'hermes-agent', stream: true, messages }),
			signal
		});
		if (!response.ok || !response.body) throw new HermesHttpError(response.status);

		const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
		let buffer = '';
		let event = '';
		let text = '';
		let previous = '';
		let tokensIn: number | null = null;
		let tokensOut: number | null = null;
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += value;
			let newline: number;
			while ((newline = buffer.indexOf('\n')) >= 0) {
				const line = buffer.slice(0, newline).trim();
				buffer = buffer.slice(newline + 1);
				if (line.startsWith('event:')) {
					event = line.slice(6).trim();
					continue;
				}
				if (!line.startsWith('data:')) continue;
				const data = line.slice(5).trim();
				if (data === '[DONE]') return { text: text.trim() ? text : previous, tokensIn, tokensOut };
				const chunk = JSON.parse(data) as StreamChunk;
				if (chunk.usage) {
					tokensIn = chunk.usage.prompt_tokens ?? tokensIn;
					tokensOut = chunk.usage.completion_tokens ?? tokensOut;
				}
				const content = chunk.choices?.[0]?.delta?.content ?? '';
				if (event === 'hermes.tool.progress') {
					if (text.trim()) previous = text;
					text = '';
				} else if (content) {
					text += content;
					onText(content);
				}
				event = '';
			}
		}
		throw new Error('stream Hermes terputus sebelum [DONE]');
	};
}
