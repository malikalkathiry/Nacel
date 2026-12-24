// Adapted from anthropics/skills (https://github.com/anthropics/skills), Apache License 2.0:
// skills/canvas-design (craft principles, condensed and rewritten for Studio layer ops) and
// skills/theme-factory/themes (ten palettes, fonts remapped to the fonts bundled in Studio).
import type { StudioFontName } from './scene.ts';

type DesignTheme = {
	key: string;
	name: string;
	mood: string;
	bestFor: string;
	colors: { background: string; text: string; primary: string; secondary: string };
	fonts: { heading: StudioFontName; body: StudioFontName };
};

export const designThemes = [
	{
		key: 'ocean-depths',
		name: 'Ocean Depths',
		mood: 'tenang, profesional, terpercaya',
		bestFor: 'jasa, keuangan, konsultan, layanan profesional',
		colors: { background: '#1A2332', text: '#F1FAEE', primary: '#2D8B8B', secondary: '#A8DADC' },
		fonts: { heading: 'Montserrat', body: 'Inter' }
	},
	{
		key: 'sunset-boulevard',
		name: 'Sunset Boulevard',
		mood: 'hangat, bersemangat, kreatif',
		bestFor: 'acara, promo gaya hidup, kampanye pemasaran',
		colors: { background: '#E9C46A', text: '#264653', primary: '#E76F51', secondary: '#F4A261' },
		fonts: { heading: 'Playfair Display', body: 'Plus Jakarta Sans' }
	},
	{
		key: 'forest-canopy',
		name: 'Forest Canopy',
		mood: 'alami, membumi, kalem',
		bestFor: 'produk organik, kesehatan, ramah lingkungan, luar ruang',
		colors: { background: '#FAF9F6', text: '#2D4A2B', primary: '#7D8471', secondary: '#A4AC86' },
		fonts: { heading: 'Lora', body: 'Inter' }
	},
	{
		key: 'modern-minimalist',
		name: 'Modern Minimalist',
		mood: 'bersih, rapi, modern',
		bestFor: 'produk desain, properti, bisnis modern, data',
		colors: { background: '#FFFFFF', text: '#36454F', primary: '#708090', secondary: '#D3D3D3' },
		fonts: { heading: 'Inter', body: 'Inter' }
	},
	{
		key: 'golden-hour',
		name: 'Golden Hour',
		mood: 'hangat, akrab, artisan',
		bestFor: 'kafe, restoran, makanan dan minuman, kerajinan',
		colors: { background: '#D4B896', text: '#4A403A', primary: '#F4A900', secondary: '#C1666B' },
		fonts: { heading: 'Montserrat', body: 'Plus Jakarta Sans' }
	},
	{
		key: 'arctic-frost',
		name: 'Arctic Frost',
		mood: 'sejuk, bersih, presisi',
		bestFor: 'kesehatan, klinik, teknologi bersih, produk kebersihan',
		colors: { background: '#FAFAFA', text: '#4A6FA5', primary: '#D4E4F7', secondary: '#C0C0C0' },
		fonts: { heading: 'Plus Jakarta Sans', body: 'Inter' }
	},
	{
		key: 'desert-rose',
		name: 'Desert Rose',
		mood: 'lembut, elegan, feminin',
		bestFor: 'fesyen, kecantikan, pernikahan, butik, interior',
		colors: { background: '#E8D5C4', text: '#5D2E46', primary: '#D4A5A5', secondary: '#B87D6D' },
		fonts: { heading: 'Playfair Display', body: 'Poppins' }
	},
	{
		key: 'tech-innovation',
		name: 'Tech Innovation',
		mood: 'berani, modern, berenergi',
		bestFor: 'gadget, aplikasi, elektronik, peluncuran produk teknologi',
		colors: { background: '#1E1E1E', text: '#FFFFFF', primary: '#0066FF', secondary: '#00FFFF' },
		fonts: { heading: 'Montserrat', body: 'Inter' }
	},
	{
		key: 'botanical-garden',
		name: 'Botanical Garden',
		mood: 'segar, organik, ceria',
		bestFor: 'tanaman, florist, makanan segar, produk alami',
		colors: { background: '#F5F3ED', text: '#3B6347', primary: '#F9A620', secondary: '#B7472A' },
		fonts: { heading: 'Playfair Display', body: 'Plus Jakarta Sans' }
	},
	{
		key: 'midnight-galaxy',
		name: 'Midnight Galaxy',
		mood: 'dramatis, mewah, kosmis',
		bestFor: 'hiburan, gaming, acara malam, produk premium',
		colors: { background: '#2B1E3E', text: '#E6E6FA', primary: '#4A4E8F', secondary: '#A490C2' },
		fonts: { heading: 'Bebas Neue', body: 'Inter' }
	}
] as const satisfies readonly DesignTheme[];

export type DesignThemeKey = (typeof designThemes)[number]['key'];
export const designThemeKeys = designThemes.map((theme) => theme.key) as [
	DesignThemeKey,
	...DesignThemeKey[]
];

export const designPrinciples = [
	'Pilih dulu satu arah visual (1-2 kata, mis. "Hangat Artisan", "Geometri Tenang") dari brief, lalu semua layer mengikutinya.',
	'Pilih satu tema yang paling cocok dengan jenis usaha dan suasana brief; pakai hanya warna dan font tema itu, kecuali pengguna meminta warna lain.',
	'Visual dulu, teks seperlunya: satu judul pendek, satu harga atau penawaran, satu ajakan. Tanpa paragraf.',
	'Satu titik fokus yang jelas paling besar; ukuran judul, harga, dan teks pendukung harus jelas berjenjang.',
	'Maksimal dua keluarga huruf: heading tema untuk judul dan harga, body tema untuk teks pendukung.',
	'Ruang kosong itu disengaja: margin minimal 80px, jarak antarblok minimal 32px, tidak ada layer yang bertumpuk tak sengaja atau keluar kanvas.',
	'Hiasan (cincin, lingkaran, garis) ditaruh di ruang kosong atau di bawah teks dan tidak memotong huruf; hasil studio memperingatkan layer yang menimpa teks, teks terpotong, atau keluar kanvas, jadi baca peringatannya.',
	'Kontras teks tinggi: teks warna text tema di atas background tema, atau teks terang di atas blok gelap; jangan teks di atas warna yang mirip.',
	'Bentuk geometris rapi dan berulang (garis, lingkaran, blok, pola grid) lebih baik daripada hiasan acak; ulangi bentuk untuk membangun irama.',
	'Rujukan ke topik dibuat halus lewat bentuk dan warna, bukan klise (mis. lengkung uap kopi sebagai garis, bukan gambar cangkir kartun).',
	'Hasil harus terlihat dikerjakan dengan teliti oleh desainer ahli: rata kiri/tengah konsisten, jarak seragam, tepi sejajar.',
	'Jangan biarkan satu kata sendirian di baris terakhir judul: pecah judul di titik yang bermakna dengan baris baru ("\\n") di teks layer, atau lebarkan kotak teks, jangan andalkan pembungkusan otomatis.',
	'Hindari kebiasaan desain generik: label huruf kapital pengisi di atas judul (mis. "PROMO SPESIAL"), menonjolkan satu kata saja di judul dengan warna atau miring, dan penanda 01 / 02 / 03 bila isinya bukan urutan. Badge diskon tetap boleh.',
	'Tulisan di desain: hindari memakai -, //, [ ], dan tanda kutip ganda, dan hindari teks berpola AI. Ajakan menyebut tindakannya ("Pesan sekarang", bukan "Klik di sini"); kalimat aktif dan bahasa sehari-hari yang jelas.',
	'Saat merapikan atau mengedit, perhalus yang sudah ada; jangan menambah elemen baru kecuali diminta.',
	'Karya harus orisinal: jangan meniru karya seniman, ilustrator, atau merek lain.'
];

export function designGuide({ theme: themeKey }: { theme?: DesignThemeKey } = {}) {
	const themes = themeKey ? designThemes.filter((theme) => theme.key === themeKey) : designThemes;
	return { principles: designPrinciples, themes };
}
