# Rancangan modul Penjualan & pesanan (MVP)

Dokumen ini menjadi rancangan sebelum implementasi modul Penjualan (bagian 5.6 `docs/spesifikasi-teknis.md`), mengacu sumber mengikat `design/acuan-ui-nasel.md` (baris 18, 36, 46) dan `design/catatan-review-v2.md` (catatan 11, 12, 13, 19, 21, 24), serta mengikuti pola `CRM` (`migrations/0013–0014`) dan `Staf & shift` (`migrations/0015–0018`).

## 1. Repo acuan (untuk `NOTICE`)

- **InvenTree (MIT)** (`https://github.com/inventree/InvenTree`):
  - `SalesOrderTable` (`src/frontend/src/tables/sales/SalesOrderTable.tsx`), `SalesOrderStatus` (`ColorEnum`, `src/backend/InvenTree/order/status_codes.py`), dan pengiriman parsial (`SalesOrderShipment`) sebagai acuan tata letak, kolom tabel pesanan, status, dan progres kirim (`design/acuan-ui-nasel.md:18,36,46`).
  - Pola importer bertahap (`DataImportSession` → `DataImportColumnMap` → `DataImportRow` di `src/backend/InvenTree/importer/models.py`, `operations.py`, `tasks.py`) sebagai acuan impor CSV/TSV laporan Seller Center dengan pemetaan kolom umum (`design/catatan-review-v2.md:244,248`; `docs/spesifikasi-teknis.md:48`).
- **frappe/crm (AGPL-3.0, pola saja — tanpa salin kode)** (`https://github.com/frappe/crm`): `contacts` tetap satu-satunya master pelanggan bersama CRM dan Penjualan (`docs/spesifikasi-teknis.md:146`), serta pola daftar mobile `< md` (`ListViews/phone/*`, `GenericRecord/phone/*` di `design/catatan-review-v2.md:397`).
- Tidak ada kode yang disalin; tidak memakai repo terlarang (Bigcapital `ee/`, Chatwoot `enterprise/`, Polotno). API resmi marketplace tetap ditunda (M7).

## 2. Urutan menu dan rute

Navigasi tab di `src/routes/(app)/penjualan/+layout.svelte` (`h-11`, pola sama dengan `/stok` dan `/shift`):

1. **Pesanan** (`/penjualan`, `/penjualan/baru`, `/penjualan/[id]`): daftar pesanan lintas kanal, buat pesanan manual (WA/toko/marketplace), detail pesanan, ubah status, kirim barang (potong stok), dan retur.
2. **Impor laporan** (`/penjualan/impor`): unggah CSV/TSV laporan Shopee/Tokopedia/TikTok Shop, pratinjau & pemetaan kolom/SKU, lalu komit menjadi pesanan.
3. **Identitas kanal** (`/penjualan/identitas`): daftar dan tautan manual `contact_identities` (handle/username kanal tidak tersensor → `contacts`).

## 3. Model data dan migrasi

Semua tabel tenant memakai: PK gabungan `(workspace_id, id)`, FK gabungan `(workspace_id, induk_id)`, `ENABLE` + `FORCE ROW LEVEL SECURITY` dengan `current_workspace_id()`, `GRANT` kolom sempit untuk `nacel_app`, `status` berupa `text` + `CHECK`, serta kolom provenance (`created_by_type`, `created_by_id`, `created_by_proposal_id`).

**Ruang lingkup uang (MVP):** diskon, ongkir, biaya admin marketplace, dan pajak berada di **luar ruang lingkup MVP**. Satu-satunya aturan total adalah `total_idr = SUM(ROUND(qty * unit_price_idr))` yang dihitung eksklusif di server (tanpa menerima total dari klien dan tanpa `CHECK` lintas tabel, diverifikasi lewat tes).

### 3.1 `sales_orders`, `sales_order_lines`, dan tautan `stock_movements` (`0019_sales_orders.sql`)

**`sales_orders`**

| Kolom                                                 | Tipe & batasan                                                                                                                                                        |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `workspace_id`                                  | `uuid`, PK `(workspace_id, id)`                                                                                                                                       |
| `seq`, `number`                                       | `integer NOT NULL CHECK (seq > 0)`, `text NOT NULL` (`SO-0001`), unik `(workspace_id, seq)`; dikunci `pg_advisory_xact_lock(hashtext('so:'                            |     | workspace_id))` |
| `channel`                                             | `text NOT NULL CHECK (channel IN ('shopee', 'tokopedia', 'tiktok_shop', 'whatsapp', 'toko', 'lainnya'))`                                                              |
| `external_ref`                                        | `text CHECK (char_length(external_ref) <= 120)` (no. pesanan marketplace; unik parsial `(workspace_id, channel, lower(external_ref)) WHERE external_ref IS NOT NULL`) |
| `contact_id`                                          | `uuid` nullable, FK `(workspace_id, contact_id)` → `contacts`                                                                                                         |
| `buyer_name`                                          | `text NOT NULL CHECK (char_length(buyer_name) BETWEEN 1 AND 120)` (salinan nama pembeli saat transaksi)                                                               |
| `buyer_phone`                                         | `text CHECK (char_length(buyer_phone) <= 32)` (salinan telepon saat transaksi; boleh tersensor seperti `0812****89`, tidak dipaksa E.164)                             |
| `buyer_handle`                                        | `text CHECK (char_length(buyer_handle) <= 120)` (username/handle marketplace saat transaksi)                                                                          |
| `buyer_censored`                                      | `boolean NOT NULL DEFAULT false` (`true` bila nama/telepon/handle mengandung sensor)                                                                                  |
| `status`                                              | `text NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu', 'diproses', 'dikirim', 'ditahan', 'selesai', 'dibatalkan', 'diretur'))`                               |
| `total_idr`                                           | `bigint NOT NULL CHECK (total_idr >= 0)` (dihitung server dari baris pesanan)                                                                                         |
| `ordered_on`                                          | `date NOT NULL DEFAULT CURRENT_DATE`                                                                                                                                  |
| `target_on`                                           | `date` nullable (tanggal target kirim)                                                                                                                                |
| `note`                                                | `text CHECK (char_length(note) <= 500)`                                                                                                                               |
| `import_batch_id`                                     | `uuid` nullable (ditambah di `0020` dengan FK gabungan ke `sales_import_batches`)                                                                                     |
| `version`, `created_by_*`, `created_at`, `updated_at` | standar tenant                                                                                                                                                        |

**`sales_order_lines`** (tidak bisa diubah isinya setelah pesanan dibuat; lihat §7.5)

| Kolom                | Tipe & batasan                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `workspace_id` | `uuid`, PK `(workspace_id, id)`                                                                                                             |
| `order_id`           | `uuid NOT NULL`, FK `(workspace_id, order_id)` → `sales_orders`                                                                             |
| `product_id`         | `uuid NOT NULL`, FK `(workspace_id, product_id)` → `products`, unik `(workspace_id, order_id, product_id)`                                  |
| `qty`                | `numeric(14, 3) NOT NULL`                                                                                                                   |
| `unit_price_idr`     | `bigint NOT NULL`                                                                                                                           |
| `shipped_qty`        | `numeric(14, 3) NOT NULL DEFAULT 0`                                                                                                         |
| `returned_qty`       | `numeric(14, 3) NOT NULL DEFAULT 0`                                                                                                         |
| Constraint           | `CHECK (qty > 0 AND unit_price_idr >= 0 AND shipped_qty >= 0 AND shipped_qty <= qty AND returned_qty >= 0 AND returned_qty <= shipped_qty)` |

**Tautan `stock_movements`**

- `ALTER TABLE stock_movements ADD COLUMN so_line_id uuid, ADD FOREIGN KEY (workspace_id, so_line_id) REFERENCES sales_order_lines (workspace_id, id);`
- `reason = 'penjualan'` (`qty_delta < 0`) dan `reason = 'retur'` (`qty_delta > 0`) sudah ada di `CHECK` `0001_core.sql`.
- Hak `nacel_app`: `SELECT, INSERT` pada `sales_orders` dan `sales_order_lines`; `UPDATE (status, contact_id, version, updated_at)` pada `sales_orders`; `UPDATE (shipped_qty, returned_qty)` pada `sales_order_lines`. Tidak ada `DELETE`.

### 3.2 `sales_import_batches` & `sales_import_rows` (`0020_sales_imports.sql`)

Mengikuti pola `DataImportSession` / `DataImportRow` InvenTree:

**`sales_import_batches`**

| Kolom                                                                       | Tipe & batasan                                                                        |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `id`, `workspace_id`                                                        | `uuid`, PK `(workspace_id, id)`                                                       |
| `channel`                                                                   | `text NOT NULL CHECK (channel IN ('shopee', 'tokopedia', 'tiktok_shop', 'lainnya'))`  |
| `file_name`                                                                 | `text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200)`                      |
| `file_sha256`                                                               | `text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$')`                                |
| `status`                                                                    | `text NOT NULL DEFAULT 'draf' CHECK (status IN ('draf', 'selesai', 'dibatalkan'))`    |
| `commit_mode`                                                               | `text CHECK (commit_mode IN ('menunggu', 'terkirim_potong_stok'))` (diisi saat komit) |
| `total_rows`, `valid_rows`, `skipped_rows`, `error_rows`, `imported_orders` | `integer NOT NULL DEFAULT 0 CHECK (... >= 0)`                                         |
| `version`, `created_by_*`, `created_at`, `updated_at`                       | standar tenant                                                                        |

Indeks unik parsial: `(workspace_id, channel, file_sha256) WHERE status <> 'dibatalkan'` — mencegah unggah ganda berkas identik yang masih aktif (`draf`) atau sudah `selesai`, sambil tetap mengizinkan unggah ulang bila operator membatalkan draf sebelumnya (`sales_import.cancel`).

**`sales_import_rows`**

| Kolom                                       | Tipe & batasan                                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `id`, `workspace_id`                        | `uuid`, PK `(workspace_id, id)`                                                                                                      |
| `batch_id`                                  | `uuid NOT NULL`, FK `(workspace_id, batch_id)` → `sales_import_batches`                                                              |
| `row_no`                                    | `integer NOT NULL CHECK (row_no > 0)`, unik `(workspace_id, batch_id, row_no)`                                                       |
| `external_ref`                              | `text` (wajib non-kosong untuk baris valid; boleh `NULL` hanya pada baris `galat` agar kesalahan unggahan tetap tampil di pratinjau) |
| `ordered_on`                                | `date`                                                                                                                               |
| `buyer_name`, `buyer_phone`, `buyer_handle` | `text`                                                                                                                               |
| `buyer_censored`                            | `boolean NOT NULL DEFAULT false`                                                                                                     |
| `sku_raw`, `product_name_raw`               | `text`                                                                                                                               |
| `product_id`                                | `uuid` nullable, FK `(workspace_id, product_id)` → `products`                                                                        |
| `qty`                                       | `numeric(14, 3)`                                                                                                                     |
| `unit_price_idr`                            | `bigint`                                                                                                                             |
| `row_status`                                | `text NOT NULL CHECK (row_status IN ('siap', 'duplikat', 'galat', 'diimpor'))`                                                       |
| `error_reason`                              | `text`                                                                                                                               |
| Constraint                                  | `CHECK (row_status = 'galat' OR (external_ref IS NOT NULL AND char_length(btrim(external_ref)) BETWEEN 1 AND 120))`                  |

### 3.3 `contact_identities` (`0021_contact_identities.sql`, sesuai spec 5.2)

| Kolom                                                 | Tipe & batasan                                                                                                                                                      |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `workspace_id`                                  | `uuid`, PK `(workspace_id, id)`                                                                                                                                     |
| `contact_id`                                          | `uuid NOT NULL`, FK `(workspace_id, contact_id)` → `contacts`                                                                                                       |
| `channel`                                             | `text NOT NULL CHECK (channel IN ('shopee', 'tokopedia', 'tiktok_shop', 'whatsapp', 'toko', 'lainnya'))`                                                            |
| `handle`                                              | `text NOT NULL CHECK (char_length(handle) BETWEEN 1 AND 120)` (disimpan ter-normalisasi huruf kecil + trim; menolak pola tersensor lewat `src/lib/sales/censor.ts`) |
| `verified`                                            | `boolean NOT NULL DEFAULT true`                                                                                                                                     |
| `version`, `created_by_*`, `created_at`, `updated_at` | standar tenant                                                                                                                                                      |

Indeks unik: `(workspace_id, channel, lower(handle))`. Hak `nacel_app`: `SELECT, INSERT, DELETE` (lepas tautan lewat `DELETE`, tanpa ubah `contact_id` diam-diam).

## 4. Transisi status pesanan & aksi gerbang (`registry.ts`)

### 4.1 Tabel transisi status `sales_orders`

| Dari                    | Ke                     | Aksi                     | Risiko | Syarat & catatan                                                                                                                     |
| ----------------------- | ---------------------- | ------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `menunggu`              | `diproses`             | `sales_order.set_status` | R1     | —                                                                                                                                    |
| `menunggu`              | `ditahan`              | `sales_order.set_status` | R1     | —                                                                                                                                    |
| `menunggu`              | `dibatalkan`           | `sales_order.set_status` | **R2** | `SUM(shipped_qty) = 0`                                                                                                               |
| `menunggu`              | `diproses` / `dikirim` | `sales_order.ship`       | **R2** | Jadi `dikirim` bila semua baris `shipped_qty = qty`; selain itu `diproses` (kirim parsial)                                           |
| `diproses`              | `ditahan`              | `sales_order.set_status` | R1     | —                                                                                                                                    |
| `diproses`              | `dibatalkan`           | `sales_order.set_status` | **R2** | `SUM(shipped_qty) = 0` (ditolak bila sudah ada barang terkirim)                                                                      |
| `diproses`              | `diproses` / `dikirim` | `sales_order.ship`       | **R2** | Jadi `dikirim` bila semua baris penuh; tetap `diproses` bila masih parsial                                                           |
| `ditahan`               | `menunggu`             | `sales_order.set_status` | R1     | Hanya jika `SUM(shipped_qty) = 0`                                                                                                    |
| `ditahan`               | `diproses`             | `sales_order.set_status` | R1     | —                                                                                                                                    |
| `ditahan`               | `dibatalkan`           | `sales_order.set_status` | **R2** | `SUM(shipped_qty) = 0`                                                                                                               |
| `dikirim`               | `selesai`              | `sales_order.set_status` | **R2** | Semua baris `shipped_qty = qty`                                                                                                      |
| `dikirim`               | `dikirim` / `diretur`  | `sales_order.return`     | **R2** | Jadi `diretur` bila seluruh barang terkirim diretur (`returned_qty = shipped_qty` di semua baris); **retur parsial tetap `dikirim`** |
| `selesai`               | `selesai` / `diretur`  | `sales_order.return`     | **R2** | Jadi `diretur` bila seluruh barang terkirim diretur; **retur parsial tetap `selesai`**                                               |
| `dibatalkan`, `diretur` | _(terminal)_           | —                        | —      | Tidak ada transisi keluar                                                                                                            |

### 4.2 Aturan potong stok & buku stok (`stock_movements` / `stock_batches`)

Mengikuti `migrations/0006_stock_locations.sql` dan `stock.adjust`:

- Kunci semua `products` terkait `FOR UPDATE` dalam urutan `product_id ASC` (mencegah deadlock).
- **Bucket eksplisit** (bila `locationId`, `batch`, atau `expiresOn` diisi pada baris kirim): cek saldo bucket persis `(location_id, batch, expires_on)` memakai `IS NOT DISTINCT FROM`. Tolak seluruh transaksi bila `saldo_bucket < qty`. Tulis 1 baris `stock_movements` (`qty_delta = -qty`, `reason = 'penjualan'`, `so_line_id`).
- **Otomatis FEFO** (bila `locationId`, `batch`, dan `expiresOn` kosong — termasuk pada `sales_import.commit` mode potong stok): ambil semua bucket dengan `SUM(qty_delta) > 0` dari `stock_movements` dikelompokkan per `(location_id, batch, expires_on)` urut `expires_on ASC NULLS LAST, location_id ASC NULLS LAST, batch ASC NULLS LAST`. Tolak seluruh transaksi bila total tersedia `< qty`. Alokasikan `qty` secara berurutan (FEFO), tulis 1 baris `stock_movements` per bucket yang terpakai agar saldo tiap bucket di `stock_batches` tidak pernah negatif.
- **Idempotensi `source_key`:**
  - Di `sales_order.ship`: setiap eksekusi gerbang (langsung atau persetujuan proposal) mendapat `proposalId` unik, sehingga pengiriman parsial #1 dan #2 pada baris yang sama memakai `proposalId` berbeda dan tidak pernah bentrok. Untuk mendukung alokasi multi-bucket FEFO dalam satu pengiriman, format kunci adalah `proposal:<proposalId>:<lineId>:<bucketIdx>` (0-based). Percobaan eksekusi ulang proposal yang sama ditolak oleh kunci `FOR UPDATE` pada `proposals` di `service.ts` dan diperkuat indeks unik `stock_movements_source_key`.
  - Di `sales_import.commit` (mode potong stok): `source_key = 'import:<batchId>:<soLineId>:<bucketIdx>'`.
  - Di `sales_order.return`: alokasi pengiriman tiap baris tercatat di `stock_movements` (`so_line_id`, `reason IN ('penjualan', 'retur')`), sehingga saldo terkirim yang belum diretur per bucket `(location_id, batch, expires_on)` adalah `SUM(-qty_delta) > 0`.
    - Bila `locationId`/`batch`/`expiresOn` **diisi eksplisit**, wajib cocok dengan salah satu bucket terkirim yang belum diretur pada baris itu (`saldo_belum_diretur >= qty`), lalu tulis 1 baris `retur`.
    - Bila **kosong** (bawaan), kembalikan secara otomatis melawan bucket terkirim yang belum diretur dalam urutan kebalikan FEFO (`expires_on DESC NULLS FIRST, location_id DESC NULLS FIRST, batch DESC NULLS FIRST`) dan tulis 1 baris `stock_movements` (`reason = 'retur'`, `qty_delta = +allocQty`, `so_line_id`) per bucket yang dipulihkan — tidak pernah membuang retur multi-bucket ke bucket `NULL`.
    - Format kunci idempotensi: `source_key = 'proposal:<proposalId>:<lineId>:<bucketIdx>'` (0-based, sama dengan `sales_order.ship`).

### 4.3 Daftar aksi gerbang

| Aksi                      | Kelas                   | Agen?                     | `baseTargets`                                                    | Aturan inti                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------- | ----------------------- | ------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sales_order.create`      | R1                      | Ya                        | —                                                                | Buat pesanan `menunggu`, hitung `total_idr` di server, produk harus aktif, tidak mengubah stok. Jika `contactId` diisi, salin nama/telepon bila kosong; bila `buyerCensored = true`, tolak tautan `contactId`.                                                                                                                                              |
| `sales_order.set_status`  | R1 / **R2** (`riskFor`) | Ya                        | `sales_orders`                                                   | R1 untuk `menunggu`/`diproses`/`ditahan`; **R2** untuk `selesai`/`dibatalkan`. Validasi tabel transisi §4.1.                                                                                                                                                                                                                                                |
| `sales_order.ship`        | **R2**                  | Ya                        | `sales_orders` + `products` (urut `id`)                          | Validasi §4.1 & §4.2, update `shipped_qty`, naikkan `version` pesanan dan produk.                                                                                                                                                                                                                                                                           |
| `sales_order.return`      | **R2**                  | Ya                        | `sales_orders` + `products` (urut `id`)                          | Hanya dari `dikirim`/`selesai`, `returned_qty + qty <= shipped_qty`, tulis `retur` ke `stock_movements`, naikkan `version`.                                                                                                                                                                                                                                 |
| `sales_import.create`     | R1                      | **Tidak (operator saja)** | —                                                                | Eksekusi langsung dari unggahan berkas UI (maks 2 MB, maks 500 baris); ditolak di `submit_proposal` agen. Simpan batch `draf` + baris terklasifikasi.                                                                                                                                                                                                       |
| `sales_import.cancel`     | R1                      | Ya                        | `sales_import_batches`                                           | Ubah batch `draf` → `dibatalkan` (membebaskan `file_sha256` untuk unggah ulang).                                                                                                                                                                                                                                                                            |
| `sales_import.commit`     | **R2**                  | Ya                        | `sales_import_batches` (+ `products` urut `id` bila potong stok) | Pilih `mode`: `'menunggu'` (**bawaan**, tidak potong stok) atau `'terkirim_potong_stok'` (langsung `dikirim`, `shipped_qty = qty`, potong stok FEFO atomik dengan aturan stok non-negatif). Alasan bawaan `'menunggu'`: laporan historis sering berisi pesanan belum dibayar/sudah masuk stok awal, sehingga potong stok harus dipilih sadar oleh operator. |
| `contact_identity.link`   | R1                      | Ya                        | `contacts`                                                       | Tolak bila kontak diarsipkan atau `handle` terdeteksi tersensor oleh `src/lib/sales/censor.ts`.                                                                                                                                                                                                                                                             |
| `contact_identity.unlink` | R1                      | Ya                        | `contact_identities`                                             | Hapus tautan handle dari kontak.                                                                                                                                                                                                                                                                                                                            |

**R3 (dilarang, tanpa handler):** refund uang, pencairan saldo marketplace, hapus permanen pesanan atau batch impor.

## 5. Tool baca agen (`tools.ts`) & privasi data pembeli

Semua tool baca menyaring data pribadi pembeli untuk konteks LLM:

- `list_sales_orders({ channel?, status?, search?, limit? })`: mengembalikan nomor, kanal, `externalRef`, `buyerName`, `buyerCensored`, **`buyerPhone` disensor menyisakan 4 digit terakhir (`****5678`)**, **tanpa `buyerHandle`**, status, progres kirim, total, tanggal.
- `get_sales_order({ orderId })`: detail satu pesanan — mengembalikan salinan penuh `buyerName`, `buyerPhone`, `buyerHandle`, `buyerCensored`, baris item (`qty`, `shippedQty`, `returnedQty`), kontak tertaut (jika ada), dan pergerakan stok terkait.
- `list_sales_imports({ limit? })`: daftar batch impor laporan dan ringkasan jumlah baris siap/duplikat/galat/diimpor.
- `list_contact_identities({ contactId?, channel?, search?, limit? })`: mengembalikan `id`, `contactId`, `contactName`, `channel`, **`handle` disensor menyisakan 4 karakter terakhir (`****abcd` atau `***` bila `<= 4` karakter)**, `verified`, tanpa nomor telepon mentah.
- Pembaruan `hermes/plugins/nacel-tools/__init__.py`: daftar aksi R1/R2 di atas (tanpa `sales_import.create`).

## 6. Sketsa UI & aturan mobile (375px-first)

### 6.1 Batasan komponen & aturan mobile

- **Komponen wajib (tanpa sistem desain baru):** hanya memakai komponen yang sudah ada di repo: `ModulePage`, `ActionSheet`, `ActionForm`, `Field`, `Select`, `SavedNotice`, `Button`, `Input`, `Label`, `Textarea`, `Separator`, `Sheet`, dan bilah tab `<nav>` pola `src/routes/(app)/crm/+layout.svelte` (`h-11`, `overflow-x-auto`, `border-b`).
- **Aturan mobile (uji 375px, mengacu `design/catatan-review-v2.md:399,447`):**
  - Desain 375px dulu; breakpoint tunggal `md` (768px).
  - Tabel dengan `> 4` kolom berubah menjadi **daftar kartu (`< md`)** yang menampilkan **3 kolom kunci + status**, sisanya di halaman detail / `ActionSheet`. Teks tidak boleh lebih kecil dari `text-xs`.
  - Semua tombol, tab, tautan aksi, dan filter memiliki target sentuh minimal 44px (`h-11`); input memakai `text-base` (16px) di mobile.
  - Setiap status menampilkan **label teks + token warna `ColorEnum`** (`design/acuan-ui-nasel.md:46`, `design/catatan-review-v2.md:353–357`): `Menunggu` (netral/secondary), `Diproses` (info/primary), `Dikirim` (info/primary), `Ditahan` (menunggu/warning), `Selesai` (selesai/success), `Dibatalkan` (bahaya/danger), `Diretur` (bahaya/danger).
  - Setiap daftar memiliki keadaan kosong (`ModulePage` `emptyAction`) dengan tombol aksi utama.
  - Setiap laporan `READY: <menu>` wajib menyebutkan kolom mana yang disembunyikan ke detail pada lebar `< md`.

### 6.2 `/penjualan` — Daftar pesanan (Komit 1)

```text
[Tab: Pesanan* | Impor laporan | Identitas kanal]        (crm/+layout.svelte)
------------------------------------------------------------------------------
Penjualan & pesanan                        [Impor laporan] [+ Buat pesanan]
Kelola pesanan lintas kanal dan kirim barang.
------------------------------------------------------------------------------
[Cari nomor / pembeli / ref...]  [Kanal: Semua v]
[Semua] [Menunggu] [Diproses] [Dikirim] [Ditahan] [Selesai] [Dibatalkan] [Diretur]
------------------------------------------------------------------------------
Desktop (md+, 8 kolom):
| Referensi | Pelanggan          | Kanal  | Ref. kanal | Progres item | Status   | Target     | Total      |
| SO-0001   | Bu S*** [Tersensor]| Shopee | 261201ABC  | 0/2 dikirim  | Menunggu | 22 Des     | Rp 150.000 |

Mobile (< md, daftar kartu — 3 kolom kunci + status):
+------------------------------------------+
| SO-0001                       [Menunggu] |
| Bu S*** · Tersensor          Rp 150.000  |
+------------------------------------------+
Kolom yang disembunyikan ke /penjualan/[id] di mobile (< md):
Kanal, Ref. kanal, Progres item, Tanggal target.

Keadaan kosong (ModulePage):
"Belum ada pesanan" — tombol utama [+ Buat pesanan] + tombol sekunder [Impor laporan].
```

| Bagian layar                                                                                                       | Jejak acuan                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Tab modul (`Pesanan`, `Impor laporan`, `Identitas kanal`)                                                          | `src/routes/(app)/crm/+layout.svelte` + `docs/spesifikasi-teknis.md:48,142`                                    |
| Tombol kepala `Buat pesanan`, `Impor laporan`                                                                      | `design/acuan-ui-nasel.md:36` (InvenTree)                                                                      |
| Kolom tabel (`Referensi`, `Pelanggan`, `Kanal`, `Ref. kanal`, `Progres item`, `Status`, `Tanggal target`, `Total`) | `design/acuan-ui-nasel.md:18` (InvenTree `SalesOrderTable`)                                                    |
| Status & warna badge (`Menunggu`..`Diretur`)                                                                       | `design/acuan-ui-nasel.md:18,46` (InvenTree `SalesOrderStatus` `ColorEnum`)                                    |
| Lencana `"Tersensor"` pada pembeli                                                                                 | `docs/spesifikasi-teknis.md:146`                                                                               |
| Daftar kartu mobile (`< md`)                                                                                       | `design/catatan-review-v2.md:397` (`frappe/crm` `ListViews/phone/*`) & `src/routes/(app)/stok/po/+page.svelte` |

### 6.3 `/penjualan/baru` — Buat pesanan manual (Komit 1)

```text
[<- Kembali ke Pesanan]
Buat pesanan
Catat pesanan dari WhatsApp, toko, atau marketplace.
------------------------------------------------------------------------------
[Select: Kanal*]   [Field: Ref. kanal (opsional)]
[Select: Kontak terdaftar (opsional)]
[Field: Nama pembeli*]   [Field: Telepon pembeli]   [Field: Handle kanal]
[Field: Tanggal pesanan] [Field: Tanggal target kirim]
------------------------------------------------------------------------------
Daftar barang                                              [+ Tambah baris]
- [Select: Produk*] [Input: Jumlah*] [Input: Harga satuan*] [Subtotal] [Hapus]
Total (dihitung server): Rp 150.000
------------------------------------------------------------------------------
[Textarea: Catatan]
                                           [Batal] [Simpan pesanan (h-11)]
```

| Bagian layar                                                                   | Jejak acuan                                                                                   |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Alur buat pesanan manual (WA/toko/marketplace)                                 | `design/acuan-ui-nasel.md:36` (InvenTree) + pola `src/routes/(app)/stok/po/baru/+page.svelte` |
| Salinan nama & telepon pembeli saat transaksi                                  | `docs/spesifikasi-teknis.md:146`                                                              |
| Komponen form (`ActionForm`, `Field`, `Select`, `Input`, `Textarea`, `Button`) | Komponen repo yang ada                                                                        |

### 6.4 `/penjualan/[id]` — Detail pesanan, kirim barang & retur (Komit 1)

```text
[<- Kembali ke Pesanan]
SO-0001  [Badge Status]          [Aksi status R1/R2] [Kirim barang] [Retur]
Shopee · Ref. 261201ABC · Tanggal 20 Des · Target 22 Des
------------------------------------------------------------------------------
Kartu Pembeli:
Nama: Bu S***   Telp: 0812****89   Handle: -
(Jika buyer_censored: "Pembeli tersensor — tidak digabung otomatis ke kontak.")
(Jika tertaut: tautan ke /crm kontak)
------------------------------------------------------------------------------
Daftar barang (baca-saja setelah dibuat):
Desktop (md+, 5 kolom):
| Produk / SKU | Jumlah | Terkirim | Diretur | Subtotal   |

Mobile (< md, daftar kartu — 3 kolom kunci + status progres):
+------------------------------------------+
| Kaos Polos M                [1/2 kirim]  |
| 2 pcs                        Rp 150.000  |
+------------------------------------------+
Kolom yang disembunyikan di mobile (< md): SKU, harga satuan, jumlah retur (muncul di baris jika > 0).
------------------------------------------------------------------------------
Riwayat pergerakan stok (alasan penjualan / retur, lokasi/batch, qty_delta)

ActionSheet "Kirim barang" (R2):
- Per baris: nama produk, sisa belum dikirim, input jumlah kirim
- Pilihan lokasi/batch opsional (bawaan: "Otomatis FEFO")
- Ringkasan dampak stok + tombol [Ajukan / Kirim (h-11)]

ActionSheet "Retur barang" (R2):
- Per baris terkirim: sisa bisa diretur, input jumlah retur
- Pilihan bucket asal opsional (bawaan: "Otomatis balik ke bucket pengiriman")
- Tombol [Ajukan / Catat retur (h-11)]
```

| Bagian layar                                        | Jejak acuan                                                                                                           |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Detail pesanan, pengiriman parsial, dan tombol aksi | `design/acuan-ui-nasel.md:18,36` (InvenTree `SalesOrderShipment`) + pola `src/routes/(app)/stok/po/[id]/+page.svelte` |
| Kartu pembeli tersensor                             | `docs/spesifikasi-teknis.md:146`                                                                                      |
| Lembar aksi `Kirim barang` & `Retur`                | `ActionSheet` + `ActionForm` (komponen repo)                                                                          |
| Kartu mobile `< md`                                 | `design/catatan-review-v2.md:397` (`frappe/crm` `GenericRecord/phone/*`)                                              |

### 6.5 `/penjualan/impor` — Impor laporan Seller Center (Komit 2)

```text
[Tab: Pesanan | Impor laporan* | Identitas kanal]
------------------------------------------------------------------------------
Impor laporan penjualan                                    [+ Unggah CSV/TSV]
Unggah laporan pesanan Seller Center, petakan kolom, lalu komit.
------------------------------------------------------------------------------
(Saat draf aktif):
Langkah 1 — Pemetaan kolom (umum ala InvenTree; info di < md: lebih nyaman di desktop):
- [Select: Kanal*]
- Pemetaan header berkas -> Ref. pesanan*, Tanggal, Pembeli, Telepon, Handle, SKU*, Jumlah*, Harga*
- [Simpan pratinjau]

Langkah 2 — Pratinjau baris (Siap: 12 | Duplikat: 2 | Galat: 1):
Desktop (md+, 6 kolom):
| Baris | Ref. kanal | Pembeli | Produk / SKU | Jumlah & Harga | Status |

Mobile (< md, daftar kartu — 3 kolom kunci + status):
+------------------------------------------+
| 261201ABC                       [Siap]   |
| SKU-01 · 2 x Rp 75.000      Rp 150.000   |
+------------------------------------------+
Kolom yang disembunyikan di mobile (< md): Nomor baris, nama pembeli (alasan galat tampil di bawah kartu).

Aksi draf:
[Batalkan draf (R1)]    [Impor pesanan siap (R2 -> ActionSheet pilih mode)]
  Radio di ActionSheet:
  (o) Impor sebagai pesanan menunggu (bawaan, tidak potong stok)
  ( ) Impor sebagai terkirim & potong stok (FEFO)
------------------------------------------------------------------------------
Riwayat batch impor (Desktop: Berkas, Kanal, Status, Ringkasan baris, Tanggal;
Mobile < md: Berkas, Ringkasan, Tanggal + Status).

Keadaan kosong (ModulePage):
"Belum ada impor laporan" — tombol utama [+ Unggah CSV/TSV].
```

| Bagian layar                                                | Jejak acuan                                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Alur unggah → pemetaan kolom umum → pratinjau baris → komit | `design/catatan-review-v2.md:244,248` (InvenTree `importer/models.py`, `operations.py`, `tasks.py`), `docs/spesifikasi-teknis.md:48` |
| Tombol kepala `Impor`                                       | `design/acuan-ui-nasel.md:36`                                                                                                        |
| Catatan pemetaan kolom di desktop                           | `design/catatan-review-v2.md:403`                                                                                                    |
| Status baris `Siap`/`Duplikat`/`Galat` & mode komit R2      | `design/catatan-review-v2.md:252` + aturan HITL Nasel                                                                                |

### 6.6 `/penjualan/identitas` — Identitas kanal pelanggan (Komit 3)

```text
[Tab: Pesanan | Impor laporan | Identitas kanal*]
------------------------------------------------------------------------------
Identitas kanal                                        [+ Tautkan identitas]
Tautkan username kanal tidak tersensor ke kontak pelanggan.
------------------------------------------------------------------------------
[Cari handle / kontak...]  [Kanal: Semua v]

Desktop (md+, 4 kolom):
| Kanal  | Handle          | Kontak       | Aksi            |
| Shopee | budi.santoso_01 | Budi Santoso | [Lepas tautan]  |

Mobile (< md, daftar kartu — semua 3 kolom data + tombol aksi):
+------------------------------------------+
| budi.santoso_01                [Shopee]  |
| Budi Santoso             [Lepas tautan]  |
+------------------------------------------+
Kolom yang disembunyikan di mobile (< md): tidak ada (4 kolom pas di kartu).

ActionSheet "Tautkan identitas" (R1):
- [Select: Kontak aktif*]
- [Select: Kanal*]
- [Field: Handle / username*] (validasi tolak pola tersensor)
- [Simpan tautan (h-11)]

Keadaan kosong (ModulePage):
"Belum ada identitas kanal" — tombol utama [+ Tautkan identitas].
```

| Bagian layar                                                               | Jejak acuan                                                                                                  |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Tabel `contact_identities` (`contact_id`, `channel`, `handle`, `verified`) | `docs/spesifikasi-teknis.md:142,146`                                                                         |
| Penolakan handle tersensor                                                 | `docs/spesifikasi-teknis.md:146`                                                                             |
| Pola daftar + `ActionSheet`                                                | `frappe/crm` `GenericListView.vue` (`design/catatan-review-v2.md:380`) + komponen `ModulePage`/`ActionSheet` |

## 7. Kasus tepi (edge cases)

1. **Impor idempoten & unggah ulang berkas:** indeks unik parsial `(workspace_id, channel, file_sha256) WHERE status <> 'dibatalkan'` mencegah unggah ganda berkas identik yang masih aktif/selesai. Untuk berkas baru dengan rentang tanggal tumpang tindih, cek `(workspace_id, channel, lower(external_ref))` saat pratinjau **dan** saat komit (diperkuat indeks unik parsial DB). Re-komit batch `selesai` ditolak setelah `FOR UPDATE`.
2. **Pengelompokan grup utuh, baris tanpa `external_ref`, & baris ganda dalam satu berkas:** fungsi klasifikasi tunggal dipakai bersama oleh `sales_import.create` (pratinjau) dan `sales_import.commit`:
   - `external_ref` (dipangkas spasi, panjang `1..120`) **wajib diisi** di MVP agar deduplikasi idempoten dan pengelompokan multi-item deterministik. Baris dengan `external_ref` kosong/`NULL` **tidak pernah dikelompokkan bersama**; masing-masing langsung ditandai `galat` (`"Nomor pesanan wajib diisi"`) dan dilewati saat komit (diperkuat `CHECK` di `sales_import_rows`).
   - Baris dengan `external_ref` non-kosong dikelompokkan berdasarkan `(channel, lower(btrim(external_ref)))`.
   - Jika `external_ref` **sudah ada** di `sales_orders`, **seluruh baris dalam grup tersebut** ditandai `duplikat` dan dilewati (tidak pernah menambah baris parsial ke pesanan lama).
   - Jika **ada satu saja baris galat** dalam grup (SKU tidak dikenal, qty/harga tidak valid, atau SKU ganda dengan `unit_price_idr` berbeda), **seluruh baris dalam grup** ditandai `galat` agar tidak pernah tercipta pesanan setengah jadi.
   - Jika SKU yang sama muncul dua kali dalam satu grup dengan `unit_price_idr` sama, kuantitasnya digabung menjadi 1 `sales_order_lines`.
   - Bila pesanan dengan `external_ref` yang sama masuk secara konkuren antara pratinjau dan komit, `sales_import.commit` tetap aman tanpa membatalkan transaksi: penyisipan pesanan memakai `INSERT INTO sales_orders (...) VALUES (...) ON CONFLICT (workspace_id, channel, lower(external_ref)) WHERE external_ref IS NOT NULL DO NOTHING RETURNING id` (di bawah `pg_advisory_xact_lock(hashtext('so:' || workspace_id))`). Bila `RETURNING id` kosong, seluruh baris grup tersebut ditandai `duplikat` (tanpa menulis `sales_order_lines` maupun `stock_movements`, dan tanpa menaikkan `imported_orders`), lalu komit melanjutkan grup `siap` lainnya.
3. **Detektor pembeli tersensor tunggal (`src/lib/sales/censor.ts`):** satu fungsi murni dipakai oleh impor CSV dan `contact_identity.link`. Mendeteksi karakter `*` (termasuk `Bu S***`, `0812****89`) dan pola `x`/`X` berulang (`>= 3` huruf berurutan seperti `xxx`, `0812xxxx89`), sambil meloloskan handle sah bertitik/garis bawah/angka (mis. `budi.santoso_01`). Pembeli tersensor memaksa `buyer_censored = true`, `contact_id = NULL`, dan ditolak di `contact_identities`. **Sesuai urutan bangun (§9):** pada **Komit 2** (`sales_import.commit`), semua pesanan impor dibuat dengan `contact_id = NULL`; pencocokan otomatis `buyer_handle` non-tersensor terhadap `contact_identities` terverifikasi baru diaktifkan pada **Komit 3** setelah tabel `contact_identities` tersedia.
4. **Stok tidak boleh negatif:** baik `sales_order.ship` maupun `sales_import.commit` (mode potong stok) mengunci `products` urut `product_id ASC`, memeriksa saldo bucket/FEFO (§4.2), dan membatalkan seluruh transaksi bila stok kurang.
5. **Siklus hidup baris pesanan (immutabilitas):** pada MVP, `sales_order_lines` **tidak dapat diubah** setelah pesanan dibuat (tidak ada aksi edit baris; `nacel_app` tidak diberi `UPDATE` atas `qty`/`unit_price_idr`/`product_id`). Jika pesanan yang belum dikirim (`shipped_qty = 0`) salah isi, operator membatalkannya (`dibatalkan`, R2) dan membuat pesanan baru. Setelah `shipped_qty > 0`, pembatalan ditolak dan koreksi dilakukan lewat `sales_order.return`.

## 8. Cakupan tes wajib

- **Isolasi lintas workspace (RLS):** setiap tabel (`sales_orders`, `sales_order_lines`, `sales_import_batches`, `sales_import_rows`, `contact_identities`) dan setiap aksi gerbang tidak bisa membaca/mengubah data workspace lain.
- **Konkurensi & versi:** `version` basi ditolak; persetujuan R2 basi (`digantikan`) pada `ship`, `return`, `set_status` (`selesai`/`dibatalkan`), dan `sales_import.commit`; pengiriman paralel (`Promise.allSettled`) pada pesanan/produk yang sama hanya meloloskan satu eksekusi tanpa stok negatif atau deadlock.
- **Perhitungan total & buku stok:** `total_idr` dihitung server (bukan input klien); potong stok FEFO lintas bucket dan bucket eksplisit; penolakan stok negatif; retur parsial vs penuh pada pengiriman multi-bucket memulihkan saldo tiap bucket `(location_id, batch, expires_on)` asal tanpa bocor ke bucket `NULL`; idempotensi `source_key`.
- **Impor laporan:** duplikat lintas rentang tanggal tumpang tindih; komit konkuren dengan duplikat `external_ref` menandai grup bentrok sebagai `duplikat` lewat `ON CONFLICT DO NOTHING` sambil tetap mengimpor grup valid lain; baris tanpa `external_ref` tetap terpisah sebagai `galat` dan tidak pernah digabung atau dikomit; grup duplikat parsial dilewati utuh; grup dengan 1 baris galat ditolak utuh; re-komit batch `selesai` ditolak; kedua mode komit (`menunggu` dan `terkirim_potong_stok`) termasuk rollback stok kurang.
- **Sensor pembeli (`src/lib/sales/censor.test.ts`):** unit test untuk `'Bu S***'`, `'0812****89'`, `'xxx'`, `'0812xxxx89'`, dan handle sah `'budi.santoso_01'`.
- **Tool agen & Hermes:** isolasi workspace, penyensoran PII di `list_sales_orders` & `list_contact_identities`, data lengkap di `get_sales_order`, penolakan `sales_import.create` lewat `submit_proposal`, dan `hermes/tests`.

## 9. Urutan bangun (1 komit per menu)

1. **Komit 1 — Spec & Pesanan (`/penjualan`):** tambah bagian 5.6 + aksi ke `docs/spesifikasi-teknis.md` dan entri `NOTICE`; `migrations/0019_sales_orders.sql`; `src/lib/sales/censor.ts` + unit test; aksi `sales_order.create`, `set_status`, `ship`, `return`; layout `/penjualan/+layout.svelte` + halaman `/penjualan`, `/penjualan/baru`, `/penjualan/[id]`; tes tenancy, FEFO/stok negatif, paralel, retur, R2 stale approval (`contact_id` manual dulu).
2. **Komit 2 — Impor laporan (`/penjualan/impor`):** `migrations/0020_sales_imports.sql` (`sales_import_batches`, `sales_import_rows`, FK `import_batch_id`); parser CSV/TSV murni + pemetaan kolom umum ala InvenTree + pengelompokan grup utuh; aksi `sales_import.create` (user-only), `cancel`, `commit` (dua mode, semua pesanan impor dibuat dengan `contact_id = NULL` dulu); halaman `/penjualan/impor`; tes idempotensi, konflik konkuren `ON CONFLICT DO NOTHING`, grup parsial, kedua mode komit, dan pembeli tersensor.
3. **Komit 3 — Identitas kanal (`/penjualan/identitas`):** `migrations/0021_contact_identities.sql`; aksi `contact_identity.link` & `unlink`; hubungkan pencocokan handle terverifikasi ke `sales_import.commit`; halaman `/penjualan/identitas`; tes tenancy identitas, penolakan sensor, dan auto-link impor.
4. **Komit 4 — Tool agen & plugin Hermes:** tambah `list_sales_orders`, `get_sales_order`, `list_sales_imports`, `list_contact_identities` di `src/lib/server/agent/tools.ts`, blokir `sales_import.create` dari `submit_proposal`, perbarui `hermes/plugins/nacel-tools/__init__.py`, dan tambah cakupan di `tests/tenancy/agent.test.ts` + `hermes/tests`.

## 10. Usulan untuk pemilik (di luar cakupan MVP — belum dibangun)

Item berikut sengaja tidak dimasukkan ke kode MVP karena belum ada repo acuan atau berada di luar cakupan `docs/spesifikasi-teknis.md` / `design/acuan-ui-nasel.md`:

- **Preset kolom tetap per Seller Center (Shopee / Tokopedia / TikTok Shop) & simpan templat pemetaan per kanal:** `design/catatan-review-v2.md:248` mencatat tidak ada repo acuan untuk format kolom baku Seller Center; MVP memakai pemetaan kolom umum ala InvenTree (`DataImportColumnMap`).
- **Entitas pengiriman terpisah (kurir, nomor resi, label kirim):** kolom `Pengiriman` di `SalesOrderTable` InvenTree pada MVP diwakili progres item terkirim (`shipped_qty / qty`) dan log `stock_movements`; pelacakan resi/kurir diusulkan untuk tahap berikutnya.
- **Diskon, ongkir, biaya admin marketplace, dan pajak pada pesanan:** berada di luar cakupan MVP (`total_idr = SUM(ROUND(qty * unit_price_idr))`).
- **Sinkronisasi API resmi marketplace (Shopee Open Platform / TikTok Shop Partner API):** ditunda ke tahap Koneksi/M7 sesuai `design/catatan-review-v2.md:250,264`.
