import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStudioOpsJsonSchema } from '../src/lib/studio/scene.ts';

const outPath = join(
	dirname(fileURLToPath(import.meta.url)),
	'..',
	'hermes',
	'plugins',
	'nacel-tools',
	'studio_ops_schema.json'
);

await writeFile(outPath, JSON.stringify(buildStudioOpsJsonSchema(), null, 2) + '\n', 'utf8');
