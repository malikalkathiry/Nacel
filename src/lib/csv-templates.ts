import { PRODUCT_CSV_TEMPLATE, SUPPLIER_CSV_TEMPLATE } from './catalog/import.js';

export const CASH_CSV_TEMPLATE =
	'Tanggal,Keterangan,Referensi,Masuk,Keluar\n' +
	'2026-12-01,Penjualan tunai warung,TRX-001,150000,\n' +
	'2026-12-02,Beli bahan baku,TRX-002,,75000\n';

export const SALES_CSV_TEMPLATE =
	'No. Pesanan,Tanggal Pesanan,Nama Pembeli,No. HP Pembeli,Username Pembeli,Status Pesanan,SKU,Nama Produk,Jumlah,Harga Satuan\n' +
	'SP-1001,2026-12-01,Sari Wulandari,081234567890,sari_w,Selesai,KP-001,Kopi Arabika 250g,2,45000\n' +
	'SP-1001,2026-12-01,Sari Wulandari,081234567890,sari_w,Selesai,TH-002,Teh Melati 100g,1,18000\n' +
	'SP-1002,2026-12-02,Budi Santoso,,budi_s,Selesai,KP-001,Kopi Arabika 250g,1,45000\n';

export const csvTemplates = [
	{
		key: 'produk',
		fileName: 'template-produk.csv',
		menu: 'Stok & pembelian',
		title: 'Produk',
		csv: PRODUCT_CSV_TEMPLATE,
		note: 'Satu baris per produk. Stok awal, lokasi, batch, dan kedaluwarsa boleh kosong.'
	},
	{
		key: 'pemasok',
		fileName: 'template-pemasok.csv',
		menu: 'Stok & pembelian',
		title: 'Pemasok',
		csv: SUPPLIER_CSV_TEMPLATE,
		note: 'Satu baris per pemasok. Nomor WhatsApp boleh diawali 0 atau +62.'
	},
	{
		key: 'kas',
		fileName: 'template-mutasi-kas.csv',
		menu: 'Kas & pembukuan',
		title: 'Mutasi kas atau bank',
		csv: CASH_CSV_TEMPLATE,
		note: 'Isi Masuk atau Keluar per baris, angka rupiah tanpa titik. Tanggal YYYY-MM-DD atau DD/MM/YYYY.'
	},
	{
		key: 'penjualan',
		fileName: 'template-penjualan.csv',
		menu: 'Penjualan & pesanan',
		title: 'Laporan penjualan marketplace',
		csv: SALES_CSV_TEMPLATE,
		note: 'Satu baris per barang dalam pesanan; pesanan dengan beberapa barang memakai No. Pesanan yang sama.'
	}
] as const;

export type CsvTemplateKey = (typeof csvTemplates)[number]['key'];

export const findCsvTemplate = (key: string) =>
	csvTemplates.find((template) => template.key === key);
