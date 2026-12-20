export const connectorStatuses = [
	'menunggu_server',
	'aktif',
	'perlu_sambung_ulang',
	'nonaktif'
] as const;
export type ConnectorStatus = (typeof connectorStatuses)[number];

export const connectorStatusLabels: Record<ConnectorStatus, string> = {
	menunggu_server: 'Menunggu IMAP',
	aktif: 'Aktif',
	perlu_sambung_ulang: 'Perlu sambung ulang',
	nonaktif: 'Nonaktif'
};

export const connectorStatusClasses: Record<ConnectorStatus, string> = {
	menunggu_server: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	aktif: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	perlu_sambung_ulang: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
	nonaktif: 'bg-muted text-muted-foreground'
};

export type WorkerState = 'aktif' | 'tertunda' | 'tidak_aktif';

export const workerStateLabels: Record<WorkerState, string> = {
	aktif: 'Aktif',
	tertunda: 'Tertunda',
	tidak_aktif: 'Tidak aktif'
};

export const workerStateClasses: Record<WorkerState, string> = {
	aktif: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	tertunda: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	tidak_aktif: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200'
};

export type HermesState = 'sehat' | 'bermasalah' | 'belum_dicek';

export const hermesStateLabels: Record<HermesState, string> = {
	sehat: 'Sehat',
	bermasalah: 'Bermasalah',
	belum_dicek: 'Belum dicek'
};

export const hermesStateClasses: Record<HermesState, string> = {
	sehat: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	bermasalah: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
	belum_dicek: 'bg-muted text-muted-foreground'
};

const senderPattern = /^(?:[a-zA-Z0-9._%+-]+)?@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const hostPattern = /^[a-zA-Z0-9.-]{1,255}$/;

export function isValidSenderFilter(value: string) {
	const trimmed = value.trim();
	return trimmed.length >= 3 && trimmed.length <= 200 && senderPattern.test(trimmed);
}

export function isValidImapHost(value: string) {
	const trimmed = value.trim();
	if (trimmed.length < 3 || trimmed.length > 255) return false;
	if (!hostPattern.test(trimmed)) return false;
	if (trimmed.startsWith('.') || trimmed.endsWith('.') || trimmed.includes('..')) return false;
	return trimmed === 'localhost' || trimmed.includes('.');
}

export function imapSecretKind(connectorId: string) {
	return `kas_imap:${connectorId}`;
}

export function sanitizeImapError(error: unknown): {
	status: 'perlu_sambung_ulang' | 'menunggu_server';
	reason: string;
} {
	const err =
		error && typeof error === 'object'
			? (error as {
					authenticationFailed?: unknown;
					responseStatus?: unknown;
					code?: unknown;
					message?: unknown;
				})
			: {};
	const msg = typeof err.message === 'string' ? err.message : '';
	const code = typeof err.code === 'string' ? err.code : '';
	if (err.authenticationFailed === true || /AUTHENTICATIONFAILED|Invalid credentials/i.test(msg)) {
		return {
			status: 'perlu_sambung_ulang',
			reason: 'Autentikasi mailbox gagal; periksa email dan app password.'
		};
	}
	if (code === 'ETIMEDOUT' || /timeout|ETIMEDOUT/i.test(code) || /timeout/i.test(msg)) {
		return {
			status: 'menunggu_server',
			reason: 'Waktu koneksi ke server mailbox habis; akan dicoba ulang.'
		};
	}
	if (
		/^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|EHOSTUNREACH|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT)/.test(
			code
		) ||
		/connect|certificate|tls|socket/i.test(msg)
	) {
		return {
			status: 'menunggu_server',
			reason: 'Server mailbox tidak dapat dijangkau saat ini.'
		};
	}
	return {
		status: 'menunggu_server',
		reason: 'Gagal membaca kotak masuk INBOX.'
	};
}

export function classifyWorkerHeartbeat(
	heartbeat: {
		lastSeenAt: Date;
		hermesOk: boolean;
		lastErrorCode: string | null;
	} | null,
	nowMs = Date.now()
): {
	workerState: WorkerState;
	workerOnline: boolean;
	ageSeconds: number | null;
	hermesState: HermesState;
	hermesOk: boolean;
} {
	if (!heartbeat) {
		return {
			workerState: 'tidak_aktif',
			workerOnline: false,
			ageSeconds: null,
			hermesState: 'belum_dicek',
			hermesOk: false
		};
	}

	const ageSeconds = Math.max(0, Math.floor((nowMs - heartbeat.lastSeenAt.getTime()) / 1000));
	const workerState: WorkerState =
		ageSeconds < 90 ? 'aktif' : ageSeconds <= 300 ? 'tertunda' : 'tidak_aktif';
	const workerOnline = ageSeconds < 90;

	let hermesState: HermesState = 'belum_dicek';
	if (heartbeat.hermesOk) hermesState = 'sehat';
	else if (heartbeat.lastErrorCode && heartbeat.lastErrorCode !== 'belum_dicek')
		hermesState = 'bermasalah';

	return {
		workerState,
		workerOnline,
		ageSeconds,
		hermesState,
		hermesOk: heartbeat.hermesOk
	};
}
