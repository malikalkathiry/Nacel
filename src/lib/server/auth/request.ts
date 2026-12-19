const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isCrossSiteMutation(request: Request, origin: string) {
	if (!mutatingMethods.has(request.method)) return false;
	const requestOrigin = request.headers.get('origin');
	if (requestOrigin !== origin) return true;
	return request.headers.get('sec-fetch-site') === 'cross-site';
}

export function isJsonRequest(request: Request) {
	return request.headers.get('content-type')?.startsWith('application/json') ?? false;
}
