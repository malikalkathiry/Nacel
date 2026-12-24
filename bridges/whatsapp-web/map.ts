export type WaMessage = {
	id: string;
	from: string;
	body: string;
	timestamp: number;
	name?: string;
	fromMe?: boolean;
};

export type InboundPayload = {
	workspaceId: string;
	channel: 'whatsapp';
	peer: string;
	peerName?: string;
	externalId: string;
	body: string;
	occurredAt: string;
};

const personalChat = /^(\d{7,15})@c\.us$/;
const e164 = /^\+[1-9]\d{6,14}$/;

export function toInbound(workspaceId: string, message: WaMessage): InboundPayload | null {
	if (message.fromMe) return null;
	const match = personalChat.exec(message.from);
	const body = message.body.trim();
	if (!match || !body) return null;
	const peer = `+${match[1]}`;
	if (!e164.test(peer)) return null;
	const name = message.name?.trim().slice(0, 120);
	return {
		workspaceId,
		channel: 'whatsapp',
		peer,
		...(name ? { peerName: name } : {}),
		externalId: message.id,
		body: body.slice(0, 4000),
		occurredAt: new Date(message.timestamp * 1000).toISOString()
	};
}

export const simulatedMessages = [
	{
		from: '6281200000001@c.us',
		name: 'Sari (simulasi)',
		body: 'Halo, kopi arabika 250g masih ada?'
	},
	{ from: '6281200000002@c.us', name: 'Budi (simulasi)', body: 'Kak, pesanan saya kapan dikirim?' },
	{ from: '6281200000001@c.us', name: 'Sari (simulasi)', body: 'Kalau beli 3 dapat harga berapa?' }
] as const;
