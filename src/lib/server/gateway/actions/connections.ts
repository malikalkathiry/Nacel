import { randomUUID } from 'node:crypto';
import { z } from 'zod';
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
			to: z.email().max(200),
			subject: text(200),
			body: z.string().trim().min(1).max(5000),
			cc: z.email().max(200).optional()
		})
		.strict(),
	describe: (params) => ({
		summary: `Kirim email ke ${params.to}: "${params.subject}"`,
		impacts: [
			'Mengirim email keluar melalui akun Gmail yang terhubung di Koneksi.',
			'Penerima akan menerima email ini secara langsung setelah disetujui.'
		]
	}),
	execute: async (db, params, context) => {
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
				recipient_email: params.to,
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
			after: { to: params.to, subject: params.subject, sentVia: 'gmail_composio' }
		};
	}
});

export const connectionActions: ActionDefinition[] = [gmailSend];
