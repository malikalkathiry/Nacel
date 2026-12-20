export const salesChannels = [
	'shopee',
	'tokopedia',
	'tiktok_shop',
	'whatsapp',
	'toko',
	'lainnya'
] as const;

export type SalesChannel = (typeof salesChannels)[number];

export const salesChannelLabels: Record<SalesChannel, string> = {
	shopee: 'Shopee',
	tokopedia: 'Tokopedia',
	tiktok_shop: 'TikTok Shop',
	whatsapp: 'WhatsApp',
	toko: 'Toko',
	lainnya: 'Lainnya'
};

export const salesOrderStatuses = [
	'menunggu',
	'diproses',
	'dikirim',
	'ditahan',
	'selesai',
	'dibatalkan',
	'diretur'
] as const;

export type SalesOrderStatus = (typeof salesOrderStatuses)[number];

export const salesOrderStatusLabels: Record<SalesOrderStatus, string> = {
	menunggu: 'Menunggu',
	diproses: 'Diproses',
	dikirim: 'Dikirim',
	ditahan: 'Ditahan',
	selesai: 'Selesai',
	dibatalkan: 'Dibatalkan',
	diretur: 'Diretur'
};

export const salesOrderStatusClasses: Record<SalesOrderStatus, string> = {
	menunggu: 'bg-muted text-muted-foreground',
	diproses: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
	dikirim: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
	ditahan: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	selesai: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	dibatalkan: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
	diretur: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200'
};

export const settableSalesStatuses = [
	'menunggu',
	'diproses',
	'ditahan',
	'selesai',
	'dibatalkan'
] as const;

export type SettableSalesStatus = (typeof settableSalesStatuses)[number];

export function canTransitionSalesStatus(
	from: SalesOrderStatus,
	to: SettableSalesStatus,
	state: { totalShipped: number; allShipped: boolean }
): boolean {
	if (from === to) return false;
	switch (from) {
		case 'menunggu':
			if (to === 'diproses' || to === 'ditahan') return true;
			return to === 'dibatalkan' && state.totalShipped === 0;
		case 'diproses':
			if (to === 'ditahan') return true;
			return to === 'dibatalkan' && state.totalShipped === 0;
		case 'ditahan':
			if (to === 'diproses') return true;
			if (to === 'menunggu' || to === 'dibatalkan') return state.totalShipped === 0;
			return false;
		case 'dikirim':
			return to === 'selesai' && state.allShipped;
		default:
			return false;
	}
}
