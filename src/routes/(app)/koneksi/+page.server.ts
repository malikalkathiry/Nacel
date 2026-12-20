import { fail } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { imapSecretKind } from '#lib/connections/connectors.js';
import { config } from '#lib/server/config.js';
import { listConnectionsOverview } from '#lib/server/connections/read.js';
import { workspaceConnectors } from '#lib/server/db/schema.js';
import { formParams, handleUserForm } from '#lib/server/gateway/form.js';
import { submitProposal } from '#lib/server/gateway/service.js';
import { hasSecret, putSecret } from '#lib/server/vault/index.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
	const overview = await locals.withWorkspace((db) => listConnectionsOverview(db));
	return {
		...overview,
		today
	};
};

export const actions: Actions = {
	configureBankEmail: (event) =>
		handleUserForm(
			event,
			'connector.configure_bank_email',
			({ cashAccountId, senderFilter, mailboxHint, effectiveFrom }) => ({
				cashAccountId,
				senderFilter,
				...(mailboxHint ? { mailboxHint } : {}),
				effectiveFrom
			})
		),
	connectMailbox: async (event) => {
		const data = await event.request.formData();
		const key = z.uuid().safeParse(data.get('idempotencyKey'));
		if (!key.success || !event.locals.session) {
			return fail(400, { message: 'Permintaan tidak valid.' });
		}
		const session = event.locals.session;
		const rawPassword = data.get('password');
		const password = typeof rawPassword === 'string' ? rawPassword : '';
		data.delete('idempotencyKey');
		data.delete('password');

		if (password.length > 0 && Buffer.byteLength(password, 'utf8') > 500) {
			return fail(400, { message: 'App password terlalu panjang.' });
		}

		const params = formParams(data);
		const parsedPort = Number(params.port);
		const cashAccountId = params.cashAccountId ?? '';
		const secure = params.secure !== 'false';

		return event.locals.withWorkspace(async (db) => {
			const accountCheck = z.uuid().safeParse(cashAccountId);
			let alreadyHasSecret = false;
			if (accountCheck.success) {
				const [existing] = await db
					.select({ id: workspaceConnectors.id })
					.from(workspaceConnectors)
					.where(
						and(
							eq(workspaceConnectors.workspaceId, session.workspaceId),
							eq(workspaceConnectors.cashAccountId, accountCheck.data),
							eq(workspaceConnectors.connectorKey, 'kas_email_notifikasi')
						)
					)
					.limit(1);
				if (existing) {
					alreadyHasSecret = await hasSecret(db, {
						workspaceId: session.workspaceId,
						kind: imapSecretKind(existing.id)
					});
				}
			}

			if (!password && !alreadyHasSecret) {
				return fail(400, { message: 'App password mailbox wajib diisi.', fields: ['password'] });
			}

			const outcome = await submitProposal(
				db,
				{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
				{
					actionType: 'connector.connect_mailbox',
					params: {
						cashAccountId,
						host: params.host ?? '',
						port: Number.isInteger(parsedPort) ? parsedPort : 0,
						email: params.email ?? '',
						secure
					},
					idempotencyKey: key.data,
					mode: 'direct'
				}
			);

			if (outcome.kind === 'executed') {
				const connectorId = (outcome.proposal.result as { entityId: string }).entityId;
				if (password.length > 0) {
					await putSecret(
						db,
						{
							workspaceId: session.workspaceId,
							kind: imapSecretKind(connectorId),
							label: `IMAP ${(params.email ?? '').trim().toLowerCase()}`,
							plaintext: password
						},
						config.secretsKeyRing
					);
				}
				return { done: outcome.proposal.summary };
			}
			if (outcome.kind === 'rejected') {
				const status = outcome.code === 'invalid_params' ? 400 : 409;
				return fail(status, {
					message: outcome.message,
					...(outcome.fields ? { fields: outcome.fields } : {})
				});
			}
			if (outcome.kind === 'failed') {
				return fail(422, { message: outcome.proposal.error ?? 'Aksi gagal dijalankan.' });
			}
			return fail(409, { message: 'Aksi belum selesai dijalankan.' });
		});
	},
	setStatus: (event) =>
		handleUserForm(event, 'connector.set_status', ({ connectorId, status }) => ({
			connectorId,
			status
		}))
};
