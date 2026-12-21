import { describe, expect, it } from 'vitest';
import { handle } from '../../src/hooks.server.js';

function event(headers: Record<string, string>) {
	const request = new Request('https://nacel.test/api/mcp', { method: 'POST', headers });
	return {
		request,
		url: new URL(request.url),
		cookies: { get: () => undefined, set() {}, delete() {} },
		locals: {}
	} as never;
}

const resolved = () => Promise.resolve(new Response('ok'));

describe('/api/mcp request guard', () => {
	it('accepts a token-only request without an Origin header', async () => {
		const response = await handle({ event: event({}), resolve: resolved } as never);
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
	});

	it('rejects a browser request carrying Origin or cookies', async () => {
		await expect(
			handle({ event: event({ origin: 'https://evil.test' }), resolve: resolved } as never)
		).rejects.toMatchObject({ status: 403 });
		await expect(
			handle({ event: event({ cookie: 'a=b' }), resolve: resolved } as never)
		).rejects.toMatchObject({ status: 403 });
	});
});
