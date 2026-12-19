export const leadStatuses = ['baru', 'dihubungi', 'tertarik', 'tidak_cocok'] as const;

export type LeadStatus = (typeof leadStatuses)[number];

export const leadStatusLabels: Record<LeadStatus, string> = {
	baru: 'Baru',
	dihubungi: 'Sudah dihubungi',
	tertarik: 'Tertarik',
	tidak_cocok: 'Tidak cocok'
};
