import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { STUDIO_FONT_FILES } from '../../src/lib/studio/fonts.ts';
import {
	computeImageBox,
	computeShapeSpec,
	computeTextConfig
} from '../../src/lib/studio/konva-scene.ts';
import { STUDIO_LIMITS, STUDIO_SHAPE_TYPES, type StudioScene } from '../../src/lib/studio/scene.ts';
import { renderSceneToPng } from '../../worker/konva-render.ts';

const PARITY_TOLERANCE = {
	solidChannelMaxDiff: 2,
	overallMeanRgbMaxDiff: 4.0,
	edgeAaPixelDeltaThreshold: 24,
	maxAaMismatchFraction: 0.06
} as const;

const ROOT = resolve(import.meta.dirname, '..', '..');
const BROWSER_CANDIDATES = [
	process.env.CHROME_BIN,
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/usr/bin/google-chrome',
	'/usr/bin/brave',
	'/usr/bin/brave-browser'
].filter((candidate): candidate is string => Boolean(candidate && existsSync(candidate)));

const browserBin = BROWSER_CANDIDATES[0] ?? null;

async function decodeRgba(png: Buffer) {
	const img = await loadImage(png);
	const canvas = createCanvas(img.width, img.height);
	const ctx = canvas.getContext('2d');
	ctx.drawImage(img, 0, 0);
	const imageData = ctx.getImageData(0, 0, img.width, img.height);
	return { width: img.width, height: img.height, data: imageData.data };
}

function pixelAt(
	img: { width: number; data: Uint8ClampedArray },
	x: number,
	y: number
): [number, number, number, number] {
	const offset = (y * img.width + x) * 4;
	return [img.data[offset], img.data[offset + 1], img.data[offset + 2], img.data[offset + 3]];
}

function buildTestRasterPng(): Buffer {
	const canvas = createCanvas(200, 120);
	const ctx = canvas.getContext('2d');
	ctx.fillStyle = '#2E6F40';
	ctx.fillRect(0, 0, 200, 120);
	ctx.fillStyle = '#FACC15';
	ctx.fillRect(50, 25, 100, 70);
	return canvas.toBuffer('image/png');
}

function createParityScene(imageId: string): StudioScene {
	return {
		schemaVersion: 1,
		width: STUDIO_LIMITS.minWidth,
		height: STUDIO_LIMITS.minHeight,
		background: { color: '#F6F1E7' },
		layers: [
			{
				id: '11111111-1111-4111-8111-111111111101',
				type: 'shape',
				shape: 'rect',
				x: 32,
				y: 32,
				width: 180,
				height: 110,
				rotation: 0,
				opacity: 1,
				locked: false,
				visible: true,
				fill: '#B3261E',
				stroke: null,
				strokeWidth: 0,
				cornerRadius: 0
			},
			{
				id: '11111111-1111-4111-8111-111111111102',
				type: 'shape',
				shape: 'ellipse',
				x: 248,
				y: 32,
				width: 120,
				height: 110,
				rotation: 0,
				opacity: 1,
				locked: false,
				visible: true,
				fill: '#1D4ED8',
				stroke: null,
				strokeWidth: 0,
				cornerRadius: 0
			},
			{
				id: '11111111-1111-4111-8111-111111111103',
				type: 'image',
				x: 32,
				y: 170,
				width: 220,
				height: 130,
				rotation: 0,
				opacity: 1,
				locked: false,
				visible: true,
				fileId: imageId,
				fit: 'cover',
				cornerRadius: 24
			},
			{
				id: '11111111-1111-4111-8111-111111111104',
				type: 'text',
				x: 32,
				y: 330,
				width: 440,
				height: 120,
				rotation: 0,
				opacity: 1,
				locked: false,
				visible: true,
				text: 'PROMO NACEL 2026',
				fontFamily: 'Plus Jakarta Sans',
				fontSize: 42,
				fontWeight: 700,
				fill: '#1B1B1B',
				align: 'left',
				lineHeight: 1.2,
				letterSpacing: 0
			}
		]
	};
}

async function renderSceneInBrowser(
	binPath: string,
	scene: StudioScene,
	imageBytes: Buffer,
	imageId: string
): Promise<Buffer> {
	const konvaJs = await readFile(resolve(ROOT, 'node_modules/konva/konva.min.js'), 'utf8');
	const fontCss = await readFile(resolve(ROOT, 'src/lib/studio/fonts.css'), 'utf8');
	const fontMap = new Map<string, Buffer>();
	for (const spec of STUDIO_FONT_FILES) {
		fontMap.set(`/fonts/${spec.file}`, await readFile(resolve(ROOT, 'static/fonts', spec.file)));
	}

	const serializedScene = JSON.stringify(scene);
	const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>${fontCss}</style>
<script src="/konva.min.js"></script>
</head>
<body>
<div id="stage"></div>
<script>
window.__renderParity = async function () {
	const scene = ${serializedScene};
	await document.fonts.ready;
	const loadedImg = await new Promise((resolveImg, rejectImg) => {
		const img = new Image();
		img.onload = () => resolveImg(img);
		img.onerror = rejectImg;
		img.src = '/asset/${imageId}.png';
	});
	const stage = new Konva.Stage({ container: 'stage', width: scene.width, height: scene.height });
	const bgLayer = new Konva.Layer({ listening: false });
	bgLayer.add(new Konva.Rect({ x: 0, y: 0, width: scene.width, height: scene.height, fill: scene.background.color }));
	stage.add(bgLayer);
	const layer = new Konva.Layer({ listening: false });
	for (const item of scene.layers) {
		if (!item.visible) continue;
		if (item.type === 'shape' && item.shape === 'rect') {
			layer.add(new Konva.Rect({
				x: item.x,
				y: item.y,
				width: item.width,
				height: item.height,
				fill: item.fill,
				cornerRadius: item.cornerRadius
			}));
		} else if (item.type === 'shape' && item.shape === 'ellipse') {
			layer.add(new Konva.Ellipse({
				x: item.x + item.width / 2,
				y: item.y + item.height / 2,
				radiusX: item.width / 2,
				radiusY: item.height / 2,
				fill: item.fill
			}));
		} else if (item.type === 'image') {
			const group = new Konva.Group({
				x: item.x,
				y: item.y,
				width: item.width,
				height: item.height,
				clipFunc: (ctx) => {
					const r = Math.min(item.cornerRadius, item.width / 2, item.height / 2);
					ctx.beginPath();
					ctx.moveTo(r, 0);
					ctx.lineTo(item.width - r, 0);
					ctx.quadraticCurveTo(item.width, 0, item.width, r);
					ctx.lineTo(item.width, item.height - r);
					ctx.quadraticCurveTo(item.width, item.height, item.width - r, item.height);
					ctx.lineTo(r, item.height);
					ctx.quadraticCurveTo(0, item.height, 0, item.height - r);
					ctx.lineTo(0, r);
					ctx.quadraticCurveTo(0, 0, r, 0);
					ctx.closePath();
				}
			});
			const scale = Math.max(item.width / loadedImg.width, item.height / loadedImg.height);
			const drawWidth = loadedImg.width * scale;
			const drawHeight = loadedImg.height * scale;
			group.add(new Konva.Image({
				image: loadedImg,
				x: (item.width - drawWidth) / 2,
				y: (item.height - drawHeight) / 2,
				width: drawWidth,
				height: drawHeight
			}));
			layer.add(group);
		} else if (item.type === 'text') {
			layer.add(new Konva.Text({
				x: item.x,
				y: item.y,
				width: item.width,
				height: item.height,
				text: item.text,
				fontFamily: item.fontFamily,
				fontSize: item.fontSize,
				fontStyle: item.fontWeight >= 700 ? 'bold' : 'normal',
				fill: item.fill,
				align: item.align,
				lineHeight: item.lineHeight,
				letterSpacing: item.letterSpacing,
				wrap: 'word'
			}));
		}
	}
	stage.add(layer);
	stage.draw();
	return stage.toDataURL({ pixelRatio: 1 });
};
</script>
</body>
</html>`;

	const server = createServer((req, res) => {
		const url = req.url ?? '/';
		if (url === '/render.html') {
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
			res.end(html);
			return;
		}
		if (url === '/konva.min.js') {
			res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
			res.end(konvaJs);
			return;
		}
		if (url === `/asset/${imageId}.png`) {
			res.writeHead(200, { 'content-type': 'image/png' });
			res.end(imageBytes);
			return;
		}
		const fontBuf = fontMap.get(url);
		if (fontBuf) {
			res.writeHead(200, { 'content-type': 'font/ttf' });
			res.end(fontBuf);
			return;
		}
		res.writeHead(404);
		res.end();
	});

	await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
	const addr = server.address();
	if (!addr || typeof addr === 'string') {
		server.close();
		throw new Error('Port server gagal dibuka');
	}
	const baseUrl = `http://127.0.0.1:${addr.port}`;
	const userDataDir = await mkdtemp(join(tmpdir(), 'nacel-parity-'));

	const proc = spawn(
		binPath,
		[
			'--headless=new',
			'--no-sandbox',
			'--disable-gpu',
			'--disable-dev-shm-usage',
			'--remote-debugging-port=0',
			`--user-data-dir=${userDataDir}`,
			'about:blank'
		],
		{ stdio: ['ignore', 'ignore', 'pipe'] }
	);

	try {
		const cdpUrl = await new Promise<string>((resolveCdp, rejectCdp) => {
			const timeout = setTimeout(() => rejectCdp(new Error('Browser CDP timeout')), 10000);
			let stderrBuf = '';
			proc.stderr.on('data', (chunk: Buffer) => {
				stderrBuf += chunk.toString('utf8');
				const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrBuf);
				if (match) {
					clearTimeout(timeout);
					resolveCdp(match[1]);
				}
			});
			proc.once('exit', (code) => {
				clearTimeout(timeout);
				rejectCdp(new Error(`Browser keluar lebih awal (${code}): ${stderrBuf}`));
			});
		});

		const browserUrl = new URL(cdpUrl);
		const listRes = await fetch(`http://127.0.0.1:${browserUrl.port}/json/list`);
		const pages = (await listRes.json()) as { type: string; webSocketDebuggerUrl: string }[];
		const pageTarget = pages.find((p) => p.type === 'page') ?? pages[0];
		if (!pageTarget?.webSocketDebuggerUrl) {
			throw new Error('Target halaman browser tidak ditemukan');
		}

		const dataUrl = await new Promise<string>((resolveEval, rejectEval) => {
			const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
			const timeout = setTimeout(() => {
				ws.close();
				rejectEval(new Error('Evaluasi Konva browser timeout'));
			}, 10000);
			ws.addEventListener('open', () => {
				ws.send(JSON.stringify({ id: 1, method: 'Page.enable' }));
				ws.send(
					JSON.stringify({
						id: 2,
						method: 'Page.navigate',
						params: { url: `${baseUrl}/render.html` }
					})
				);
			});
			ws.addEventListener('message', (event) => {
				const raw = typeof event.data === 'string' ? event.data : String(event.data);
				const msg = JSON.parse(raw) as {
					id?: number;
					method?: string;
					error?: { message?: string };
					result?: {
						result?: { value?: string };
						exceptionDetails?: { text?: string; exception?: { description?: string } };
					};
				};
				if (msg.method === 'Page.loadEventFired') {
					ws.send(
						JSON.stringify({
							id: 3,
							method: 'Runtime.evaluate',
							params: {
								expression: 'window.__renderParity()',
								awaitPromise: true,
								returnByValue: true
							}
						})
					);
					return;
				}
				if (msg.id !== 3) return;
				clearTimeout(timeout);
				ws.close();
				if (msg.error) {
					rejectEval(new Error(msg.error.message ?? 'Kesalahan CDP'));
					return;
				}
				if (msg.result?.exceptionDetails) {
					const desc =
						msg.result.exceptionDetails.exception?.description ?? msg.result.exceptionDetails.text;
					rejectEval(new Error(desc ?? 'Kesalahan render browser'));
					return;
				}
				const value = msg.result?.result?.value;
				if (!value || !value.startsWith('data:image/png;base64,')) {
					rejectEval(new Error(`Hasil data URL Konva browser tidak valid: ${JSON.stringify(msg)}`));
					return;
				}
				resolveEval(value);
			});
			ws.addEventListener('error', () => {
				clearTimeout(timeout);
				rejectEval(new Error('Koneksi CDP gagal'));
			});
		});

		const base64 = dataUrl.slice('data:image/png;base64,'.length);
		return Buffer.from(base64, 'base64');
	} finally {
		if (!proc.killed && proc.exitCode === null) {
			proc.kill('SIGKILL');
		}
		await new Promise<void>((resolveExit) => {
			if (proc.exitCode !== null) {
				resolveExit();
				return;
			}
			proc.once('exit', () => resolveExit());
			setTimeout(resolveExit, 1000);
		});
		server.close();
		await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

describe('studio paritas render browser dan worker Konva', () => {
	it('berbagi geometri konva-scene dan menghasilkan piksel PNG akurat di worker', async () => {
		const imageId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
		const rasterPng = buildTestRasterPng();
		const scene = createParityScene(imageId);

		for (const shape of STUDIO_SHAPE_TYPES) {
			const spec = computeShapeSpec({
				id: '22222222-2222-4222-8222-222222222222',
				type: 'shape',
				shape,
				x: 10,
				y: 20,
				width: 240,
				height: 80,
				rotation: 0,
				opacity: 1,
				locked: false,
				visible: true,
				fill: '#B3261E',
				stroke: null,
				strokeWidth: 0,
				cornerRadius: 16
			});
			expect(spec.kind).toBeTruthy();
		}

		const coverBox = computeImageBox(
			{ width: 220, height: 130, fit: 'cover', cornerRadius: 24 },
			200,
			120
		);
		expect(coverBox.drawWidth).toBeCloseTo(220, 6);
		expect(coverBox.drawHeight).toBeCloseTo(132, 6);
		expect(coverBox.offsetY).toBeCloseTo(-1, 6);

		const textCfg = computeTextConfig(
			scene.layers[3] as Extract<(typeof scene.layers)[number], { type: 'text' }>
		);
		expect(textCfg.fontStyle).toBe('bold');
		expect(textCfg.wrap).toBe('word');

		const png = await renderSceneToPng(scene, {
			images: new Map([[imageId, { mime: 'image/png', bytes: rasterPng }]])
		});
		const rgba = await decodeRgba(png);
		expect(rgba.width).toBe(512);
		expect(rgba.height).toBe(512);

		const bgPixel = pixelAt(rgba, 5, 5);
		expect(Math.abs(bgPixel[0] - 246)).toBeLessThanOrEqual(PARITY_TOLERANCE.solidChannelMaxDiff);
		expect(Math.abs(bgPixel[1] - 241)).toBeLessThanOrEqual(PARITY_TOLERANCE.solidChannelMaxDiff);
		expect(Math.abs(bgPixel[2] - 231)).toBeLessThanOrEqual(PARITY_TOLERANCE.solidChannelMaxDiff);

		const rectPixel = pixelAt(rgba, 80, 80);
		expect(Math.abs(rectPixel[0] - 179)).toBeLessThanOrEqual(PARITY_TOLERANCE.solidChannelMaxDiff);
		expect(Math.abs(rectPixel[1] - 38)).toBeLessThanOrEqual(PARITY_TOLERANCE.solidChannelMaxDiff);
		expect(Math.abs(rectPixel[2] - 30)).toBeLessThanOrEqual(PARITY_TOLERANCE.solidChannelMaxDiff);

		const clippedCorner = pixelAt(rgba, 33, 171);
		expect(Math.abs(clippedCorner[0] - 246)).toBeLessThanOrEqual(
			PARITY_TOLERANCE.solidChannelMaxDiff
		);

		const innerYellow = pixelAt(rgba, 142, 235);
		expect(innerYellow[0]).toBeGreaterThan(220);
		expect(innerYellow[1]).toBeGreaterThan(180);

		let darkTextPixels = 0;
		for (let y = 330; y < 400; y += 1) {
			for (let x = 32; x < 460; x += 1) {
				const [r, g, b] = pixelAt(rgba, x, y);
				if (r < 60 && g < 60 && b < 60) darkTextPixels += 1;
			}
		}
		expect(darkTextPixels).toBeGreaterThan(100);
	});

	it.runIf(Boolean(browserBin))(
		'menghasilkan PNG identik dalam toleransi piksel terdokumentasi antara Konva browser dan worker Node',
		async () => {
			if (!browserBin) return;
			const imageId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
			const rasterPng = buildTestRasterPng();
			const scene = createParityScene(imageId);

			const [workerPng, browserPng] = await Promise.all([
				renderSceneToPng(scene, {
					images: new Map([[imageId, { mime: 'image/png', bytes: rasterPng }]])
				}),
				renderSceneInBrowser(browserBin, scene, rasterPng, imageId)
			]);

			const workerRgba = await decodeRgba(workerPng);
			const browserRgba = await decodeRgba(browserPng);

			expect(browserRgba.width).toBe(workerRgba.width);
			expect(browserRgba.height).toBe(workerRgba.height);

			for (const [sx, sy] of [
				[5, 5],
				[80, 80],
				[308, 87],
				[142, 235],
				[33, 171]
			]) {
				const wp = pixelAt(workerRgba, sx, sy);
				const bp = pixelAt(browserRgba, sx, sy);
				for (let ch = 0; ch < 3; ch += 1) {
					expect(Math.abs(wp[ch] - bp[ch])).toBeLessThanOrEqual(
						PARITY_TOLERANCE.solidChannelMaxDiff
					);
				}
			}

			const totalPixels = workerRgba.width * workerRgba.height;
			let rgbChannelSum = 0;
			let mismatchPixels = 0;
			for (let idx = 0; idx < totalPixels; idx += 1) {
				const off = idx * 4;
				const dr = Math.abs(workerRgba.data[off] - browserRgba.data[off]);
				const dg = Math.abs(workerRgba.data[off + 1] - browserRgba.data[off + 1]);
				const db = Math.abs(workerRgba.data[off + 2] - browserRgba.data[off + 2]);
				rgbChannelSum += (dr + dg + db) / 3;
				if (Math.max(dr, dg, db) > PARITY_TOLERANCE.edgeAaPixelDeltaThreshold) {
					mismatchPixels += 1;
				}
			}
			const meanRgbDiff = rgbChannelSum / totalPixels;
			const mismatchFraction = mismatchPixels / totalPixels;

			expect(meanRgbDiff).toBeLessThanOrEqual(PARITY_TOLERANCE.overallMeanRgbMaxDiff);
			expect(mismatchFraction).toBeLessThanOrEqual(PARITY_TOLERANCE.maxAaMismatchFraction);
		},
		25000
	);
});
