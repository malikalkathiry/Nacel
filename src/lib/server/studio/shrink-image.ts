import { STUDIO_LIMITS } from '../../studio/scene.js';

export type ImageBytes = { bytes: Buffer; mime: string };

const MAX_SIDE = 4096;
const MAX_PIXELS = 16_000_000;
const MAX_DECODED_PIXELS = 64_000_000;
const STEPS = [
	{ scale: 1, quality: 85 },
	{ scale: 1, quality: 70 },
	{ scale: 0.8, quality: 75 },
	{ scale: 0.6, quality: 75 },
	{ scale: 0.45, quality: 70 },
	{ scale: 0.3, quality: 70 }
] as const;

function pngPixels(bytes: Buffer): number | null {
	if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47) return null;
	return bytes.readUInt32BE(16) * bytes.readUInt32BE(20);
}

export async function shrinkToUploadLimit(image: ImageBytes): Promise<ImageBytes | null> {
	if (image.bytes.byteLength <= STUDIO_LIMITS.maxImageBytes) return image;
	const pixels = pngPixels(image.bytes);
	if (pixels !== null && pixels > MAX_DECODED_PIXELS) return null;
	try {
		const { createCanvas, loadImage } = await import('@napi-rs/canvas');
		const source = await loadImage(image.bytes);
		const fit = Math.min(
			1,
			MAX_SIDE / Math.max(source.width, source.height),
			Math.sqrt(MAX_PIXELS / (source.width * source.height))
		);
		for (const step of STEPS) {
			const width = Math.max(1, Math.round(source.width * fit * step.scale));
			const height = Math.max(1, Math.round(source.height * fit * step.scale));
			const canvas = createCanvas(width, height);
			canvas.getContext('2d').drawImage(source, 0, 0, width, height);
			const bytes = await canvas.encode('webp', step.quality);
			if (bytes.byteLength <= STUDIO_LIMITS.maxImageBytes) return { bytes, mime: 'image/webp' };
		}
	} catch (error) {
		console.error('kecilkan gambar', error instanceof Error ? error.message : error);
	}
	return null;
}
