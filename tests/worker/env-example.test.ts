import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const documented = new Set(
	[...read('.env.example').matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((match) => match[1])
);

const internal = new Set(['NACEL_RUN_TOKEN', 'NACEL_NEW_PASSWORD', 'LANG', 'PORT']);

const keysIn = (file: string, pattern: RegExp) =>
	[...read(file).matchAll(pattern)].map((match) => match[1]).filter((key) => !internal.has(key));

describe('docs/deploy.md', () => {
	it('dihubungkan dari README sebagai daftar variabel lengkap', () => {
		expect(read('README.md')).toContain('docs/deploy.md');
	});

	it('menyebut setiap variabel yang tercantum di .env.example', () => {
		const doc = read('docs/deploy.md');
		expect([...documented].filter((key) => !doc.includes(`\`${key}\``))).toEqual([]);
	});
});

describe('.env.example', () => {
	it('memuat setiap variabel yang dibaca web', () => {
		const keys = keysIn('src/env.ts', /^\s*([A-Z][A-Z0-9_]+):\s*\{\s*schema/gm);
		expect(keys.filter((key) => !documented.has(key))).toEqual([]);
	});

	it.each([
		'worker/index.ts',
		'worker/marketplace.ts',
		'worker/nacel-mcp.ts',
		'worker/konva-child.ts'
	])('memuat setiap variabel yang dibaca %s', (file) => {
		const keys = [
			...keysIn(file, /process\.env\.([A-Z][A-Z0-9_]+)/g),
			...keysIn(file, /required\('([A-Z][A-Z0-9_]+)'\)/g)
		];
		expect(keys.filter((key) => !documented.has(key))).toEqual([]);
	});
});
