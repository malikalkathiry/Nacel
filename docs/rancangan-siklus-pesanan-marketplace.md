# Rancangan siklus pesanan marketplace

> Usulan, bukan keputusan. Belum dibahas dengan agy dan belum disetujui pemilik. Tanpa kode dan tanpa migrasi: semua di bawah ini masih rancangan. Disusun 2026-12-24 dari commit `16f57f9`.

Cakupan: titik 3 (pembatalan dan perubahan pesanan), titik 4 (aturan stok gudang), titik 6 (satu produk di banyak kanal). Titik 1, 2, 5 hanya satu paragraf di bagian 5.

Cara baca: status **Ada** / **Sebagian** / **Belum**. Singkatan path: `A/` = `src/lib/server/gateway/actions/`, `M/` = `migrations/`, `S/` = `src/lib/sales/`. Kode proyek dikutip sebagai `berkas:baris`. Klaim "tidak ada" ditulis bersama penelusuran yang dijalankan, bukan baris karangan. Repo acuan dikutip sebagai `repo berkas:baris` pada SHA yang dikunci di bagian 6.

## 1. Ringkasan dan satu koreksi

**Koreksi pada catatan 3.** "Batal tidak mengembalikan stok" benar, tetapi itu bukan celahnya. Stok baru dipotong saat kirim (`A/sales.ts:116`, `A/sales.ts:480-487`) atau saat impor mode `terkirim_potong_stok` (`A/sales.ts:1279-1288`). Batal hanya boleh bila belum ada yang terkirim (`S/orders.ts:72,75,78`). Jadi tidak ada stok yang perlu dikembalikan, dan pesan di `A/sales.ts:263-264` sudah jujur. Celah yang sebenarnya:

1. Tidak ada alokasi stok: dua pesanan bisa menjanjikan stok yang sama.
2. Pesanan kirim-sebagian buntu: tidak bisa dibatalkan, tidak bisa selesai, tidak bisa diretur.
3. Baris pesanan tidak bisa diubah, dan batal lalu buat ulang dengan nomor kanal sama ditolak.
4. Impor tidak tahu status marketplace, jadi pesanan yang sudah batal di marketplace ikut masuk.

| Titik | Status | Celah utama |
|---|---|---|
| 3 Pembatalan dan perubahan | Sebagian | alokasi, kirim-sebagian buntu, baris tak bisa diubah, status marketplace |
| 4 Stok gudang | Sebagian | terjual, rusak, retur ada; dipesan, opname, transfer belum |
| 6 Satu produk banyak kanal | Sebagian | SKU internal harus sama dengan SKU kanal; tidak ada tabel pemetaan |

Prinsip yang dijaga: (a) ledger `stock_movements` tetap append-only, hanya SELECT dan INSERT (`M/0001_core.sql:257`, kebijakan RLS select/insert di `M/0001_core.sql:178-181`); koreksi selalu gerakan baru. (b) Setiap aksi baru lewat gerbang: R1 jalan otomatis (`disetujui_kebijakan`), R2 menunggu pemilik (`src/lib/server/gateway/service.ts:268-272`). (c) Tidak menambah status pembayaran: uang ada di modul Kas.

## 2. Titik 3: pembatalan dan perubahan pesanan

### 2.1 Bukti

| # | Fakta | Bukti | Status |
|---|---|---|---|
| 1 | Membuat pesanan tidak mengubah dan tidak mengecek stok | `A/sales.ts:116`, `A/sales.ts:159-173` | Ada |
| 2 | Batal hanya bila belum ada kiriman; batal tidak menyentuh ledger | `S/orders.ts:72,75,78`; `A/sales.ts:298-318` | Ada |
| 3 | Alokasi atau tahan stok | `stock_levels` hanya `SUM(qty_delta)` (`M/0001_core.sql:111-114`). Penelusuran `grep -rniE "reserved\|committed\|available_qty" src migrations` nihil | Belum |
| 4 | Kirim sebagian jadi `diproses` (`A/sales.ts:506-509`); dari sana batal diblok (`S/orders.ts:75`), `selesai` hanya dari `dikirim` (`S/orders.ts:80-81`), retur hanya dari `dikirim`/`selesai` (`A/sales.ts:575-578`) | Buntu bila pembeli membatalkan sisa | Belum |
| 5 | Baris pesanan tidak bisa diubah | `A/sales.ts:117`; grant UPDATE `sales_orders` hanya `status, contact_id, version, updated_at` (`M/0019_sales_orders.sql:82`), baris hanya `shipped_qty, returned_qty` (`M/0019_sales_orders.sql:83`) | Belum |
| 6 | Batal lalu buat ulang dengan nomor kanal sama ditolak | indeks tanpa filter status (`M/0019_sales_orders.sql:32-34`); galat `A/sales.ts:215` | Belum: nomor tertahan oleh pesanan yang sudah batal |
| 7 | Impor tidak punya kolom status marketplace; commit membuat `menunggu`, atau `dikirim` plus potong stok | `S/import.ts:38-48`; `A/sales.ts:1188`, `A/sales.ts:1275-1288` | Belum |
| 8 | Dedup nomor pesanan | indeks (`M/0019_sales_orders.sql:32-34`); klasifikasi `S/import.ts:285,356-371`; commit `A/sales.ts:1249-1259` | Ada |
| 9 | Dedup berkas identik | `M/0020_sales_imports.sql:23-25`; `A/sales.ts:893-898` | Ada |
| 10 | Duplikat ditandai `duplikat` ("Pesanan sudah ada", `A/sales.ts:1257`) dan dilewati tanpa membandingkan isi: konteks hanya `Set` nomor | `A/sales.ts:829-833`; `S/import.ts:356-371` | Belum |
| 11 | Pesanan tanpa nomor kanal (WA, toko) tanpa dedup; kunci per kanal, bukan per toko | `A/sales.ts:210`; `M/0019_sales_orders.sql:33-34` | Sebagian, sengaja |
| 12 | Tidak ada status bayar di pesanan | kolom `salesOrders` `src/lib/server/db/schema.ts:520-551` | Belum, tidak ditambah |

"Pesanan berulang dari koneksi yang sama" saya tafsirkan sebagai nomor pesanan yang sama datang lagi lewat impor laporan yang tumpang-tindih (baris 8-11). Pembeli yang memesan berulang sudah tertaut ke kontak lewat identitas terverifikasi (`A/sales.ts:1191-1221`) dan di luar rancangan ini.

### 2.2 Rancangan minimal

| Kode | Perubahan | Skema | Aksi gateway | Ledger |
|---|---|---|---|---|
| P3-a Alokasi turunan | View `stock_committed` = jumlah (qty − shipped − canceled) baris pesanan berstatus `menunggu`/`diproses`/`ditahan`; view `stock_available` = on-hand − committed (security_invoker seperti `M/0001_core.sql:111`). Batal melepas alokasi otomatis karena status keluar dari himpunan. Pembuatan pesanan tidak diblok (marketplace sudah menerima pesanan); `describe` create (`A/sales.ts:110-120`) memberi peringatan "tersedia X, dipesan Y"; kirim tetap gagal keras (`A/sales.ts:789`). Bacaan yang masih memakai on-hand mentah harus pindah ke "tersedia", kalau tidak agen bisa menjanjikan stok yang sudah dialokasikan: `src/lib/server/agent/tools.ts:412-449`, `src/lib/server/catalog/read.ts:32`, `describe` kirim (`A/sales.ts:364`) | 2 view, tanpa tabel mutable | tidak ada | tidak ada |
| P3-b Batalkan sisa | Kolom `canceled_qty` pada baris pesanan, CHECK `shipped_qty + canceled_qty <= qty` (ganti bagian `M/0019_sales_orders.sql:55`), GRANT UPDATE kolom itu. Aksi menghitung ulang `total_idr` (qty − canceled) sehingga grant UPDATE `total_idr` ikut ditambah; sekarang tidak ada (`M/0019_sales_orders.sql:82`) dan total akan tetap berlebih. `allShipped` (`A/sales.ts:295-296`) dan `complete` (`A/sales.ts:506-508`) ikut menghitungnya. Status jadi `dikirim` sehingga retur dan `selesai` terbuka lagi | 1 kolom, 1 CHECK, 1 grant | `sales_order.cancel_remaining` **R2** `{orderId}`, hanya untuk `diproses`/`ditahan` dengan kiriman > 0 | tidak ada (tak ada barang bergerak) |
| P3-c Batal lalu buat ulang | Indeks nomor kanal ditambah `AND status <> 'dibatalkan'`; klausa `ON CONFLICT` di `A/sales.ts:209-211` dan `A/sales.ts:1249-1251` wajib mengulang predikat yang sama. Kueri dedup impor (`A/sales.ts:819-833`) **tidak** diubah, supaya impor tidak menghidupkan lagi pesanan yang sudah dibatalkan | 1 indeks | pakai yang ada: `sales_order.set_status` ke `dibatalkan` R2 (`A/sales.ts:245-247`), lalu `sales_order.create` R1 (`A/sales.ts:88`) | tidak ada |
| P3-d Impor jujur | Pemetaan kolom ditambah `status` opsional (`S/import.ts:38-48`); saat unggah pemilik memilih nilai yang berarti batal atau gagal bayar (tidak ada daftar kata baku: format laporan tiap marketplace belum diverifikasi). Baris itu `dilewati`. Konteks dedup jadi peta nomor → `{status, total}`; duplikat dengan total atau status berbeda ditandai `berubah` dan tidak diterapkan; pemilik memperbaiki lewat P3-c | CHECK `row_status` (`M/0020_sales_imports.sql:43`) + label (`S/import.ts:21-33`) | `sales_import.commit` R2 tetap (`A/sales.ts:988-991`) | tidak ada |

Ubah jumlah di tempat sengaja tidak dirancang: butuh grant UPDATE untuk qty, harga, dan total (`M/0019_sales_orders.sql:81-83`) serta riwayat perubahan agar audit bersih (pola `order-change` Medusa). Untuk v1, ubah jumlah = P3-c (batal lalu buat ulang). Lihat pertanyaan Q1.

### 2.3 Acuan

| Hal | Repo, berkas:baris | Lisensi |
|---|---|---|
| Alokasi dilepas saat batal | InvenTree `order/models.py:2150-2158`; Saleor `order/actions.py:422-437`; Medusa `cancel-order.ts:29,182` | MIT; BSD-3-Clause; MIT |
| Alokasi disimpan terpisah dari stok fisik | Medusa `inventory-level.ts:8-10` vs `reservation-item.ts:7-10`; Saleor `warehouse/models.py:527,573`; InvenTree `order/models.py:3396`, `stock/models.py:1890,1898`; ERPNext `bin.json:13,19,25` | MIT; BSD-3-Clause; MIT; GPL-3.0 |
| Perubahan pesanan sebagai catatan versi | Medusa `order-change.ts:11-14` | MIT |
| **Celah tanpa repo (keputusan rancangan sendiri)** | Alokasi sebagai view turunan (semua acuan menyimpan angka; kami menurunkan karena ledger append-only dan agar tak ada selisih). `canceled_qty`. Penanda `berubah` pada duplikat impor | tanda ini dilaporkan, bukan disembunyikan |

## 3. Titik 4: aturan stok gudang

### 3.1 Bukti

| Aspek | Status | Bukti |
|---|---|---|
| Terjual | Ada | alasan `penjualan` `A/sales.ts:471,797`; kirim R2 `A/sales.ts:339-341`; FEFO `A/sales.ts:746-806` |
| Dipesan (alokasi) | Belum | lihat 2.1 baris 3. Kata "dipesan" sudah dipakai status PO (`A/purchasing-stock.ts:268`), jadi label UI memakai "Dialokasikan" |
| Retur | Sebagian | R2 `A/sales.ts:530-531`; kembali ke bucket asal `A/sales.ts:619-702`; tidak ada kondisi barang, retur selalu jadi stok jual; hanya untuk `dikirim`/`selesai` `A/sales.ts:575-578` |
| Rusak | Sebagian | `stock.adjust` R2 `A/purchasing-stock.ts:438-439`; alasan `rusak` wajib negatif `A/purchasing-stock.ts:444,451`; catatan opsional `:445`; bucket tak boleh negatif `:503-504`; form `src/routes/(app)/stok/+page.svelte:308-316`. Barang rusak saat penerimaan tak bisa dicatat: `po.receive` hanya `penerimaan` (`A/purchasing-stock.ts:369`) |
| Opname | Belum | CHECK alasan hanya lima (`M/0001_core.sql:101`); tidak ada aksi hitung; penyesuaian manual memaksa kamu menghitung selisih sendiri |
| Transfer antar gudang | Belum | CHECK sama; `stock.adjust` menulis satu bucket per gerakan (`A/purchasing-stock.ts:446-448,507-520`), jadi transfer sekarang = dua usulan R2 terpisah dan tidak atomik |
| Lokasi atau gudang | Sebagian | pohon lewat `parent_id` (`M/0006_stock_locations.sql:4`); hanya bisa dibuat (R1, `A/purchasing-stock.ts:409-410`; grant SELECT, INSERT `M/0006_stock_locations.sql:36`), tak bisa ganti nama atau diarsipkan |

### 3.2 Rancangan minimal

| Kode | Perubahan | Aksi gateway | Dampak ledger |
|---|---|---|---|
| P4-a Retur dengan kondisi | Param opsional `condition: baik\|rusak` per baris `sales_order.return` (`A/sales.ts:530-562`). Bila `rusak`, dalam satu INSERT: gerakan `retur` + seperti sekarang (`A/sales.ts:651-662,688-702`) dan gerakan `rusak` − pada bucket dan `so_line_id` yang sama; stok jual bersih nol, jejak lengkap. `source_key` diberi sufiks `:r<index>` (unik, `M/0001_core.sql:109`) | `sales_order.return` R2 (ada) | dua gerakan, tanpa alasan baru |
| P4-b Rusak | `note` wajib bila alasan `rusak` (refine di samping `A/purchasing-stock.ts:451`). `po.receive` baris opsional `damagedQty`: `penerimaan` + dan `rusak` − pada bucket sama (`A/purchasing-stock.ts:365-376`) | `stock.adjust` R2, `po.receive` R2 (ada) | tanpa alasan baru |
| P4-c Opname | Param `lines ≤ 50`: `{productId, locationId?, batch?, expiresOn?, systemQty, countedQty, note?}`. `describe`: "Sistem X, hitung Y, selisih Z". `execute`: kunci produk (pola `A/purchasing-stock.ts:482-486`), hitung ulang saldo bucket (`:493-500`); bila ≠ `systemQty` tolak "stok bergerak sejak dihitung, hitung ulang"; bila selisih 0 tolak; selain itu satu gerakan `qty_delta = counted − saldo` | `stock.count` **R2** baru | alasan baru `opname` |
| P4-d Transfer | `{productId, fromLocationId, toLocationId, qty, batch?, expiresOn?, note?}`. Guard: lokasi beda dan ada, saldo bucket asal ≥ qty (pola `A/sales.ts:455-465`). Dua gerakan (− asal, + tujuan, batch dan kedaluwarsa sama) dalam **satu** pernyataan INSERT, `source_key` `proposal:<id>:out`/`:in`. `stock_levels` tak berubah, `stock_batches` bergeser (`M/0006_stock_locations.sql:30-34`). Trigger otomasi menyala pada gerakan negatif dan menjumlah semua lokasi (`M/0057_agent_automation.sql:88-96,127-129`): tambahkan `AND NEW.reason <> 'transfer'` pada WHEN agar tidak muncul "stok menipis" palsu. Transit = transfer ke lokasi "Dalam perjalanan" lalu transfer kedua; tanpa dokumen dua-langkah di v1 | `stock.transfer` **R2** baru | alasan baru `transfer`, net nol |
| P4-e Lokasi tak-bisa-dijual | Kolom `sellable boolean NOT NULL DEFAULT true` pada lokasi, diisi lewat `stock_location.create` (R1). `deductStockFefo` (`A/sales.ts:754-767`) dan `stock_available` hanya menghitung lokasi `sellable`; kirim eksplisit (`A/sales.ts:453-465`) menolak lokasi tak-bisa-dijual. Tanpa ini FEFO bisa menjual dari lokasi transit atau karantina begitu transfer ada. Bila P4-e dibangun, trigger 0057 menjumlah hanya lokasi `sellable` (lokasi kosong dianggap `sellable`), kalau tidak, pengecualian `transfer` di P4-d menyembunyikan pemindahan ke karantina | `stock_location.create` R1 (ada) | tidak ada |

Kenapa opname memakai cek `systemQty`, bukan hanya versi basis: `po.receive` hanya menargetkan `purchase_orders` (`A/purchasing-stock.ts:342`) dan tidak menaikkan versi produk (versi produk hanya dinaikkan di `A/purchasing-stock.ts:524,744,800`, yaitu penyesuaian dan impor katalog), sehingga penerimaan antara hitung dan persetujuan tidak membuat usulan basi (`src/lib/server/gateway/service.ts:473-495`). Opname absolut akan menimpa penerimaan itu. Perbaikan kecil terpisah: `po.receive` menaikkan versi produk.

Migrasi: CHECK alasan (`M/0001_core.sql:101`) dibuang dan dibuat ulang dengan `opname` dan `transfer` memakai `NOT VALID` lalu `VALIDATE`; trigger 0057 diganti; daftar paritas aksi `tests/tenancy/gateway.test.ts:610` ikut ditambah.

### 3.3 Acuan

| Hal | Repo, berkas:baris | Lisensi |
|---|---|---|
| Opname absolut dan kode riwayat | InvenTree `stock/models.py:3403`, `StockHistoryCode.STOCK_COUNT` `stock/status_codes.py:104`; ERPNext `stock_reconciliation.py:51` | MIT; GPL-3.0 |
| Opname dengan selisih dan penjaga basi | Odoo `stock_quant.py:99,107,222`; `is_outdated` `:116,232-235`; wizard konflik `:473-490` | LGPL-3.0 |
| Pindah stok, transit | InvenTree `StockItem.move` `stock/models.py:3230`, `STOCK_MOVE` `status_codes.py:112`; ERPNext `stock_entry.json:161,647`; Odoo `stock_picking.py:17` | MIT; GPL-3.0; LGPL-3.0 |
| Retur dengan status barang | InvenTree `return_from_customer(..., status=)` `stock/models.py:1680,1689` (menerusi `return_to_stock` `:1705`); `StockStatus.DAMAGED/QUARANTINED` `status_codes.py:24,28` | MIT |
| **Celah tanpa repo** | Retur-rusak sebagai dua gerakan (acuan menyimpan status pada item; ledger kami tak punya kolom status). Penjaga snapshot pada opname memadukan Odoo dan ledger kami. `sellable` per lokasi (InvenTree menandai per item) | keputusan rancangan sendiri |

## 4. Titik 6: satu produk di banyak kanal

### 4.1 Bukti

| Fakta | Bukti | Status |
|---|---|---|
| SKU internal unik per workspace; cek huruf besar-kecil di aplikasi | `M/0001_core.sql:94`; `A/catalog-studio.ts:40` | Ada |
| Impor mencocokkan SKU mentah (huruf kecil) dengan SKU internal; itulah satu-satunya pemetaan | `S/import.ts:313-318`; `A/sales.ts:814-817` | Ada, implisit |
| Tidak ada tabel pemetaan SKU kanal ke produk; `sku_raw` dan `product_id` per baris impor disimpan tetapi tidak dipelajari | `M/0020_sales_imports.sql:38-40`; penelusuran `grep -rniE "channel_sku\|sku_alias\|marketplace_listing" src migrations` nihil | Belum |
| UI impor tanpa pemilih produk: `productId` diterima tetapi tidak pernah diisi | `S/import.ts:314`, `A/sales.ts:848`; penelusuran `grep -rn productId "src/routes/(app)/penjualan/impor"` nihil | Belum |
| SKU tak cocok → baris `galat`; baris galat yang tersimpan tetap terkunci saat commit, jadi harus batalkan draf dan unggah ulang | `S/import.ts:333`; `A/sales.ts:1151-1157`; `A/sales.ts:893-898` | Sebagian |
| Satu harga jual per produk; harga baris datang dari CSV | `src/lib/server/db/schema.ts:221`; `S/import.ts:322-328` | Sebagian |
| Dedup dan pencarian SKU per kanal, tidak per toko | `M/0019_sales_orders.sql:32-34`; `A/sales.ts:814-817` | Sebagian |

### 4.2 Rancangan minimal

- **P6-a Sumber kebenaran.** `products` dengan SKU internal tetap satu-satunya master. Stok dan ledger hanya per produk. SKU kanal hanyalah alias yang menunjuk ke produk; kanal tidak pernah mengubah SKU internal.
- **P6-b Tabel `channel_listings`** (migrasi baru): `workspace_id`, `id`, `product_id` (FK komposit ke `products`), `channel` (CHECK pada `importChannels`, `S/import.ts:3`), `channel_sku`, `version` (agar `unmap` punya cek basi), kolom jejak pembuat seperti tabel lain. Tabel ini ditambahkan ke gabungan `BaseTarget.table` (`src/lib/server/gateway/types.ts:28-48`). UNIQUE `(workspace_id, channel, lower(channel_sku))`. RLS `tenant_isolation` seperti `M/0019_sales_orders.sql:69-73`. Grant SELECT, INSERT, DELETE. Banyak listing boleh menunjuk satu produk; satu listing menunjuk tepat satu produk.
- **P6-c Urutan resolusi** di `classifyImportRows` (`S/import.ts:313-318`): `productId` eksplisit → listing `(channel, channel_sku)` → SKU internal → `galat`. `loadImportContext` (`A/sales.ts:808-836`) memuat peta listing. UI impor menampilkan pemilih produk untuk tiap SKU mentah yang tak cocok. Aksi `sales_import.reclassify` **R1** `{batchId}` menjalankan ulang klasifikasi atas baris draf tersimpan dan melepas kunci `galat` khusus alasan SKU (menutup `A/sales.ts:1151-1157`).
- **P6-d Persetujuan pemetaan.** `channel_listing.map` **R2** `{mappings ≤ 50: channel, channelSku, productId}` dan `channel_listing.unmap` **R2** `{listingId}`; ganti pemetaan = unmap lalu map dalam satu usulan. Risiko wajib ditetapkan di definisi: nama aksi tidak cocok `taintedVerbPattern` dan `agentApprovalActions` hanya berisi arsip (`src/lib/server/gateway/agent-risk.ts:7-16`). Agen boleh mengusulkan; pemilik menyetujui. `describe` memuat "SKU kanal → nama produk (SKU internal)" lima teratas plus jumlahnya. Satu usulan cukup untuk seluruh SKU tak cocok dalam satu berkas.
- **P6-e Penerapan.** `describe` `sales_import.commit` (`A/sales.ts:1005-1017`, kini hanya hitungan) ditambah daftar pemetaan SKU → produk yang dipakai, supaya persetujuan commit melihat dampaknya.

Dampak salah petakan:

| Kasus | Dampak | Penahan | Koreksi |
|---|---|---|---|
| Mode `menunggu` | Pesanan memuat produk salah, stok belum berubah | `describe` kirim menampilkan produk dan saldo (`A/sales.ts:370-376`) sebelum R2 disetujui | P3-c: batal (R2) lalu buat ulang; `unmap` lalu `map` |
| Mode `terkirim_potong_stok` | Stok produk **salah** terpotong FEFO dan baris tercatat terkirim (`A/sales.ts:1279-1288`) | P6-d dan P6-e sebelum commit | `sales_order.return` R2 (kembali ke bucket asal, `A/sales.ts:619-702`), lalu pesanan pengganti dibuat manual tanpa nomor kanal dan nomornya ditulis di `note`; pesanan diretur tetap memegang nomor kanal agar impor ulang tidak menggandakannya |
| Peta salah disetujui lalu dipakai berkali-kali | Setiap impor berikutnya salah | `unmap` menghentikan; pesanan lama dikoreksi satu per satu | tidak ada koreksi massal; ledger tidak pernah diubah, hanya dikompensasi |

Batas yang diketahui, belum dirancang: bundel (satu listing → beberapa produk); dua toko di kanal yang sama dengan SKU bentrok (kunci per toko; pola `ecommerce_item.py:41-45`); harga dan stok per kanal (terkait titik 1).

### 4.3 Acuan

| Hal | Repo, berkas:baris | Lisensi |
|---|---|---|
| Tabel pemetaan kode produk kanal ↔ item internal, unik per integrasi dan per toko | ecommerce_integrations `ecommerce_item.json:10-12`, `ecommerce_item.py:26-45` (komentar `:42`) | GPL-3.0 |
| Listing per varian per kanal (harga per kanal) | Saleor `product/models.py:492-508` | BSD-3-Clause |
| **Celah tanpa repo** | Persetujuan pemetaan lewat gerbang R2 dan `reclassify` pada draf impor adalah keputusan rancangan sendiri | dilaporkan |

## 5. Titik 1, 2, 5: tidak dirancang

Sinkron stok dan harga ke Shopee dan TikTok (1), pesanan otomatis (2), dan resi (5) terhalang pendaftaran sebagai partner atau ISV resmi di tiap marketplace. Yang diperlukan, secara umum dan **belum diverifikasi dari dokumen resmi** tiap marketplace: akun developer atau partner atas nama perusahaan yang disetujui, aplikasi yang lolos tinjauan marketplace, otorisasi OAuth dari setiap toko penjual, endpoint webhook publik untuk pesanan dan perubahan status, serta kuota API. Pendaftaran dilakukan bersama pemilik. Sampai itu ada, pesanan hanya masuk lewat impor CSV (`S/import.ts:3`) atau input manual, dan pesanan tidak punya kolom resi, kurir, atau tracking (`src/lib/server/db/schema.ts:520-551`; penelusuran `grep -rniE "tracking|courier|kurir|\bresi\b" src migrations` hanya menemukan kelas CSS `tracking-tight` dan `tracking-wider` pada judul halaman). Rancangan di atas sengaja memakai tabel yang sama untuk impor CSV hari ini dan sinkron API nanti (listing kanal, alokasi), jadi tidak ada yang terbuang saat partner disetujui.

## 6. Repo acuan, lisensi, dan SHA

Lisensi dibaca dari berkas lisensi pada SHA berikut, bukan dari ingatan. Permalink: `https://github.com/<repo>/blob/<sha>/<path>#L<n>`. Awalan path berkas yang dikutip: InvenTree `src/backend/InvenTree/`; Saleor `saleor/`; ERPNext `erpnext/stock/doctype/{bin,stock_reconciliation,stock_entry}/`; ecommerce_integrations `ecommerce_integrations/ecommerce_integrations/doctype/ecommerce_item/`; Odoo `addons/stock/models/`; Medusa `packages/modules/inventory/src/models/` (`inventory-level.ts`, `reservation-item.ts`), `packages/modules/order/src/models/order-change.ts`, `packages/core/core-flows/src/order/workflows/cancel-order.ts`.

| Repo | SHA | Lisensi (berkas) | Catatan |
|---|---|---|---|
| inventree/InvenTree | `30641335fd9f4e9ff7b6f082a2a19ef87f054f3a` | MIT (`LICENSE`) | sudah di `NOTICE` |
| medusajs/medusa | `db9f90550d738a416c9eb18828b09fce186506d5` | MIT, kecuali Enterprise (`LICENSE`, `ENTERPRISE-LICENSE.md`) | Enterprise hanya `packages/modules/rbac/`, `packages/modules/providers/auth-oidc/`, `packages/modules/audit/`; berkas yang dikutip ada di luar jalur itu |
| saleor/saleor | `30e96205b5ec2045a8f298aea62f831a296eecfe` | BSD-3-Clause (`LICENSE`) | |
| frappe/erpnext | `33385231f7f9fb75b004e6ed1878eabab96c2de9` | GPL-3.0 (`license.txt`) | pola saja |
| frappe/ecommerce_integrations | `02bfffc3973a3307c9aff7a30e5af47214c2e805` | GPL-3.0 (`LICENSE`) | pola saja |
| odoo/odoo (cabang 20.0) | `7dca6d506b8f32628f0539836e4534ba10ac40f5` | LGPL-3.0 (`LICENSE`) | berkas tertentu bisa berlisensi lain |

Inti Nacel AGPL-3.0-only. MIT, BSD-3-Clause, dan LGPL-3.0 bisa digabung. GPL-3.0 dan AGPL-3.0 saling mengizinkan penggabungan (bagian 13 pada kedua lisensi); ini catatan teknis, bukan nasihat hukum. Mengikuti gaya `NOTICE`: yang dipakai hanya pola, tidak ada kode disalin. Saat fitur dibangun, tambahkan baris `NOTICE` per repo yang benar-benar dipakai. Untuk jalur Medusa, hindari tiga jalur Enterprise di atas. Pada Odoo, `stock_scrap.py` dan wizard retur tidak ada di cabang 20.0 dan tidak dikutip.

## 7. Urutan kerja, uji, dan pertanyaan

Urutan bila disetujui: (1) satu migrasi: `canceled_qty` dan `total_idr` grant, indeks, view `stock_committed`/`stock_available` (view memakai `canceled_qty`, jadi ikut migrasi yang sama), CHECK alasan, trigger 0057, `sellable`, `channel_listings`, CHECK `row_status`; (2) pindahkan bacaan on-hand ke "tersedia" dan beri label "Dialokasikan"; (3) aksi gerbang satu per satu, masing-masing lengkap dengan registri dan paritas.

Uji yang dibutuhkan (`tests/tenancy/`): kirim sebagian lalu `cancel_remaining` lalu retur (`sales.test.ts`); predikat `ON CONFLICT` cocok dengan indeks baru (`sales-import.test.ts`); transfer tidak memicu `stok_menipis` palsu (`automation.test.ts`); opname ditolak bila ada penerimaan di antaranya (`purchasing.test.ts`); isolasi RLS `channel_listings` (`isolation.test.ts`).

Pertanyaan untuk pemilik:

- **Q1.** Ubah jumlah v1 cukup batal lalu buat ulang (usulan), atau perlu ubah di tempat dengan riwayat perubahan?
- **Q2.** Alokasi hanya peringatan dan tidak memblok pesanan masuk (usulan), atau pesanan manual diblok saat stok tersedia kurang?
- **Q3.** Perlu lokasi tak-bisa-dijual (P4-e) dan transit lewat dua transfer pada v1, atau ditunda sampai ada gudang kedua?
- **Q4.** Boleh penanda `berubah` pada duplikat impor, atau duplikat tetap dilewati tanpa membandingkan isi seperti sekarang?
