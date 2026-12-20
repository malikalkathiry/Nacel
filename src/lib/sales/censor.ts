const repeatedX = /x{3,}/i;

export function normalizeChannelHandle(value: string): string {
	return value.trim().replace(/^@+/, '').toLowerCase();
}

export function maskTail(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length <= 4) return '***';
	return `****${trimmed.slice(-4)}`;
}

export function isCensoredText(value: string | null | undefined): boolean {
	if (!value) return false;
	const trimmed = value.trim();
	if (!trimmed) return false;
	return trimmed.includes('*') || repeatedX.test(trimmed);
}

export function hasCensoredBuyer(buyer: {
	buyerName?: string | null;
	buyerPhone?: string | null;
	buyerHandle?: string | null;
}): boolean {
	return (
		isCensoredText(buyer.buyerName) ||
		isCensoredText(buyer.buyerPhone) ||
		isCensoredText(buyer.buyerHandle)
	);
}
