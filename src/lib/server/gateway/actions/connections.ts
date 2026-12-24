import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { resolveContactAddress } from '../../channels.js';
import { config } from '../../config.js';
import { executeComposioTool } from '../../medsos/managed-oauth.js';
import { hasSecret } from '../../vault/index.js';
import { ActionError, type ActionDefinition } from '../types.js';
import { define, text } from './shared.js';

const gmailSend = define({
	type: 'gmail.send',
	risk: 'R2',
	schema: z
		.object({
			to: z.email().max(200).optional(),
			contactId: z.uuid().optional(),
			channelId: z.uuid().optional(),
			subject: text(200),
			body: z.string().trim().min(1).max(5000),
			cc: z.email().max(200).optional()
		})
		.strict()
		.refine((params) => Boolean(params.to) !== Boolean(params.contactId), { path: ['contactId'] })
		.refine((params) => !params.channelId || params.contactId, { path: ['channelId'] }),
	baseTargets: (params) => (params.contactId ? [{ table: 'contacts', id: params.contactId }] : []),
	describe: async (params, db) => {
		const contact = params.contactId
			? await resolveContactAddress(db, null, params.contactId, 'email', params.channelId)
			: null;
		const target = contact
			? `${contact.name} (${contact.address ?? 'belum ada email'})`
			: (params.to ?? 'kontak tidak ditemukan');
		return {
			summary: `Kirim email ke ${target}: "${params.subject}"`,
			impacts: [
				'Mengirim email keluar melalui akun Gmail yang terhubung di Koneksi.',
				'Penerima akan menerima email ini secara langsung setelah disetujui.'
			]
		};
	},
	execute: async (db, params, context) => {
		const contact = params.contactId
			? await resolveContactAddress(
					db,
					context.workspaceId,
					params.contactId,
					'email',
					params.channelId
				)
			: null;
		if (params.contactId && !contact) throw new ActionError('Kontak tidak ditemukan');
		const to = contact ? contact.address : params.to;
		if (!to || !z.email().max(254).safeParse(to).success)
			throw new ActionError('Kontak ini belum punya email yang valid');
		const apiKey = config.oauthEnv.COMPOSIO_API_KEY;
		if (!apiKey) throw new ActionError('Layanan OAuth Composio belum dikonfigurasi di server');
		const connected = await hasSecret(db, {
			workspaceId: context.workspaceId,
			kind: 'kas_gmail_composio'
		});
		if (!connected) {
			throw new ActionError(
				'Gmail belum terhubung. Hubungkan Gmail di menu Koneksi terlebih dahulu.'
			);
		}
		const res = await executeComposioTool(apiKey, {
			slug: 'GMAIL_SEND_EMAIL',
			userId: context.workspaceId,
			arguments: {
				user_id: 'me',
				recipient_email: to,
				subject: params.subject,
				body: params.body,
				...(params.cc ? { cc: [params.cc] } : {})
			}
		});
		if (!res.ok) {
			throw new ActionError(res.error ?? 'Gagal mengirim email lewat Gmail');
		}
		return {
			entityType: 'email_message',
			entityId: randomUUID(),
			before: null,
			after: {
				to,
				contactId: params.contactId ?? null,
				subject: params.subject,
				sentVia: 'gmail_composio'
			}
		};
	}
});

export const connectionActions: ActionDefinition[] = [gmailSend];
