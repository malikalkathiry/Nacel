const MAX_DECODED_PIXELS = 64_000_000;
const mediaPath = '/api/medsos/media/';

export function jpegVariantUrl(url: string) {
	return url.includes(mediaPath) && !url.includes('?') ? `${url}?format=jpeg` : url;
}

export async function toJpeg(bytes: Buffer): Promise<Buffer | null> {
	const isPng = bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47;
	if (isPng && bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > MAX_DECODED_PIXELS) return null;
	try {
		const { createCanvas, loadImage } = await import('@napi-rs/canvas');
		const source = await loadImage(bytes);
		const canvas = createCanvas(source.width, source.height);
		const context = canvas.getContext('2d');
		context.fillStyle = '#ffffff';
		context.fillRect(0, 0, source.width, source.height);
		context.drawImage(source, 0, 0);
		return await canvas.encode('jpeg', 90);
	} catch (error) {
		console.error('ubah gambar ke jpeg', error instanceof Error ? error.message : error);
		return null;
	}
}
