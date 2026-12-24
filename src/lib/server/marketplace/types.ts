export const marketplaceProviders = ['shopee', 'tiktok_shop'] as const;
export type MarketplaceProvider = (typeof marketplaceProviders)[number];

export const providerLabels: Record<MarketplaceProvider, string> = {
	shopee: 'Shopee',
	tiktok_shop: 'TikTok Shop (termasuk Tokopedia)'
};

export const providerVerification: Record<MarketplaceProvider, string> = {
	shopee:
		'Sebagian bentuk API sudah dicocokkan dengan dokumen resmi Shopee; polling dan refresh token belum.',
	tiktok_shop:
		'Bentuk API pesanan, stok, dan webhook belum diverifikasi dari dokumen resmi TikTok Shop.'
};

export type EventKind = 'pesanan' | 'resi' | 'pembatalan' | 'pengembalian' | 'lainnya';
export type OrderPhase = 'belum_bayar' | 'aktif' | 'dikirim' | 'selesai' | 'batal' | 'retur';

export type WebhookEvent = {
	eventKey: string;
	kind: EventKind;
	externalShopId: string;
	externalOrderId: string | null;
	rawStatus: string | null;
	trackingNumber: string | null;
};

export type NormalizedOrderLine = {
	externalItemId: string;
	externalModelId: string;
	sku: string | null;
	name: string;
	qty: number;
	unitPriceIdr: number;
};

export type NormalizedOrder = {
	externalOrderId: string;
	rawStatus: string;
	phase: OrderPhase;
	buyerName: string;
	buyerPhone: string | null;
	orderedAt: string;
	totalIdr: number;
	courier: string | null;
	trackingNumber: string | null;
	cancelReason: string | null;
	lines: NormalizedOrderLine[];
};

export type ShopCredentials = {
	accessToken: string;
	refreshToken: string | null;
	shopCipher?: string;
};

export type TransportRequest = {
	method: 'GET' | 'POST';
	url: string;
	headers: Record<string, string>;
	body?: string;
};
export type Transport = (request: TransportRequest) => Promise<{ status: number; json: unknown }>;

export type ShopContext = {
	externalShopId: string;
	credentials: ShopCredentials;
	transport: Transport;
	now: () => number;
};

export type StockTarget = { externalItemId: string; externalModelId: string; quantity: number };
export type PriceTarget = { externalItemId: string; externalModelId: string; priceIdr: number };

export type Adapter = {
	provider: MarketplaceProvider;
	verifyWebhook(input: { url: string; authorization: string | null; rawBody: string }): boolean;
	parseWebhook(body: unknown): WebhookEvent | null;
	fetchOrder(ctx: ShopContext, externalOrderId: string): Promise<NormalizedOrder | null>;
	listChangedOrders(ctx: ShopContext, sinceEpochSeconds: number): Promise<WebhookEvent[]>;
	pushStock(ctx: ShopContext, target: StockTarget): Promise<void>;
	pushPrice(ctx: ShopContext, target: PriceTarget): Promise<void>;
};

export class MarketplaceApiError extends Error {
	readonly retryable: boolean;

	constructor(message: string, retryable: boolean) {
		super(message);
		this.name = 'MarketplaceApiError';
		this.retryable = retryable;
	}
}

export type PartnerEnv = {
	SHOPEE_PARTNER_ID?: string;
	SHOPEE_PARTNER_KEY?: string;
	TIKTOK_APP_KEY?: string;
	TIKTOK_APP_SECRET?: string;
	MARKETPLACE_PUBLIC_ORIGIN?: string;
};

export type ApplyInput = {
	workspaceId: string;
	shopId: string;
	eventId: string;
	externalOrderId: string | null;
	kind: EventKind;
	trackingNumber: string | null;
	order: NormalizedOrder | null;
};

export type ApplyResult = {
	status: 'selesai' | 'butuh_pemetaan' | 'diabaikan' | 'tunda';
	orderId: string | null;
	note: string | null;
};

export const shopSecretKind = (shopId: string) => `marketplace_shop:${shopId}`;
