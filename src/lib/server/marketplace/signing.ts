import { createHmac, timingSafeEqual } from 'node:crypto';

const hmacHex = (key: string, data: string) => createHmac('sha256', key).update(data).digest('hex');

export function safeEqual(a: string, b: string) {
	const left = Buffer.from(a, 'utf8');
	const right = Buffer.from(b, 'utf8');
	return left.length === right.length && timingSafeEqual(left, right);
}

export function shopeeApiSign(input: {
	partnerId: string;
	partnerKey: string;
	path: string;
	timestamp: number;
	accessToken?: string;
	shopId?: string;
}) {
	const base = `${input.partnerId}${input.path}${input.timestamp}${input.accessToken ?? ''}${input.shopId ?? ''}`;
	return hmacHex(input.partnerKey, base);
}

export function shopeePushSign(url: string, rawBody: string, partnerKey: string) {
	return hmacHex(partnerKey, `${url}|${rawBody}`);
}

export function tiktokApiSign(input: {
	appSecret: string;
	path: string;
	query: Record<string, string>;
	body?: string;
}) {
	const query = Object.keys(input.query)
		.filter((key) => key !== 'sign' && key !== 'access_token')
		.sort()
		.map((key) => `${key}${input.query[key]}`)
		.join('');
	return hmacHex(
		input.appSecret,
		`${input.appSecret}${input.path}${query}${input.body ?? ''}${input.appSecret}`
	);
}

export function tiktokWebhookSign(appKey: string, rawBody: string, appSecret: string) {
	return hmacHex(appSecret, `${appKey}${rawBody}`);
}
