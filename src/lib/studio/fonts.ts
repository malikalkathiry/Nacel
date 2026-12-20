import type { StudioFontName } from './scene.ts';

export type StudioFontWeight = 400 | 700;

export type StudioFontFileSpec = {
	family: StudioFontName;
	weight: StudioFontWeight;
	file: string;
};

export const STUDIO_FONT_FILES: readonly StudioFontFileSpec[] = [
	{ family: 'Inter', weight: 400, file: 'inter-400.ttf' },
	{ family: 'Inter', weight: 700, file: 'inter-700.ttf' },
	{ family: 'Plus Jakarta Sans', weight: 400, file: 'plus-jakarta-sans-400.ttf' },
	{ family: 'Plus Jakarta Sans', weight: 700, file: 'plus-jakarta-sans-700.ttf' },
	{ family: 'Montserrat', weight: 400, file: 'montserrat-400.ttf' },
	{ family: 'Montserrat', weight: 700, file: 'montserrat-700.ttf' },
	{ family: 'Poppins', weight: 400, file: 'poppins-400.ttf' },
	{ family: 'Poppins', weight: 700, file: 'poppins-700.ttf' },
	{ family: 'Bebas Neue', weight: 400, file: 'bebas-neue-400.ttf' },
	{ family: 'Playfair Display', weight: 400, file: 'playfair-display-400.ttf' },
	{ family: 'Playfair Display', weight: 700, file: 'playfair-display-700.ttf' },
	{ family: 'Lora', weight: 400, file: 'lora-400.ttf' },
	{ family: 'Lora', weight: 700, file: 'lora-700.ttf' },
	{ family: 'Caveat', weight: 400, file: 'caveat-400.ttf' },
	{ family: 'Caveat', weight: 700, file: 'caveat-700.ttf' },
	{ family: 'Pacifico', weight: 400, file: 'pacifico-400.ttf' },
	{ family: 'JetBrains Mono', weight: 400, file: 'jetbrains-mono-400.ttf' },
	{ family: 'JetBrains Mono', weight: 700, file: 'jetbrains-mono-700.ttf' }
];

const BOLD_FAMILIES = new Set<StudioFontName>(
	STUDIO_FONT_FILES.filter((spec) => spec.weight === 700).map((spec) => spec.family)
);

export function resolveStudioFontStyle(family: StudioFontName, weight: number): 'bold' | 'normal' {
	return weight >= 600 && BOLD_FAMILIES.has(family) ? 'bold' : 'normal';
}
