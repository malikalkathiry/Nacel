import { describe, expect, it } from 'vitest';
import { simulatedMessages, toInbound } from '../../bridges/whatsapp-web/map.ts';

const workspaceId = '6a946501-df44-4e82-97d6-fa492601ee72';

describe('jembatan WhatsApp Web', () => {
	it('mengubah pesan pribadi jadi muatan titik masuk CRM', () => {
		expect(
			toInbound(workspaceId, {
				id: 'ABC123',
				from: '6281234567890@c.us',
				body: '  Halo kak  ',
				timestamp: 1_798_160_000,
				name: ' Sari '
			})
		).toEqual({
			workspaceId,
			channel: 'whatsapp',
			peer: '+6281234567890',
			peerName: 'Sari',
			externalId: 'ABC123',
			body: 'Halo kak',
			occurredAt: new Date(1_798_160_000_000).toISOString()
		});
	});

	it('mengabaikan grup, pesan sendiri, pesan kosong, dan nomor tak valid', () => {
		const base = { id: 'X', body: 'hai', timestamp: 1_798_160_000 };
		expect(toInbound(workspaceId, { ...base, from: '1203630@g.us' })).toBeNull();
		expect(
			toInbound(workspaceId, { ...base, from: '6281234567890@c.us', fromMe: true })
		).toBeNull();
		expect(toInbound(workspaceId, { ...base, from: '6281234567890@c.us', body: '   ' })).toBeNull();
		expect(toInbound(workspaceId, { ...base, from: '0812345@c.us' })).toBeNull();
	});

	it('pesan simulasi semuanya lolos pemetaan', () => {
		for (const sample of simulatedMessages) {
			expect(
				toInbound(workspaceId, { id: 's', timestamp: 1_798_160_000, ...sample })
			).not.toBeNull();
		}
	});
});
