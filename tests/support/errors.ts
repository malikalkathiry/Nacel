export function pgCode(error: unknown): string | undefined {
	const candidate = error as { code?: string; cause?: { code?: string } };
	return candidate.code ?? candidate.cause?.code;
}

export async function failureCode(work: () => Promise<unknown>) {
	try {
		await work();
	} catch (error) {
		return pgCode(error);
	}
	return undefined;
}
