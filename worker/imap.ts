import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIPv4, isIPv6 } from 'node:net';
import { ImapFlow, type SearchObject } from 'imapflow';
import { simpleParser } from 'mailparser';
import type pg from 'pg';
import {
	matchesSenderFilter,
	parseBankEmails,
	syntheticBankNotificationParser,
	type BankEmailMessage,
	type BankEmailParser
} from '../src/lib/cash/bank-email-parser.ts';
import { imapSecretKind, sanitizeImapError } from '../src/lib/connections/connectors.ts';
import { payloadHash, policyVersion, requestHash } from '../src/lib/server/gateway/canonical.ts';
import type { SecretsKeyRing } from '../src/lib/server/vault/crypto.ts';
import { getWorkerSecretsKeyRing, readSecretForWorker } from './secrets.ts';

function isInternalAddress(address: string) {
	if (isIPv4(address)) {
		const [a, b] = address.split('.').map(Number);
		return (
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 100 && b >= 64 && b <= 127) ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			a >= 224
		);
	}
	if (isIPv6(address)) {
		const lower = address.toLowerCase();
		if (lower.startsWith('::ffff:')) return isInternalAddress(lower.slice(7));
		return (
			lower === '::' ||
			lower === '::1' ||
			lower.startsWith('fc') ||
			lower.startsWith('fd') ||
			lower.startsWith('fe8') ||
			lower.startsWith('fe9') ||
			lower.startsWith('fea') ||
			lower.startsWith('feb')
		);
	}
	return true;
}

async function resolvePublicImapAddress(host: string) {
	const addresses = await lookup(host, { all: true });
	if (addresses.length === 0 || addresses.some((entry) => isInternalAddress(entry.address))) {
		throw new Error('Host IMAP tidak diizinkan');
	}
	return addresses[0].address;
}

export const defaultMaxImapMessages = 50;
export const defaultImapTimeoutMs = 30_000;
const maxSourceBytes = 524_288;

export type DueImapConnector = {
	id: string;
	workspace_id: string;
	cash_account_id: string;
	imap_host: string;
	imap_port: number;
	imap_email: string;
	imap_secure: boolean;
	sender_filter: string;
	effective_from: string | Date;
	status: string;
	imap_uid_validity: number | string | null;
	imap_last_uid: number | string | null;
	version: number;
};

export type ImapFetchOptions = {
	host: string;
	port: number;
	email: string;
	password: string;
	secure: boolean;
	senderFilter: string;
	effectiveFrom: string;
	timezone?: string;
	lastUidValidity?: number | null;
	lastUid?: number | null;
	maxMessages?: number;
	timeoutMs?: number;
	allowPlaintextForTest?: boolean;
};

export type ImapSyncOptions = {
	keyRing?: SecretsKeyRing;
	parser?: BankEmailParser;
	maxMessages?: number;
	timeoutMs?: number;
	allowPlaintextForTest?: boolean;
};

export type ImapSyncResult =
	| { ok: false; skipped: 'no_secret' | 'archived_account' | 'connector_changed' }
	| { ok: false; status: 'perlu_sambung_ulang' | 'menunggu_server'; reason: string }
	| {
			ok: true;
			status: 'aktif';
			fetched: number;
			matched: number;
			imported: number;
			skipped: number;
			batchId: string | null;
			proposalId: string | null;
	  };

function formatDateInTimezone(date: Date, timeZone: string): string {
	return new Intl.DateTimeFormat('en-CA', { timeZone }).format(date);
}

function normalizeIsoDate(value: string | Date): string {
	if (value instanceof Date) {
		return value.toISOString().slice(0, 10);
	}
	return String(value).slice(0, 10);
}

async function inWorkspaceTx<T>(
	pool: pg.Pool,
	workspaceId: string,
	work: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
	const client = await pool.connect();
	let broken = false;
	try {
		await client.query('BEGIN');
		await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);
		const result = await work(client);
		await client.query('COMMIT');
		return result;
	} catch (error) {
		try {
			await client.query('ROLLBACK');
		} catch {
			broken = true;
		}
		throw error;
	} finally {
		client.release(broken);
	}
}

export async function fetchBankEmailsFromImap(options: ImapFetchOptions): Promise<{
	messages: BankEmailMessage[];
	uidValidity: number | null;
	highestUid: number | null;
}> {
	const timeoutMs = options.timeoutMs ?? defaultImapTimeoutMs;
	const maxMessages = Math.max(1, options.maxMessages ?? defaultMaxImapMessages);
	const timezone = options.timezone ?? 'Asia/Jakarta';
	const lastUidValidity = options.lastUidValidity ?? null;
	const lastUid = options.lastUid ?? null;

	const connectHost = options.allowPlaintextForTest
		? options.host
		: await resolvePublicImapAddress(options.host);

	const client = new ImapFlow({
		host: connectHost,
		port: options.port,
		secure: options.secure,
		...(options.secure ? {} : { doSTARTTLS: !options.allowPlaintextForTest }),
		auth: { user: options.email, pass: options.password },
		logger: false,
		emitLogs: false,
		disableAutoIdle: true,
		connectionTimeout: Math.min(10_000, timeoutMs),
		greetingTimeout: Math.min(10_000, timeoutMs),
		socketTimeout: Math.min(15_000, timeoutMs),
		tls: { rejectUnauthorized: true, servername: options.host }
	});
	client.on('error', () => undefined);

	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			client.close();
			const err = new Error('ETIMEDOUT') as Error & { code?: string };
			err.code = 'ETIMEDOUT';
			reject(err);
		}, timeoutMs);
	});

	const run = async () => {
		await client.connect();
		const lock = await client.getMailboxLock('INBOX', { readOnly: true });
		try {
			const mailboxUidValidity = client.mailbox ? Number(client.mailbox.uidValidity) : null;
			const sinceDate = new Date(`${options.effectiveFrom}T00:00:00Z`);
			sinceDate.setUTCDate(sinceDate.getUTCDate() - 1);

			const searchQuery: SearchObject = {
				from: options.senderFilter,
				since: sinceDate
			};
			const canResumeUid =
				lastUidValidity !== null &&
				mailboxUidValidity === lastUidValidity &&
				lastUid !== null &&
				lastUid > 0;
			if (canResumeUid) {
				searchQuery.uid = `${lastUid + 1}:*`;
			}

			const rawUids = await client.search(searchQuery, { uid: true });
			const sortedUids = Array.isArray(rawUids) ? [...rawUids].sort((a, b) => a - b) : [];
			const filteredUids = canResumeUid
				? sortedUids.filter((uid) => uid > (lastUid ?? 0))
				: sortedUids;
			const targetUids = filteredUids.slice(0, maxMessages);

			if (targetUids.length === 0) {
				return {
					messages: [] as BankEmailMessage[],
					uidValidity: mailboxUidValidity,
					highestUid: canResumeUid ? lastUid : 0
				};
			}

			const messages: BankEmailMessage[] = [];
			let highestUid: number | null = canResumeUid ? lastUid : null;

			for await (const msg of client.fetch(
				targetUids,
				{ uid: true, internalDate: true, source: { maxLength: maxSourceBytes } },
				{ uid: true }
			)) {
				highestUid = highestUid === null ? msg.uid : Math.max(highestUid, msg.uid);
				if (!msg.source) continue;
				const parsed = await simpleParser(msg.source);
				const from = (parsed.from?.value ?? []).map((entry) => entry.address ?? '').filter(Boolean);
				const msgDate =
					parsed.date ?? (msg.internalDate ? new Date(msg.internalDate) : new Date(0));
				if (Number.isNaN(msgDate.getTime())) continue;
				if (!matchesSenderFilter(from, options.senderFilter)) continue;
				if (formatDateInTimezone(msgDate, timezone) < options.effectiveFrom) continue;

				messages.push({
					uid: msg.uid,
					messageId: parsed.messageId ? parsed.messageId.trim() : null,
					from,
					subject: (parsed.subject ?? '').trim(),
					date: msgDate,
					text: (parsed.text ?? '').trim()
				});
			}

			return {
				messages,
				uidValidity: mailboxUidValidity,
				highestUid
			};
		} finally {
			lock.release();
			await client.logout().catch(() => client.close());
		}
	};

	try {
		return await Promise.race([run(), deadline]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

export async function syncImapConnectorById(
	pool: pg.Pool,
	connectorId: string,
	options: ImapSyncOptions = {}
): Promise<ImapSyncResult | null> {
	const { rows } = await pool.query<DueImapConnector>(
		'SELECT * FROM get_imap_connector_for_worker($1)',
		[connectorId]
	);
	const connector = rows[0];
	if (!connector) return null;
	return syncImapConnector(pool, connector, options);
}

export async function syncImapConnector(
	pool: pg.Pool,
	connector: DueImapConnector,
	options: ImapSyncOptions = {}
): Promise<ImapSyncResult> {
	const keyRing = options.keyRing ?? getWorkerSecretsKeyRing();
	const secret = await readSecretForWorker(
		pool,
		{ workspaceId: connector.workspace_id, kind: imapSecretKind(connector.id) },
		keyRing
	);
	if (!secret) {
		return { ok: false, skipped: 'no_secret' };
	}

	const timezone = await inWorkspaceTx(pool, connector.workspace_id, async (client) => {
		const { rows } = await client.query<{ timezone: string }>(
			'SELECT timezone FROM workspaces WHERE id = $1',
			[connector.workspace_id]
		);
		return rows[0]?.timezone ?? 'Asia/Jakarta';
	});

	const effectiveFrom = normalizeIsoDate(connector.effective_from);
	const lastUidValidity =
		connector.imap_uid_validity === null || connector.imap_uid_validity === undefined
			? null
			: Number(connector.imap_uid_validity);
	const lastUid =
		connector.imap_last_uid === null || connector.imap_last_uid === undefined
			? null
			: Number(connector.imap_last_uid);

	let fetched: Awaited<ReturnType<typeof fetchBankEmailsFromImap>>;
	try {
		fetched = await fetchBankEmailsFromImap({
			host: connector.imap_host,
			port: connector.imap_port,
			email: connector.imap_email,
			password: secret.plaintext,
			secure: connector.imap_secure,
			senderFilter: connector.sender_filter,
			effectiveFrom,
			timezone,
			lastUidValidity,
			lastUid,
			maxMessages: options.maxMessages,
			timeoutMs: options.timeoutMs,
			allowPlaintextForTest: options.allowPlaintextForTest
		});
	} catch (error) {
		const sanitized = sanitizeImapError(error);
		await inWorkspaceTx(pool, connector.workspace_id, async (client) => {
			await client.query(
				`UPDATE workspace_connectors
				 SET status = $3,
				     last_error_reason = $4,
				     last_synced_at = now(),
				     version = CASE WHEN status <> $3 THEN version + 1 ELSE version END,
				     updated_at = now()
				 WHERE workspace_id = $1 AND id = $2
				   AND version = $5 AND status IN ('menunggu_server', 'aktif')`,
				[
					connector.workspace_id,
					connector.id,
					sanitized.status,
					sanitized.reason,
					connector.version
				]
			);
		});
		return { ok: false, status: sanitized.status, reason: sanitized.reason };
	}

	const { matched, skippedCount } = parseBankEmails(
		fetched.messages,
		options.parser ?? syntheticBankNotificationParser
	);

	return inWorkspaceTx(pool, connector.workspace_id, async (client) => {
		const accRes = await client.query<{ id: string; version: number; archived_at: Date | null }>(
			`SELECT id, version, archived_at FROM cash_accounts
			 WHERE workspace_id = $1 AND id = $2
			 FOR UPDATE`,
			[connector.workspace_id, connector.cash_account_id]
		);
		const account = accRes.rows[0];
		if (!account || account.archived_at) {
			await client.query(
				`UPDATE workspace_connectors
				 SET status = 'nonaktif',
				     version = CASE WHEN status <> 'nonaktif' THEN version + 1 ELSE version END,
				     updated_at = now()
				 WHERE workspace_id = $1 AND id = $2`,
				[connector.workspace_id, connector.id]
			);
			return { ok: false, skipped: 'archived_account' };
		}

		const current = await client.query<{ status: string; version: number }>(
			`SELECT status, version FROM workspace_connectors
			 WHERE workspace_id = $1 AND id = $2
			 FOR UPDATE`,
			[connector.workspace_id, connector.id]
		);
		const live = current.rows[0];
		if (
			!live ||
			!['menunggu_server', 'aktif'].includes(live.status) ||
			Number(live.version) !== Number(connector.version)
		) {
			return { ok: false, skipped: 'connector_changed' };
		}

		let batchId: string | null = null;
		let proposalId: string | null = null;
		let importedCount = 0;
		let totalSkippedCount = skippedCount;

		if (matched.length > 0) {
			const prepared = matched.map(({ message, mutation }, index) => {
				const identity = message.messageId ?? `${fetched.uidValidity}:${message.uid}`;
				const dedupKey = createHash('sha256')
					.update(`imap|${connector.cash_account_id}|${identity}`, 'utf8')
					.digest('hex');
				return {
					rowNo: index + 1,
					...mutation,
					dedupKey
				};
			});

			const dedupKeys = [...new Set(prepared.map((row) => row.dedupKey))];
			const existingRes = await client.query<{ dedup_key: string }>(
				`SELECT dedup_key FROM cash_transactions
				 WHERE workspace_id = $1
				   AND account_id = $2
				   AND status <> 'dibatalkan'
				   AND dedup_key = ANY($3::text[])`,
				[connector.workspace_id, connector.cash_account_id, dedupKeys]
			);
			const existingKeys = new Set(existingRes.rows.map((row) => row.dedup_key));

			const finalRows = prepared.map((row) => ({
				...row,
				rowStatus: existingKeys.has(row.dedupKey) ? ('duplikat' as const) : ('siap' as const),
				errorReason: existingKeys.has(row.dedupKey) ? 'Transaksi sudah pernah diimpor' : null
			}));

			const validRows = finalRows.filter((row) => row.rowStatus === 'siap').length;
			const skippedRows = finalRows.filter((row) => row.rowStatus === 'duplikat').length;
			const today = formatDateInTimezone(new Date(), timezone);
			const fileName = `imap-${today}-${connector.id.slice(0, 8)}.eml`;
			const fileSha256 = createHash('sha256')
				.update(
					JSON.stringify({
						connectorId: connector.id,
						uidValidity: fetched.uidValidity,
						items: matched.map(({ message, mutation }) => ({
							uid: message.uid,
							messageId: message.messageId,
							...mutation
						}))
					}),
					'utf8'
				)
				.digest('hex');

			const batchRes = await client.query<{ id: string }>(
				`INSERT INTO cash_import_batches (
				   workspace_id, account_id, file_name, file_sha256,
				   total_rows, valid_rows, skipped_rows, error_rows,
				   created_by_type
				 ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 'system')
				 ON CONFLICT (workspace_id, account_id, file_sha256)
				 WHERE status <> 'dibatalkan'
				 DO NOTHING
				 RETURNING id`,
				[
					connector.workspace_id,
					connector.cash_account_id,
					fileName,
					fileSha256,
					finalRows.length,
					validRows,
					skippedRows
				]
			);

			if (batchRes.rows[0]) {
				batchId = batchRes.rows[0].id;
				importedCount = validRows;
				totalSkippedCount = skippedCount + skippedRows;
				for (const row of finalRows) {
					await client.query(
						`INSERT INTO cash_import_rows (
						   workspace_id, batch_id, row_no, trx_date, direction, amount_idr,
						   external_ref, description, dedup_key, row_status, error_reason
						 ) VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11)`,
						[
							connector.workspace_id,
							batchId,
							row.rowNo,
							row.trxDate,
							row.direction,
							row.amountIdr,
							row.externalRef,
							row.description,
							row.dedupKey,
							row.rowStatus,
							row.errorReason
						]
					);
				}

				if (validRows > 0) {
					const params = { batchId };
					const baseVersions = {
						[`cash_accounts:${connector.cash_account_id}`]: account.version,
						[`cash_import_batches:${batchId}`]: 1
					};
					const reqHash = requestHash({
						workspaceId: connector.workspace_id,
						actionType: 'cash_import.commit',
						params
					});
					const payHash = payloadHash({
						workspaceId: connector.workspace_id,
						actionType: 'cash_import.commit',
						params,
						baseVersions,
						policyVersion
					});
					const summary = `Impor mutasi ${fileName} (${validRows} baris siap) ke Belum dikategorikan`;
					const impacts = [
						'Menyimpan baris siap ke tab Belum dikategorikan sebagai draf.',
						'Saldo rekening belum berubah sampai transaksi dikategorikan atau dicocokkan.'
					];

					const propRes = await client.query<{ id: string }>(
						`INSERT INTO proposals (
						   workspace_id, proposer_type, proposer_id, action_type, risk_class,
						   params, policy_version, request_hash, payload_hash, base_versions,
						   summary, impacts, status, expires_at, idempotency_key
						 ) VALUES (
						   $1, 'system', NULL, 'cash_import.commit', 'R2',
						   $2::jsonb, $3, $4, $5, $6::jsonb,
						   $7, $8::jsonb, 'menunggu', now() + interval '24 hours', $9
						 )
						 ON CONFLICT (workspace_id, idempotency_key) DO NOTHING
						 RETURNING id`,
						[
							connector.workspace_id,
							JSON.stringify(params),
							policyVersion,
							reqHash,
							payHash,
							JSON.stringify(baseVersions),
							summary,
							JSON.stringify(impacts),
							`imap:${batchId}`
						]
					);
					if (propRes.rows[0]) {
						proposalId = propRes.rows[0].id;
						await client.query(
							`SELECT append_audit('system', NULL, 'usulan_dibuat', 'proposal', $1::uuid, $1::uuid, NULL, $2::jsonb)`,
							[
								proposalId,
								JSON.stringify({
									actionType: 'cash_import.commit',
									riskClass: 'R2',
									summary
								})
							]
						);
					}
				}
			} else {
				totalSkippedCount = skippedCount + finalRows.length;
			}
		}

		await client.query(
			`UPDATE workspace_connectors
			 SET status = 'aktif',
			     last_error_reason = NULL,
			     imap_uid_validity = COALESCE($3, imap_uid_validity),
			     imap_last_uid = COALESCE($4, imap_last_uid),
			     last_synced_at = now(),
			     last_imported_count = $5,
			     last_skipped_count = $6,
			     version = CASE WHEN status <> 'aktif' THEN version + 1 ELSE version END,
			     updated_at = now()
			 WHERE workspace_id = $1 AND id = $2`,
			[
				connector.workspace_id,
				connector.id,
				fetched.uidValidity,
				fetched.highestUid,
				importedCount,
				totalSkippedCount
			]
		);

		return {
			ok: true,
			status: 'aktif',
			fetched: fetched.messages.length,
			matched: matched.length,
			imported: importedCount,
			skipped: totalSkippedCount,
			batchId,
			proposalId
		};
	});
}
