export const cashAccountTypes = ['kas', 'bank', 'marketplace'] as const;
export type CashAccountType = (typeof cashAccountTypes)[number];

export const cashAccountTypeLabels: Record<CashAccountType, string> = {
	kas: 'Kas tunai',
	bank: 'Rekening bank',
	marketplace: 'Saldo marketplace (Manual)'
};

export const cashCategoryKinds = ['masuk', 'keluar'] as const;
export type CashCategoryKind = (typeof cashCategoryKinds)[number];

export const cashCategoryKindLabels: Record<CashCategoryKind, string> = {
	masuk: 'Uang masuk',
	keluar: 'Uang keluar'
};

export const cashInKinds = ['pendapatan_lain', 'setoran_pemilik', 'pembayaran_pelanggan'] as const;
export const cashOutKinds = ['beban_lain', 'penarikan_pemilik', 'pembayaran_pemasok'] as const;
export const cashTransactionKinds = [...cashInKinds, ...cashOutKinds, 'impor_mutasi'] as const;

export type CashInKind = (typeof cashInKinds)[number];
export type CashOutKind = (typeof cashOutKinds)[number];
export type CashTransactionKind = (typeof cashTransactionKinds)[number];

export const cashTransactionKindLabels: Record<CashTransactionKind, string> = {
	pendapatan_lain: 'Pendapatan lain',
	setoran_pemilik: 'Setoran pemilik',
	pembayaran_pelanggan: 'Pembayaran pelanggan',
	beban_lain: 'Beban lain',
	penarikan_pemilik: 'Penarikan pemilik',
	pembayaran_pemasok: 'Pembayaran pemasok',
	impor_mutasi: 'Impor mutasi'
};

export const cashTransactionStatuses = ['draf', 'terbit', 'dicocokkan', 'dibatalkan'] as const;
export type CashTransactionStatus = (typeof cashTransactionStatuses)[number];

export const cashTransactionStatusLabels: Record<CashTransactionStatus, string> = {
	draf: 'Belum dikategorikan',
	terbit: 'Terbit',
	dicocokkan: 'Dicocokkan',
	dibatalkan: 'Dibatalkan'
};

export const cashTransactionStatusClasses: Record<CashTransactionStatus, string> = {
	draf: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	terbit: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	dicocokkan: 'bg-muted text-muted-foreground',
	dibatalkan: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200'
};

export const cashReconciliationStatuses = ['draf', 'selesai', 'dibatalkan'] as const;
export type CashReconciliationStatus = (typeof cashReconciliationStatuses)[number];

export const cashReconciliationStatusLabels: Record<CashReconciliationStatus, string> = {
	draf: 'Draf',
	selesai: 'Selesai',
	dibatalkan: 'Dibatalkan'
};

export const cashReconciliationStatusClasses: Record<CashReconciliationStatus, string> = {
	draf: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	selesai: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	dibatalkan: 'bg-muted text-muted-foreground'
};
