// Diadaptasi dari commander.js lib/suggestSimilar.js (MIT, Copyright (c) 2011 TJ Holowaychuk),
// https://github.com/tj/commander.js, commit 6d7d1143f1a681dae2116f216cf255212a6208f8:
// editDistance (optimal string alignment) dan pemilihan kandidat berjarak terbaik; ditambah
// pencocokan domain (termasuk singkatan, misalnya purchase_order menjadi po) untuk nama aksi.

const maxDistance = 3;
const minSimilarity = 0.4;

function editDistance(a: string, b: string) {
	if (Math.abs(a.length - b.length) > maxDistance) return Math.max(a.length, b.length);
	const d: number[][] = [];
	for (let i = 0; i <= a.length; i++) d[i] = [i];
	for (let j = 0; j <= b.length; j++) d[0][j] = j;
	for (let j = 1; j <= b.length; j++) {
		for (let i = 1; i <= a.length; i++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
				d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
			}
		}
	}
	return d[a.length][b.length];
}

function split(type: string) {
	const lower = type.trim().toLowerCase();
	const dot = lower.lastIndexOf('.');
	const domain = (dot < 0 ? '' : lower.slice(0, dot)).replace(/[.\s-]+/g, '_');
	const verb = lower.slice(dot + 1).replace(/[\s-]+/g, '_');
	return { domain, verb, flat: `${domain}_${verb}` };
}

const acronym = (domain: string) =>
	domain
		.split('_')
		.filter(Boolean)
		.map((word) => word[0])
		.join('');

function verbRank(want: string, have: string) {
	if (want === have) return 0;
	if (have.includes(want) || want.includes(have)) return 1;
	return 2 + editDistance(want, have);
}

export function suggestActionTypes(input: string, candidates: readonly string[], limit = 3) {
	const wanted = split(input);
	const unique = [...new Set(candidates)];

	let close: string[] = [];
	let bestDistance = maxDistance;
	for (const candidate of unique) {
		const flat = split(candidate).flat;
		const distance = editDistance(wanted.flat, flat);
		const length = Math.max(wanted.flat.length, flat.length);
		if ((length - distance) / length <= minSimilarity) continue;
		if (distance < bestDistance) {
			bestDistance = distance;
			close = [candidate];
		} else if (distance === bestDistance) {
			close.push(candidate);
		}
	}
	if (close.length) return close.sort((a, b) => a.localeCompare(b)).slice(0, limit);

	if (!wanted.domain) return [];
	const short = acronym(wanted.domain);
	return unique
		.map((candidate) => {
			const { domain, verb } = split(candidate);
			const domainRank =
				domain === wanted.domain
					? 0
					: domain === short
						? 1
						: domain.startsWith(short) || wanted.domain.startsWith(domain)
							? 2
							: Infinity;
			return { candidate, domainRank, verbRank: verbRank(wanted.verb, verb) };
		})
		.filter((item) => item.domainRank !== Infinity)
		.sort(
			(a, b) =>
				a.domainRank - b.domainRank ||
				a.verbRank - b.verbRank ||
				a.candidate.localeCompare(b.candidate)
		)
		.slice(0, limit)
		.map((item) => item.candidate);
}
