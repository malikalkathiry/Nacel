---
name: nacel-csv
description: Dipakai saat pengguna melampirkan CSV atau TXT, atau menempel data tabel, untuk produk, pemasok, mutasi kas, atau laporan penjualan, terutama bila datanya berantakan.
---

# Merapikan CSV ke format template Nacel

Template resmi ada di menu FAQ (bagian Template CSV). Kolom di bawah adalah acuannya.

## Langkah

1. Kenali jenis data dari judul kolom: produk, pemasok, mutasi kas, atau laporan penjualan marketplace. Bila tidak jelas, tanyakan satu kali.
2. Rapikan ke kolom template: buang baris kosong dan baris judul ganda, rapikan spasi, satukan nama kolom yang berbeda ke kolom template.
   - Rupiah dan angka menjadi angka tanpa titik ribuan dan tanpa "Rp" (45.000 menjadi 45000). Jumlah desimal memakai titik (2,5 menjadi 2.5).
   - Tanggal menjadi YYYY-MM-DD (24/12/2026 menjadi 2026-12-24).
   - Nomor telepon menjadi format +62 (0812... menjadi +62812...).
3. Jangan mengarang nilai. Sel yang tidak bisa dibaca dan kolomnya opsional: hilangkan field itu dari baris (atau kirim null), JANGAN kirim string kosong, sebab sistem menolaknya. Kalau tidak, lewati barisnya dan sebut di jawaban (nomor baris dan alasannya).
4. Laporkan ringkas di akhir: berapa baris dibaca, dirapikan, dan dilewati.

## Produk

Kolom: SKU, Nama Produk, Satuan, Harga Jual, Stok Awal, Stok Minimum, Jumlah Pesan Ulang, Lokasi, Batch, Kedaluwarsa. Ajukan `catalog.import_products` (`duplicateMode` wajib; `sellPriceIdr` angka, bukan teks; `initialStock`, `minStock`, `reorderQty` teks desimal; rowNo mulai 1, `duplicateMode` `skip` kecuali pengguna minta memperbarui duplikat, maksimal 500 baris per usulan). Stok awal membuat usulan menunggu persetujuan pemilik; sampaikan itu.

## Pemasok

Kolom: Nama Pemasok, Nomor WhatsApp, Email, Instagram, TikTok, Alamat, Lama Pengiriman (hari), Catatan. Ajukan `catalog.import_suppliers` dengan aturan yang sama.

## Mutasi kas dan laporan penjualan

Impor kedua jenis ini hanya bisa dilakukan pemilik lewat menu Kas, Impor dan Penjualan, Impor; agen tidak bisa mengimpornya. Rapikan datanya, lalu tampilkan CSV yang sudah rapi dalam blok kode dengan kolom template ini, dan minta pemilik menyimpannya sebagai berkas .csv lalu mengunggahnya di menu itu.

- Kas: `Tanggal,Keterangan,Referensi,Masuk,Keluar` (isi Masuk atau Keluar per baris).
- Penjualan: `No. Pesanan,Tanggal Pesanan,Nama Pembeli,No. HP Pembeli,Username Pembeli,Status Pesanan,SKU,Nama Produk,Jumlah,Harga Satuan` (satu baris per barang; pesanan dengan beberapa barang memakai No. Pesanan yang sama).
