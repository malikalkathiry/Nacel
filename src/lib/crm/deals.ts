export const dealStages = [
	'kualifikasi',
	'kirim_contoh',
	'penawaran',
	'negosiasi',
	'siap_ditutup',
	'menang',
	'kalah'
] as const;

export type DealStage = (typeof dealStages)[number];

export const dealStageLabels: Record<DealStage, string> = {
	kualifikasi: 'Kualifikasi',
	kirim_contoh: 'Kirim contoh',
	penawaran: 'Penawaran',
	negosiasi: 'Negosiasi',
	siap_ditutup: 'Siap ditutup',
	menang: 'Menang',
	kalah: 'Kalah'
};
