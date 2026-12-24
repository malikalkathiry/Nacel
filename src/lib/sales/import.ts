import { formatRupiah } from '../format.js';
import { hasCensoredBuyer } from './censor.js';

export const importChannels = ['shopee', 'tokopedia', 'tiktok_shop', 'lainnya'] as const;
export type ImportChannel = (typeof importChannels)[number];

export const importCommitModes = ['menunggu', 'terkirim_potong_stok'] as const;
export type ImportCommitMode = (typeof importCommitModes)[number];

export const importBatchStatusLabels: Record<string, string> = {
	draf: 'Draf',
	selesai: 'Selesai',
	dibatalkan: 'Dibatalkan'
};

export const importBatchStatusClasses: Record<string, string> = {
	draf: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	selesai: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
	dibatalkan: 'bg-muted text-muted-foreground'
};

export const importRowStatusLabels: Record<string, string> = {
	siap: 'Siap',
	duplikat: 'Duplikat',
	berubah: 'Berubah',
	dilewati: 'Dilewati',
	galat: 'Galat',
	diimpor: 'Diimpor'
};

export const importRowStatusClasses: Record<string, string> = {
	siap: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
	duplikat: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	berubah: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
	dilewati: 'bg-muted text-muted-foreground',
	galat: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
	diimpor: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200'
};

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 500;

export type ColumnMapping = {
	externalRef: string;
	orderedOn: string;
	buyerName: string;
	buyerPhone: string;
	buyerHandle: string;
	status: string;
	sku: string;
	productName: string;
	qty: string;
	unitPriceIdr: string;
};

export type ParsedTable = {
	headers: string[];
	rows: string[][];
	delimiter: string;
};

function detectDelimiter(headerLine: string): string {
	const counts = [',', '\t', ';'].map((delim) => ({
		delim,
		count: headerLine.split(delim).length - 1
	}));
	counts.sort((a, b) => b.count - a.count);
	return counts[0].count > 0 ? counts[0].delim : ',';
}

export function parseDelimitedText(input: string): ParsedTable {
	const text = input.replace(/^\uFEFF/, '');
	const firstLineEnd = text.search(/\r?\n/);
	const firstLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
	const delimiter = detectDelimiter(firstLine);

	const records: string[][] = [];
	let row: string[] = [];
	let field = '';
	let inQuotes = false;

	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (inQuotes) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					field += '"';
					i++;
				} else {
					inQuotes = false;
				}
			} else {
				field += ch;
			}
		} else if (ch === '"') {
			inQuotes = true;
		} else if (ch === delimiter) {
			row.push(field.trim());
			field = '';
		} else if (ch === '\r' || ch === '\n') {
			if (ch === '\r' && text[i + 1] === '\n') i++;
			row.push(field.trim());
			field = '';
			if (row.some((cell) => cell !== '')) records.push(row);
			row = [];
		} else {
			field += ch;
		}
	}
	if (field !== '' || row.length > 0) {
		row.push(field.trim());
		if (row.some((cell) => cell !== '')) records.push(row);
	}

	if (records.length === 0) return { headers: [], rows: [], delimiter };
	const [headers, ...rows] = records;
	return { headers, rows, delimiter };
}

export function suggestColumnMapping(headers: string[]): ColumnMapping {
	const find = (patterns: RegExp[]) =>
		headers.find((h) => patterns.some((p) => p.test(h.toLowerCase()))) ?? '';
	return {
		externalRef: find([/no\.?\s*pesanan/, /order\s*id/, /external[_\s]?ref/, /invoice/, /ref/]),
		orderedOn: find([/tanggal/, /order\s*date/, /created/, /waktu/]),
		buyerName: find([/nama\s*pembeli/, /pembeli/, /penerima/, /buyer\s*name/, /customer/]),
		buyerPhone: find([/telepon/, /telp/, /no\.?\s*hp/, /phone/, /wa/]),
		buyerHandle: find([/username/, /handle/, /akun/]),
		status: find([/status\s*pesanan/, /order\s*status/, /status/]),
		sku: find([/^sku$/, /sku\s*induk/, /kode\s*produk/, /sku/]),
		productName: find([/nama\s*produk/, /produk/, /product/]),
		qty: find([/^qty$/, /jumlah/, /kuantitas/, /quantity/]),
		unitPriceIdr: find([/harga/, /price/, /unit[_\s]?price/])
	};
}

export type ImportRowCandidate = {
	rowNo: number;
	externalRef?: string | null;
	orderedOn?: string | null;
	buyerName?: string | null;
	buyerPhone?: string | null;
	buyerHandle?: string | null;
	skuRaw?: string | null;
	productNameRaw?: string | null;
	productId?: string | null;
	qty?: string | null;
	unitPriceIdr?: number | null;
	marketplaceStatus?: string | null;
	skipReason?: string | null;
};

export type ClassifiedImportRow = {
	rowNo: number;
	externalRef: string | null;
	orderedOn: string | null;
	buyerName: string | null;
	buyerPhone: string | null;
	buyerHandle: string | null;
	buyerCensored: boolean;
	skuRaw: string | null;
	productNameRaw: string | null;
	productId: string | null;
	qty: string | null;
	unitPriceIdr: number | null;
	marketplaceStatus: string | null;
	rowStatus: 'siap' | 'duplikat' | 'berubah' | 'dilewati' | 'galat';
	errorReason: string | null;
};

export type ExistingImportOrder = { status: string; totalIdr: number };

export type ReadyOrderGroup = {
	groupKey: string;
	externalRef: string;
	orderedOn: string | null;
	buyerName: string;
	buyerPhone: string | null;
	buyerHandle: string | null;
	buyerCensored: boolean;
	rowNos: number[];
	lines: { productId: string; qty: string; unitPriceIdr: number }[];
};

const qtyPattern = /^\d{1,11}(\.\d{1,3})?$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const MAX_QTY_MILLIS = 99_999_999_999_999;
const MAX_PRICE_IDR = 1_000_000_000_000;

export function parseUnitPrice(raw: string | null | undefined): number | null {
	if (!raw) return null;
	const stripped = raw.trim().replace(/^(?:rp|idr)\.?\s*/i, '');
	if (!stripped || /[^0-9.,\s]/.test(stripped)) return null;
	const compact = stripped.replace(/\s+/g, '');
	let value: number;
	if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(compact)) {
		const [whole, frac] = compact.split(',');
		value = Number(whole.replace(/\./g, '')) + (frac && Number(`0.${frac}`) >= 0.5 ? 1 : 0);
	} else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(compact)) {
		value = Math.round(Number(compact.replace(/,/g, '')));
	} else if (/^\d+(?:[.,]\d{1,2})?$/.test(compact)) {
		value = Math.round(Number(compact.replace(',', '.')));
	} else {
		return null;
	}
	return Number.isSafeInteger(value) && value >= 0 && value <= MAX_PRICE_IDR ? value : null;
}

function clean(value: string | null | undefined, max: number): string | null {
	if (!value) return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	return trimmed.slice(0, max);
}

function toMillis(value: string) {
	return Math.round(Number(value) * 1000);
}

function fromMillis(value: number) {
	return (value / 1000).toFixed(3).replace(/\.?0+$/, '');
}

function entriesTotal(
	entries: { qty: string | null; unitPriceIdr: number | null }[]
): number | null {
	let total = 0n;
	for (const entry of entries) {
		if (!entry.qty || entry.unitPriceIdr === null) return null;
		total += (BigInt(toMillis(entry.qty)) * BigInt(entry.unitPriceIdr) + 500n) / 1000n;
	}
	return Number(total);
}

function duplicateVerdict(
	existing: ExistingImportOrder | undefined,
	skipReason: string | null,
	entries: { qty: string | null; unitPriceIdr: number | null }[]
): { rowStatus: 'duplikat' | 'berubah'; errorReason: string } {
	const duplicate = { rowStatus: 'duplikat' as const, errorReason: 'Pesanan sudah ada' };
	if (!existing || existing.status === 'dibatalkan') return duplicate;
	if (skipReason)
		return {
			rowStatus: 'berubah',
			errorReason: `Pesanan sudah ada dan masih aktif, tetapi laporan menandainya batal atau gagal (${skipReason}). Batalkan pesanan lokal bila benar.`
		};
	const total = entriesTotal(entries);
	if (total !== null && total !== existing.totalIdr)
		return {
			rowStatus: 'berubah',
			errorReason: `Pesanan sudah ada dengan total ${formatRupiah(existing.totalIdr)}, laporan ${formatRupiah(total)}. Batalkan lalu buat ulang bila laporan yang benar.`
		};
	return duplicate;
}

export function classifyImportRows(
	candidates: ImportRowCandidate[],
	context: {
		existingExternalRefs: Set<string>;
		existingOrders?: Map<string, ExistingImportOrder>;
		activeProductIds: Set<string>;
		skuToProductId: Map<string, string>;
		listingToProductId?: Map<string, string>;
	}
): {
	rows: ClassifiedImportRow[];
	groups: ReadyOrderGroup[];
	summary: { total: number; valid: number; skipped: number; error: number };
} {
	const results = new Map<number, ClassifiedImportRow>();
	const grouped = new Map<string, ImportRowCandidate[]>();

	for (const candidate of candidates) {
		const rawRef = candidate.externalRef?.trim() ?? '';
		if (!rawRef) {
			results.set(candidate.rowNo, {
				rowNo: candidate.rowNo,
				externalRef: null,
				orderedOn: clean(candidate.orderedOn, 20),
				buyerName: clean(candidate.buyerName, 120),
				buyerPhone: clean(candidate.buyerPhone, 32),
				buyerHandle: clean(candidate.buyerHandle, 120),
				buyerCensored: hasCensoredBuyer({
					buyerName: candidate.buyerName,
					buyerPhone: candidate.buyerPhone,
					buyerHandle: candidate.buyerHandle
				}),
				skuRaw: clean(candidate.skuRaw, 80),
				productNameRaw: clean(candidate.productNameRaw, 160),
				productId: null,
				qty: clean(candidate.qty, 30),
				unitPriceIdr: candidate.unitPriceIdr ?? null,
				marketplaceStatus: clean(candidate.marketplaceStatus, 80),
				rowStatus: 'galat',
				errorReason: 'Nomor pesanan wajib diisi'
			});
			continue;
		}
		if (rawRef.length > 120) {
			results.set(candidate.rowNo, {
				rowNo: candidate.rowNo,
				externalRef: rawRef.slice(0, 120),
				orderedOn: clean(candidate.orderedOn, 20),
				buyerName: clean(candidate.buyerName, 120),
				buyerPhone: clean(candidate.buyerPhone, 32),
				buyerHandle: clean(candidate.buyerHandle, 120),
				buyerCensored: hasCensoredBuyer({
					buyerName: candidate.buyerName,
					buyerPhone: candidate.buyerPhone,
					buyerHandle: candidate.buyerHandle
				}),
				skuRaw: clean(candidate.skuRaw, 80),
				productNameRaw: clean(candidate.productNameRaw, 160),
				productId: null,
				qty: clean(candidate.qty, 30),
				unitPriceIdr: candidate.unitPriceIdr ?? null,
				marketplaceStatus: clean(candidate.marketplaceStatus, 80),
				rowStatus: 'galat',
				errorReason: 'Nomor pesanan melebihi 120 karakter'
			});
			continue;
		}

		const key = rawRef.toLowerCase();
		const list = grouped.get(key) ?? [];
		list.push(candidate);
		grouped.set(key, list);
	}

	const readyGroups: ReadyOrderGroup[] = [];

	for (const [groupKey, items] of grouped) {
		const isDuplicate = context.existingExternalRefs.has(groupKey);
		const skipReason = items.find((item) => item.skipReason)?.skipReason ?? null;
		const normalized: {
			candidate: ImportRowCandidate;
			externalRef: string;
			orderedOn: string | null;
			buyerName: string | null;
			buyerPhone: string | null;
			buyerHandle: string | null;
			buyerCensored: boolean;
			skuRaw: string | null;
			productNameRaw: string | null;
			productId: string | null;
			qty: string | null;
			unitPriceIdr: number | null;
			marketplaceStatus: string | null;
			error: string | null;
		}[] = [];

		for (const item of items) {
			const externalRef = item.externalRef!.trim();
			const buyerName = clean(item.buyerName, 120);
			const buyerPhone = clean(item.buyerPhone, 32);
			const buyerHandle = clean(item.buyerHandle, 120);
			const buyerCensored = hasCensoredBuyer({ buyerName, buyerPhone, buyerHandle });
			const skuRaw = clean(item.skuRaw, 80);
			const productNameRaw = clean(item.productNameRaw, 160);
			const orderedOnRaw = clean(item.orderedOn, 20);
			const orderedOn = orderedOnRaw && datePattern.test(orderedOnRaw) ? orderedOnRaw : null;

			let productId: string | null = null;
			if (item.productId && context.activeProductIds.has(item.productId)) {
				productId = item.productId;
			} else if (skuRaw) {
				const mapped = context.listingToProductId?.get(skuRaw.toLowerCase());
				productId =
					(mapped && context.activeProductIds.has(mapped) ? mapped : null) ??
					context.skuToProductId.get(skuRaw.toLowerCase()) ??
					null;
			}

			const qtyRaw = item.qty?.trim().replace(',', '.') ?? '';
			const validQty = qtyPattern.test(qtyRaw) && Number(qtyRaw) > 0;
			const unitPrice =
				typeof item.unitPriceIdr === 'number' &&
				Number.isInteger(item.unitPriceIdr) &&
				item.unitPriceIdr >= 0 &&
				item.unitPriceIdr <= 1_000_000_000_000
					? item.unitPriceIdr
					: null;

			let error: string | null = null;
			if (!isDuplicate && !skipReason) {
				if (!buyerName) error = 'Nama pembeli wajib diisi';
				else if (!productId) error = 'Produk/SKU tidak ditemukan';
				else if (!validQty) error = 'Jumlah tidak valid';
				else if (unitPrice === null) error = 'Harga satuan tidak valid';
				else if (orderedOnRaw && !orderedOn) error = 'Format tanggal harus YYYY-MM-DD';
			}

			normalized.push({
				candidate: item,
				externalRef,
				orderedOn,
				buyerName,
				buyerPhone,
				buyerHandle,
				buyerCensored,
				skuRaw,
				productNameRaw,
				productId,
				qty: validQty ? qtyRaw : null,
				unitPriceIdr: unitPrice,
				marketplaceStatus: clean(item.marketplaceStatus, 80),
				error
			});
		}

		if (isDuplicate || skipReason) {
			const verdict = isDuplicate
				? duplicateVerdict(context.existingOrders?.get(groupKey), skipReason, normalized)
				: { rowStatus: 'dilewati' as const, errorReason: skipReason };
			for (const entry of normalized) {
				results.set(entry.candidate.rowNo, {
					rowNo: entry.candidate.rowNo,
					externalRef: entry.externalRef,
					orderedOn: entry.orderedOn,
					buyerName: entry.buyerName,
					buyerPhone: entry.buyerPhone,
					buyerHandle: entry.buyerHandle,
					buyerCensored: entry.buyerCensored,
					skuRaw: entry.skuRaw,
					productNameRaw: entry.productNameRaw,
					productId: entry.productId,
					qty: entry.qty,
					unitPriceIdr: entry.unitPriceIdr,
					marketplaceStatus: entry.marketplaceStatus,
					rowStatus: verdict.rowStatus,
					errorReason: verdict.errorReason
				});
			}
			continue;
		}

		const mergedLines = new Map<string, { qtyMillis: number; unitPriceIdr: number }>();
		for (const entry of normalized) {
			if (entry.error || !entry.productId || !entry.qty || entry.unitPriceIdr === null) continue;
			const existing = mergedLines.get(entry.productId);
			if (existing) {
				if (existing.unitPriceIdr !== entry.unitPriceIdr) {
					entry.error = 'SKU ganda dalam satu pesanan dengan harga berbeda';
				} else {
					const nextQtyMillis = existing.qtyMillis + toMillis(entry.qty);
					if (nextQtyMillis > MAX_QTY_MILLIS) {
						entry.error = 'Jumlah gabungan melebihi batas maksimum';
					} else {
						existing.qtyMillis = nextQtyMillis;
					}
				}
			} else {
				mergedLines.set(entry.productId, {
					qtyMillis: toMillis(entry.qty),
					unitPriceIdr: entry.unitPriceIdr
				});
			}
		}

		const hasGroupError = normalized.some((entry) => entry.error !== null);
		if (hasGroupError) {
			for (const entry of normalized) {
				results.set(entry.candidate.rowNo, {
					rowNo: entry.candidate.rowNo,
					externalRef: entry.externalRef,
					orderedOn: entry.orderedOn,
					buyerName: entry.buyerName,
					buyerPhone: entry.buyerPhone,
					buyerHandle: entry.buyerHandle,
					buyerCensored: entry.buyerCensored,
					skuRaw: entry.skuRaw,
					productNameRaw: entry.productNameRaw,
					productId: entry.productId,
					qty: entry.qty,
					unitPriceIdr: entry.unitPriceIdr,
					marketplaceStatus: entry.marketplaceStatus,
					rowStatus: 'galat',
					errorReason: entry.error ?? 'Grup pesanan memiliki baris galat'
				});
			}
			continue;
		}

		const first = normalized[0];
		const groupCensored = normalized.some((entry) => entry.buyerCensored);
		const groupPhone = normalized.find((entry) => entry.buyerPhone)?.buyerPhone ?? null;
		const groupHandle = normalized.find((entry) => entry.buyerHandle)?.buyerHandle ?? null;
		const groupDate = normalized.find((entry) => entry.orderedOn)?.orderedOn ?? null;

		for (const entry of normalized) {
			results.set(entry.candidate.rowNo, {
				rowNo: entry.candidate.rowNo,
				externalRef: entry.externalRef,
				orderedOn: entry.orderedOn,
				buyerName: entry.buyerName,
				buyerPhone: entry.buyerPhone,
				buyerHandle: entry.buyerHandle,
				buyerCensored: entry.buyerCensored,
				skuRaw: entry.skuRaw,
				productNameRaw: entry.productNameRaw,
				productId: entry.productId,
				qty: entry.qty,
				unitPriceIdr: entry.unitPriceIdr,
				marketplaceStatus: entry.marketplaceStatus,
				rowStatus: 'siap',
				errorReason: null
			});
		}

		readyGroups.push({
			groupKey,
			externalRef: first.externalRef,
			orderedOn: groupDate,
			buyerName: first.buyerName!,
			buyerPhone: groupPhone,
			buyerHandle: groupHandle,
			buyerCensored: groupCensored,
			rowNos: normalized.map((entry) => entry.candidate.rowNo),
			lines: [...mergedLines.entries()].map(([productId, line]) => ({
				productId,
				qty: fromMillis(line.qtyMillis),
				unitPriceIdr: line.unitPriceIdr
			}))
		});
	}

	const orderedRows = [...results.values()].sort((a, b) => a.rowNo - b.rowNo);
	return {
		rows: orderedRows,
		groups: readyGroups,
		summary: {
			total: orderedRows.length,
			valid: orderedRows.filter((r) => r.rowStatus === 'siap').length,
			skipped: orderedRows.filter((r) => ['duplikat', 'berubah', 'dilewati'].includes(r.rowStatus))
				.length,
			error: orderedRows.filter((r) => r.rowStatus === 'galat').length
		}
	};
}
