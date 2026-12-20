export const connectorStatuses = ['menunggu_server', 'nonaktif'] as const;
export type ConnectorStatus = (typeof connectorStatuses)[number];

export const connectorStatusLabels: Record<ConnectorStatus, string> = {
	menunggu_server: 'Menunggu IMAP',
	nonaktif: 'Nonaktif'
};

export const connectorStatusClasses: Record<ConnectorStatus, string> = {
	menunggu_server: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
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

export function isValidSenderFilter(value: string) {
	const trimmed = value.trim();
	return trimmed.length >= 3 && trimmed.length <= 200 && senderPattern.test(trimmed);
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
