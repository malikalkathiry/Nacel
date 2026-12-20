import { randomBytes } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
	parseBankEmails,
	syntheticBankNotificationParser
} from '../../src/lib/cash/bank-email-parser.ts';
import { imapSecretKind, sanitizeImapError } from '../../src/lib/connections/connectors.ts';
import { enqueueRun } from '../../src/lib/server/agent/enqueue.ts';
import { hashRunToken, newRunToken } from '../../src/lib/server/agent/run-token.ts';
import { callTool } from '../../src/lib/server/agent/tool-call.ts';
import { getCashImportBatch, listCashTransactions } from '../../src/lib/server/cash/read.ts';
import { listConnectionsOverview } from '../../src/lib/server/connections/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import {
	auditEvents,
	cashAccounts,
	cashImportBatches,
	proposals,
	workspaceConnectors
} from '../../src/lib/server/db/schema.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import {
	decideAndExecute,
	submitProposal,
	type GatewayContext
} from '../../src/lib/server/gateway/service.ts';
import { createSecretsKeyRing } from '../../src/lib/server/vault/crypto.ts';
import { hasSecret, putSecret } from '../../src/lib/server/vault/index.ts';
import { actions, load } from '../../src/routes/(app)/koneksi/+page.server.ts';
import { createHermesClient } from '../../worker/hermes.ts';
import {
	fetchBankEmailsFromImap,
	syncImapConnector,
	type DueImapConnector
} from '../../worker/imap.ts';
import { startWorker } from '../../worker/index.ts';
import { useDatabase } from '../support/database.ts';
import { failureCode } from '../support/errors.ts';

const database = useDatabase();
const cleanups: Array<() => Promise<void>> = [];

afterAll(async () => {
	await Promise.all(cleanups.map((fn) => fn()));
});

type FakeImapMessage = {
	uid: number;
	internalDate: string;
	raw: string;
};

type FakeImapServerOptions = {
	email: string;
	password: string;
	uidValidity?: number;
	messages: FakeImapMessage[];
	hangOnSearch?: boolean;
};

function buildSyntheticEml(input: {
	from: string;
	to: string;
	date: string;
	subject: string;
	messageId: string;
	body: string;
}): string {
	return [
		`From: ${input.from}`,
		`To: ${input.to}`,
		`Date: ${input.date}`,
		`Subject: ${input.subject}`,
		`Message-ID: <${input.messageId}>`,
		'MIME-Version: 1.0',
		'Content-Type: text/plain; charset=utf-8',
		'',
		input.body
	].join('\r\n');
}

function parseSearchUids(command: string, messages: FakeImapMessage[]): number[] {
	const uidMatch = /\bUID\s+(\d+):(\*|\d+)/i.exec(command);
	const minUid = uidMatch ? Number(uidMatch[1]) : 1;
	const maxUid = uidMatch && uidMatch[2] !== '*' ? Number(uidMatch[2]) : Number.POSITIVE_INFINITY;
	return messages
		.map((m) => m.uid)
		.filter((uid) => uid >= minUid && uid <= maxUid)
		.sort((a, b) => a - b);
}

function parseUidSet(spec: string): Set<number> {
	const result = new Set<number>();
	for (const part of spec.split(',')) {
		if (part.includes(':')) {
			const [a, b] = part.split(':').map(Number);
			for (let i = a; i <= b; i += 1) result.add(i);
		} else {
			result.add(Number(part));
		}
	}
	return result;
}

async function startFakeImapServer(options: FakeImapServerOptions) {
	const commandsSeen: string[] = [];
	const sockets = new Set<Socket>();
	let uidValidity = options.uidValidity ?? 1001;
	let messages = [...options.messages];

	const server = createServer((socket) => {
		sockets.add(socket);
		socket.on('close', () => sockets.delete(socket));
		socket.write('* OK [CAPABILITY IMAP4rev1] Fake IMAP Ready\r\n');

		let buffer = '';
		socket.on('data', (chunk) => {
			buffer += chunk.toString('utf8');
			while (buffer.includes('\r\n')) {
				const idx = buffer.indexOf('\r\n');
				const line = buffer.slice(0, idx);
				buffer = buffer.slice(idx + 2);
				if (!line) continue;

				const spaceIdx = line.indexOf(' ');
				if (spaceIdx <= 0) continue;
				const tag = line.slice(0, spaceIdx);
				const rest = line.slice(spaceIdx + 1);
				const cmdName = rest.split(' ')[0].toUpperCase();
				commandsSeen.push(
					cmdName === 'UID' ? `UID ${rest.split(' ')[1]?.toUpperCase() ?? ''}` : cmdName
				);

				if (cmdName === 'CAPABILITY') {
					socket.write('* CAPABILITY IMAP4rev1\r\n');
					socket.write(`${tag} OK CAPABILITY completed\r\n`);
				} else if (cmdName === 'LOGIN') {
					const args = [...rest.matchAll(/"([^"]*)"|(\S+)/g)].slice(1).map((m) => m[1] ?? m[2]);
					const [user, pass] = args;
					if (user === options.email && pass === options.password) {
						socket.write(`${tag} OK [CAPABILITY IMAP4rev1] Logged in\r\n`);
					} else {
						socket.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
					}
				} else if (cmdName === 'AUTHENTICATE') {
					socket.write(`${tag} NO [AUTHENTICATIONFAILED] Unsupported\r\n`);
				} else if (cmdName === 'LIST') {
					if (/""\s+""\s*$/.test(rest)) {
						socket.write('* LIST (\\Noselect) "/" ""\r\n');
					} else {
						socket.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
					}
					socket.write(`${tag} OK LIST completed\r\n`);
				} else if (cmdName === 'EXAMINE') {
					const nextUid = (messages.reduce((max, m) => Math.max(max, m.uid), 0) || 0) + 1;
					socket.write(`* ${messages.length} EXISTS\r\n`);
					socket.write('* 0 RECENT\r\n');
					socket.write(`* OK [UIDVALIDITY ${uidValidity}] UIDs valid\r\n`);
					socket.write(`* OK [UIDNEXT ${nextUid}] Predicted next UID\r\n`);
					socket.write('* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)\r\n');
					socket.write(`${tag} OK [READ-ONLY] EXAMINE completed\r\n`);
				} else if (cmdName === 'NOOP') {
					socket.write(`${tag} OK NOOP completed\r\n`);
				} else if (cmdName === 'LOGOUT') {
					socket.write('* BYE Logging out\r\n');
					socket.write(`${tag} OK LOGOUT completed\r\n`);
					socket.end();
				} else if (cmdName === 'UID') {
					const parts = rest.split(' ');
					const subCmd = parts[1]?.toUpperCase();
					if (subCmd === 'SEARCH') {
						if (options.hangOnSearch) continue;
						const matchedUids = parseSearchUids(rest, messages);
						socket.write(`* SEARCH${matchedUids.length ? ` ${matchedUids.join(' ')}` : ''}\r\n`);
						socket.write(`${tag} OK SEARCH completed\r\n`);
					} else if (subCmd === 'FETCH') {
						const uidSet = parseUidSet(parts[2] ?? '');
						const selected = messages
							.filter((m) => uidSet.has(m.uid))
							.sort((a, b) => a.uid - b.uid);
						for (let i = 0; i < selected.length; i += 1) {
							const msg = selected[i];
							const seq = i + 1;
							const rawBytes = Buffer.from(msg.raw, 'utf8');
							socket.write(
								`* ${seq} FETCH (UID ${msg.uid} INTERNALDATE "${msg.internalDate}" BODY[] {${rawBytes.length}}\r\n`
							);
							socket.write(rawBytes);
							socket.write(')\r\n');
						}
						socket.write(`${tag} OK FETCH completed\r\n`);
					} else {
						socket.write(`${tag} NO Read-only server\r\n`);
					}
				} else {
					socket.write(`${tag} NO Command not permitted\r\n`);
				}
			}
		});
	});

	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;

	cleanups.push(
		() =>
			new Promise<void>((resolve) => {
				for (const s of sockets) s.destroy();
				server.close(() => resolve());
			})
	);

	return {
		host: '127.0.0.1',
		port,
		commandsSeen,
		setMessages(next: FakeImapMessage[], nextUidValidity?: number) {
			messages = [...next];
			if (nextUidValidity !== undefined) uidValidity = nextUidValidity;
		}
	};
}

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const user = { type: 'user' as const, id: created.userId };
	const agent = { type: 'agent' as const, id: null };
	const context = (actor: typeof user | typeof agent): GatewayContext => ({
		workspaceId: created.workspaceId,
		actor
	});
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);

	return {
		...created,
		user,
		agent,
		run,
		submit: (actor: typeof user | typeof agent, actionType: string, params: unknown) =>
			run((db) =>
				submitProposal(db, context(actor), {
					actionType,
					params,
					idempotencyKey: crypto.randomUUID(),
					mode: actor.type === 'user' ? 'direct' : 'propose'
				})
			),
		approve: (proposalId: string, payloadHash: string) =>
			decideAndExecute(run, context(user), {
				proposalId,
				decision: 'setuju',
				payloadHash
			}),
		postAction: (handler: (event: never) => unknown, fields: Record<string, string>) => {
			const form = new FormData();
			form.set('idempotencyKey', crypto.randomUUID());
			for (const [k, v] of Object.entries(fields)) form.set(k, v);
			return handler({
				request: new Request('http://localhost/koneksi', { method: 'POST', body: form }),
				locals: { session: created, withWorkspace: run }
			} as never);
		}
	};
}

describe('pembaca email mutasi bank IMAP baca-saja', () => {
	it('mengurai format sintetis dan melewati pesan tidak cocok tanpa menebak', () => {
		const validCredit = {
			uid: 1,
			messageId: 'msg-1@bca.co.id',
			from: ['notifikasi@bca.co.id'],
			subject: 'Notifikasi Mutasi Rekening [NACEL-SIM]',
			date: new Date('2026-12-10T02:00:00Z'),
			text: [
				'Jenis: Kredit (Uang Masuk)',
				'Tanggal: 2026-12-10',
				'Nominal: Rp 1.250.000',
				'Referensi: REF-001',
				'Keterangan: Transfer masuk Toko Maju'
			].join('\n')
		};
		const validDebit = {
			uid: 2,
			messageId: 'msg-2@bca.co.id',
			from: ['notifikasi@bca.co.id'],
			subject: 'Notifikasi Mutasi Rekening [NACEL-SIM]',
			date: new Date('2026-12-11T02:00:00Z'),
			text: [
				'Tipe: Debit',
				'Tanggal: 11/12/2026',
				'Jumlah: 75000',
				'Keterangan: Biaya admin bulanan'
			].join('\n')
		};
		const promoEmail = {
			uid: 3,
			messageId: 'msg-3@bca.co.id',
			from: ['notifikasi@bca.co.id'],
			subject: 'Promo akhir tahun untuk nasabah',
			date: new Date('2026-12-11T03:00:00Z'),
			text: 'Dapatkan bunga spesial!'
		};
		const missingNominal = {
			uid: 4,
			messageId: 'msg-4@bca.co.id',
			from: ['notifikasi@bca.co.id'],
			subject: 'Notifikasi Mutasi Rekening',
			date: new Date('2026-12-11T04:00:00Z'),
			text: 'Jenis: Masuk\nTanggal: 2026-12-11\nKeterangan: Tanpa nominal'
		};
		const duplicateField = {
			uid: 5,
			messageId: 'msg-5@bca.co.id',
			from: ['notifikasi@bca.co.id'],
			subject: 'Notifikasi Mutasi Rekening',
			date: new Date('2026-12-11T05:00:00Z'),
			text: 'Jenis: Masuk\nJenis: Keluar\nTanggal: 2026-12-11\nNominal: 50000\nKeterangan: Ambigu'
		};

		const parsed = parseBankEmails(
			[validCredit, validDebit, promoEmail, missingNominal, duplicateField],
			syntheticBankNotificationParser
		);
		expect(parsed.matched).toHaveLength(2);
		expect(parsed.skippedCount).toBe(3);
		expect(parsed.matched[0].mutation).toEqual({
			trxDate: '2026-12-10',
			direction: 'masuk',
			amountIdr: 1250000,
			description: 'Transfer masuk Toko Maju',
			externalRef: 'REF-001'
		});
		expect(parsed.matched[1].mutation).toEqual({
			trxDate: '2026-12-11',
			direction: 'keluar',
			amountIdr: 75000,
			description: 'Biaya admin bulanan',
			externalRef: 'msg-2@bca.co.id'
		});

		const authErr = sanitizeImapError(
			Object.assign(new Error('Invalid credentials for host imap.secret.id'), {
				authenticationFailed: true
			})
		);
		expect(authErr.status).toBe('perlu_sambung_ulang');
		expect(authErr.reason).not.toContain('imap.secret.id');
	});

	it('menyimpan sandi mailbox hanya ke brankas, menolak password pada connector.connect_mailbox, dan tidak membocorkan rahasia', async () => {
		const a = await setupTenant('imap-ui-a');
		const b = await setupTenant('imap-ui-b');

		const [accA] = await a.run((db) =>
			db
				.insert(cashAccounts)
				.values({
					workspaceId: a.workspaceId,
					name: 'BCA Koneksi UI',
					accountType: 'bank',
					accountNumberLast4: '1122',
					openingBalanceIdr: 0,
					createdByType: 'user',
					createdById: a.userId
				})
				.returning()
		);

		const ruleRes = await a.submit(a.user, 'connector.configure_bank_email', {
			cashAccountId: accA.id,
			senderFilter: '@bca.co.id',
			mailboxHint: 'Mutasi BCA',
			effectiveFrom: '2026-12-01'
		});
		expect(ruleRes.kind).toBe('executed');

		const withExtraPassword = await a.submit(a.user, 'connector.connect_mailbox', {
			cashAccountId: accA.id,
			host: 'imap.example.invalid',
			port: 993,
			email: 'mutasi@toko.invalid',
			password: 'forbidden-in-action-params'
		});
		expect(withExtraPassword).toMatchObject({ kind: 'rejected', code: 'invalid_params' });

		const secretPass = 'app-password-rahasia-ui-9911';
		const saved = (await a.postAction(actions.connectMailbox, {
			cashAccountId: accA.id,
			host: 'imap.example.invalid',
			port: '993',
			email: 'mutasi@toko.invalid',
			password: secretPass,
			secure: 'true'
		})) as { done?: string };
		expect(saved.done).toContain('mutasi@toko.invalid');

		const overviewA = await a.run((db) => listConnectionsOverview(db));
		expect(overviewA.connectors).toHaveLength(1);
		const connector = overviewA.connectors[0];
		expect(connector.imapEmail).toBe('mutasi@toko.invalid');
		expect(connector.imapPort).toBe(993);
		expect(connector.hasMailboxPassword).toBe(true);
		expect(JSON.stringify(overviewA)).not.toContain(secretPass);

		const pageData = await load({ locals: { session: a, withWorkspace: a.run } } as never);
		expect(JSON.stringify(pageData)).not.toContain(secretPass);

		const auditRows = await a.run((db) => db.select().from(auditEvents));
		const proposalRows = await a.run((db) => db.select().from(proposals));
		expect(JSON.stringify(auditRows)).not.toContain(secretPass);
		expect(JSON.stringify(proposalRows)).not.toContain(secretPass);

		const hasVault = await a.run((db) =>
			hasSecret(db, { workspaceId: a.workspaceId, kind: imapSecretKind(connector.id) })
		);
		expect(hasVault).toBe(true);

		const queued = await a.run((db) =>
			enqueueRun(db, {
				workspaceId: a.workspaceId,
				userId: a.userId,
				threadId: null,
				prompt: 'Cek koneksi',
				workspaceDailyLimit: 100,
				globalDailyLimit: 1000
			})
		);
		if (!queued.ok) throw new Error('enqueue gagal');
		const token = newRunToken();
		await database.worker.query('SELECT * FROM claim_agent_run($1, $2, $3, 180)', [
			queued.runId,
			'w-imap',
			hashRunToken(token)
		]);
		const toolRes = await callTool(database.app, { token, tool: 'list_connections', body: {} });
		expect(toolRes.status).toBe(200);
		expect(JSON.stringify(toolRes.body)).not.toContain(secretPass);
		expect(JSON.stringify(toolRes.body)).not.toContain('imap.example.invalid');
		expect(JSON.stringify(toolRes.body)).not.toContain('mutasi@toko.invalid');

		const crossErr = await failureCode(() =>
			b.run((db) =>
				db.select().from(workspaceConnectors).where(eq(workspaceConnectors.id, connector.id))
			)
		);
		expect(crossErr).toBeUndefined();
		expect(await b.run((db) => listConnectionsOverview(db))).toMatchObject({ connectors: [] });

		const agentProposal = await a.submit(a.agent, 'connector.connect_mailbox', {
			cashAccountId: accA.id,
			host: 'imap2.example.invalid',
			port: 993,
			email: 'baru@toko.invalid',
			secure: true
		});
		expect(agentProposal.kind).toBe('pending');
		if (agentProposal.kind !== 'pending') throw new Error('expected pending');
		const approved = await a.approve(agentProposal.proposal.id, agentProposal.proposal.payloadHash);
		expect(approved.kind).toBe('executed');

		await a.submit(a.user, 'connector.set_status', {
			connectorId: connector.id,
			status: 'nonaktif'
		});
	});

	it('membaca INBOX baca-saja dari server IMAP palsu, menyaring sender/tanggal, membatasi jumlah/timeout, dan masuk ke jalur impor Kas + R2 commit', async () => {
		const a = await setupTenant('imap-sync-a');
		const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
		const mailboxEmail = 'kas@usaha-uji.invalid';
		const mailboxPass = 'imap-secret-dummy-7788';

		const emlBeforeDate = buildSyntheticEml({
			from: 'notifikasi@bca.co.id',
			to: mailboxEmail,
			date: 'Sat, 28 Nov 2026 10:00:00 +0700',
			subject: 'Notifikasi Mutasi Rekening [NACEL-SIM]',
			messageId: 'old-1@bca.co.id',
			body: 'Jenis: Masuk\nTanggal: 2026-11-28\nNominal: Rp 100.000\nKeterangan: Sebelum effectiveFrom'
		});
		const emlWrongSender = buildSyntheticEml({
			from: 'promo@spam.invalid',
			to: mailboxEmail,
			date: 'Wed, 02 Dec 2026 09:00:00 +0700',
			subject: 'Notifikasi Mutasi Rekening [NACEL-SIM]',
			messageId: 'spam-2@spam.invalid',
			body: 'Jenis: Masuk\nTanggal: 2026-12-02\nNominal: Rp 999.000\nKeterangan: Pengirim palsu'
		});
		const emlValid1 = buildSyntheticEml({
			from: 'notifikasi@bca.co.id',
			to: mailboxEmail,
			date: 'Wed, 02 Dec 2026 11:00:00 +0700',
			subject: 'Notifikasi Mutasi Rekening [NACEL-SIM]',
			messageId: 'valid-3@bca.co.id',
			body: 'Jenis: Kredit (Uang Masuk)\nTanggal: 2026-12-02\nNominal: Rp 250.000\nReferensi: BCA-001\nKeterangan: Pelunasan Invoice A'
		});
		const emlUnmatchedAllowed = buildSyntheticEml({
			from: 'info@bca.co.id',
			to: mailboxEmail,
			date: 'Thu, 03 Dec 2026 08:00:00 +0700',
			subject: 'Info Pemeliharaan Sistem',
			messageId: 'skip-4@bca.co.id',
			body: 'Layanan akan dirawat pukul 23:00 WIB.'
		});
		const emlValid2 = buildSyntheticEml({
			from: 'notifikasi@bca.co.id',
			to: mailboxEmail,
			date: 'Thu, 03 Dec 2026 14:00:00 +0700',
			subject: 'Notifikasi Mutasi Rekening [NACEL-SIM]',
			messageId: 'valid-5@bca.co.id',
			body: 'Jenis: Debit (Uang Keluar)\nTanggal: 2026-12-03\nNominal: Rp 75.000\nReferensi: BCA-002\nKeterangan: Biaya transfer pemasok'
		});

		const fakeImap = await startFakeImapServer({
			email: mailboxEmail,
			password: mailboxPass,
			uidValidity: 2026,
			messages: [
				{ uid: 1, internalDate: '28-Nov-2026 10:00:00 +0700', raw: emlBeforeDate },
				{ uid: 2, internalDate: '02-Dec-2026 09:00:00 +0700', raw: emlWrongSender },
				{ uid: 3, internalDate: '02-Dec-2026 11:00:00 +0700', raw: emlValid1 },
				{ uid: 4, internalDate: '03-Dec-2026 08:00:00 +0700', raw: emlUnmatchedAllowed },
				{ uid: 5, internalDate: '03-Dec-2026 14:00:00 +0700', raw: emlValid2 }
			]
		});

		const [acc] = await a.run((db) =>
			db
				.insert(cashAccounts)
				.values({
					workspaceId: a.workspaceId,
					name: 'BCA Sync',
					accountType: 'bank',
					accountNumberLast4: '5566',
					openingBalanceIdr: 500000,
					createdByType: 'user',
					createdById: a.userId
				})
				.returning()
		);

		await a.submit(a.user, 'connector.configure_bank_email', {
			cashAccountId: acc.id,
			senderFilter: '@bca.co.id',
			effectiveFrom: '2026-12-01'
		});
		await a.submit(a.user, 'connector.connect_mailbox', {
			cashAccountId: acc.id,
			host: fakeImap.host,
			port: fakeImap.port,
			email: mailboxEmail,
			secure: false
		});

		const overviewBefore = await a.run((db) => listConnectionsOverview(db));
		const connectorId = overviewBefore.connectors[0].id;
		await a.run((db) =>
			putSecret(
				db,
				{
					workspaceId: a.workspaceId,
					kind: imapSecretKind(connectorId),
					label: 'IMAP BCA',
					plaintext: mailboxPass
				},
				ring
			)
		);

		const appDueErr = await failureCode(() =>
			database.app.query('SELECT * FROM list_due_imap_connectors(10, 0)')
		);
		expect(appDueErr).toBe('42501');

		const dueRows = await database.worker.query<DueImapConnector>(
			'SELECT * FROM list_due_imap_connectors(10, 0)'
		);
		expect(dueRows.rows).toHaveLength(1);
		const dueConnector = dueRows.rows[0];

		const firstPass = await syncImapConnector(database.worker, dueConnector, {
			keyRing: ring,
			maxMessages: 4,
			allowPlaintextForTest: true
		});
		expect(firstPass).toMatchObject({
			ok: true,
			status: 'aktif',
			fetched: 2,
			matched: 1,
			skipped: 1
		});
		expect(fakeImap.commandsSeen).toContain('EXAMINE');
		for (const forbiddenCmd of ['SELECT', 'STORE', 'EXPUNGE', 'DELETE', 'MOVE', 'COPY']) {
			expect(fakeImap.commandsSeen).not.toContain(forbiddenCmd);
		}

		const dueAfterFirst = await database.worker.query<DueImapConnector>(
			'SELECT * FROM list_due_imap_connectors(10, 0)'
		);
		const secondPass = await syncImapConnector(database.worker, dueAfterFirst.rows[0], {
			keyRing: ring,
			maxMessages: 4,
			allowPlaintextForTest: true
		});
		expect(secondPass).toMatchObject({
			ok: true,
			status: 'aktif',
			fetched: 1,
			matched: 1,
			skipped: 0
		});

		expect(await a.run((db) => listCashTransactions(db, { accountId: acc.id }))).toEqual([]);

		const batches = await a.run((db) =>
			db.select().from(cashImportBatches).where(eq(cashImportBatches.accountId, acc.id))
		);
		expect(batches).toHaveLength(2);
		expect(batches.every((b) => b.status === 'draf')).toBe(true);

		if (!firstPass.ok || !secondPass.ok || !firstPass.batchId || !secondPass.batchId) {
			throw new Error('expected successful sync with batches');
		}
		const batchDetail1 = await a.run((db) => getCashImportBatch(db, firstPass.batchId!));
		expect(batchDetail1?.rows[0]).toMatchObject({
			trxDate: '2026-12-02',
			direction: 'masuk',
			amountIdr: 250000,
			rowStatus: 'siap'
		});

		const pendingProps = await a.run((db) =>
			db.select().from(proposals).where(eq(proposals.status, 'menunggu'))
		);
		expect(pendingProps).toHaveLength(2);
		for (const prop of pendingProps) {
			expect(prop.actionType).toBe('cash_import.commit');
			expect(prop.riskClass).toBe('R2');
		}

		const prop1 = pendingProps.find((p) => p.id === firstPass.proposalId);
		expect(prop1).toBeDefined();
		const approved1 = await a.approve(prop1!.id, prop1!.payloadHash);
		expect(approved1.kind).toBe('executed');

		const manualBatch2Commit = await a.submit(a.user, 'cash_import.commit', {
			batchId: secondPass.batchId
		});
		expect(manualBatch2Commit.kind).toBe('executed');

		const trxsAfter = await a.run((db) => listCashTransactions(db, { accountId: acc.id }));
		expect(trxsAfter).toHaveLength(2);
		expect(trxsAfter.every((t) => t.status === 'draf' && t.trxKind === 'impor_mutasi')).toBe(true);

		const dueForResync = await database.worker.query<DueImapConnector>(
			'SELECT * FROM list_due_imap_connectors(10, 0)'
		);
		const dupResetRes = await syncImapConnector(
			database.worker,
			{ ...dueForResync.rows[0], imap_uid_validity: 9999, imap_last_uid: 0 },
			{ keyRing: ring, allowPlaintextForTest: true }
		);
		expect(dupResetRes).toMatchObject({ ok: true, matched: 2, imported: 0, skipped: 3 });
		const latestBatch = await a.run((db) =>
			getCashImportBatch(db, (dupResetRes as { batchId: string }).batchId)
		);
		expect(latestBatch?.validRows).toBe(0);
		expect(latestBatch?.skippedRows).toBe(2);
		const afterDup = await a.run((db) => listConnectionsOverview(db));
		expect(afterDup.connectors[0]).toMatchObject({
			lastImportedCount: 0,
			lastSkippedCount: 3
		});

		await a.run((db) =>
			putSecret(
				db,
				{
					workspaceId: a.workspaceId,
					kind: imapSecretKind(connectorId),
					label: 'IMAP BCA',
					plaintext: 'wrong-pass-secret-999'
				},
				ring
			)
		);

		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const authFailRes = await syncImapConnector(database.worker, dueForResync.rows[0], {
				keyRing: ring,
				allowPlaintextForTest: true
			});
			expect(authFailRes).toMatchObject({ ok: false, status: 'perlu_sambung_ulang' });
			if (!authFailRes.ok && 'reason' in authFailRes) {
				expect(authFailRes.reason).not.toContain('127.0.0.1');
				expect(authFailRes.reason).not.toContain('wrong-pass-secret-999');
			}
			const afterAuthFail = await a.run((db) => listConnectionsOverview(db));
			expect(afterAuthFail.connectors[0].status).toBe('perlu_sambung_ulang');
			expect(afterAuthFail.connectors[0].lastErrorReason).toContain('Autentikasi');
			expect(afterAuthFail.connectors[0].lastErrorReason).not.toContain('127.0.0.1');
			expect(afterAuthFail.connectors[0].lastErrorReason).not.toContain('wrong-pass-secret-999');
			for (const call of errorSpy.mock.calls) {
				expect(JSON.stringify(call)).not.toContain('wrong-pass-secret-999');
			}
		} finally {
			errorSpy.mockRestore();
		}

		await a.submit(a.user, 'connector.set_status', {
			connectorId,
			status: 'nonaktif'
		});
		const dueWhenDisabled = await database.worker.query<DueImapConnector>(
			'SELECT * FROM list_due_imap_connectors(10, 0)'
		);
		expect(dueWhenDisabled.rows).toEqual([]);

		expect(await a.run((db) => verifyAuditChain(db))).toMatchObject({ valid: true });
	});

	it('menangani timeout IMAP dan menjalankan job pg-boss berkala lewat startWorker', async () => {
		const a = await setupTenant('imap-boss-a');
		const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
		const mailboxEmail = 'boss@usaha-uji.invalid';
		const mailboxPass = 'boss-imap-pass-4321';

		const hangImap = await startFakeImapServer({
			email: mailboxEmail,
			password: mailboxPass,
			messages: [],
			hangOnSearch: true
		});

		const [acc] = await a.run((db) =>
			db
				.insert(cashAccounts)
				.values({
					workspaceId: a.workspaceId,
					name: 'Mandiri Boss',
					accountType: 'bank',
					openingBalanceIdr: 0,
					createdByType: 'user',
					createdById: a.userId
				})
				.returning()
		);
		await a.submit(a.user, 'connector.configure_bank_email', {
			cashAccountId: acc.id,
			senderFilter: '@bankmandiri.co.id',
			effectiveFrom: '2026-12-01'
		});
		await a.submit(a.user, 'connector.connect_mailbox', {
			cashAccountId: acc.id,
			host: hangImap.host,
			port: hangImap.port,
			email: mailboxEmail,
			secure: false
		});
		const connId = (await a.run((db) => listConnectionsOverview(db))).connectors[0].id;
		await a.run((db) =>
			putSecret(
				db,
				{
					workspaceId: a.workspaceId,
					kind: imapSecretKind(connId),
					label: 'Mandiri',
					plaintext: mailboxPass
				},
				ring
			)
		);

		const dueHang = await database.worker.query<DueImapConnector>(
			'SELECT * FROM list_due_imap_connectors(10, 0)'
		);
		const timeoutRes = await syncImapConnector(database.worker, dueHang.rows[0], {
			keyRing: ring,
			timeoutMs: 250,
			allowPlaintextForTest: true
		});
		expect(timeoutRes).toMatchObject({ ok: false, status: 'menunggu_server' });
		if (!timeoutRes.ok && 'reason' in timeoutRes) {
			expect(timeoutRes.reason).not.toContain('127.0.0.1');
			expect(timeoutRes.reason).not.toContain(mailboxPass);
		}

		const liveEml = buildSyntheticEml({
			from: 'notifikasi@bankmandiri.co.id',
			to: mailboxEmail,
			date: 'Sun, 20 Dec 2026 10:00:00 +0700',
			subject: 'Notifikasi Mutasi Rekening [NACEL-SIM]',
			messageId: 'boss-1@bankmandiri.co.id',
			body: 'Jenis: Masuk\nTanggal: 2026-12-20\nNominal: Rp 420.000\nKeterangan: Pembayaran via pg-boss'
		});
		const liveImap = await startFakeImapServer({
			email: mailboxEmail,
			password: mailboxPass,
			uidValidity: 77,
			messages: [{ uid: 1, internalDate: '20-Dec-2026 10:00:00 +0700', raw: liveEml }]
		});
		await a.submit(a.user, 'connector.connect_mailbox', {
			cashAccountId: acc.id,
			host: liveImap.host,
			port: liveImap.port,
			email: mailboxEmail,
			secure: false
		});

		const hermesServer = createHttpServer((_req, res) => {
			res.writeHead(200, { 'Content-Type': 'text/event-stream' });
			res.write('data: [DONE]\n\n');
			res.end();
		});
		await new Promise<void>((resolve) => hermesServer.listen(0, '127.0.0.1', resolve));
		cleanups.push(() => new Promise<void>((resolve) => hermesServer.close(() => resolve())));
		const { port: hermesPort } = hermesServer.address() as AddressInfo;

		const worker = await startWorker({
			databaseUrl: database.urls.worker,
			workerId: 'worker-imap-test',
			hermes: createHermesClient({
				url: `http://127.0.0.1:${hermesPort}/v1/chat/completions`,
				apiKey: 'test-key'
			}),
			enabled: () => false,
			pollMs: 500,
			reapMs: 5000,
			secretsKeyRing: ring,
			imapPollMs: 250,
			imapMinIntervalSeconds: 0,
			imapAllowPlaintextForTest: true
		});
		try {
			const deadline = Date.now() + 8000;
			let synced = false;
			while (Date.now() < deadline) {
				const ov = await a.run((db) => listConnectionsOverview(db));
				if (ov.connectors[0]?.status === 'aktif') {
					synced = true;
					break;
				}
				await new Promise((r) => setTimeout(r, 150));
			}
			expect(synced).toBe(true);
			const pending = await a.run((db) =>
				db.select().from(proposals).where(eq(proposals.status, 'menunggu'))
			);
			expect(pending).toHaveLength(1);
			expect(pending[0].actionType).toBe('cash_import.commit');
		} finally {
			await worker.stop();
			await a.submit(a.user, 'connector.set_status', {
				connectorId: connId,
				status: 'nonaktif'
			});
		}
	});
	it.each(['127.0.0.1', 'localhost', '169.254.169.254', '10.0.0.5', '192.168.1.10', '::1'])(
		'menolak host internal %s sebelum menyambung',
		async (host) => {
			await expect(
				fetchBankEmailsFromImap({
					host,
					port: 993,
					email: 'uji@contoh.test',
					password: 'sandi-aplikasi-uji',
					secure: true,
					senderFilter: 'bank@contoh.test',
					effectiveFrom: '2026-01-01'
				})
			).rejects.toThrow('Host IMAP tidak diizinkan');
		}
	);
	it('tidak membuang transaksi kembar dari email berbeda dan membatalkan hasil sync bila konektor berubah', async () => {
		const a = await setupTenant('imap-kembar');
		const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
		const mailboxEmail = 'kas@usaha-uji.invalid';
		const twin = (messageId: string) =>
			buildSyntheticEml({
				from: 'notifikasi@bca.co.id',
				to: mailboxEmail,
				date: 'Wed, 02 Dec 2026 11:00:00 +0700',
				subject: 'Notifikasi Mutasi Rekening [NACEL-SIM]',
				messageId,
				body: 'Jenis: Debit (Uang Keluar)\nTanggal: 2026-12-02\nNominal: Rp 20.000\nKeterangan: Parkir'
			});
		const fakeImap = await startFakeImapServer({
			email: mailboxEmail,
			password: 'imap-secret-dummy-1122',
			uidValidity: 7,
			messages: [
				{ uid: 1, internalDate: '02-Dec-2026 11:00:00 +0700', raw: twin('kembar-1@bca.co.id') },
				{ uid: 2, internalDate: '02-Dec-2026 11:05:00 +0700', raw: twin('kembar-2@bca.co.id') }
			]
		});
		const [acc] = await a.run((db) =>
			db
				.insert(cashAccounts)
				.values({
					workspaceId: a.workspaceId,
					name: 'BCA Kembar',
					accountType: 'bank',
					accountNumberLast4: '9900',
					openingBalanceIdr: 0,
					createdByType: 'user',
					createdById: a.userId
				})
				.returning()
		);
		await a.submit(a.user, 'connector.configure_bank_email', {
			cashAccountId: acc.id,
			senderFilter: '@bca.co.id',
			effectiveFrom: '2026-12-01'
		});
		await a.submit(a.user, 'connector.connect_mailbox', {
			cashAccountId: acc.id,
			host: fakeImap.host,
			port: fakeImap.port,
			email: mailboxEmail,
			secure: false
		});
		const overview = await a.run((db) => listConnectionsOverview(db));
		await a.run((db) =>
			putSecret(
				db,
				{
					workspaceId: a.workspaceId,
					kind: imapSecretKind(overview.connectors[0].id),
					label: 'IMAP BCA',
					plaintext: 'imap-secret-dummy-1122'
				},
				ring
			)
		);
		const due = await database.worker.query<DueImapConnector>(
			'SELECT * FROM list_due_imap_connectors(10, 0)'
		);

		const stale = await syncImapConnector(
			database.worker,
			{ ...due.rows[0], version: Number(due.rows[0].version) + 1 },
			{ keyRing: ring, allowPlaintextForTest: true }
		);
		expect(stale).toMatchObject({ ok: false, skipped: 'connector_changed' });
		expect(
			await a.run((db) =>
				db.select().from(cashImportBatches).where(eq(cashImportBatches.accountId, acc.id))
			)
		).toHaveLength(0);

		const first = await syncImapConnector(database.worker, due.rows[0], {
			keyRing: ring,
			maxMessages: 1,
			allowPlaintextForTest: true
		});
		expect(first).toMatchObject({ ok: true, matched: 1, skipped: 0 });
		const dueAgain = await database.worker.query<DueImapConnector>(
			'SELECT * FROM list_due_imap_connectors(10, 0)'
		);
		const second = await syncImapConnector(database.worker, dueAgain.rows[0], {
			keyRing: ring,
			maxMessages: 1,
			allowPlaintextForTest: true
		});
		expect(second).toMatchObject({ ok: true, matched: 1, skipped: 0 });
	});
});
