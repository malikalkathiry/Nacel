import {
	KonvaRenderError,
	renderSceneToPng,
	STUDIO_WORKER_LIMITS,
	type SceneImageAsset
} from './konva-render.ts';

type ChildRequest = {
	scene: unknown;
	images: [string, { mime: string; bytesBase64: string }][];
	timeoutMs?: number;
	fontsDir?: string;
};

function replyAndExit(payload: unknown, code: number): never {
	if (typeof process.send === 'function') {
		process.send(payload, undefined, undefined, () => {
			process.exit(code);
		});
		setTimeout(() => process.exit(code), 500).unref();
	} else {
		process.exit(code);
	}
	return undefined as never;
}

async function readStdin(): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) {
		chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
	}
	return Buffer.concat(chunks).toString('utf8');
}

async function main() {
	const maxRssMb = Number(process.env.NACEL_KONVA_MAX_RSS_MB ?? STUDIO_WORKER_LIMITS.maxRssMb);
	const raw = await readStdin();
	const payload = JSON.parse(raw) as ChildRequest;
	const images = new Map<string, SceneImageAsset>(
		payload.images.map(([id, item]) => [
			id,
			{ mime: item.mime, bytes: Buffer.from(item.bytesBase64, 'base64') }
		])
	);
	const png = await renderSceneToPng(payload.scene, {
		images,
		timeoutMs: payload.timeoutMs,
		fontsDir: payload.fontsDir
	});
	if (Number.isFinite(maxRssMb) && process.memoryUsage().rss > maxRssMb * 1024 * 1024) {
		throw new KonvaRenderError('konva_memori');
	}
	replyAndExit({ ok: true, pngBase64: png.toString('base64') }, 0);
}

main().catch((error: unknown) => {
	if (error instanceof KonvaRenderError) {
		replyAndExit({ ok: false, code: error.code, message: error.message }, 1);
	}
	replyAndExit(
		{
			ok: false,
			code: 'konva_gagal',
			message: error instanceof Error ? error.message : 'konva_gagal'
		},
		1
	);
});
