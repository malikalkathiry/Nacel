# Rancangan adaptor marketplace (Shopee, TikTok Shop)

> Usulan kerja dari sesi P12, 2026-12-24, di atas commit `b2e39a4`. Pemilik sudah menyetujui pekerjaannya; isi di bawah belum dibahas dengan agy. Lapisan ini dibangun penuh tetapi **tidak tersambung ke marketplace mana pun**: tanpa kredensial partner semuanya berjalan di mode simulasi dan UI menyebutnya begitu.

## 1. Fakta dokumen resmi dan celahnya

Dibaca langsung dari halaman resmi (browser pane, 2026-12-24). Isi fixture hanya meniru **bentuk** contoh resmi dengan nilai sintetis.

| Fakta | Sumber resmi |
|---|---|
| Shopee v2: tanda tangan API = HMAC-SHA256 hex atas `partner_id + path + timestamp + access_token + shop_id` (toko), kunci partner key. Domain produksi `partner.shopeemobile.com` dan sandbox `openplatform.sandbox.test-stable.shopee.sg` | https://open.shopee.com/developer-guide/16 |
| Shopee push: tanda tangan ada di header `Authorization`; basis string `URL|isi mentah body`, kunci partner key | https://open.shopee.com/developer-guide/18 |
| Push pesanan `order_status_push` (code 3: `ordersn`, `status`, `update_time`, `shop_id`) dan `order_trackingno_push` (code 4: `ordersn`, `package_number`, `tracking_no`); batas jawab 3 detik, kirim ulang 300/1800/10800 detik, urutan tidak dijamin, pesan boleh berulang | https://open.shopee.com/push-mechanism/5 (menu Order Push) |
| `v2.order.get_order_detail`: `order_list[]` berisi `order_sn`, `order_status`, `total_amount`, `create_time`, `recipient_address`, `item_list[]` (`item_id`, `model_id`, `item_sku`, `model_sku`, `model_quantity_purchased`, `model_discounted_price`), `package_list[]` (`package_number`, `logistics_status`, `shipping_carrier`), `cancel_reason`; maksimal 50 `order_sn` | https://open.shopee.com/documents/v2/v2.order.get_order_detail?module=94&type=1 |
| `v2.product.update_stock` (satu `item_id` per panggilan, `stock_list` 1..50, `seller_stock[].stock`) dan `update_price` (`price_list` 1..50, `original_price`; rupiah bilangan bulat) | https://open.shopee.com/documents/v2/v2.product.update_stock?module=89&type=1 dan `.../v2.product.update_price?module=89&type=1` |
| TikTok Shop: string tanda tangan = `app_secret + path + query terurut (key+value, tanpa sign dan access_token) + body + app_secret`, HMAC-SHA256 hex berkunci `app_secret`; header `x-tts-access-token`, query `app_key`, `timestamp`, `sign`, `shop_cipher`; host `open-api.tiktokglobalshop.com`; refresh token `GET auth.tiktok-shops.com/api/v2/token/refresh`; daftar toko `GET /authorization/202309/shops` | kode contoh resmi TikTok (MIT) https://github.com/tiktok/ttspc-server-sample `src/utils/sign.ts`, `src/services/ttsApi.ts` pada SHA `6ad749e` |
| Tokopedia: nilai `TOKOPEDIA` ada pada `listing_platforms` produk TikTok Shop | https://github.com/tiktok/ttspc-sample-shared-types `src/ssa_types.ts` |

**Belum terverifikasi dari dokumen resmi (dilaporkan, bukan disembunyikan):**

1. Langkah hash tanda tangan push Shopee (langkah 3 halaman resmi terpotong). Rumus HMAC-SHA256 hex atas `URL|body` diambil dari kode `EcomPHP/shopee-php` (Apache-2.0) `Client::validatePushMechanismRequest` pada SHA `bb48c93`. Dibungkus satu fungsi, jadi koreksi cukup satu baris.
2. Seluruh sisi TikTok Shop selain penandatanganan: tanda tangan webhook (`Authorization` = HMAC-SHA256 hex atas `app_key + body` berkunci `app_secret`, menurut `isaackogan/TikTok-Shop-Api-SDKs` MIT dan panduan Hookdeck pihak ketiga), bentuk `ORDER_STATUS_CHANGE`, bentuk Search Orders, Get Order Detail, Update Inventory, Update Price, dan paket resi. Halaman partner.tiktokshop.com hanya kerangka JS yang tidak bisa dibaca. Adaptor TikTok memakai bentuk perkiraan dan UI menandainya "bentuk API belum diverifikasi".
3. Apakah pesanan Tokopedia lewat API pesanan TikTok Shop. Hanya bukti tidak langsung (butir terakhir tabel). Pesanan TikTok dicatat ke kanal `tiktok_shop`.
4. Shopee `v2.order.get_order_list` (dipakai polling cadangan: `time_range_field`, `time_from`, `time_to`, `page_size`, `cursor`, `more`, `next_cursor`) dan jalur penyegaran token `/api/v2/auth/access_token/get`: dari ingatan dan SDK komunitas, belum dibaca di halaman resmi. Penyegaran token belum dibangun.
5. Syarat pendaftaran partner (badan usaha, ISV atau aplikasi sendiri, tinjauan aplikasi, sandbox Indonesia) di kedua marketplace. Diperlakukan sebagai belum ada.

## 2. Arsitektur

Kode bersama di `src/lib/server/marketplace/` tanpa impor `$app/*`, supaya worker bisa memakainya (pola `worker/secrets.ts`).

- `signing.ts`: penanda tangan dan pemeriksa kedua marketplace, fungsi murni, uji unit.
- `shopee.ts`, `tiktok.ts`: adaptor di atas `transport` yang disuntikkan (`fetch`). Kontrak: `verifyWebhook`, `parseWebhook`, `fetchOrder`, `listChangedOrders` (polling cadangan), `pushStock`, `pushPrice`.
- `simulation.ts` dan `fixtures/`: transport tiruan yang melayani fixture dan mencatat panggilan keluar. Dipakai bila toko berstatus `simulasi` atau env partner kosong. Tanpa env, rute webhook menjawab 503, bukan menerima.
- `inbox.ts`: verifikasi, cari toko, simpan kejadian idempoten.
- `runner.ts` (worker): polling, pemrosesan kejadian, pekerjaan sinkron keluar, percobaan ulang. `apply.ts` (web, lewat gerbang): petakan SKU dan tulis ke ERP. `read.ts`: bacaan untuk UI dan alat agen.

Alur masuk: `POST /api/marketplace/webhook/[provider]` memeriksa tanda tangan atas `request.text()` dengan origin publik dari konfigurasi (bukan `request.url`), mencari toko lewat fungsi SECURITY DEFINER `resolve_marketplace_shop(provider, external_shop_id)`, menyimpan satu baris `marketplace_events` (kunci dedup = id kejadian bila ada, selain itu sha256 body), lalu menjawab 200 kurang dari 3 detik. Tanda tangan salah menghasilkan 401 tanpa baris. Pemrosesan tidak di rute karena butuh token toko.

Alur proses (worker, tiap menit, polanya `check-channels`): fungsi gate `list_marketplace_workspaces()` memberi daftar ruang kerja yang punya kejadian atau pekerjaan jatuh tempo. Worker membaca token lewat `readSecretForWorker` (hanya worker yang bisa mendekripsi vault), memanggil adaptor, lalu memanggil `POST /api/marketplace/apply` (kunci alat) agar penulisan ERP lewat gerbang. Gagal: `attempts+1`, `next_attempt_at` naik eksponensial (30 detik sampai 6 jam), batas 8 percobaan lalu `gagal`. Polling cadangan mengisi `marketplace_events` dengan kunci `poll:<order_sn>:<status>`; webhook dan polling untuk pesanan yang sama diproses ulang dengan aman karena penerapan ke ERP idempoten. Resi yang datang sebelum pesanannya tercatat ditunda dan dicoba ulang (urutan push tidak dijamin).

Penulisan ke ERP, semuanya lewat gerbang dengan aktor `system` dan **tanpa menyentuh `sales.ts` maupun `purchasing-stock.ts`** (milik P11): pesanan baru = `sales_order.create` (R1, kunci idempotensi `mp:<provider>:<toko>:<order_sn>`, `externalRef` = nomor pesanan marketplace, sehingga indeks unik kanal ikut menjaga); pembatalan dari marketplace = `sales_order.set_status` `dibatalkan` (R2 menurut `riskFor`, jadi menunggu pemilik); resi, kurir, status, dan pemetaan item yang dipelajari = aksi baru `marketplace_order.sync` (R1, `userOnly`+`allowSystem`, agen tidak bisa). Pengiriman di marketplace tidak mengurangi stok ERP; itu urusan alur kirim P11. Pengembalian dicatat sebagai kejadian dan ditampilkan, tidak diusulkan otomatis (menunggu retur P11).

SKU: `model_sku` lalu `item_sku` dicocokkan tanpa beda huruf dengan `products.sku`. Tidak cocok = kejadian `butuh_pemetaan`, tidak ada pesanan setengah jadi, pemilik memetakan lewat `marketplace_item.map`. Tabel SKU kanal milik P11 (migrasi 0060) tidak dipakai; kalau sudah digabung, penyelesai SKU cukup satu fungsi.

Alur keluar: trigger AFTER INSERT pada `stock_movements` memasukkan satu pekerjaan `stok` per (toko, produk) lewat indeks unik parsial pada status `menunggu` (pekerjaan `berjalan` yang macet lebih dari 10 menit dikembalikan ke `menunggu`); nilai stok dibaca saat kirim, bukan saat antre, jadi percobaan ulang tidak mengirim angka basi. Harga: trigger AFTER UPDATE pada `products.sell_price_idr` memasukkan pekerjaan `harga` untuk toko dengan `sync_price`; `marketplace_sync.trigger` mengantre manual. Toko `simulasi`: pekerjaan berakhir `disimulasikan` dan payload keluar tercatat, tidak ada panggilan jaringan.

Kredensial: kunci partner/app (seluruh aplikasi) di env (`SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY`, `TIKTOK_APP_KEY`, `TIKTOK_APP_SECRET`, `MARKETPLACE_PUBLIC_ORIGIN`); token per toko di vault (`putSecret`, jenis `marketplace_shop:<id>`), tidak ada rahasia di kolom biasa. Callback OAuth belum dibangun, jadi tidak ada jalan menuju status `tersambung`.

## 3. Skema (migrasi `0061_marketplace.sql`)

`marketplace_shops` (provider, `external_shop_id` unik global agar toko orang lain tidak bisa dipetakan, `mode` simulasi/tersambung/perlu_sambung_ulang (aplikasi web tidak bisa mengubahnya), `sync_stock`, `sync_price`, `version`), `marketplace_items` (produk ke item dan model marketplace, dipelajari dari pesanan atau dipetakan manual), `marketplace_events`, `marketplace_sync_jobs`, `marketplace_tracking_events`; kolom `courier`, `tracking_number`, `shipped_at`, `marketplace_status` pada `sales_orders`. RLS `tenant_isolation` dan FORCE pada semua tabel. Penambahan `BaseTarget`/`versionTables` untuk `marketplace_shops`.

## 4. Aksi gerbang dan agen

- `marketplace_shop.map` R1: daftarkan atau ubah toko hanya sebagai `simulasi`. Tidak bisa menyetel `tersambung`.
- `marketplace_item.map` R1 (R2 bila toko `tersambung`): petakan produk ke item marketplace.
- `marketplace_shop.set_sync` dan `marketplace_sync.trigger`: R1 pada toko simulasi, **R2 pada toko tersambung** (mengirim keluar nyata) lewat `resolveRisk`.
- `marketplace_order.sync`: R1 sistem (lihat atas).
- Catatan: pengguna yang menekan tombol di UI menjalankan aksi `direct` (klik itu persetujuannya), jadi R2 baru berlaku untuk usulan agen, sistem, dan mode usulan.
- Alat agen baca-saja `marketplace_sync_status`: status toko, hitungan antrean, kejadian butuh pemetaan.

## 5. Acuan terbuka dan lisensi (dibaca dari berkas lisensi asli)

| Repo | Lisensi | Dipakai untuk |
|---|---|---|
| frappe/ecommerce_integrations `02bfffc` | GPL-3.0 | pola saja: webhook tervalidasi lalu antre (`shopify/connection.py`), sinkron stok berkelompok 50 dengan penanda sukses (`shopify/inventory.py`), pemetaan item (`ecommerce_item`) |
| EcomPHP/shopee-php `bb48c93` | Apache-2.0 | rumus pemeriksa push Shopee, ditulis ulang sendiri |
| tiktok/ttspc-server-sample `6ad749e` | MIT | algoritma tanda tangan dan refresh token TikTok, ditulis ulang sendiri |
| congminh1254/shopee-sdk, isaackogan/TikTok-Shop-Api-SDKs | MIT | pembanding rumus, tidak dipakai |
| medusajs/medusa `3d67b96` | MIT (Enterprise di luar jalur ini) | pola kejadian tersimpan dengan percobaan ulang (`event-bus-postgres/src/services/stored-events.ts`) |
| inventree/InvenTree `d0c0ce0` | MIT | pola kejadian dengan id tetap antar percobaan (`plugin/base/event/events.py`) |

Tidak ada kode yang disalin. Setiap pola yang dipakai ditambahkan ke `NOTICE`. **Celah tanpa repo:** tidak ada konektor Shopee atau TikTok Shop terbuka berlisensi yang lengkap untuk penerimaan pesanan ke ERP; alur inbox dan sinkron keluar di sini rancangan sendiri.

## 6. Risiko dan pertanyaan pemilik

- Kepemilikan toko hanya dibuktikan dengan ID yang diketik: siapa yang memetakan lebih dulu menang. Sebelum go-live, OAuth harus jadi satu-satunya jalan toko berstatus tersambung.
- Stok yang dikirim = total stok (jumlah `qty_delta`); setelah alokasi stok P11 digabung, stok yang dicadangkan masih ikut diiklankan dan bisa terjual ganda.
- `marketplace_items` tumpang tindih dengan `channel_listings` P11; pemilik perlu memilih satu.
- Belum ada callback OAuth atau penyegaran token: tidak ada jalan menuju `tersambung` dari aplikasi, hanya dari basis data.
- Tanpa kredensial partner tidak ada panggilan nyata yang bisa diuji. Seluruh tes memakai transport tiruan; bentuk TikTok perlu diverifikasi sebelum go-live.
- Dua migrasi (0060 P11, 0061 ini) dan `schema.ts` diubah paralel; konflik gabung kecil kemungkinannya karena blok ditambah di akhir.
- Q1. Sinkron stok ke toko nyata setelah diaktifkan berjalan otomatis (usulan), atau tiap sinkron R2?
- Q2. Pesanan marketplace yang dibatalkan: tetap R2 (usulan), atau otomatis R1 karena pembeli sudah membatalkan?
