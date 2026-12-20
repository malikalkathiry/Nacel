const maxCashIdr = 1_000_000_000_000;

export type BankEmailMessage = {
	uid: number;
	messageId: string | null;
	from: string[];
	subject: string;
	date: Date;
	text: string;
};

export type ParsedBankMutation = {
	trxDate: string;
	direction: 'masuk' | 'keluar';
	amountIdr: number;
	description: string;
	externalRef: string | null;
};

export type BankEmailParser = {
	readonly id: string;
	readonly parse: (message: BankEmailMessage) => ParsedBankMutation | null;
};

function isValidIsoDate(iso: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
	const [year, month, day] = iso.split('-').map(Number);
	const parsed = new Date(Date.UTC(year, month - 1, day));
	return (
		parsed.getUTCFullYear() === year &&
		parsed.getUTCMonth() === month - 1 &&
		parsed.getUTCDate() === day
	);
}

function parseEmailMutationDate(raw: string): string | null {
	const value = raw.trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return isValidIsoDate(value) ? value : null;
	}
	const slashMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value);
	if (!slashMatch) return null;
	const iso = `${slashMatch[3]}-${slashMatch[2].padStart(2, '0')}-${slashMatch[1].padStart(2, '0')}`;
	return isValidIsoDate(iso) ? iso : null;
}

function parsePositiveIdrAmount(raw: string): number | null {
	const text = raw
		.trim()
		.replace(/^(?:rp|idr)\.?\s*/i, '')
		.trim();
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
	if (!Number.isSafeInteger(amount) || amount <= 0 || amount > maxCashIdr) return null;
	return amount;
}

export function matchesSenderFilter(addresses: string[], senderFilter: string): boolean {
	const filter = senderFilter.trim().toLowerCase();
	if (!filter) return false;
	return addresses.some((raw) => {
		const email = raw.trim().toLowerCase();
		if (!email) return false;
		if (filter.startsWith('@')) {
			return email.endsWith(filter) && email.length > filter.length;
		}
		return email === filter;
	});
}

function parseDirection(raw: string): 'masuk' | 'keluar' | null {
	const normalized = raw.trim().toLowerCase();
	if (
		normalized === 'masuk' ||
		normalized === 'kredit' ||
		normalized === 'kredit (uang masuk)' ||
		normalized === 'uang masuk'
	) {
		return 'masuk';
	}
	if (
		normalized === 'keluar' ||
		normalized === 'debit' ||
		normalized === 'debit (uang keluar)' ||
		normalized === 'uang keluar'
	) {
		return 'keluar';
	}
	return null;
}

function parseSyntheticLabeledFields(text: string): Map<string, string> | null {
	const fields = new Map<string, string>();
	const lines = text.replace(/\r\n/g, '\n').split('\n');
	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line) continue;
		const match = /^(jenis|tipe|tanggal|nominal|jumlah|referensi|ref|keterangan)\s*:\s*(.+)$/i.exec(
			line
		);
		if (!match) continue;
		let key = match[1].toLowerCase();
		if (key === 'tipe') key = 'jenis';
		if (key === 'jumlah') key = 'nominal';
		if (key === 'ref') key = 'referensi';
		const value = match[2].trim();
		if (!value) continue;
		if (fields.has(key)) return null;
		fields.set(key, value);
	}
	return fields;
}

export const syntheticBankNotificationParser: BankEmailParser = {
	id: 'synthetic-id-v1',
	parse(message) {
		if (!message.text || !message.subject) return null;
		if (!/mutasi/i.test(message.subject)) return null;

		const fields = parseSyntheticLabeledFields(message.text);
		if (!fields) return null;

		const jenisRaw = fields.get('jenis');
		const tanggalRaw = fields.get('tanggal');
		const nominalRaw = fields.get('nominal');
		const keteranganRaw = fields.get('keterangan');
		if (!jenisRaw || !tanggalRaw || !nominalRaw || !keteranganRaw) return null;

		const direction = parseDirection(jenisRaw);
		const trxDate = parseEmailMutationDate(tanggalRaw);
		const amount = parsePositiveIdrAmount(nominalRaw);
		const description = keteranganRaw.replace(/\s+/g, ' ').trim().slice(0, 300);
		if (!direction || !trxDate || amount === null || !description) return null;

		const refRaw = fields.get('referensi') ?? message.messageId ?? null;
		const externalRef = refRaw ? refRaw.replace(/\s+/g, ' ').trim().slice(0, 120) : null;

		return {
			trxDate,
			direction,
			amountIdr: amount,
			description,
			externalRef
		};
	}
};

export function parseBankEmails(
	messages: BankEmailMessage[],
	parser: BankEmailParser = syntheticBankNotificationParser
): {
	matched: Array<{ message: BankEmailMessage; mutation: ParsedBankMutation }>;
	skippedCount: number;
} {
	const matched: Array<{ message: BankEmailMessage; mutation: ParsedBankMutation }> = [];
	let skippedCount = 0;
	for (const message of messages) {
		const mutation = parser.parse(message);
		if (!mutation) {
			skippedCount += 1;
			continue;
		}
		matched.push({ message, mutation });
	}
	return { matched, skippedCount };
}
