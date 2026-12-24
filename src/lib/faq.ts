export type FaqItem = { q: string; a: string };
export type FaqSection = { title: string; items: FaqItem[] };

export const faqSections: FaqSection[] = [
	{
		title: 'Cara kerja Nacel',
		items: [
			{
				q: 'Apa itu Nacel?',
				a: 'Aplikasi pengelola usaha kecil: penjualan, stok, kas, pelanggan, media sosial, dan poster dalam satu tempat, dengan agen AI yang membantu mengerjakannya lewat percakapan.'
			},
			{
				q: 'Apa arti menu Persetujuan?',
				a: 'Perubahan berisiko rendah jalan langsung dan tercatat. Perubahan yang berdampak keluar atau sulit dibatalkan, seperti menerbitkan posting, mengirim pesan, atau memasukkan stok awal, menunggu persetujuanmu di menu Persetujuan. Semua tercatat di menu Audit.'
			},
			{
				q: 'Bagaimana kalau ada angka atau data yang kosong?',
				a: 'Nacel hanya menampilkan data yang ada di database usahamu. Layar yang belum berisi akan menampilkan keadaan kosong dan petunjuk langkah berikutnya.'
			}
		]
	},
	{
		title: 'Dashboard',
		items: [
			{
				q: 'Apa isi Dashboard?',
				a: 'Ringkasan keadaan usaha untuk 7, 30, atau 90 hari: penjualan dan pesanan, stok menipis dan pesanan pembelian berjalan, posting terjadwal dan kanal medsos, kas, lead terbuka, dan jumlah persetujuan yang menunggu. Tiap kartu membuka menunya.'
			}
		]
	},
	{
		title: 'Penjualan & pesanan',
		items: [
			{
				q: 'Apa yang bisa dilakukan di sini?',
				a: 'Mencatat pesanan manual, mengubah status, mengirim (memotong stok), mencatat retur, dan membatalkan sisa pesanan.'
			},
			{
				q: 'Bagaimana mengimpor laporan penjualan marketplace?',
				a: 'Buka Penjualan lalu Impor, pilih kanal (Shopee, Tokopedia, TikTok Shop, atau lainnya), unggah CSV, dan petakan kolom. Pratinjau menandai SKU yang belum dikenal, pesanan yang sudah pernah diimpor (duplikat), dan status batal yang dilewati. Pilih menyimpan sebagai menunggu, atau terkirim dan memotong stok. Template ada di bagian Template CSV di bawah.'
			}
		]
	},
	{
		title: 'Stok & pembelian',
		items: [
			{
				q: 'Bagaimana stok dihitung?',
				a: 'Saldo stok berasal dari buku besar yang hanya bertambah, per lokasi, batch, dan tanggal kedaluwarsa. Koreksi dilakukan lewat penyesuaian, opname, atau transfer, tidak dengan menghapus riwayat.'
			},
			{
				q: 'Apa lagi yang ada di menu ini?',
				a: 'Produk (SKU, satuan, harga jual), pemasok dan harga belinya, pesanan pembelian (draf, pesan, terima), daftar stok menipis, serta impor CSV untuk produk dan pemasok.'
			}
		]
	},
	{
		title: 'Kas & pembukuan',
		items: [
			{
				q: 'Apa yang dicatat di Kas?',
				a: 'Rekening, transaksi masuk dan keluar, kategori, pencocokan transaksi, dan rekonsiliasi. Nacel hanya mencatat; ia tidak memindahkan uang.'
			},
			{
				q: 'Bagaimana mengimpor mutasi bank?',
				a: 'Buka Kas lalu Impor, unggah CSV mutasi, petakan kolom, dan hasilnya masuk ke Belum dikategorikan untuk kamu kelompokkan. Template ada di bagian Template CSV di bawah.'
			}
		]
	},
	{
		title: 'Medsos & engagement',
		items: [
			{
				q: 'Bagaimana menjadwalkan posting?',
				a: 'Sambungkan kanal di Koneksi, lalu buat draf lewat Buat posting atau minta agen, lampirkan poster Studio yang sudah disetujui, dan jadwalkan. Penjadwalan dan penerbitan menunggu persetujuanmu.'
			},
			{
				q: 'Di mana melihat jadwalnya?',
				a: 'Tab Daftar menampilkan semua posting; tab Jadwal menampilkan satu minggu. Tekan kepala hari untuk membuka daftar posting hari itu menurut jam, lengkap dengan status sudah terbit, akan terbit, atau gagal.'
			},
			{
				q: 'Untuk apa Atur pantauan?',
				a: 'Per kanal ada dua saklar: pantau insight mingguan (menarik angka engagement sekali sehari) dan izinkan penjadwalan posting. Pantauan komentar dan mention butuh izin tambahan dan belum tersedia.'
			}
		]
	},
	{
		title: 'Studio poster',
		items: [
			{
				q: 'Bagaimana membuat poster?',
				a: 'Minta agen membuatnya, atau pakai kanvas Studio sendiri. Harga diambil dari katalog supaya cocok dengan database. Setelah jadi: setujui, unduh PNG, atau jadwalkan ke Medsos.'
			},
			{
				q: 'Apa gunanya Canva, Figma, dan PhotoRoom?',
				a: 'Impor dari Canva mengambil desain yang sudah jadi di akun Canva-mu (cari lewat judul atau tautan) jadi poster. Impor dari Figma mengambil satu frame. PhotoRoom menghapus latar, membuat, atau mengedit foto produk. Ketiganya dihubungkan di Koneksi. Nacel tidak mengubah isi desain di Canva atau Figma.'
			}
		]
	},
	{
		title: 'Staf & shift',
		items: [
			{
				q: 'Apa yang bisa dikelola?',
				a: 'Daftar staf, jenis shift, penugasan shift per hari, dan merilis jadwal ke staf.'
			}
		]
	},
	{
		title: 'Pelanggan (CRM)',
		items: [
			{
				q: 'Apa isi menu Pelanggan?',
				a: 'Kontak, organisasi, lead, deal per tahap, percakapan, dan tugas, lengkap dengan aktivitas dan tag.'
			},
			{
				q: 'Apa arti angka dan titik di menu Pelanggan?',
				a: 'Angka merah di menu adalah jumlah tugas yang masih terbuka. Titik berarti ada lead baru atau pesan masuk yang belum dibalas. Tab Lead, Percakapan, dan Tugas membawa angkanya sendiri.'
			},
			{
				q: 'Mengapa belum ada pesan masuk dari pelanggan?',
				a: 'Pesan dari luar masuk lewat satu titik masuk CRM yang harus diaktifkan oleh pengelola Nacel (kunci CRM_INBOUND_KEY di server) dan dipanggil oleh layanan pengirim pesanmu, misalnya penerima webhook WhatsApp Business Platform resmi dari Meta. Folder bridges/whatsapp-web menyertakan jembatan opsional berbasis whatsapp-web.js yang tidak resmi, berisiko membuat nomor diblokir, dan tidak aktif bawaan. Selama belum ada pengirim, Percakapan hanya berisi yang dicatat manual atau lewat agen.'
			}
		]
	},
	{
		title: 'Persetujuan',
		items: [
			{
				q: 'Apa yang muncul di sini?',
				a: 'Semua usulan dari agen atau otomasi yang menunggu keputusanmu, lengkap dengan dampaknya. Setujui atau tolak; angka merah di menu adalah jumlah yang menunggu.'
			}
		]
	},
	{
		title: 'Koneksi',
		items: [
			{
				q: 'Apa yang bisa disambungkan?',
				a: 'Kanal media sosial, Gmail, WhatsApp, dan layanan desain (Canva, Figma, PhotoRoom). Koneksi marketplace (Shopee, TikTok Shop) saat ini hanya mode simulasi: tidak mengirim atau menarik data nyata.'
			}
		]
	},
	{
		title: 'Audit',
		items: [
			{
				q: 'Apa isi Audit?',
				a: 'Catatan setiap aksi, siapa pelakunya (kamu, agen, atau sistem), kapan, dan hasilnya. Catatan tidak bisa diubah.'
			}
		]
	},
	{
		title: 'Agen AI',
		items: [
			{
				q: 'Apa yang bisa dilakukan agen?',
				a: 'Menjawab pertanyaan dari datamu (stok, penjualan, kas, kontak, jadwal posting, poster) dan mengajukan perubahan di hampir semua menu: produk dan stok, pesanan, pesanan pembelian, kas, kontak dan lead, tugas, shift, poster, dan posting. Contoh: "stok apa yang menipis?", "catat pesanan 3 kopi untuk Sari", "buat poster promo kopi diskon 20%", "ambil desain Canva berjudul Nacel post 1 ke Studio".'
			},
			{
				q: 'Apa yang tidak dilakukan agen?',
				a: 'Agen tidak memindahkan uang, tidak menerbitkan atau mengirim apa pun tanpa persetujuanmu, tidak membaca atau mengubah kunci dan rahasia, dan tidak mengimpor mutasi kas atau laporan penjualan (itu hanya lewat menu Impor oleh kamu). Ia juga tidak menyunting isi desain di Canva atau Figma.'
			},
			{
				q: 'Bisa melampirkan berkas?',
				a: 'Bisa: foto JPG, PNG, atau WebP, dan berkas CSV atau TXT. Untuk CSV, lihat bagian Template CSV di bawah.'
			},
			{
				q: 'Bagaimana dengan otomasi?',
				a: 'Di Profil ada pemicu otomasi yang menjalankan agen saat ada kejadian tertentu. Run otomasi hanya mengusulkan; mengirim dan menerbitkan diblokir sampai kamu menyetujuinya.'
			},
			{
				q: 'Adakah batasnya?',
				a: 'Jumlah run agen dibatasi per hari (bawaan 40 per workspace), dan satu percakapan memakai paling banyak 16 langkah. Hasil yang berdampak keluar selalu menunggu persetujuan.'
			}
		]
	}
];

export const csvAgentItems: FaqItem[] = [
	{
		q: 'Bagaimana agen membantu kalau CSV-ku berantakan?',
		a: 'Lampirkan CSV atau tempel datanya di percakapan agen. Agen mencocokkannya dengan template di bawah: merapikan angka rupiah, tanggal, dan nomor telepon, membuang baris kosong, lalu memberi tahu baris yang tidak jelas. Produk dan pemasok langsung diajukan untuk diimpor (stok awal menunggu persetujuanmu). Untuk kas dan penjualan agen hanya merapikan dan mengembalikan CSV yang sudah rapi supaya kamu unggah sendiri lewat menu Impor.'
	}
];
