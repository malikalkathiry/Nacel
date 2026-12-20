import type { StudioFontName, StudioLayer } from './scene.ts';

export const STUDIO_AGENT_PROMPT_MAX = 2000;

export const STUDIO_FONT_CATEGORIES: Record<StudioFontName, string> = {
	Inter: 'Sans bersih',
	'Plus Jakarta Sans': 'Sans modern',
	Montserrat: 'Sans tebal',
	Poppins: 'Sans bulat',
	'Bebas Neue': 'Judul tinggi',
	'Playfair Display': 'Serif elegan',
	Lora: 'Serif editorial',
	Caveat: 'Tulisan tangan',
	Pacifico: 'Skrip kuas',
	'JetBrains Mono': 'Monospace'
};

function describeLayer(layer: StudioLayer | null): string {
	if (!layer) return '';
	if (layer.type === 'text') {
		const snippet = layer.text.replace(/\s+/g, ' ').trim().slice(0, 40);
		return ` · layer terpilih id=${layer.id} (teks "${snippet}")`;
	}
	if (layer.type === 'shape') {
		return ` · layer terpilih id=${layer.id} (bentuk ${layer.shape})`;
	}
	return ` · layer terpilih id=${layer.id} (gambar)`;
}

export function buildStudioAgentPrompt(input: {
	posterId: string;
	title: string;
	version: number;
	width: number;
	height: number;
	layerCount: number;
	selectedLayer: StudioLayer | null;
	instruction: string;
	maxLength?: number;
}): string {
	const instruction = input.instruction.trim();
	if (!instruction) return '';
	const maxLen = input.maxLength ?? STUDIO_AGENT_PROMPT_MAX;
	const safeTitle =
		input.title
			.replace(/[\r\n]+/g, ' ')
			.trim()
			.slice(0, 80) || 'Poster';
	const layerPart = describeLayer(input.selectedLayer);
	const header = `[Studio · posterId=${input.posterId} v${input.version} · "${safeTitle}" (${input.width}x${input.height}, ${input.layerCount} layer)${layerPart}]`;
	const combined = `${header}\n${instruction}`;
	if (combined.length <= maxLen) return combined;

	const shortHeader = `[Studio · posterId=${input.posterId} v${input.version}${input.selectedLayer ? ` · layer=${input.selectedLayer.id}` : ''}]`;
	const roomForInstruction = Math.max(0, maxLen - shortHeader.length - 1);
	if (roomForInstruction === 0) return combined.slice(0, maxLen);
	return `${shortHeader}\n${instruction.slice(0, roomForInstruction)}`;
}
