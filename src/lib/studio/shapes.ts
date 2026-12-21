import { readableOn } from './templates.ts';

export const ARROW_RIGHT_PATH = 'M 0 32 L 58 32 L 58 10 L 100 50 L 58 90 L 58 68 L 0 68 Z';

export function badgeTextColor(fillHex: string): string {
	return readableOn(fillHex.slice(0, 7), '#FFFFFF', '#111827');
}
