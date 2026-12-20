export {
	MAX_IMPORT_BYTES,
	MAX_IMPORT_ROWS,
	importBatchStatusClasses,
	importBatchStatusLabels,
	importRowStatusClasses,
	importRowStatusLabels,
	parseDelimitedText
} from '../sales/import.js';
import { isRealDate } from '../shift/times.js';

export type CashColumnMapping = {
	trxDate: string;
	description: string;
	amount: string;
	creditIn: string;
	debitOut: string;
	externalRef: string;
};

export function suggestCashColumnMapping(headers: string[]): CashColumnMapping {
	const find = (patterns: RegExp[]) =>
		headers.find((h) => patterns.some((p) => p.test(h.toLowerCase()))) ?? '';
	return {
		trxDate: find([/^tgl$/, /tanggal/, /date/, /waktu/]),
		description: find([/keterangan/, /uraian/, /deskripsi/, /description/, /memo/]),
		amount: find([/^jumlah$/, /^nominal$/, /^amount$/, /mutasi/]),
		creditIn: find([/^masuk$/, /kredit/, /credit/, /penerimaan/]),
		debitOut: find([/^keluar$/, /debet/, /debit/, /pengeluaran/]),
		externalRef: find([/ref/, /nomor/, /no\.?\s*trx/, /trace/])
	};
}

export function parseCashDate(raw: string | null | undefined): string | null {
	if (!raw) return null;
	const value = raw.trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return isRealDate(value) ? value : null;
	}
	const slashMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value);
	if (!slashMatch) return null;
	const day = slashMatch[1].padStart(2, '0');
	const month = slashMatch[2].padStart(2, '0');
	const iso = `${slashMatch[3]}-${month}-${day}`;
	return isRealDate(iso) ? iso : null;
}

const MAX_CASH_IDR = 1_000_000_000_000;

export function parseCashSignedAmount(raw: string | null | undefined): number | null {
	if (!raw) return null;
	let text = raw.trim();
	if (!text) return null;

	let negative = false;
	if (text.startsWith('(') && text.endsWith(')')) {
		negative = true;
		text = text.slice(1, -1).trim();
	}
	if (text.startsWith('-')) {
		negative = true;
		text = text.slice(1).trim();
	} else if (text.startsWith('+')) {
		text = text.slice(1).trim();
	}
	text = text.replace(/^(?:rp|idr)\.?\s*/i, '').trim();
	if (!text || /[^0-9.,]/.test(text)) return null;

	let integerPart: string;
	const trailingComma = /^([\d.]+),(\d{2})$/.exec(text);
	const trailingDot = /^([\d,]+)\.(\d{2})$/.exec(text);
	if (
		trailingComma &&
		(/^\d+$/.test(trailingComma[1]) || /^\d{1,3}(\.\d{3})+$/.test(trailingComma[1]))
	) {
		if (trailingComma[2] !== '00') return null;
		integerPart = trailingComma[1].replace(/\./g, '');
	} else if (
		trailingDot &&
		(/^\d+$/.test(trailingDot[1]) || /^\d{1,3}(,\d{3})+$/.test(trailingDot[1]))
	) {
		if (trailingDot[2] !== '00') return null;
		integerPart = trailingDot[1].replace(/,/g, '');
	} else if (/^\d{1,3}(\.\d{3})+$/.test(text)) {
		integerPart = text.replace(/\./g, '');
	} else if (/^\d{1,3}(,\d{3})+$/.test(text)) {
		integerPart = text.replace(/,/g, '');
	} else if (/^\d+$/.test(text)) {
		integerPart = text;
	} else {
		return null;
	}

	const amount = Number(integerPart);
	if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_CASH_IDR) return null;
	return negative ? -amount : amount;
}

export type CashImportRowInput = {
	rowNo: number;
	trxDateRaw?: string | null;
	description?: string | null;
	externalRef?: string | null;
	amountRaw?: string | null;
	creditInRaw?: string | null;
	debitOutRaw?: string | null;
};

export type ClassifiedCashImportRow = {
	rowNo: number;
	trxDate: string | null;
	direction: 'masuk' | 'keluar' | null;
	amountIdr: number | null;
	externalRef: string | null;
	description: string | null;
	dedupBase: string | null;
	rowStatus: 'siap' | 'duplikat' | 'galat';
	errorReason: string | null;
};

export function classifyCashImportRows(
	rows: CashImportRowInput[],
	options: { accountId: string }
): ClassifiedCashImportRow[] {
	const dayOccurrences = new Map<string, number>();

	return rows.map((row) => {
		const trxDate = parseCashDate(row.trxDateRaw);
		const description = row.description?.trim().replace(/\s+/g, ' ').slice(0, 300) || null;
		const externalRef = row.externalRef?.trim().slice(0, 120) || null;

		const hasCreditRaw = Boolean(row.creditInRaw?.trim());
		const hasDebitRaw = Boolean(row.debitOutRaw?.trim());
		const hasAmountRaw = Boolean(row.amountRaw?.trim());

		let direction: 'masuk' | 'keluar' | null = null;
		let amountIdr: number | null = null;
		let reason: string | null = null;

		if (!trxDate) {
			reason = 'Tanggal tidak valid (gunakan YYYY-MM-DD atau DD/MM/YYYY)';
		} else if (!description) {
			reason = 'Keterangan wajib diisi';
		} else if (hasCreditRaw || hasDebitRaw) {
			const creditVal = hasCreditRaw ? parseCashSignedAmount(row.creditInRaw) : null;
			const debitVal = hasDebitRaw ? parseCashSignedAmount(row.debitOutRaw) : null;
			const zeroCredit =
				hasCreditRaw &&
				/^[\sRpIDR0.,-]*$/.test(row.creditInRaw!) &&
				Number(row.creditInRaw!.replace(/[^0-9]/g, '')) === 0;
			const zeroDebit =
				hasDebitRaw &&
				/^[\sRpIDR0.,-]*$/.test(row.debitOutRaw!) &&
				Number(row.debitOutRaw!.replace(/[^0-9]/g, '')) === 0;
			const activeCredit = zeroCredit ? null : creditVal;
			const activeDebit = zeroDebit ? null : debitVal;

			if (
				(hasCreditRaw && !zeroCredit && creditVal === null) ||
				(hasDebitRaw && !zeroDebit && debitVal === null)
			) {
				reason = 'Nominal masuk/keluar tidak valid';
			} else if (activeCredit !== null && activeCredit < 0) {
				reason = 'Nominal kolom Masuk tidak boleh negatif';
			} else if (activeDebit !== null && activeDebit < 0) {
				reason = 'Nominal kolom Keluar tidak boleh negatif';
			} else if (activeCredit && activeDebit) {
				reason = 'Kolom Masuk dan Keluar tidak boleh terisi bersamaan';
			} else if (activeCredit) {
				direction = 'masuk';
				amountIdr = activeCredit;
			} else if (activeDebit) {
				direction = 'keluar';
				amountIdr = activeDebit;
			} else {
				reason = 'Nominal masuk atau keluar harus lebih dari nol';
			}
		} else if (hasAmountRaw) {
			const signed = parseCashSignedAmount(row.amountRaw);
			if (signed === null) {
				reason = 'Nominal tidak valid atau nol';
			} else {
				direction = signed > 0 ? 'masuk' : 'keluar';
				amountIdr = Math.abs(signed);
			}
		} else {
			reason = 'Kolom nominal atau masuk/keluar kosong';
		}

		if (reason || !trxDate || !direction || !amountIdr || !description) {
			return {
				rowNo: row.rowNo,
				trxDate,
				direction: null,
				amountIdr: null,
				externalRef,
				description,
				dedupBase: null,
				rowStatus: 'galat' as const,
				errorReason: reason ?? 'Baris tidak valid'
			};
		}

		const baseKey = `${options.accountId}|${trxDate}|${direction}|${amountIdr}|${description.toLowerCase()}`;
		const count = (dayOccurrences.get(baseKey) ?? 0) + 1;
		dayOccurrences.set(baseKey, count);

		return {
			rowNo: row.rowNo,
			trxDate,
			direction,
			amountIdr,
			externalRef,
			description,
			dedupBase: `${baseKey}|${count}`,
			rowStatus: 'siap' as const,
			errorReason: null
		};
	});
}
