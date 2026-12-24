// Bentuk dari contoh resmi Shopee Open Platform v2, nilai sintetis:
// https://open.shopee.com/documents/v2/v2.order.get_order_detail?module=94&type=1
// https://open.shopee.com/push-mechanism/5 (Order Push: order_status_push, order_trackingno_push)
// https://open.shopee.com/documents/v2/v2.product.update_stock?module=89&type=1

export type ShopeeFixtureLine = {
	itemId: number;
	modelId: number;
	sku: string;
	name: string;
	qty: number;
	price: number;
};

export function shopeeOrderStatusPush(input: {
	shopId: number;
	orderSn: string;
	status: string;
	updateTime: number;
}) {
	return {
		data: {
			items: [],
			ordersn: input.orderSn,
			status: input.status,
			completed_scenario: '',
			update_time: input.updateTime
		},
		shop_id: input.shopId,
		code: 3,
		timestamp: input.updateTime
	};
}

export function shopeeTrackingPush(input: {
	shopId: number;
	orderSn: string;
	packageNumber: string;
	trackingNo: string;
	timestamp: number;
}) {
	return {
		data: {
			ordersn: input.orderSn,
			forder_id: '4965804244309504855',
			package_number: input.packageNumber,
			tracking_no: input.trackingNo
		},
		shop_id: input.shopId,
		code: 4,
		timestamp: input.timestamp
	};
}

export function shopeeOrderDetail(input: {
	orderSn: string;
	status: string;
	buyerName: string;
	lines: ShopeeFixtureLine[];
	createTime: number;
	cancelReason?: string;
}) {
	const total = input.lines.reduce((sum, line) => sum + line.price * line.qty, 0);
	return {
		error: '',
		message: '',
		request_id: 'a8e1b94f51d64540bf5762abe7783073',
		response: {
			order_list: [
				{
					order_sn: input.orderSn,
					region: 'ID',
					currency: 'IDR',
					cod: false,
					total_amount: total,
					order_status: input.status,
					shipping_carrier: 'SPX Standard',
					payment_method: 'Bank Transfer',
					message_to_seller: '',
					create_time: input.createTime,
					update_time: input.createTime + 60,
					days_to_ship: 2,
					buyer_user_id: 9193214,
					buyer_username: 'pembeli_uji',
					recipient_address: {
						name: input.buyerName,
						phone: '6281200000000',
						city: 'Bandung',
						state: 'Jawa Barat',
						region: 'ID',
						full_address: 'Jl. Contoh No. 1, Bandung'
					},
					item_list: input.lines.map((line) => ({
						item_id: line.itemId,
						item_name: line.name,
						item_sku: line.sku,
						model_id: line.modelId,
						model_name: '-',
						model_sku: line.sku,
						model_quantity_purchased: line.qty,
						model_original_price: line.price,
						model_discounted_price: line.price,
						order_item_id: line.itemId
					})),
					cancel_reason: input.cancelReason ?? '',
					package_list: [
						{
							package_number: 'OFG113701539238152',
							logistics_status: 'LOGISTICS_REQUEST_CREATED',
							shipping_carrier: 'SPX Standard'
						}
					]
				}
			]
		}
	};
}

export const shopeeStockUpdateOk = {
	error: '',
	message: '',
	warning: '',
	request_id: 'aaaaaaa',
	response: { failure_list: [], success_list: [{ model_id: 0, location_id: '-', stock: 0 }] }
};
