import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	connectorStatusLabels,
	isValidImapHost,
	isValidSenderFilter
} from '../../../connections/connectors.js';
import { datePattern, isRealDate } from '../../../shift/times.js';
import { cashAccounts, workspaceConnectors } from '../../db/schema.js';
import { ActionError, type ActionDefinition } from '../types.js';
import { define, provenance, text } from './shared.js';

const effectiveDate = z.string().regex(datePattern).refine(isRealDate);

const connectorConfigureBankEmail = define({
	type: 'connector.configure_bank_email',
	risk: 'R2',
	schema: z
		.object({
			cashAccountId: z.uuid(),
			senderFilter: text(200).refine(isValidSenderFilter, {
				message: 'Gunakan alamat email atau domain pengirim (contoh: @bca.co.id)'
			}),
			mailboxHint: z.string().trim().min(3).max(160).optional(),
			effectiveFrom: effectiveDate
		})
		.strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.cashAccountId));
		return {
			summary: `Atur email mutasi bank untuk ${acc?.name ?? 'rekening'} (${params.senderFilter})`,
			impacts: [
				'Menyimpan aturan pengirim resmi dan tanggal mulai membaca notifikasi kas.',
				'Tidak menyimpan kata sandi atau token; pembacaan IMAP nyata menunggu server terenkripsi.'
			]
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [existing] = await db
			.select({ id: workspaceConnectors.id })
			.from(workspaceConnectors)
			.where(
				and(
					eq(workspaceConnectors.cashAccountId, params.cashAccountId),
					eq(workspaceConnectors.connectorKey, 'kas_email_notifikasi')
				)
			);
		return [
			{ table: 'cash_accounts', id: params.cashAccountId },
			...(existing ? [{ table: 'workspace_connectors' as const, id: existing.id }] : [])
		];
	},
	execute: async (db, params, context) => {
		const [account] = await db
			.select({ id: cashAccounts.id, archivedAt: cashAccounts.archivedAt })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, params.cashAccountId)
				)
			)
			.for('update');
		if (!account || account.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

		const [existing] = await db
			.select()
			.from(workspaceConnectors)
			.where(
				and(
					eq(workspaceConnectors.workspaceId, context.workspaceId),
					eq(workspaceConnectors.cashAccountId, params.cashAccountId),
					eq(workspaceConnectors.connectorKey, 'kas_email_notifikasi')
				)
			)
			.for('update');

		if (existing) {
			const filterChanged =
				existing.senderFilter !== params.senderFilter ||
				existing.effectiveFrom !== params.effectiveFrom;
			await db
				.update(workspaceConnectors)
				.set({
					mailboxHint: params.mailboxHint ?? null,
					senderFilter: params.senderFilter,
					effectiveFrom: params.effectiveFrom,
					status: 'menunggu_server',
					lastErrorReason: null,
					...(filterChanged ? { imapUidValidity: null, imapLastUid: null } : {}),
					version: sql`${workspaceConnectors.version} + 1`,
					updatedAt: sql`now()`
				})
				.where(
					and(
						eq(workspaceConnectors.workspaceId, context.workspaceId),
						eq(workspaceConnectors.id, existing.id)
					)
				);
			return {
				entityType: 'workspace_connector',
				entityId: existing.id,
				before: {
					senderFilter: existing.senderFilter,
					mailboxHint: existing.mailboxHint,
					effectiveFrom: existing.effectiveFrom,
					status: existing.status,
					version: existing.version
				},
				after: {
					senderFilter: params.senderFilter,
					mailboxHint: params.mailboxHint ?? null,
					effectiveFrom: params.effectiveFrom,
					status: 'menunggu_server',
					version: existing.version + 1
				}
			};
		}

		const [inserted] = await db
			.insert(workspaceConnectors)
			.values({
				workspaceId: context.workspaceId,
				domain: 'kas',
				connectorKey: 'kas_email_notifikasi',
				cashAccountId: params.cashAccountId,
				mailboxHint: params.mailboxHint ?? null,
				senderFilter: params.senderFilter,
				effectiveFrom: params.effectiveFrom,
				status: 'menunggu_server',
				...provenance(context)
			})
			.returning({ id: workspaceConnectors.id });

		return {
			entityType: 'workspace_connector',
			entityId: inserted.id,
			before: null,
			after: {
				cashAccountId: params.cashAccountId,
				senderFilter: params.senderFilter,
				mailboxHint: params.mailboxHint ?? null,
				effectiveFrom: params.effectiveFrom,
				status: 'menunggu_server'
			}
		};
	}
});

const connectorSetStatus = define({
	type: 'connector.set_status',
	risk: 'R1',
	riskFor: (params) => (params.status === 'menunggu_server' ? 'R2' : 'R1'),
	schema: z
		.object({
			connectorId: z.uuid(),
			status: z.enum(['menunggu_server', 'nonaktif'])
		})
		.strict(),
	describe: async (params, db) => {
		const [row] = await db
			.select({ senderFilter: workspaceConnectors.senderFilter })
			.from(workspaceConnectors)
			.where(eq(workspaceConnectors.id, params.connectorId));
		const label = connectorStatusLabels[params.status];
		return {
			summary: `Ubah status aturan email (${row?.senderFilter ?? 'kas'}) ke ${label}`,
			impacts:
				params.status === 'nonaktif'
					? ['Menonaktifkan aturan pembacaan email untuk rekening terkait.']
					: ['Mengaktifkan kembali aturan email dengan status Menunggu IMAP.']
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [row] = await db
			.select({ cashAccountId: workspaceConnectors.cashAccountId })
			.from(workspaceConnectors)
			.where(eq(workspaceConnectors.id, params.connectorId));
		return row
			? [
					{ table: 'workspace_connectors', id: params.connectorId },
					{ table: 'cash_accounts', id: row.cashAccountId }
				]
			: [{ table: 'workspace_connectors', id: params.connectorId }];
	},
	execute: async (db, params, context) => {
		const [lookup] = await db
			.select({
				id: workspaceConnectors.id,
				cashAccountId: workspaceConnectors.cashAccountId
			})
			.from(workspaceConnectors)
			.where(
				and(
					eq(workspaceConnectors.workspaceId, context.workspaceId),
					eq(workspaceConnectors.id, params.connectorId)
				)
			);
		if (!lookup) throw new ActionError('Aturan konektor tidak ditemukan');

		const [account] = await db
			.select({ archivedAt: cashAccounts.archivedAt })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, lookup.cashAccountId)
				)
			)
			.for('update');
		if (params.status === 'menunggu_server' && (!account || account.archivedAt)) {
			throw new ActionError('Rekening kas sudah diarsipkan sehingga aturan tidak bisa diaktifkan');
		}

		const [existing] = await db
			.select({
				id: workspaceConnectors.id,
				status: workspaceConnectors.status,
				version: workspaceConnectors.version
			})
			.from(workspaceConnectors)
			.where(
				and(
					eq(workspaceConnectors.workspaceId, context.workspaceId),
					eq(workspaceConnectors.id, params.connectorId)
				)
			)
			.for('update');
		if (!existing) throw new ActionError('Aturan konektor tidak ditemukan');

		await db
			.update(workspaceConnectors)
			.set({
				status: params.status,
				...(params.status === 'menunggu_server' ? { lastErrorReason: null } : {}),
				version: sql`${workspaceConnectors.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(workspaceConnectors.workspaceId, context.workspaceId),
					eq(workspaceConnectors.id, params.connectorId)
				)
			);

		return {
			entityType: 'workspace_connector',
			entityId: existing.id,
			before: { status: existing.status, version: existing.version },
			after: { status: params.status, version: existing.version + 1 }
		};
	}
});

const connectorConnectMailbox = define({
	type: 'connector.connect_mailbox',
	risk: 'R2',
	schema: z
		.object({
			cashAccountId: z.uuid(),
			host: text(255).refine(isValidImapHost, {
				message: 'Host server IMAP tidak valid (contoh: imap.gmail.com)'
			}),
			port: z.number().int().min(1).max(65535),
			email: z.string().trim().email().max(254),
			secure: z.boolean().default(true)
		})
		.strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.cashAccountId));
		return {
			summary: `Hubungkan mailbox ${params.email} untuk ${acc?.name ?? 'rekening'}`,
			impacts: [
				'Menyimpan alamat mailbox IMAP baca-saja (INBOX) tanpa menyimpan kata sandi di riwayat usulan.',
				'Kata sandi aplikasi hanya disimpan di brankas terenkripsi terpisah.'
			]
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [existing] = await db
			.select({ id: workspaceConnectors.id })
			.from(workspaceConnectors)
			.where(
				and(
					eq(workspaceConnectors.cashAccountId, params.cashAccountId),
					eq(workspaceConnectors.connectorKey, 'kas_email_notifikasi')
				)
			);
		return [
			{ table: 'cash_accounts', id: params.cashAccountId },
			...(existing ? [{ table: 'workspace_connectors' as const, id: existing.id }] : [])
		];
	},
	execute: async (db, params, context) => {
		const [account] = await db
			.select({ id: cashAccounts.id, archivedAt: cashAccounts.archivedAt })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, params.cashAccountId)
				)
			)
			.for('update');
		if (!account || account.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

		const [existing] = await db
			.select()
			.from(workspaceConnectors)
			.where(
				and(
					eq(workspaceConnectors.workspaceId, context.workspaceId),
					eq(workspaceConnectors.cashAccountId, params.cashAccountId),
					eq(workspaceConnectors.connectorKey, 'kas_email_notifikasi')
				)
			)
			.for('update');
		if (!existing)
			throw new ActionError(
				'Simpan aturan pengirim email mutasi lebih dulu sebelum menyambungkan mailbox'
			);

		await db
			.update(workspaceConnectors)
			.set({
				imapHost: params.host.toLowerCase(),
				imapPort: params.port,
				imapEmail: params.email.toLowerCase(),
				imapSecure: params.secure,
				status: 'menunggu_server',
				lastErrorReason: null,
				imapUidValidity: null,
				imapLastUid: null,
				version: sql`${workspaceConnectors.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(workspaceConnectors.workspaceId, context.workspaceId),
					eq(workspaceConnectors.id, existing.id)
				)
			);

		return {
			entityType: 'workspace_connector',
			entityId: existing.id,
			before: {
				imapEmail: existing.imapEmail,
				imapPort: existing.imapPort,
				imapSecure: existing.imapSecure,
				status: existing.status,
				version: existing.version
			},
			after: {
				imapEmail: params.email.toLowerCase(),
				imapPort: params.port,
				imapSecure: params.secure,
				status: 'menunggu_server',
				version: existing.version + 1
			}
		};
	}
});

export const mcpTokenCreate = define({
	type: 'mcp_token.create',
	risk: 'R2',
	userOnly: true,
	schema: z
		.object({
			label: text(80),
			scope: z.enum(['read', 'propose']),
			tokenPrefix: text(16),
			tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
			expiresInDays: z.number().int().min(1).max(365).default(90)
		})
		.strict(),
	describe: (params) => ({
		summary: `Buat token MCP eksternal "${params.label}" (${params.scope})`,
		impacts: [
			params.scope === 'propose'
				? 'Mengizinkan klien MCP eksternal membaca data usaha dan mengajukan usulan (aksi berdampak tetap menunggu persetujuan R2).'
				: 'Mengizinkan klien MCP eksternal hanya membaca data usaha workspace ini.',
			'Token mentah tidak pernah disimpan di database atau audit.'
		]
	}),
	execute: async (db, params, context) => {
		const userId = context.actor.type === 'user' ? context.actor.id : null;
		if (!userId) throw new ActionError('Token MCP hanya dapat dibuat oleh pengguna.');
		const expiresAt = new Date(Date.now() + params.expiresInDays * 86_400_000);
		try {
			const res = await db.execute<{
				id: string;
				label: string;
				scope: string;
				token_prefix: string;
				expires_at: Date;
			}>(
				sql`SELECT * FROM create_mcp_token(${params.label}, ${params.scope}, ${params.tokenPrefix}, ${params.tokenHash}, ${userId}, ${expiresAt})`
			);
			const created = res.rows[0];
			if (!created) throw new ActionError('Gagal membuat token MCP.');
			return {
				entityType: 'workspace_mcp_token',
				entityId: created.id,
				before: null,
				after: {
					label: created.label,
					scope: created.scope,
					tokenPrefix: created.token_prefix,
					expiresAt: created.expires_at
				}
			};
		} catch (err) {
			if (
				typeof err === 'object' &&
				err !== null &&
				'code' in err &&
				(err as { code?: string }).code === 'NA401'
			) {
				throw new ActionError('Batas maksimal 10 token MCP aktif tercapai.');
			}
			throw err;
		}
	}
});

const mcpTokenRevoke = define({
	type: 'mcp_token.revoke',
	risk: 'R1',
	userOnly: true,
	schema: z
		.object({
			tokenId: z.uuid()
		})
		.strict(),
	describe: () => ({
		summary: 'Cabut token MCP eksternal',
		impacts: ['Menghentikan segera seluruh akses MCP eksternal yang memakai token ini.']
	}),
	execute: async (db, params) => {
		const res = await db.execute<{ revoked: boolean }>(
			sql`SELECT revoke_mcp_token(${params.tokenId}) AS revoked`
		);
		if (!res.rows[0]?.revoked) {
			throw new ActionError('Token MCP tidak ditemukan atau sudah dicabut.');
		}
		return {
			entityType: 'workspace_mcp_token',
			entityId: params.tokenId,
			before: { revoked: false },
			after: { revoked: true }
		};
	}
});

export const connectionActions: ActionDefinition[] = [
	connectorConfigureBankEmail,
	connectorConnectMailbox,
	connectorSetStatus,
	mcpTokenCreate,
	mcpTokenRevoke
];
