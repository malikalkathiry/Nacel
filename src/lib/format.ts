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
