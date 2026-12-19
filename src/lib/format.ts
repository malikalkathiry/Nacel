const dateTime = new Intl.DateTimeFormat('id-ID', {
	day: 'numeric',
	month: 'short',
	hour: '2-digit',
	minute: '2-digit',
	timeZone: 'Asia/Jakarta'
});

export const formatDateTime = (value: Date | string) => dateTime.format(new Date(value));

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

export const formatRupiah = (value: number) => `Rp${new Intl.NumberFormat('id-ID').format(value)}`;

export const poStatusClasses: Record<string, string> = {
	draf: 'bg-muted text-muted-foreground',
	dipesan: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
	ditahan: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	selesai: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	dibatalkan: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
	hilang: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
	retur: 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200'
};
