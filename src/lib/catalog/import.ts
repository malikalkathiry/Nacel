import {
	MAX_IMPORT_BYTES,
	MAX_IMPORT_ROWS,
	parseDelimitedText,
	type ParsedTable
} from '../sales/import.js';
import {
	channelKindLabels,
	isValidChannelValue,
	normalizeChannelValue
} from '../contact-channels.js';
import { isRealDate } from '../shift/times.js';

export { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, parseDelimitedText };

const MAX_CELL_CHARS = 500;
const formulaPrefixPattern = /^[=+\-@\t\r]/;
const qtyPattern = /^\d{1,11}(?:\.\d{1,3})?$/;
const phonePattern = /^\+[1-9][0-9]{6,14}$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const PRODUCT_CSV_TEMPLATE =
	'SKU,Nama Produk,Satuan,Harga Jual,Stok Awal,Stok Minimum,Jumlah Pesan Ulang,Lokasi,Batch,Kedaluwarsa\n' +
	'KP-001,Kopi Arabika 250g,pcs,45000,24,5,10,Rak Depan,B2026,2027-06-30\n' +
	'TH-002,Teh Melati 100g,kotak,18000,15,3,10,,,\n';

export const SUPPLIER_CSV_TEMPLATE =
	'Nama Pemasok,Nomor WhatsApp,Email,Instagram,TikTok,Alamat,Lama Pengiriman (hari),Catatan\n' +
	'PT Sumber Kopi,081234567890,order@sumberkopi.id,sumberkopi,,Jl. Merdeka 10 Bandung,3,Kirim tiap Selasa\n' +
	'CV Teh Nusantara,+628198765432,sales@tehnusantara.id,,tehnusantara,Jl. Solo 5 Semarang,5,\n';

export const supplierSocialColumns = ['instagram', 'facebook', 'threads', 'tiktok'] as const;
type SupplierSocialColumn = (typeof supplierSocialColumns)[number];

export type DuplicateImportMode = 'skip' | 'update';

export type ProductColumnMapping = {
	sku: string;
	name: string;
	unit: string;
	sellPriceIdr: string;
	initialStock: string;
	minStock: string;
	reorderQty: string;
	locationName: string;
	batch: string;
	expiresOn: string;
};

export type SupplierColumnMapping = {
	name: string;
	phone: string;
	email: string;
	address: string;
	leadTimeDays: string;
	notes: string;
} & Record<SupplierSocialColumn, string>;

export type ParsedProductImportRow = {
	rowNo: number;
	sku: string | null;
	name: string;
	unit: string;
	sellPriceIdr: number | null;
	initialStock: string | null;
	minStock: string;
	reorderQty: string;
	locationName: string | null;
	batch: string | null;
	expiresOn: string | null;
};

export type ParsedSupplierImportRow = {
	rowNo: number;
	name: string;
	phoneE164: string | null;
	email: string | null;
	address: string | null;
	leadTimeDays: number | null;
	notes: string | null;
} & Partial<Record<SupplierSocialColumn, string | null>>;

export type PreviewImportRow<T> = {
	rowNo: number;
	status: 'siap' | 'duplikat' | 'galat';
	label: string;
	error: string | null;
	data: T | null;
};

export function escapeCsvCell(value: string | number | null | undefined): string {
	if (value === null || value === undefined) return '';
	const str = String(value);
	const safe = formulaPrefixPattern.test(str) ? `'${str}` : str;
	if (/[",\r\n]/.test(safe)) {
		return `"${safe.replace(/"/g, '""')}"`;
	}
	return safe;
}

export function buildErrorCsv(
	rows: Array<{ rowNo: number; label: string; status: string; reason?: string | null }>
): string {
	const header = 'Baris,Label,Status,Keterangan';
	const lines = rows.map((r) =>
		[
			escapeCsvCell(r.rowNo),
			escapeCsvCell(r.label),
			escapeCsvCell(r.status),
			escapeCsvCell(r.reason ?? '')
		].join(',')
	);
	return `${header}\n${lines.join('\n')}\n`;
}

function findHeader(headers: string[], patterns: RegExp[]) {
	return headers.find((h) => patterns.some((p) => p.test(h.trim().toLowerCase()))) ?? '';
}

export function suggestProductColumnMapping(headers: string[]): ProductColumnMapping {
	return {
		sku: findHeader(headers, [/^sku$/, /kode/, /barcode/]),
		name: findHeader(headers, [/^nama(?:\s+produk)?$/, /produk/, /^name$/, /^title$/]),
		unit: findHeader(headers, [/^satuan$/, /^unit$/, /^uom$/]),
		sellPriceIdr: findHeader(headers, [/harga\s*jual/, /sell\s*price/, /^harga$/]),
		initialStock: findHeader(headers, [
			/stok\s*awal/,
			/initial\s*stock/,
			/^stok$/,
			/^qty$/,
			/jumlah\s*stok/
		]),
		minStock: findHeader(headers, [/stok\s*min/, /min\s*stock/, /minimum/]),
		reorderQty: findHeader(headers, [/pesan\s*ulang/, /reorder/]),
		locationName: findHeader(headers, [/^lokasi$/, /gudang/, /rak/, /location/]),
		batch: findHeader(headers, [/^batch$/, /lot/]),
		expiresOn: findHeader(headers, [/kedaluwarsa/, /expired?/, /exp$/])
	};
}

export function suggestSupplierColumnMapping(headers: string[]): SupplierColumnMapping {
	return {
		name: findHeader(headers, [/^nama(?:\s+pemasok)?$/, /pemasok/, /supplier/, /^name$/]),
		phone: findHeader(headers, [/telepon/, /telp/, /hp/, /wa/, /whatsapp/, /phone/]),
		email: findHeader(headers, [/email/, /e-mail/, /surel/]),
		address: findHeader(headers, [/alamat/, /address/]),
		leadTimeDays: findHeader(headers, [/lama\s*pengiriman/, /lead\s*time/, /hari\s*kirim/]),
		notes: findHeader(headers, [/catatan/, /notes?/, /keterangan/]),
		instagram: findHeader(headers, [/instagram/, /^ig$/]),
		facebook: findHeader(headers, [/facebook/, /^fb$/]),
		threads: findHeader(headers, [/threads/]),
		tiktok: findHeader(headers, [/tiktok/, /tik\s*tok/])
	};
}

function parseNonNegativeInt(raw: string): number | null {
	const cleaned = raw
		.trim()
		.replace(/^rp\.?\s*/i, '')
		.replace(/\./g, '')
		.replace(/,/g, '');
	if (!cleaned) return null;
	if (!/^\d+$/.test(cleaned)) return null;
	const n = Number(cleaned);
	return Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000_000_000 ? n : null;
}

function parseDecimalStr(raw: string): string | null {
	const normalized = raw.trim().replace(',', '.');
	if (!normalized) return null;
	if (!qtyPattern.test(normalized)) return null;
	return normalized;
}

function normalizePhoneImport(raw: string): string | null {
	const digits = raw.replace(/[\s\-().]/g, '');
	if (!digits) return null;
	const normalized = digits.startsWith('+')
		? digits
		: digits.startsWith('62')
			? `+${digits}`
			: digits.startsWith('0')
				? `+62${digits.slice(1)}`
				: digits;
	return phonePattern.test(normalized) ? normalized : null;
}

function cellValue(
	headers: string[],
	row: string[],
	col: string
): { value: string; tooLong: boolean } {
	if (!col) return { value: '', tooLong: false };
	const idx = headers.indexOf(col);
	if (idx === -1) return { value: '', tooLong: false };
	const raw = (row[idx] ?? '').trim();
	return { value: raw, tooLong: raw.length > MAX_CELL_CHARS };
}

export function parseProductImportRows(
	table: ParsedTable,
	mapping: ProductColumnMapping,
	existingSkus: Set<string> = new Set(),
	existingNames: Set<string> = new Set()
): PreviewImportRow<ParsedProductImportRow>[] {
	const seenSkus = new Set<string>();
	return table.rows.map((cells, idx) => {
		const rowNo = idx + 1;
		const skuCell = cellValue(table.headers, cells, mapping.sku);
		const nameCell = cellValue(table.headers, cells, mapping.name);
		const unitCell = cellValue(table.headers, cells, mapping.unit);
		const priceCell = cellValue(table.headers, cells, mapping.sellPriceIdr);
		const stockCell = cellValue(table.headers, cells, mapping.initialStock);
		const minCell = cellValue(table.headers, cells, mapping.minStock);
		const reorderCell = cellValue(table.headers, cells, mapping.reorderQty);
		const locCell = cellValue(table.headers, cells, mapping.locationName);
		const batchCell = cellValue(table.headers, cells, mapping.batch);
		const expCell = cellValue(table.headers, cells, mapping.expiresOn);

		const label = nameCell.value || skuCell.value || `Baris ${rowNo}`;

		if (
			skuCell.tooLong ||
			nameCell.tooLong ||
			unitCell.tooLong ||
			locCell.tooLong ||
			batchCell.tooLong
		) {
			return {
				rowNo,
				status: 'galat',
				label,
				error: 'Teks kolom melebihi 500 karakter.',
				data: null
			};
		}

		if (!nameCell.value || nameCell.value.length > 120) {
			return {
				rowNo,
				status: 'galat',
				label,
				error: 'Nama produk wajib diisi (1–120 karakter).',
				data: null
			};
		}

		const sku = skuCell.value ? skuCell.value.slice(0, 60) : null;
		if (skuCell.value.length > 60) {
			return { rowNo, status: 'galat', label, error: 'SKU maksimal 60 karakter.', data: null };
		}

		const unit = unitCell.value || 'pcs';
		if (unit.length > 20) {
			return { rowNo, status: 'galat', label, error: 'Satuan maksimal 20 karakter.', data: null };
		}

		let sellPriceIdr: number | null = null;
		if (priceCell.value) {
			const parsedPrice = parseNonNegativeInt(priceCell.value);
			if (parsedPrice === null) {
				return {
					rowNo,
					status: 'galat',
					label,
					error: 'Harga jual harus angka bulat >= 0.',
					data: null
				};
			}
			sellPriceIdr = parsedPrice;
		}

		let initialStock: string | null = null;
		if (stockCell.value) {
			const parsedStock = parseDecimalStr(stockCell.value);
			if (parsedStock === null || Number(parsedStock) < 0) {
				return {
					rowNo,
					status: 'galat',
					label,
					error: 'Stok awal harus angka desimal >= 0.',
					data: null
				};
			}
			if (Number(parsedStock) > 0) initialStock = parsedStock;
		}

		let minStock = '0';
		if (minCell.value) {
			const parsedMin = parseDecimalStr(minCell.value);
			if (parsedMin === null) {
				return {
					rowNo,
					status: 'galat',
					label,
					error: 'Stok minimum harus angka >= 0.',
					data: null
				};
			}
			minStock = parsedMin;
		}

		let reorderQty = '0';
		if (reorderCell.value) {
			const parsedReorder = parseDecimalStr(reorderCell.value);
			if (parsedReorder === null) {
				return {
					rowNo,
					status: 'galat',
					label,
					error: 'Jumlah pesan ulang harus angka >= 0.',
					data: null
				};
			}
			reorderQty = parsedReorder;
		}

		const locationName = locCell.value || null;
		if (locationName && locationName.length > 80) {
			return {
				rowNo,
				status: 'galat',
				label,
				error: 'Nama lokasi maksimal 80 karakter.',
				data: null
			};
		}

		const batch = batchCell.value || null;
		if (batch && batch.length > 60) {
			return { rowNo, status: 'galat', label, error: 'Batch maksimal 60 karakter.', data: null };
		}

		const expiresOn = expCell.value || null;
		if (expiresOn && (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn) || !isRealDate(expiresOn))) {
			return {
				rowNo,
				status: 'galat',
				label,
				error: 'Tanggal kedaluwarsa harus YYYY-MM-DD yang valid.',
				data: null
			};
		}

		if (sku) {
			const skuKey = sku.toLowerCase();
			if (seenSkus.has(skuKey)) {
				return {
					rowNo,
					status: 'galat',
					label,
					error: `SKU "${sku}" ganda di file CSV.`,
					data: null
				};
			}
			seenSkus.add(skuKey);
		}

		const isExisting = sku
			? existingSkus.has(sku.toLowerCase())
			: existingNames.has(nameCell.value.trim().toLowerCase());
		return {
			rowNo,
			status: isExisting ? 'duplikat' : 'siap',
			label,
			error: isExisting
				? sku
					? `SKU "${sku}" sudah ada di katalog.`
					: `Produk "${nameCell.value}" sudah ada di katalog.`
				: null,
			data: {
				rowNo,
				sku,
				name: nameCell.value,
				unit,
				sellPriceIdr,
				initialStock,
				minStock,
				reorderQty,
				locationName,
				batch,
				expiresOn
			}
		};
	});
}

export function parseSupplierImportRows(
	table: ParsedTable,
	mapping: SupplierColumnMapping,
	existingNames: Set<string> = new Set()
): PreviewImportRow<ParsedSupplierImportRow>[] {
	const seenNames = new Set<string>();
	return table.rows.map((cells, idx) => {
		const rowNo = idx + 1;
		const nameCell = cellValue(table.headers, cells, mapping.name);
		const phoneCell = cellValue(table.headers, cells, mapping.phone);
		const emailCell = cellValue(table.headers, cells, mapping.email);
		const addrCell = cellValue(table.headers, cells, mapping.address);
		const leadCell = cellValue(table.headers, cells, mapping.leadTimeDays);
		const notesCell = cellValue(table.headers, cells, mapping.notes);

		const label = nameCell.value || `Baris ${rowNo}`;

		if (nameCell.tooLong || phoneCell.tooLong || emailCell.tooLong || addrCell.tooLong) {
			return {
				rowNo,
				status: 'galat',
				label,
				error: 'Teks kolom melebihi 500 karakter.',
				data: null
			};
		}

		if (!nameCell.value || nameCell.value.length > 120) {
			return {
				rowNo,
				status: 'galat',
				label,
				error: 'Nama pemasok wajib diisi (1–120 karakter).',
				data: null
			};
		}

		const nameKey = nameCell.value.toLowerCase();
		if (seenNames.has(nameKey)) {
			return {
				rowNo,
				status: 'galat',
				label,
				error: `Nama pemasok "${nameCell.value}" ganda di file CSV.`,
				data: null
			};
		}
		seenNames.add(nameKey);

		let phoneE164: string | null = null;
		if (phoneCell.value) {
			const normalized = normalizePhoneImport(phoneCell.value);
			if (!normalized) {
				return {
					rowNo,
					status: 'galat',
					label,
					error: 'Format nomor WhatsApp tidak valid (mis. 08123456789).',
					data: null
				};
			}
			phoneE164 = normalized;
		}

		let email: string | null = null;
		if (emailCell.value) {
			if (emailCell.value.length > 254 || !emailPattern.test(emailCell.value)) {
				return { rowNo, status: 'galat', label, error: 'Alamat email tidak valid.', data: null };
			}
			email = emailCell.value.toLowerCase();
		}

		let leadTimeDays: number | null = null;
		if (leadCell.value) {
			if (!/^\d{1,3}$/.test(leadCell.value) || Number(leadCell.value) > 365) {
				return {
					rowNo,
					status: 'galat',
					label,
					error: 'Lama pengiriman harus angka bulat 0–365 hari.',
					data: null
				};
			}
			leadTimeDays = Number(leadCell.value);
		}

		const socials: Partial<Record<SupplierSocialColumn, string | null>> = {};
		for (const kind of supplierSocialColumns) {
			if (!mapping[kind]) continue;
			const raw = cellValue(table.headers, cells, mapping[kind]).value;
			const value = raw ? normalizeChannelValue(kind, raw) : null;
			if (value && !isValidChannelValue(kind, value)) {
				return {
					rowNo,
					status: 'galat',
					label,
					error: `Akun ${channelKindLabels[kind]} tidak valid (huruf, angka, titik, garis bawah).`,
					data: null
				};
			}
			socials[kind] = value;
		}

		const isExisting = existingNames.has(nameKey);
		return {
			rowNo,
			status: isExisting ? 'duplikat' : 'siap',
			label,
			error: isExisting ? `Pemasok "${nameCell.value}" sudah terdaftar.` : null,
			data: {
				rowNo,
				name: nameCell.value,
				phoneE164,
				email,
				address: addrCell.value || null,
				leadTimeDays,
				notes: notesCell.value ? notesCell.value.slice(0, 1000) : null,
				...socials
			}
		};
	});
}
