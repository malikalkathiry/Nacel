export type FigmaLink = { fileKey: string; nodeId: string };

const FILE_KEY = /^[A-Za-z0-9_-]{6,64}$/;
const NODE_ID = /^I?\d+:\d+(?:;\d+:\d+)*$/;
const FILE_PATH = /^\/(?:file|design|proto)\/([^/]+)(?:\/branch\/([^/]+))?/;

export const figmaNeedsFrameMessage =
	'Tautan itu belum menunjuk satu frame. Di Figma, klik kanan frame lalu pilih "Copy link to selection", kemudian tempel di sini.';

export function parseFigmaUrl(
	input: string
): { ok: true; link: FigmaLink } | { ok: false; error: string } {
	let url: URL;
	try {
		url = new URL(input.trim());
	} catch {
		return {
			ok: false,
			error: 'Tempel tautan Figma lengkap, misalnya https://www.figma.com/design/…'
		};
	}
	if (
		url.protocol !== 'https:' ||
		(url.hostname !== 'figma.com' && url.hostname !== 'www.figma.com')
	) {
		return { ok: false, error: 'Tautan harus dari figma.com.' };
	}
	const match = FILE_PATH.exec(url.pathname);
	const fileKey = match?.[2] ?? match?.[1];
	if (!fileKey || !FILE_KEY.test(fileKey)) {
		return {
			ok: false,
			error: 'Tautan itu bukan berkas Figma Design (harus /design/… atau /file/…).'
		};
	}
	const rawNode = url.searchParams.get('node-id');
	if (!rawNode) return { ok: false, error: figmaNeedsFrameMessage };
	const nodeId = rawNode.replace(/-/g, ':');
	if (!NODE_ID.test(nodeId)) return { ok: false, error: figmaNeedsFrameMessage };
	return { ok: true, link: { fileKey, nodeId } };
}

export function figmaOpenUrl(fileKey: unknown, nodeId: unknown): string | null {
	if (typeof fileKey !== 'string' || typeof nodeId !== 'string') return null;
	if (!FILE_KEY.test(fileKey) || !NODE_ID.test(nodeId)) return null;
	return `https://www.figma.com/design/${fileKey}?node-id=${nodeId.replace(/:/g, '-')}`;
}
