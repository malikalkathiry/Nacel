import { normalizeChannelHandle } from './sales/censor.js';

export const marketplaceChannelKinds = [
	'shopee',
	'tokopedia',
	'tiktok_shop',
	'toko',
	'lainnya'
] as const;

export const personChannelKinds = [
	'whatsapp',
	'telepon',
	'email',
	'instagram',
	'facebook',
	'threads',
	'tiktok'
] as const;

export const channelKinds = [...marketplaceChannelKinds, ...personChannelKinds] as const;

export const extraChannelKinds = ['telepon', 'instagram', 'facebook', 'threads', 'tiktok'] as const;

export type ChannelKind = (typeof channelKinds)[number];
export type PersonChannelKind = (typeof personChannelKinds)[number];
export type ExtraChannelKind = (typeof extraChannelKinds)[number];

export type PersonChannel = {
	id: string;
	kind: ChannelKind;
	value: string;
	primary: boolean;
	verified: boolean;
};

export const channelKindLabels: Record<ChannelKind, string> = {
	shopee: 'Shopee',
	tokopedia: 'Tokopedia',
	tiktok_shop: 'TikTok Shop',
	toko: 'Toko',
	lainnya: 'Lainnya',
	whatsapp: 'WhatsApp',
	telepon: 'Telepon',
	email: 'Email',
	instagram: 'Instagram',
	facebook: 'Facebook',
	threads: 'Threads',
	tiktok: 'TikTok'
};

export const channelFieldLabels: Record<PersonChannelKind, string> = {
	whatsapp: 'Nomor WhatsApp',
	telepon: 'Nomor telepon',
	email: 'Email',
	instagram: 'Instagram',
	facebook: 'Facebook',
	threads: 'Threads',
	tiktok: 'TikTok'
};

const maxButtonValueChars = 18;

export function channelButtonLabels(
	channels: readonly Pick<PersonChannel, 'id' | 'kind' | 'value'>[]
) {
	const perKind = new Map<ChannelKind, number>();
	for (const channel of channels) perKind.set(channel.kind, (perKind.get(channel.kind) ?? 0) + 1);
	return new Map(
		channels.map((channel) => {
			const label = channelKindLabels[channel.kind];
			if ((perKind.get(channel.kind) ?? 0) < 2) return [channel.id, label] as const;
			const value =
				channel.value.length > maxButtonValueChars
					? `${channel.value.slice(0, maxButtonValueChars - 1)}…`
					: channel.value;
			return [channel.id, `${label} · ${value}`] as const;
		})
	);
}

export const phoneChannelKinds: readonly ChannelKind[] = ['whatsapp', 'telepon'];

const e164 = /^\+[1-9]\d{6,14}$/;
const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const socialHandle = /^[a-z0-9._-]{1,60}$/;

export function normalizePhone(value: string) {
	const trimmed = value.trim();
	if (!/^[+\d\s\-().]+$/.test(trimmed)) return trimmed;
	const digits = trimmed.replace(/[\s\-().]/g, '');
	if (digits.startsWith('+')) return digits;
	if (digits.startsWith('62')) return `+${digits}`;
	if (digits.startsWith('0')) return `+62${digits.slice(1)}`;
	return digits;
}

export function normalizeChannelValue(kind: ChannelKind, raw: string) {
	if (phoneChannelKinds.includes(kind)) return normalizePhone(raw);
	if (kind === 'email') return raw.trim().toLowerCase();
	return normalizeChannelHandle(raw);
}

export function isValidChannelValue(kind: ChannelKind, value: string) {
	if (phoneChannelKinds.includes(kind)) return e164.test(value);
	if (kind === 'email') return value.length <= 254 && email.test(value);
	if ((personChannelKinds as readonly string[]).includes(kind)) return socialHandle.test(value);
	return value.length >= 1 && value.length <= 120;
}

export function channelHref(kind: ChannelKind, value: string): string | null {
	const handle = encodeURIComponent(value.replace(/^@+/, ''));
	switch (kind) {
		case 'whatsapp':
			return `https://wa.me/${value.replace(/\D/g, '')}`;
		case 'telepon':
			return `tel:${value}`;
		case 'email':
			return `mailto:${value}`;
		case 'instagram':
			return `https://www.instagram.com/${handle}`;
		case 'facebook':
			return `https://www.facebook.com/${handle}`;
		case 'threads':
			return `https://www.threads.net/@${handle}`;
		case 'tiktok':
			return `https://www.tiktok.com/@${handle}`;
		default:
			return null;
	}
}

export const contactSources = [
	'instagram',
	'facebook',
	'tiktok',
	'threads',
	'whatsapp',
	'marketplace',
	'website',
	'rekomendasi',
	'datang_langsung',
	'pameran',
	'lainnya'
] as const;

export type ContactSource = (typeof contactSources)[number];

export const contactSourceLabels: Record<ContactSource, string> = {
	instagram: 'Instagram',
	facebook: 'Facebook',
	tiktok: 'TikTok',
	threads: 'Threads',
	whatsapp: 'WhatsApp',
	marketplace: 'Marketplace',
	website: 'Website',
	rekomendasi: 'Rekomendasi',
	datang_langsung: 'Datang langsung',
	pameran: 'Pameran',
	lainnya: 'Lainnya'
};

export function sourceLabel(source: string | null | undefined) {
	if (!source) return null;
	return contactSourceLabels[source as ContactSource] ?? source;
}
