import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);

describe('titik masuk worker di Node tanpa transpilasi', () => {
	it.each(['worker/index.ts', 'worker/nacel-mcp.ts'])('%s bisa dimuat', async (entry) => {
		const result = await run(process.execPath, [
			'--input-type=module',
			'-e',
			`await import('./${entry}')`
		]).catch((error: { stderr?: string }) => ({ stderr: error.stderr ?? 'gagal', failed: true }));
		expect('failed' in result ? result.stderr : '').toBe('');
	});
});
