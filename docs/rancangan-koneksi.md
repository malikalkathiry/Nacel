# Rancangan modul Koneksi (MVP)

Dokumen ini menjadi rancangan sebelum implementasi modul **Koneksi** (bagian 7.4 `docs/spesifikasi-teknis.md`), mengacu `design/acuan-ui-nasel.md`, `design/catatan-review-v2.md` (catatan 2, 3, 11, 16, 23, 25), serta layar `design/nasel-v2-png-sage/v2-koneksi.png`, `m-koneksi.png`, `v2-koneksi-mutasi-email.png`, dan `jejak-acuan-koneksi-mutasi-email.png`.

## 1. Repo acuan (untuk `NOTICE`) & celah tanpa repo

- **timgit/pg-boss (MIT, sudah di `NOTICE`)**: antrean worker di VPS instabox yang melaporkan status ke Postgres (`worker/index.ts`).
- **InvenTree (MIT, sudah di `NOTICE`)**: status `ColorEnum` berlabel teks (`secondary`/`primary`/`warning`/`success`/`danger`) dan jalur importer Seller Center CSV (`/penjualan/impor`) sebagai jalur utama marketplace v1.
- **bigcapitalhq/bigcapital (AGPL-3.0, pola saja, non-EE — sudah di `NOTICE`)**: jalur impor mutasi kas CSV (`/kas/impor`).
- **gitroomhq/postiz-app (AGPL-3.0, pola saja — tanpa salin kode)**: pola status kanal media sosial resmi (`aktif`, `nonaktif`, `refreshNeeded`, `isBetweenSteps`) yang diringkas dari modul Medsos (`design/acuan-ui-nasel.md:37,57`, `jejak-acuan-koneksi-mutasi-email.png`).

**Celah tanpa repo & pembatasan MVP (wajib jujur, tanpa kredensial atau efek keluar nyata):**

1. **Detak jantung worker & Hermes (`docs/spesifikasi-teknis.md:326`, `design/catatan-review-v2.md:671`):** celah tanpa repo; dibangun tipis memakai tabel non-tenant `worker_heartbeats` dan fungsi `SECURITY DEFINER` milik `nacel_gate` mengikuti pola `agent_runtime` (`migrations/0004_agent.sql`).
2. **Aturan sumber mutasi bank per rekening (`jejak-acuan-koneksi-mutasi-email.png` baris 1, 3, 4):** aturan Nacel — operator dapat mencatat preferensi aturan pembaca email mutasi (`sender_filter`, tanggal mulai `effective_from`, rekening `cash_accounts`), **tanpa menyimpan kata sandi IMAP, refresh token Gmail, atau kredensial bank nyata**, dan **tanpa melakukan pembacaan IMAP keluar saat MVP** (status jujur: `Menunggu konfigurasi server IMAP`).
3. **Integrasi luar yang ditunda ke §10 Usulan untuk pemilik:** transport IMAP aktif (`bcrisp4/imap-mcp`), parser e-statement PDF (`fahmifan/bank-statement-parser-id`), API resmi Shopee/TikTok Shop (`congminh1254/shopee-sdk`, `tiktok/ttspc-server-sample`), otomasi browser medsos (`microsoft/playwright-mcp` — ditandai nonaktif + kotak peringatan risiko), dan konektor riset pasar.
4. **Penghapusan email marketplace (`design/catatan-review-v2.md:310-315`):** grup Marketplace pada `/koneksi` **tidak** menampilkan jalur email notifikasi (hanya Impor Seller Center CSV sebagai jalur utama v1 dan info jujur API resmi `Belum tersedia di v1`).

## 2. Urutan menu, rute, dan pembaruan spesifikasi

- Pembaruan `docs/spesifikasi-teknis.md`: menambahkan bagian **5.8 Koneksi** sebelum migrasi `0025_connections.sql`.
- Satu menu utama **Koneksi** (`/koneksi`):
  1. **Layanan Agen & Worker** (`worker_heartbeats` + `agent_runtime` + `workspaces.agent_paused`): status live worker (`Aktif` bila `< 90 dtk`, `Tertunda` `90–300 dtk`, `Tidak aktif` `> 300 dtk` atau belum ada sinyal), status Hermes (`Sehat` / `Bermasalah`), status pemutus sirkuit, dan status Jeda agen. Rahasia URL/kunci API Hermes tidak pernah ditampilkan.
  2. **Bank & mutasi**:
     - Ringkasan impor CSV/TSV mutasi (`/kas/impor`, membaca `cash_import_batches` terbaru).
     - Aturan sumber **Email notifikasi bank (baca-saja)** per `cash_accounts` lewat sheet `Mutasi dari email` (`workspace_connectors`), lengkap dengan daftar batasan pembaca anti prompt-injection.
     - Keterangan **API resmi bank / payment gateway**: status `Belum tersedia di v1` (dilarang R3).
  3. **Marketplace**:
     - Ringkasan **Impor Seller Center (CSV/TSV) — Jalur utama v1** (`/penjualan/impor`, membaca `sales_import_batches` terbaru).
     - Keterangan **API resmi Shopee & TikTok Shop · Tokopedia**: `Belum tersedia di v1` (butuh pendaftaran partner ISV, tanpa form token palsu).
  4. **Media sosial**:
     - Ringkasan **API resmi lewat Postiz**: merujuk modul `/medsos` (setelah modul Medsos dibangun).
     - **Otomasi browser**: status `Nonaktif (Setelah MVP)` dengan peringatan eksplisit risiko pembatasan akun Meta/TikTok (`design/catatan-review-v2.md:56,59`).

## 3. Model data dan migrasi (`0025_connections.sql`)

### 3.1 `worker_heartbeats` (non-tenant, pola `agent_runtime`)

| Kolom               | Tipe & batasan                                                               |
| ------------------- | ---------------------------------------------------------------------------- |
| `worker_id`         | `text PRIMARY KEY CHECK (char_length(btrim(worker_id)) BETWEEN 1 AND 120)`   |
| `hermes_ok`         | `boolean NOT NULL DEFAULT false`                                             |
| `last_error_code`   | `text CHECK (last_error_code IS NULL OR char_length(last_error_code) <= 80)` |
| `last_seen_at`      | `timestamptz NOT NULL DEFAULT now()`                                         |
| `hermes_checked_at` | `timestamptz NOT NULL DEFAULT now()`                                         |

Keamanan & hak akses:

- `ENABLE` + `FORCE ROW LEVEL SECURITY`, kebijakan `gate_only` (`USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate')`).
- `GRANT SELECT, INSERT, UPDATE ON worker_heartbeats TO nacel_gate;` (tanpa hak langsung untuk `nacel_app` atau `nacel_worker`).
- Fungsi `SECURITY DEFINER` milik `nacel_gate` (`SET search_path = pg_catalog, public`):
  - `record_worker_heartbeat(p_worker_id text, p_hermes_ok boolean, p_last_error_code text)` → `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE ... TO nacel_worker` (hanya worker yang dapat menulis detak jantung; `nacel_app` tidak bisa memalsukan status worker).
  - `latest_worker_heartbeat()` → `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE ... TO nacel_app` (mengembalikan 1 baris terbaru `worker_id, hermes_ok, last_error_code, last_seen_at, hermes_checked_at`).

### 3.2 `workspace_connectors` (tabel tenant)

Menyimpan aturan preferensi koneksi milik workspace tanpa rahasia/kredensial.

| Kolom                                                 | Tipe & batasan                                                                                                                    |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `workspace_id`                                  | `uuid`, PK `(workspace_id, id)`                                                                                                   |
| `domain`                                              | `text NOT NULL CHECK (domain IN ('kas'))`                                                                                         |
| `connector_key`                                       | `text NOT NULL CHECK (connector_key IN ('kas_email_notifikasi'))`                                                                 |
| `cash_account_id`                                     | `uuid NOT NULL`, FK `(workspace_id, cash_account_id)` → `cash_accounts (workspace_id, id)`                                        |
| `mailbox_hint`                                        | `text CHECK (mailbox_hint IS NULL OR char_length(btrim(mailbox_hint)) BETWEEN 3 AND 160)` (hanya label/alamat tujuan non-rahasia) |
| `sender_filter`                                       | `text NOT NULL CHECK (char_length(btrim(sender_filter)) BETWEEN 3 AND 200)` (mis. `notifikasi@bca.co.id` atau `@klikbca.com`)     |
| `effective_from`                                      | `date NOT NULL`                                                                                                                   |
| `status`                                              | `text NOT NULL DEFAULT 'menunggu_server' CHECK (status IN ('menunggu_server', 'nonaktif'))`                                       |
| `version`, `created_by_*`, `created_at`, `updated_at` | standar tenant                                                                                                                    |

Indeks & hak akses:

- `UNIQUE (workspace_id, cash_account_id, connector_key)` (satu aturan sumber email per rekening kas/bank).
- `ENABLE` + `FORCE ROW LEVEL SECURITY`, kebijakan `tenant_isolation` dengan `(SELECT current_workspace_id())`.
- `GRANT SELECT, INSERT ON workspace_connectors TO nacel_app`.
- `GRANT UPDATE (mailbox_hint, sender_filter, effective_from, status, version, updated_at) ON workspace_connectors TO nacel_app`.

## 4. Registri aksi gerbang (`registry.ts`) & worker (`worker/index.ts`)

| Aksi                             | Kelas                   | target `base_versions`                                    | Aturan & efek                                                                                                                                                                                              |
| -------------------------------- | ----------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connector.configure_bank_email` | **R2**                  | `cash_accounts` (+ `workspace_connectors` jika sudah ada) | Menyimpan/memperbarui aturan pengirim resmi & tanggal mulai untuk rekening aktif (`status = 'menunggu_server'`, tanpa kredensial atau IMAP keluar); operator UI jalan langsung, agen menunggu persetujuan. |
| `connector.set_status`           | R1 / **R2** (`riskFor`) | `workspace_connectors`                                    | Mengubah `status` ke `'nonaktif'` (**R1**) atau `'menunggu_server'` (**R2**).                                                                                                                              |

**Pembaruan worker (`worker/index.ts` & `worker/hermes.ts`):**

- `reap` / timer periodik memanggil `SELECT record_worker_heartbeat($1, $2, $3)` (`hermes_ok` dari hasil run terakhir atau pengecekan konektivitas ringan tanpa membocorkan kredensial/URL). Jika ping ke Hermes tidak dilakukan di luar run, `hermes_ok` mencerminkan hasil eksekusi/cek terakhir secara jujur.

## 5. Tool baca agen (`tools.ts`) & plugin Hermes (`nacel-tools`)

- `list_connections({})` (R0): mengembalikan status kesehatan worker/Hermes terbaru (`workerOnline`, `hermesOk`, `lastSeenAt`, `agentPaused`, `circuitSeconds`), daftar `workspace_connectors` (`id`, `cashAccountId`, `accountName`, `senderFilter` dipangkas `clip`, `effectiveFrom`, `status`, `version` — tanpa email/rahasia penuh), serta ringkasan waktu impor CSV terakhir (penjualan & kas).
- `submit_proposal`: menambahkan `connector.configure_bank_email` dan `connector.set_status` di `hermes/plugins/nacel-tools/__init__.py`.

## 6. Sketsa UI & aturan mobile (375px-first)

### 6.1 Komponen & aturan mobile

- Memakai komponen yang ada (`ModulePage`, `ActionSheet`, `Field`, `Select`, `SavedNotice`, `Button`, `Input`, `Separator`), breakpoint tunggal `md`, tombol/input `h-11` (`text-base` di mobile), status memakai label teks + token warna `ColorEnum`.

### 6.2 `/koneksi` — Halaman Koneksi (Komit 1)

```text
Koneksi                                          [+ Atur email mutasi bank]
Sambungkan layanan agen, jalur mutasi kas, marketplace, dan media sosial.
------------------------------------------------------------------------------
[Info: Rahasia dan kunci API tidak disimpan atau ditampilkan di halaman ini.
 Isi email dan pesan luar tidak pernah diperlakukan sebagai perintah agen.]
------------------------------------------------------------------------------
Grid kartu (1 col mobile, 2 col md+):

1. Layanan Agen & Worker
   - Worker antrean: [Aktif / Tertunda / Tidak aktif] · Terakhir terlihat ...
   - Hermes & model: [Sehat / Bermasalah / Belum dicek] · Jeda agen / Sirkuit

2. Bank & mutasi
   - Impor e-statement CSV/TSV     [Aktif]        [Buka Impor Kas ->]
   - Email notifikasi bank (aturan): daftar aturan per rekening (atau kosong -> Atur)
     [BCA · 1234 · @bca.co.id · Mulai 1 Des 2026] [Menunggu IMAP] [Nonaktifkan/Ubah]
   - API resmi bank / gateway      [Belum tersedia]

3. Marketplace
   - Impor Seller Center (CSV/TSV) [Jalur utama]  [Buka Impor Penjualan ->]
   - API resmi (Shopee, TikTok Shop · Tokopedia) [Belum tersedia]

4. Media sosial
   - API resmi lewat Postiz        [Siapkan di Medsos ->]
   - Otomasi browser               [Nonaktif · Setelah MVP]
     Peringatan: Melanggar ketentuan Meta/TikTok dan berisiko akun dibatasi.
------------------------------------------------------------------------------
Sheet "Mutasi dari email" (ActionSheet):
- Rekening* (Select cash_accounts)
- Pengirim resmi yang diizinkan* (Input, mis. @bca.co.id)
- Alamat tujuan / label kotak masuk (opsional, Input non-rahasia)
- Mulai tanggal* (Input date)
- Kotak aturan pembaca (Hanya baca, Draf Belum dikategorikan, Bukan perintah agen)
```

- **Kolom runtuh di `< md` (375px):** halaman disusun langsung sebagai kartu vertikal (tidak memakai tabel `> 4` kolom), sehingga tidak ada kolom tabel yang perlu disembunyikan; detail pengirim & tanggal mulai tampil penuh di dalam kartu aturan.

| Bagian layar                                                                      | Jejak acuan                                                                                          |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Status kesehatan worker & Hermes dari detak jantung DB                            | `docs/spesifikasi-teknis.md:325-326` (aturan Nacel, celah tanpa repo)                                |
| Grup `Bank & mutasi`, `Marketplace`, `Media sosial`, banner anti prompt-injection | `design/nasel-v2-png-sage/v2-koneksi.png`, `design/catatan-review-v2.md:61,76,315,460,469`           |
| Sheet `Mutasi dari email` + batasan pembaca anti prompt-injection                 | `design/nasel-v2-png-sage/v2-koneksi-mutasi-email.png`, `jejak-acuan-koneksi-mutasi-email.png:1,3,4` |
| Penghapusan jalur email marketplace                                               | `design/catatan-review-v2.md:310-315`                                                                |
| Peringatan risiko otomasi browser & status Nonaktif                               | `design/catatan-review-v2.md:56,59`, `v2-koneksi.png`                                                |

## 7. Aturan integritas, kunci & anti-pemalsuan

1. **Zero secrets in Postgres/UI**: skema `workspace_connectors` secara eksplisit melarang kolom password, app-password, atau OAuth refresh token; jika nanti IMAP/OAuth ditambahkan, penyimpanan terenkripsi terpisah wajib disetujui terlebih dahulu.
2. **Isolasi hak detak jantung**: hanya `nacel_worker` (lewat fungsi `SECURITY DEFINER` `record_worker_heartbeat` milik `nacel_gate`) yang boleh memperbarui `worker_heartbeats`; sesi web (`nacel_app`) hanya bisa memanggil `latest_worker_heartbeat()`.
3. **Kunci & versi**: `connector.configure_bank_email` mengunci `cash_accounts` lalu `workspace_connectors` (`FOR UPDATE`) dan menaikkan `workspace_connectors.version` pada pembaruan aturan maupun perubahan status `connector.set_status`, sehingga persetujuan R2 yang sedang menunggu menjadi `digantikan` jika aturan atau rekening berubah/diarsipkan.

## 8. Strategi pengujian (`tests/tenancy/connections.test.ts` + `tests/tenancy/agent.test.ts`)

1. **Isolasi hak `worker_heartbeats`**: `nacel_app` ditolak memanggil `record_worker_heartbeat` (`42501`) dan tidak bisa menulis langsung tabel `worker_heartbeats`; `nacel_worker` dapat menulis detak jantung dan `nacel_app` membacanya lewat `latest_worker_heartbeat()`.
2. **Tenant isolation & composite FK `workspace_connectors`**: workspace A tidak bisa membaca atau menautkan `cash_account_id` milik workspace B (`23503`); narrow `GRANT` menolak `DELETE` atau ubah `cash_account_id`.
3. **R1/R2 & stale approval**: `connector.configure_bank_email` R2 menunggu persetujuan bila diajukan agen, menjadi `digantikan` bila `cash_accounts` diarsipkan/diubah versinya atau aturan berubah sebelum disetujui; `connector.set_status` bersifat R1 saat `nonaktif` dan R2 saat `menunggu_server`.
4. **Agent tool isolation**: `list_connections` hanya membaca konektor workspace pemanggil, memangkas field teks, dan tidak mengekspos kredensial.

## 9. Rencana komit per menu

1. **Komit 1 — Koneksi & detak jantung worker**: `docs/spesifikasi-teknis.md` (§5.8), `migrations/0025_connections.sql`, `src/lib/connections/*`, `src/lib/server/connections/*`, `registry.ts`, `worker/index.ts`, rute `/koneksi`, `tests/tenancy/connections.test.ts`.
2. **Komit 2 — Tool baca agen & Hermes**: `src/lib/server/agent/tools.ts`, `hermes/plugins/nacel-tools/__init__.py`, `plugin.yaml`, `hermes/tests/test_nacel_tools.py`, `tests/tenancy/agent.test.ts`.

## 10. Usulan untuk pemilik (di luar MVP, tidak dibuat di kode)

1. **Pembaca email IMAP nyata (`bcrisp4/imap-mcp`, MIT) + brankas token terenkripsi (`metatool-ai/metamcp`, MIT)**: perlu penyimpanan kredensial IMAP/OAuth terenkripsi serta eksekutor baca-saja terisolasi di worker sebelum aturan email bank dapat menarik mutasi otomatis.
2. **Parser e-statement PDF bank Indonesia (`fahmifan/bank-statement-parser-id`, MIT)**: saat ini `/kas/impor` mendukung CSV/TSV; dukungan PDF BCA/Mandiri diusulkan sebagai tahap lanjutan.
3. **API resmi marketplace (`congminh1254/shopee-sdk` MIT, `tiktok/ttspc-server-sample` MIT)**: ditunda sampai pendaftaran ISV/partner marketplace tersedia (`design/catatan-review-v2.md:460`).
4. **Otomasi browser medsos (`microsoft/playwright-mcp`, Apache-2.0)** & **konektor riset pasar (`bintangtimurlangit/tokopedia-mcp` / Apify)**: berisiko terhadap ToS platform, ditunda pasca-MVP (`design/catatan-review-v2.md:56,274`).
5. **Riwayat koneksi (log sinkronisasi terperinci)**: dapat ditambahkan bila jalur sync otomatis sudah aktif; saat MVP cukup Audit bawaan Nacel.

## 11. Format sintetis parser email mutasi (`syntheticBankNotificationParser`)

Parser contoh (`src/lib/cash/bank-email-parser.ts`) hanya menerima email teks polos dengan subjek memuat kata `mutasi` dan keempat baris berlabel wajib berikut (pesan yang tidak cocok dilewati dan dihitung, bukan ditebak):

```text
Subject: Notifikasi Mutasi Rekening [NACEL-SIM]

Jenis: Kredit (Uang Masuk)   # atau Masuk | Kredit | Keluar | Debit | Debit (Uang Keluar)
Tanggal: 2026-12-18          # YYYY-MM-DD atau DD/MM/YYYY
Nominal: Rp 1.250.000        # bilangan bulat positif IDR
Referensi: REF-20261218-001  # opsional; bila kosong memakai Message-ID
Keterangan: Transfer masuk dari Toko Maju
```
