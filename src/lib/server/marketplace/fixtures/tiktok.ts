// Bentuk perkiraan untuk TikTok Shop Partner API 202309 (BELUM diverifikasi dari dokumen resmi):
// halaman partner.tiktokshop.com tidak bisa dibaca. Amplop respons code/message/data mengikuti
// contoh kode resmi https://github.com/tiktok/ttspc-server-sample (MIT).

export type TikTokFixtureLine = {
	productId: string;
	skuId: string;
	sku: string;
	name: string;
	price: number;
};

export function tiktokOrderStatusPush(input: {
	shopId: string;
	orderId: string;
	status: string;
	updateTime: number;
	notificationId: string;
}) {
	return {
		type: 1,
		shop_id: input.shopId,
		timestamp: input.updateTime,
		tts_notification_id: input.notificationId,
		data: { order_id: input.orderId, order_status: input.status, update_time: input.updateTime }
	};
}

export function tiktokOrderDetail(input: {
	orderId: string;
	status: string;
	buyerName: string;
	createTime: number;
	lines: TikTokFixtureLine[];
	trackingNumber?: string;
}) {
	return {
		code: 0,
		message: 'Success',
		data: {
			orders: [
				{
					id: input.orderId,
					status: input.status,
					create_time: input.createTime,
					shipping_provider: 'J&T Express',
					tracking_number: input.trackingNumber ?? '',
					payment: {
						currency: 'IDR',
						total_amount: String(input.lines.reduce((sum, line) => sum + line.price, 0))
					},
					recipient_address: { name: input.buyerName, phone_number: '6281200000001' },
					line_items: input.lines.map((line) => ({
						id: `${input.orderId}-${line.skuId}`,
						product_id: line.productId,
						sku_id: line.skuId,
						seller_sku: line.sku,
						product_name: line.name,
						sale_price: String(line.price)
					}))
				}
			]
		}
	};
}

export const tiktokOk = { code: 0, message: 'Success', data: {} };
