import { describe, expect, it } from 'vitest';
import { classifyProviderFailure } from '../../worker/hermes.ts';

describe('klasifikasi galat penyedia', () => {
	it.each([
		['HTTP 402: Insufficient credits', 'penyedia_habis', true],
		['Billing or credits exhausted: HTTP 402: PAYG spending limit reached', 'penyedia_habis', true],
		['You exceeded your current quota, please check your plan', 'penyedia_habis', true],
		['insufficient_quota', 'penyedia_habis', true],
		['HTTP 403: insufficient permissions', 'penyedia_galat', false],
		['HTTP 429: Too many requests', 'penyedia_penuh', true],
		['Rate limited after 3 retries', 'penyedia_penuh', true],
		['HTTP 500: internal error', 'penyedia_galat', true],
		['HTTP 503: upstream unavailable', 'penyedia_galat', true],
		['HTTP 400: context window exceeded', 'penyedia_galat', false],
		['HTTP 401: invalid api key', 'penyedia_galat', false],
		['Hermes can not reach the model provider', 'penyedia_galat', false],
		['', 'penyedia_galat', false]
	])('%s', (detail, code, circuit) => {
		expect(classifyProviderFailure(detail)).toEqual({ code, circuit });
	});
});
