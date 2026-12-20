# Rancangan modul Kas (MVP minimum)

Dokumen ini menjadi rancangan sebelum implementasi modul Kas (mengisi bagian 5.7 `docs/spesifikasi-teknis.md`), mengacu sumber mengikat `design/acuan-ui-nasel.md` (baris 22, 39, 46, 58) dan `design/catatan-review-v2.md` (catatan 2, 5, 21, 22, 23, 24), serta layar mockup `design/nasel-v2-png-sage/v2-kas*.png`, `m-kas*.png`, dan papan jejak `jejak-acuan-kas-*.png`.

## 1. Repo acuan (untuk `NOTICE`) & batasan lingkup minimum

- **bigcapitalhq/bigcapital (AGPL-3.0, pola saja — tanpa salin kode; folder `ee/` dilarang dan dihindari)** (`https://github.com/bigcapitalhq/bigcapital`):
  - `CashFlow/CashFlowAccounts/components.tsx`, `CashFlow/AccountTransactions/components.tsx`: kartu rekening dengan saldo berjalan, filter `Semua` dan `Belum dikategorikan`, tombol `Uang masuk`, `Uang keluar`, `Impor`, dan `Rekonsiliasi` (`design/acuan-ui-nasel.md:22,39`).
  - `constants/cashflowOptions.tsx` (`getAddMoneyInOptions`, `getAddMoneyOutOptions`) dan `MoneyInDialog/OtherIncome/OtherIncomeFormFields.tsx`: pilihan jenis uang masuk/keluar, isian tanggal, referensi, jumlah, kategori, keterangan (`jejak-acuan-kas-pembukuan-uang-masuk.png`, `jejak-acuan-laporan-uang-keluar.png`).
  - `packages/server/src/modules/BankingCategorize`, `BankingMatching` (non-EE), `Banking/Reconciliation`, `containers/Import`: kategori masuk/keluar, pencocokan manual draf impor, impor CSV mutasi, dan rekonsiliasi e-statement (`design/acuan-ui-nasel.md:58`).
- **InvenTree (MIT, sudah di `NOTICE`)**: status `ColorEnum` dengan label teks dan pola importer CSV/TSV bertahap dengan pemetaan kolom umum.
- **frappe/crm (AGPL-3.0, pola saja — sudah di `NOTICE`)**: daftar kartu mobile `< md`.

**Batasan Kas minimum yang mengikat (`design/acuan-ui-nasel.md:58`):**

1. Kas minimum mencakup: **rekening**, **uang masuk/keluar**, **saldo berjalan**, **kategori**, **impor mutasi**, dan **pencocokan manual / rekonsiliasi**.
2. **Tidak mengklaim pembukuan double-entry penuh**: `Bagan akun`, `Jurnal manual`, `Neraca`, `Buku besar`, `Utang & piutang` penuh, serta laporan `Laba rugi`/`Arus kas` multi-periode masuk §10 Usulan untuk pemilik dan tidak dibangun di modul ini.
3. **Tanpa kolom/label `Metode` (Tunai / Transfer / QRIS / E-wallet)**: ditandai `tanpa repo` di `design/acuan-ui-nasel.md:58` dan `jejak-acuan-kas-pembukuan-uang-masuk.png`, sehingga tidak dibangun di Kas minimum dan masuk §10 Usulan.
4. **Tanpa lencana sumber otomatis (`Email` / `API`)** pada kartu rekening sampai modul **Koneksi** dibuat; jenis saldo `marketplace` di Kas dicatat sebagai rekening manual.

## 2. Urutan menu, rute, dan pembaruan spesifikasi

- Pembaruan `docs/spesifikasi-teknis.md` pada Komit 1: menambahkan bagian **5.7 Kas** sebelum migrasi `0022_cash.sql`.
- Navigasi tab di `src/routes/(app)/kas/+layout.svelte` (`h-11`, pola `/crm` & `/penjualan`):
  1. **Kas & bank** (`/kas`): kartu rekening (`+ Tambah rekening`), saldo saat ini (`terbit`), filter `Semua transaksi` / `Belum dikategorikan (N)`, filter rekening & pencarian, tombol `+ Uang masuk` & `+ Uang keluar`, tabel transaksi dengan `Saldo berjalan`, serta aksi `Kategorikan`, `Cocokkan`, dan `Batalkan`.
  2. **Kategori** (`/kas/kategori`): daftar kategori uang masuk dan uang keluar (`+ Tambah kategori`, `Arsipkan`).
  3. **Impor mutasi** (`/kas/impor`): unggah CSV/TSV mutasi rekening, pemetaan kolom (`Tanggal`, `Keterangan`, `Masuk`/`Keluar` atau `Jumlah`, `Referensi`), pratinjau + deteksi duplikat, komit R2 ke `draf` (belum dikategorikan).
  4. **Rekonsiliasi** (`/kas/rekonsiliasi`): pilih rekening, rentang periode, saldo akhir e-statement, centang transaksi `Terbit` yang cocok, lalu `Selesaikan rekonsiliasi` (hanya aktif saat `Selisih = Rp 0`).

## 3. Model data dan migrasi (`0022`–`0024`)

Semua tabel tenant memakai PK gabungan `(workspace_id, id)`, FK gabungan `(workspace_id, induk_id)`, `ENABLE` + `FORCE ROW LEVEL SECURITY` dengan `(SELECT current_workspace_id())`, `GRANT` kolom sempit untuk `nacel_app`, `status text + CHECK`, serta kolom provenance (`created_by_type`, `created_by_id`, `created_by_proposal_id`).

### 3.1 `cash_accounts`, `cash_categories`, `cash_transactions`, dan view `cash_account_balances` (`0022_cash.sql`)

**`cash_accounts`**

| Kolom                                                 | Tipe & batasan                                                                             |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `id`, `workspace_id`                                  | `uuid`, PK `(workspace_id, id)`                                                            |
| `name`                                                | `text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80)`                          |
| `account_type`                                        | `text NOT NULL CHECK (account_type IN ('kas', 'bank', 'marketplace'))`                     |
| `account_number_last4`                                | `text CHECK (account_number_last4 IS NULL OR account_number_last4 ~ '^[0-9A-Za-z]{2,8}$')` |
| `opening_balance_idr`                                 | `bigint NOT NULL DEFAULT 0 CHECK (opening_balance_idr >= 0)` (tetap setelah dibuat)        |
| `archived_at`                                         | `timestamptz` nullable                                                                     |
| `version`, `created_by_*`, `created_at`, `updated_at` | standar tenant                                                                             |

Indeks unik parsial: `UNIQUE (workspace_id, lower(btrim(name))) WHERE archived_at IS NULL`.

**`cash_categories`**

| Kolom                                                 | Tipe & batasan                                                    |
| ----------------------------------------------------- | ----------------------------------------------------------------- |
| `id`, `workspace_id`                                  | `uuid`, PK `(workspace_id, id)`                                   |
| `name`                                                | `text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60)` |
| `kind`                                                | `text NOT NULL CHECK (kind IN ('masuk', 'keluar'))`               |
| `archived_at`                                         | `timestamptz` nullable                                            |
| `version`, `created_by_*`, `created_at`, `updated_at` | standar tenant                                                    |

Indeks & batasan tambahan:

- `UNIQUE (workspace_id, id, kind)` agar `cash_transactions` dapat mengikat `category_id` + `direction` lewat FK gabungan `MATCH SIMPLE`.
- `CREATE UNIQUE INDEX cash_categories_kind_name_key ON cash_categories (workspace_id, kind, lower(btrim(name))) WHERE archived_at IS NULL`.

**`cash_transactions`** (nominal, rekening, arah, dan tanggal tidak diubah setelah dibuat; koreksi dilakukan lewat `Batalkan` + catat baru)

| Kolom                                                 | Tipe & batasan                                                                                                                                                              |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `workspace_id`                                  | `uuid`, PK `(workspace_id, id)`                                                                                                                                             |
| `seq`, `number`                                       | `integer NOT NULL CHECK (seq > 0)`, `text NOT NULL` (`KAS-0001`), `UNIQUE (workspace_id, seq)`; dikunci `pg_advisory_xact_lock(hashtext('kas:' \|\| workspace_id))`         |
| `account_id`                                          | `uuid NOT NULL`, FK `(workspace_id, account_id)` → `cash_accounts`                                                                                                          |
| `category_id`                                         | `uuid` nullable, FK `(workspace_id, category_id, direction)` → `cash_categories (workspace_id, id, kind)`                                                                   |
| `direction`                                           | `text NOT NULL CHECK (direction IN ('masuk', 'keluar'))`                                                                                                                    |
| `trx_kind`                                            | `text NOT NULL CHECK (trx_kind IN ('pendapatan_lain', 'setoran_pemilik', 'pembayaran_pelanggan', 'beban_lain', 'penarikan_pemilik', 'pembayaran_pemasok', 'impor_mutasi'))` |
| `amount_idr`                                          | `bigint NOT NULL CHECK (amount_idr > 0)`                                                                                                                                    |
| `trx_date`                                            | `date NOT NULL DEFAULT CURRENT_DATE`                                                                                                                                        |
| `external_ref`                                        | `text CHECK (external_ref IS NULL OR char_length(btrim(external_ref)) BETWEEN 1 AND 120)`                                                                                   |
| `description`                                         | `text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 300)`                                                                                                   |
| `status`                                              | `text NOT NULL DEFAULT 'terbit' CHECK (status IN ('draf', 'terbit', 'dicocokkan', 'dibatalkan'))`                                                                           |
| `matched_transaction_id`                              | `uuid` nullable, FK `(workspace_id, matched_transaction_id)` → `cash_transactions`, `CHECK (matched_transaction_id IS DISTINCT FROM id)`                                    |
| `sales_order_id`                                      | `uuid` nullable, FK `(workspace_id, sales_order_id)` → `sales_orders`                                                                                                       |
| `purchase_order_id`                                   | `uuid` nullable, FK `(workspace_id, purchase_order_id)` → `purchase_orders`                                                                                                 |
| `import_batch_id`                                     | `uuid` nullable (ditambah di `0023`)                                                                                                                                        |
| `dedup_key`                                           | `text` nullable (`^[0-9a-f]{64}$`, ditambah di `0023`)                                                                                                                      |
| `reconciliation_id`                                   | `uuid` nullable (ditambah di `0024`)                                                                                                                                        |
| `reconciled_at`                                       | `timestamptz` nullable (ditambah di `0024`)                                                                                                                                 |
| `version`, `created_by_*`, `created_at`, `updated_at` | standar tenant                                                                                                                                                              |

Invarian `CHECK` tambahan pada `cash_transactions`:

- `CHECK ((direction = 'masuk' AND trx_kind IN ('pendapatan_lain', 'setoran_pemilik', 'pembayaran_pelanggan', 'impor_mutasi')) OR (direction = 'keluar' AND trx_kind IN ('beban_lain', 'penarikan_pemilik', 'pembayaran_pemasok', 'impor_mutasi')))`
- `CHECK (status <> 'dicocokkan' OR matched_transaction_id IS NOT NULL)`
- `UNIQUE (workspace_id, id, account_id)` agar tabel rekonsiliasi dapat mengikat kesesuaian rekening lewat FK gabungan.

`GRANT` `nacel_app`:

- `cash_accounts`: `SELECT, INSERT`, `UPDATE (name, account_number_last4, archived_at, version, updated_at)`.
- `cash_categories`: `SELECT, INSERT`, `UPDATE (name, archived_at, version, updated_at)`.
- `cash_transactions`: `SELECT, INSERT`, `UPDATE (category_id, trx_kind, status, matched_transaction_id, sales_order_id, purchase_order_id, version, updated_at)` (diperluas di `0024` dengan `reconciliation_id, reconciled_at`).

**View `cash_account_balances` (`WITH (security_invoker = true)`)**:

- Mengagregasi `cash_accounts` (di-`GROUP BY workspace_id, id`) dengan `cash_transactions`:
  - `posted_in_idr` = jumlah `amount_idr` di mana `status = 'terbit' AND direction = 'masuk'`
  - `posted_out_idr` = jumlah `amount_idr` di mana `status = 'terbit' AND direction = 'keluar'`
  - `balance_idr` = `opening_balance_idr + posted_in_idr - posted_out_idr`
  - `uncategorized_count` = jumlah baris `status = 'draf'`
- Transaksi `draf`, `dicocokkan`, dan `dibatalkan` **tidak mengubah** `balance_idr`. Saldo keluar diizinkan membuat saldo sementara negatif (seperti catatan rekening bank sebelum saldo awal/setoran dicatat) dan ditampilkan jelas sebagai saldo negatif, bukan memblokir pencatatan.

### 3.2 `cash_import_batches` & `cash_import_rows` (`0023_cash_imports.sql`)

**`cash_import_batches`**

| Kolom                                                                      | Tipe & batasan                                                                     |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `id`, `workspace_id`                                                       | `uuid`, PK `(workspace_id, id)`                                                    |
| `account_id`                                                               | `uuid NOT NULL`, FK `(workspace_id, account_id)` → `cash_accounts`                 |
| `file_name`                                                                | `text NOT NULL CHECK (char_length(btrim(file_name)) BETWEEN 1 AND 200)`            |
| `file_sha256`                                                              | `text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$')`                             |
| `status`                                                                   | `text NOT NULL DEFAULT 'draf' CHECK (status IN ('draf', 'selesai', 'dibatalkan'))` |
| `total_rows`, `valid_rows`, `skipped_rows`, `error_rows`, `imported_count` | `integer NOT NULL DEFAULT 0 CHECK (... >= 0)`                                      |
| `version`, `created_by_*`, `created_at`, `updated_at`                      | standar tenant                                                                     |

Indeks unik parsial: `UNIQUE (workspace_id, account_id, file_sha256) WHERE status <> 'dibatalkan'`.

**`cash_import_rows`**

| Kolom                         | Tipe & batasan                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------- |
| `id`, `workspace_id`          | `uuid`, PK `(workspace_id, id)`                                                  |
| `batch_id`                    | `uuid NOT NULL`, FK `(workspace_id, batch_id)` → `cash_import_batches`           |
| `row_no`                      | `integer NOT NULL CHECK (row_no > 0)`, `UNIQUE (workspace_id, batch_id, row_no)` |
| `trx_date`                    | `date` nullable                                                                  |
| `direction`                   | `text CHECK (direction IS NULL OR direction IN ('masuk', 'keluar'))`             |
| `amount_idr`                  | `bigint CHECK (amount_idr IS NULL OR amount_idr > 0)`                            |
| `external_ref`, `description` | `text` nullable                                                                  |
| `dedup_key`                   | `text CHECK (dedup_key IS NULL OR dedup_key ~ '^[0-9a-f]{64}$')`                 |
| `row_status`                  | `text NOT NULL CHECK (row_status IN ('siap', 'duplikat', 'galat', 'diimpor'))`   |
| `error_reason`                | `text` nullable                                                                  |

Tambahan pada `cash_transactions`:

- `import_batch_id` FK `(workspace_id, import_batch_id)` → `cash_import_batches`
- `dedup_key text CHECK (dedup_key IS NULL OR dedup_key ~ '^[0-9a-f]{64}$')`
- `CREATE UNIQUE INDEX cash_transactions_dedup_key ON cash_transactions (workspace_id, account_id, dedup_key) WHERE dedup_key IS NOT NULL AND status <> 'dibatalkan'`.

`GRANT` `nacel_app` (`0023_cash_imports.sql`):

- `cash_import_batches`: `SELECT, INSERT`, `UPDATE (status, valid_rows, skipped_rows, error_rows, imported_count, version, updated_at)`.
- `cash_import_rows`: `SELECT, INSERT`, `UPDATE (row_status, error_reason)`.

### 3.3 `cash_reconciliations` & `cash_reconciliation_items` (`0024_cash_reconciliations.sql`)

**`cash_reconciliations`**

| Kolom                                                 | Tipe & batasan                                                                     |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `id`, `workspace_id`                                  | `uuid`, PK `(workspace_id, id)`                                                    |
| `account_id`                                          | `uuid NOT NULL`, FK `(workspace_id, account_id)` → `cash_accounts`                 |
| `period_start`, `period_end`                          | `date NOT NULL`, `CHECK (period_end >= period_start)`                              |
| `statement_ending_balance_idr`                        | `bigint NOT NULL`                                                                  |
| `book_ending_balance_idr`                             | `bigint` nullable (diisi snapshot saat selesai)                                    |
| `status`                                              | `text NOT NULL DEFAULT 'draf' CHECK (status IN ('draf', 'selesai', 'dibatalkan'))` |
| `completed_at`                                        | `timestamptz` nullable                                                             |
| `version`, `created_by_*`, `created_at`, `updated_at` | standar tenant                                                                     |

Indeks unik & batasan tambahan:

- `UNIQUE (workspace_id, id, account_id)` untuk pengikatan rekening lintas tabel.
- `CREATE UNIQUE INDEX cash_reconciliations_open_account_key ON cash_reconciliations (workspace_id, account_id) WHERE status = 'draf'` (satu draf rekonsiliasi aktif per rekening).

**`cash_reconciliation_items`**

| Kolom                                                                                                      | Tipe & batasan                                                          |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `workspace_id`, `reconciliation_id`, `transaction_id`, `account_id`                                        | `uuid NOT NULL`, PK `(workspace_id, reconciliation_id, transaction_id)` |
| FK `(workspace_id, reconciliation_id, account_id)` → `cash_reconciliations (workspace_id, id, account_id)` | menjamin item milik sesi dan rekening yang sama                         |
| FK `(workspace_id, transaction_id, account_id)` → `cash_transactions (workspace_id, id, account_id)`       | menolak transaksi rekening lain di level basis data                     |

Tambahan pada `cash_transactions`:

- `reconciliation_id uuid` nullable, FK `(workspace_id, reconciliation_id, account_id)` → `cash_reconciliations (workspace_id, id, account_id)` (`MATCH SIMPLE`)
- `reconciled_at timestamptz`
- `CHECK (reconciliation_id IS NULL OR status = 'terbit')`

`GRANT` `nacel_app` (`0024_cash_reconciliations.sql`):

- `cash_reconciliations`: `SELECT, INSERT`, `UPDATE (status, book_ending_balance_idr, completed_at, version, updated_at)`.
- `cash_reconciliation_items`: `SELECT, INSERT, DELETE`.
- `cash_transactions`: tambahan `UPDATE (reconciliation_id, reconciled_at)`.

## 4. Registri aksi gerbang (`registry.ts`)

| Aksi                            | Kelas           | target `base_versions`                                                          | Aturan & efek                                                                                                                                                                                                                                                  |
| ------------------------------- | --------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cash_account.create`           | R1              | —                                                                               | Membuat rekening `kas` / `bank` / `marketplace` dengan `opening_balance_idr`.                                                                                                                                                                                  |
| `cash_account.archive`          | R1              | `cash_accounts`                                                                 | Menandai `archived_at` (saldo & histori tetap utuh; ditolak bila ada draf rekonsiliasi aktif).                                                                                                                                                                 |
| `cash_category.create`          | R1              | —                                                                               | Membuat kategori `masuk` atau `keluar`.                                                                                                                                                                                                                        |
| `cash_category.archive`         | R1              | `cash_categories`                                                               | Menandai `archived_at` (transaksi lama tetap mempertahankan tautan kategori).                                                                                                                                                                                  |
| `cash_transaction.create_draft` | R1              | `cash_accounts`                                                                 | Mencatat `draf` (belum dikategorikan, tidak mengubah saldo).                                                                                                                                                                                                   |
| `cash_transaction.record_in`    | **R2**          | `cash_accounts`                                                                 | Mencatat uang masuk `terbit` (mengubah saldo); operator UI jalan langsung, agen menunggu persetujuan.                                                                                                                                                          |
| `cash_transaction.record_out`   | **R2**          | `cash_accounts`                                                                 | Mencatat uang keluar `terbit` (mengubah saldo); operator UI jalan langsung, agen menunggu persetujuan.                                                                                                                                                         |
| `cash_transaction.categorize`   | **R2**          | `cash_transactions`, `cash_categories` (+ `cash_accounts`)                      | Mengubah `draf` → `terbit` dengan `categoryId` (dan opsional `salesOrderId`/`purchaseOrderId`), memengaruhi saldo.                                                                                                                                             |
| `cash_transaction.match`        | **R2**          | `cash_transactions` (draf & target `terbit`)                                    | Mencocokkan `draf` ke transaksi `terbit` yang sudah ada (arah, rekening, dan nominal harus sama), mengubah draf → `dicocokkan` agar tidak terhitung ganda.                                                                                                     |
| `cash_transaction.void`         | **R2**          | `cash_transactions`, `cash_accounts`                                            | Mengubah `draf` / `terbit` → `dibatalkan` (ditolak bila sudah `reconciliation_id IS NOT NULL` atau `dibatalkan` atau sudah dirujuk transaksi `dicocokkan`).                                                                                                    |
| `cash_import.create`            | R1 (`userOnly`) | `cash_accounts`                                                                 | Unggah & klasifikasi CSV/TSV mutasi rekening oleh operator UI (`batch` berstatus `draf`).                                                                                                                                                                      |
| `cash_import.cancel`            | R1              | `cash_import_batches`                                                           | Mengubah `draf` → `dibatalkan` (membebaskan `file_sha256`).                                                                                                                                                                                                    |
| `cash_import.commit`            | **R2**          | `cash_import_batches`, `cash_accounts`                                          | Menyisipkan baris `siap` ke `cash_transactions` berstatus `draf` secara konflik-aman (`ON CONFLICT DO NOTHING`).                                                                                                                                               |
| `cash_reconciliation.start`     | R1              | `cash_accounts`                                                                 | Memulai draf rekonsiliasi untuk satu rekening, periode, dan `statement_ending_balance_idr`.                                                                                                                                                                    |
| `cash_reconciliation.toggle`    | R1              | `cash_reconciliations`, `cash_transactions`                                     | Menambah/menghapus baris `cash_reconciliation_items` untuk transaksi `terbit` dengan `trx.account_id === rec.account_id`, `reconciliation_id IS NULL`, dan `trx_date <= period_end` pada draf aktif, serta menaikkan `cash_reconciliations.version`.           |
| `cash_reconciliation.cancel`    | R1              | `cash_reconciliations`                                                          | Menandai draf rekonsiliasi `dibatalkan` dan menaikkan `cash_reconciliations.version`.                                                                                                                                                                          |
| `cash_reconciliation.complete`  | **R2**          | `cash_reconciliations`, `cash_accounts`, seluruh `cash_transactions` tercentang | Mengunci rekening, sesi, dan transaksi terpilih (`account_id` harus sama, `FOR UPDATE`); memvalidasi `selisih === 0`; menandai transaksi `reconciliation_id`, menaikkan versi rekening, sesi, dan seluruh transaksi terpilih, status rekonsiliasi → `selesai`. |

**R3 (tetap dilarang, tanpa handler):** `payment.transfer`, `payment.refund`, `payout.release`, transfer antar-rekening otomatis/eksternal, dan hapus permanen rekening/transaksi.

## 5. Tool baca agen (`tools.ts`) & plugin Hermes (`nacel-tools`)

- `list_cash_accounts({})`: daftar rekening aktif beserta `openingBalanceIdr`, `balanceIdr` (`terbit` saja), dan `uncategorizedCount`.
- `list_cash_transactions({ accountId?, status?, direction?, search?, limit? })`: daftar transaksi terbaru (`id`, `number`, `accountId`, `accountName`, `trxDate`, `direction`, `trxKind`, `categoryName`, `externalRef` & `description` dipangkas `clip`, `amountIdr`, `status`, `reconciled`).
- `list_cash_categories({ kind? })`: daftar kategori `masuk` / `keluar` aktif.
- `list_cash_reconciliations({ accountId?, limit? })`: daftar sesi rekonsiliasi dan statusnya.
- `submit_proposal`: memperbarui daftar aksi R1/R2 Kas pada `hermes/plugins/nacel-tools/__init__.py` (tanpa `cash_import.create`).

## 6. Sketsa UI & aturan mobile (375px-first)

### 6.1 Komponen & aturan mobile

- Memakai hanya komponen repo yang ada (`ModulePage`, `ActionSheet`, `ActionForm`, `Field`, `Select`, `SavedNotice`, `Button`, `Input`, `Textarea`, `Separator`, bilah tab `<nav>` pola `/crm` & `/penjualan`).
- Breakpoint tunggal `md` (768px); semua tabel `> 4` kolom menjadi daftar kartu `< md` (3 kolom kunci + status, min `text-xs`, tombol/tab min `h-11`, input mobile `text-base`).
- Status menggunakan label teks + token `ColorEnum` (`Terbit` hijau/success, `Belum dikategorikan`/`Draf` kuning/warning, `Cocok`/`Dicocokkan` netral/secondary, `Dibatalkan` merah/danger).

### 6.2 `/kas` — Kas & bank (Komit 1)

```text
[Tab: Kas & bank* | Kategori | Impor mutasi | Rekonsiliasi]
------------------------------------------------------------------------------
Kas & bank             [+ Tambah rekening] [+ Uang keluar] [+ Uang masuk]
Rekening kas dan bank, uang masuk, uang keluar, dan pencocokan manual.
------------------------------------------------------------------------------
Kartu rekening (scroll horizontal / grid):
[BCA · 1234 (Bank) | Rp 41.820.000]  [Kas toko (Kas) | Rp 2.350.000]  ...
------------------------------------------------------------------------------
Filter: [Semua transaksi] [Belum dikategorikan (N)]  [Rekening: Semua v] [Cari]
------------------------------------------------------------------------------
Desktop (md+, 8 kolom):
| Tanggal | No. & Jenis | Kategori / Keterangan | Status | Masuk | Keluar | Saldo berjalan | Aksi |

Mobile (< md, daftar kartu — 3 kolom kunci + status):
+------------------------------------------+
| TRF DARI DEWI A              [Draf]      |
| BCA · 1234 · 18 Des        + Rp 214.000  |
| [Kategorikan] [Cocokkan]     [Batalkan]  |
+------------------------------------------+
Kolom yang disembunyikan ke rincian kartu/sheet di mobile (< md):
No. transaksi, Jenis transaksi, Referensi eksternal, Saldo berjalan (saldo total tetap di kartu rekening).

Keadaan kosong (ModulePage):
"Belum ada rekening kas" — tombol utama [+ Tambah rekening]; jika ada rekening tapi tanpa transaksi: [+ Uang masuk] + [Impor mutasi].
```

| Bagian layar                                                                                                                                                | Jejak acuan                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Tab & kartu rekening dengan saldo                                                                                                                           | `design/acuan-ui-nasel.md:22,39` (`Bigcapital CashFlow/CashFlowAccounts`)                                             |
| Tombol `+ Uang masuk`, `+ Uang keluar`, `Impor`, `Rekonsiliasi`                                                                                             | `design/acuan-ui-nasel.md:39` (`Bigcapital AccountTransactions`)                                                      |
| Kolom tabel (`Tanggal`, `Jenis`, `No.`, `Keterangan`, `Status`, `Masuk`, `Keluar`, `Saldo berjalan`)                                                        | `design/acuan-ui-nasel.md:22` & `jejak-acuan-kas-pembukuan-uang-masuk.png`                                            |
| Tab `Belum dikategorikan` + aksi `Kategorikan` / `Cocokkan`                                                                                                 | `design/acuan-ui-nasel.md:39,58` (`Bigcapital BankingCategorize`, `BankingMatching`)                                  |
| Jenis `Uang masuk` (`Pendapatan lain`, `Setoran pemilik`, `Pembayaran pelanggan`) & `Uang keluar` (`Beban lain`, `Penarikan pemilik`, `Pembayaran pemasok`) | `jejak-acuan-kas-pembukuan-uang-masuk.png` & `jejak-acuan-laporan-uang-keluar.png` (`Bigcapital cashflowOptions.tsx`) |
| Daftar kartu mobile (`< md`)                                                                                                                                | `design/nasel-v2-png-sage/m-kas.png` & `frappe/crm`                                                                   |

### 6.3 `/kas/kategori` — Kategori kas (Komit 1)

```text
[Tab: Kas & bank | Kategori* | Impor mutasi | Rekonsiliasi]
------------------------------------------------------------------------------
Kategori kas                                               [+ Tambah kategori]
Kelompok pemasukan dan pengeluaran untuk pencatatan kas.
------------------------------------------------------------------------------
Desktop (md+, 4 kolom — muat di mobile tanpa kolom tersembunyi):
| Nama kategori | Jenis (Masuk / Keluar) | Status | Aksi (Arsipkan) |

Keadaan kosong (ModulePage):
"Belum ada kategori" — tombol utama [+ Tambah kategori].
```

### 6.4 `/kas/impor` — Impor mutasi CSV (Komit 2)

```text
[Tab: Kas & bank | Kategori | Impor mutasi* | Rekonsiliasi]
------------------------------------------------------------------------------
Impor mutasi rekening
Unggah CSV/TSV mutasi rekening, petakan kolom, dan simpan ke Belum dikategorikan.
------------------------------------------------------------------------------
1. Pilih rekening & unggah CSV/TSV -> 2. Petakan kolom -> 3. Pratinjau & Komit (R2 -> draf)
Catatan desktop (< md): "Untuk file dengan banyak kolom, menyusun pemetaan paling nyaman di layar desktop."
------------------------------------------------------------------------------
Pratinjau Desktop (md+, 5 kolom):
| Baris | Tanggal | Keterangan | Masuk / Keluar | Status (Siap/Duplikat/Galat) |

Mobile (< md, daftar kartu — 3 kolom kunci + status):
+------------------------------------------+
| Baris 1 · 18 Des                  [Siap] |
| TRF DARI DEWI A              + Rp 214.000|
+------------------------------------------+
Kolom yang disembunyikan ke rincian baris/desktop di mobile (< md): Referensi eksternal, keterangan alasan duplikat penuh (ditampilkan ringkas per kartu bila galat).
```

### 6.5 `/kas/rekonsiliasi` — Rekonsiliasi manual e-statement (Komit 3)

```text
[Tab: Kas & bank | Kategori | Impor mutasi | Rekonsiliasi*]
------------------------------------------------------------------------------
Rekonsiliasi manual                        [Mulai sesi] / [Batal sesi] [Selesaikan rekonsiliasi*]
Cocokkan transaksi terbit dengan saldo akhir e-statement.
(*Tombol Selesaikan rekonsiliasi nonaktif bila Selisih != Rp 0)
------------------------------------------------------------------------------
4 Kartu Ringkasan (2x2 di mobile, 4 col di md+):
[Saldo e-statement] [Saldo cocok Nacel] [Selisih (merah jika != 0)] [Cocok: X dari Y]
------------------------------------------------------------------------------
Daftar transaksi terbit periode rekening (4 kolom — tidak ada yang kolaps):
| Centang | Tanggal & No. | Keterangan | Nominal (+/-) |
```

| Bagian layar                                                                                                                          | Jejak acuan                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Alur 3 langkah impor CSV + pemetaan kolom umum                                                                                        | `Bigcapital containers/Import` & `src/routes/(app)/penjualan/impor`         |
| Kartu `Saldo e-statement`, `Saldo di Nacel`, `Selisih`, daftar cocok + tombol `Selesaikan rekonsiliasi` nonaktif saat `selisih !== 0` | `Bigcapital Banking/Reconciliation` (`design/catatan-review-v2.md:420,439`) |

## 7. Aturan domain & pencegahan balapan

1. **Saldo berjalan (`Saldo berjalan`)**: dihitung di server atas semua transaksi `status = 'terbit'` suatu rekening urut `(trx_date ASC, seq ASC, id ASC)` dimulai dari `opening_balance_idr` (atau membatasi query per rekening terpilih dan mengagregasi saldo sebelum halaman jika memakai limit 200 transaksi terbaru).
2. **Pencocokan manual (`cash_transaction.match`)**:
   - Hanya mengizinkan `draf` dicocokkan ke transaksi `terbit` (bukan `draf`/`dicocokkan`/`dibatalkan`) pada `account_id` yang sama, `direction` yang sama, dan `amount_idr` yang persis sama.
   - `draf` berubah menjadi `status = 'dicocokkan'` dengan `matched_transaction_id = target.id` sehingga nominal tidak pernah dihitung ganda ke saldo.
3. **Pembatalan (`cash_transaction.void`)**:
   - Mengubah `draf` / `terbit` menjadi `status = 'dibatalkan'` (menghapus baris dari `cash_reconciliation_items` draf bila sedang tercentang).
   - Ditolak bila `reconciliation_id IS NOT NULL` (sudah direkonsiliasi final) atau bila ada transaksi lain yang berstatus `dicocokkan` dan merujuknya (`matched_transaction_id = id`).
4. **Impor CSV atomik (`cash_import.commit`)**:
   - `dedup_key = sha256(accountId | trxDate | direction | amountIdr | normalizedDesc | occurrenceInDay)` supaya dua mutasi identik pada hari yang sama di **satu** file tetap terimpor, namun impor ulang rentang tanggal bertumpuk mendeteksi baris yang sudah ada.
   - Memakai `INSERT INTO cash_transactions (...) ON CONFLICT (workspace_id, account_id, dedup_key) WHERE dedup_key IS NOT NULL AND status <> 'dibatalkan' DO NOTHING RETURNING id` agar baris konflik hanya menandai baris impor `duplikat` tanpa menggagalkan batch lain.
5. **Rekonsiliasi aman terhadap rekening silang & perubahan bersamaan**:
   - Kedua handler (`cash_reconciliation.toggle` dan `cash_reconciliation.complete`) wajib memastikan `trx.account_id === rec.account_id`, `trx.status === 'terbit'`, `trx.reconciliation_id IS NULL`, dan `trx.trx_date <= rec.period_end`; selain itu FK gabungan `(workspace_id, reconciliation_id/transaction_id, account_id)` di `cash_reconciliation_items` dan `cash_transactions` menolak pencampuran rekening di tingkat Postgres.
   - `opening_reconciled_balance_idr` = `opening_balance_idr + SUM(masuk - keluar)` dari transaksi `terbit` yang **sudah** berstatus `reconciliation_id IS NOT NULL` dengan `trx_date <= period_end`.
   - `checked_net_idr` = `SUM(masuk - keluar)` dari transaksi tercentang di `cash_reconciliation_items` (`account_id` sama, `status = 'terbit'`, `reconciliation_id IS NULL`, `trx_date <= period_end`).
   - `selisih = statement_ending_balance_idr - (opening_reconciled_balance_idr + checked_net_idr)`.
   - `cash_reconciliation.complete` (R2) mengikat `resolveBaseTargets` ke `cash_reconciliations`, `cash_accounts`, dan seluruh `cash_transactions` tercentang, serta menguji ulang `selisih === 0` di dalam transaksi ber-lock `FOR UPDATE`.
6. **Aturan kenaikan `version` & urutan penguncian (`FOR UPDATE`) untuk kesegaran persetujuan R2**:
   - **Kenaikan `cash_accounts.version` (`version = version + 1, updated_at = now()`):** wajib dijalankan oleh `cash_account.archive`, `cash_transaction.create_draft`, `cash_transaction.record_in`, `cash_transaction.record_out`, `cash_transaction.categorize`, `cash_transaction.match`, `cash_transaction.void`, `cash_import.commit` (saat `>= 1` baris disisipkan), dan `cash_reconciliation.complete`. Dengan demikian, setiap mutasi baru, kategorisasi, impor, atau pembatalan pada rekening otomatis membuat usulan R2 `cash_reconciliation.complete` yang menunggu menjadi `digantikan`.
   - **Kenaikan `cash_reconciliations.version`:** wajib dijalankan oleh `cash_reconciliation.toggle`, `cash_reconciliation.cancel`, dan `cash_reconciliation.complete` sehingga perubahan centangan item menggugurkan usulan R2 `complete` yang menunggu.
   - **Kenaikan `cash_transactions.version`:** wajib dijalankan oleh `cash_transaction.categorize`, `cash_transaction.match`, `cash_transaction.void`, dan `cash_reconciliation.complete` (untuk setiap baris yang dicap `reconciliation_id`).
   - **Urutan penguncian deterministik (`FOR UPDATE`)** di semua handler Kas untuk mencegah deadlock:
     1. `cash_accounts` (urut `id ASC`)
     2. `cash_reconciliations` (urut `id ASC`)
     3. `cash_transactions` (urut `id ASC`)
     4. `cash_categories` / `cash_import_batches` (urut `id ASC`)
     5. `pg_advisory_xact_lock(hashtext('kas:' || workspace_id))` (khusus handler pembuat `KAS-0001`).

## 8. Strategi pengujian

1. **Tenant isolation & view `security_invoker` (`tests/tenancy/cash.test.ts`)**: dua workspace berbeda tidak saling melihat akun/kategori/transaksi/`cash_account_balances`; FK silang workspace (`account_id`, `category_id`, `sales_order_id`, `purchase_order_id`) ditolak DB; mismatch arah kategori (`masuk` vs `keluar`) ditolak FK gabungan DB.
2. **Stale version & invarian saldo (`tests/tenancy/cash.test.ts`)**: R2 `categorize`/`match`/`void` dengan versi usulan basi menjadi `digantikan`; `draf`/`dicocokkan`/`dibatalkan` tidak mengubah `cash_account_balances`; `void` pada transaksi terekonsiliasi ditolak.
3. **Impor & konkurensi (`tests/tenancy/cash-import.test.ts`)**: deteksi duplikat intra/inter-batch, penolakan nominal `<= 0`/tanggal tidak valid, komit paralel dengan konflik `dedup_key` tetap mengimpor grup non-duplikat, `cash_import.create` ditolak bila dikirim agen (`userOnly`).
4. **Rekonsiliasi (`tests/tenancy/cash-reconciliation.test.ts`)**: penolakan pencocokan transaksi dari rekening lain (baik lewat handler `toggle`/`complete` maupun FK gabungan DB), tolak `complete` saat `selisih !== 0`, dan R2 `complete` menjadi `digantikan` bila ada transaksi tercentang diubah/di-void, ada transaksi baru masuk (`record_in`/`categorize`/`import.commit` ke `cash_accounts`), atau item di-`toggle` saat menunggu persetujuan.
5. **Agent tool & Hermes (`tests/tenancy/agent.test.ts`, `hermes/tests/test_nacel_tools.py`)**: isolasi tenant semua tool baca Kas, clipping keterangan/referensi, penolakan `cash_import.create` oleh agen, R2 proposal untuk `record_in`/`record_out`/`categorize`/`match`/`complete`.

## 9. Rencana komit per menu

1. **Komit 1 — Rekening, Kategori, Uang masuk/keluar & Belum dikategorikan**: `docs/spesifikasi-teknis.md` (§5.7), `NOTICE` (Bigcapital non-EE), `migrations/0022_cash.sql`, `src/lib/cash/*`, `src/lib/server/cash/*`, `registry.ts`, rute `/kas` & `/kas/kategori`, `tests/tenancy/cash.test.ts`.
2. **Komit 2 — Impor mutasi**: `migrations/0023_cash_imports.sql`, parser & klasifikasi impor CSV/TSV, `cash_import.*`, rute `/kas/impor`, `tests/tenancy/cash-import.test.ts`.
3. **Komit 3 — Rekonsiliasi manual**: `migrations/0024_cash_reconciliations.sql`, `cash_reconciliation.*`, rute `/kas/rekonsiliasi`, `tests/tenancy/cash-reconciliation.test.ts`.
4. **Komit 4 — Tool baca agen & plugin Hermes**: `src/lib/server/agent/tools.ts`, `hermes/plugins/nacel-tools/__init__.py`, `plugin.yaml`, `hermes/tests/test_nacel_tools.py`, `tests/tenancy/agent.test.ts`.

## 10. Usulan untuk pemilik (di luar Kas minimum, tidak dibuat di kode)

1. **Label metode pembayaran (`Tunai`, `Transfer`, `QRIS`, `E-wallet`)**: ditandai `tanpa repo` (`design/acuan-ui-nasel.md:58`); dikeluarkan dari Kas minimum sesuai arahan agar tidak mengarang fitur tanpa acuan repo.
2. **Pembukuan double-entry penuh (`Bagan akun`, `Jurnal manual`, `Neraca`, `Buku besar`)**: acuan Bigcapital `Accounts`, `ManualJournals`, `BalanceSheet`, `GeneralLedger` tersedia di non-EE; diusulkan untuk fase setelah Kas minimum.
3. **Utang & piutang (`Bills`, `SaleInvoices`, `APAgingSummary`, `ARAgingSummary`) serta Laporan `Laba rugi` & `Arus kas` multi-periode + Ekspor**: acuan Bigcapital tersedia di non-EE; ditunda setelah Kas minimum.
4. **Transfer antar-rekening internal** sebagai satu aksi berpasangan (`keluar` + `masuk` serentak): saat ini pencatatan dilakukan manual lewat dua entri (`Uang keluar` + `Uang masuk`) agar R3 `payment.transfer` tetap tegas tanpa abu-abu.
5. **Lencana sumber otomatis (`Email` / `API`) dan aturan kategorisasi otomatis (`Banking/Rules`)**: bagian dari modul **Koneksi** dan penyempurnaan pasca-Kas minimum.
