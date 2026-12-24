export const workspaceTimezones = {
	'Asia/Jakarta': { label: 'WIB', offset: '+07:00' },
	'Asia/Makassar': { label: 'WITA', offset: '+08:00' },
	'Asia/Jayapura': { label: 'WIT', offset: '+09:00' }
} as const;

export type WorkspaceTimezone = keyof typeof workspaceTimezones;

export const timezoneZone = (timeZone: string | undefined) =>
	workspaceTimezones[timeZone as WorkspaceTimezone] ?? workspaceTimezones['Asia/Jakarta'];

const dateTimeFormats = new Map<string, Intl.DateTimeFormat>();

export function formatDateTime(value: Date | string, timeZone = 'Asia/Jakarta') {
	let format = dateTimeFormats.get(timeZone);
	if (!format) {
		format = new Intl.DateTimeFormat('id-ID', {
			day: 'numeric',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit',
			timeZone
		});
		dateTimeFormats.set(timeZone, format);
	}
	return format.format(new Date(value));
}

const timeFormats = new Map<string, Intl.DateTimeFormat>();

export function formatTime(value: Date | string, timeZone = 'Asia/Jakarta') {
	let format = timeFormats.get(timeZone);
	if (!format) {
		format = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone });
		timeFormats.set(timeZone, format);
	}
	return format.format(new Date(value));
}

export const dateLabel = (value: string) =>
	new Intl.DateTimeFormat('id-ID', {
		weekday: 'long',
		day: 'numeric',
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC'
	}).format(new Date(`${value}T00:00:00Z`));

export const eventLabels: Record<string, string> = {
	usulan_dibuat: 'Usulan dibuat',
	disetujui_kebijakan: 'Disetujui kebijakan',
	disetujui: 'Disetujui',
	ditolak: 'Ditolak',
	kedaluwarsa: 'Kedaluwarsa',
	digantikan: 'Digantikan',
	dibatalkan: 'Dibatalkan',
	dieksekusi: 'Dieksekusi',
	gagal: 'Gagal',
	jeda_agen: 'Agen dijeda',
	lanjut_agen: 'Agen dilanjutkan',
	percobaan_ditolak: 'Percobaan ditolak'
};

export const actorLabels: Record<string, string> = {
	user: 'Operator',
	agent: 'Agen',
	system: 'Sistem'
};

export const riskLabels: Record<string, string> = {
	R1: 'Dijalankan otomatis',
	R2: 'Perlu persetujuan'
};

export const statusLabels: Record<string, string> = {
	berhasil: 'Berhasil',
	gagal: 'Gagal',
	ditolak: 'Ditolak',
	kedaluwarsa: 'Kedaluwarsa',
	digantikan: 'Digantikan',
	dibatalkan: 'Dibatalkan'
};

export const poStatusLabels: Record<string, string> = {
	draf: 'Draf',
	dipesan: 'Dipesan',
	ditahan: 'Ditahan',
	selesai: 'Selesai',
	dibatalkan: 'Dibatalkan',
	hilang: 'Hilang',
	retur: 'Retur'
};

export const formatRupiah = (value: number) =>
	`${value < 0 ? '-' : ''}Rp${new Intl.NumberFormat('id-ID').format(Math.abs(value))}`;

export const formatQty = (value: string | number) =>
	new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 }).format(Number(value));

export const formatElapsed = (seconds: number) =>
	seconds < 60
		? `${seconds} detik`
		: seconds < 3600
			? `${Math.floor(seconds / 60)} menit`
			: `${Math.floor(seconds / 3600)} jam`;

export const formatFileSize = (bytes: number) =>
	bytes < 1024 * 1024
		? `${Math.max(1, Math.round(bytes / 1024))} KB`
		: `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;

export const poStatusClasses: Record<string, string> = {
	draf: 'bg-muted text-muted-foreground',
	dipesan: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
	ditahan: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	selesai: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	dibatalkan: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
	hilang: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
	retur: 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200'
};

export const posterStatusLabels: Record<string, string> = {
	draf: 'Draf',
	antre: 'Antre',
	merender: 'Merender',
	siap: 'Siap ditinjau',
	disetujui: 'Disetujui',
	gagal: 'Gagal'
};

export const posterStatusClasses: Record<string, string> = {
	draf: 'bg-status-neutral text-status-neutral-foreground',
	antre: 'bg-muted text-muted-foreground',
	merender: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
	siap: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	disetujui: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	gagal: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200'
};

export const posterErrorLabels: Record<string, string> = {
	harga_kosong: 'Harga jual produk belum diisi.',
	foto_hilang: 'Foto tidak ditemukan.',
	template_hilang: 'Template tidak ditemukan.',
	resep_gagal: 'Susunan poster gagal dibuat.',
	figcraft_gagal: 'Mesin render gagal atau kehabisan waktu.',
	scene_tidak_valid: 'Susunan kanvas tidak valid.',
	konva_timeout: 'Render kanvas kehabisan waktu.',
	konva_memori: 'Render kanvas melebihi batas memori.',
	konva_gagal: 'Proses render kanvas berhenti sebelum selesai.',
	gambar_tidak_valid: 'Format gambar kanvas tidak valid.',
	gambar_melebihi_batas: 'Ukuran gambar kanvas melebihi batas.',
	gambar_terlalu_besar: 'Dimensi atau total piksel gambar terlalu besar.',
	gambar_rusak: 'Gambar kanvas tidak bisa dibaca.',
	font_hilang: 'Berkas font render tidak ditemukan.',
	font_gagal: 'Font render gagal dimuat.',
	worker_mati: 'Mesin agen tidak menjawab. Coba render ulang.',
	antre_kedaluwarsa: 'Mesin render tidak menyala tepat waktu. Coba render lagi.',
	tak_terduga: 'Terjadi kesalahan tak terduga.'
};
