# Rancangan modul Medsos (MVP)

Dokumen ini menjadi rancangan sebelum implementasi modul **Medsos** (`docs/spesifikasi-teknis.md` §5.9 & §7), mengacu `design/acuan-ui-nasel.md` (baris 20, 37, 57), `design/catatan-review-v2.md` (catatan 8, 23: tampilan Daftar & Minggu), serta mockup `design/nasel-v2-png-sage/v2-medsos*.png`, `m-medsos.png`, `jejak-acuan-medsos-tambah-kanal-pilih-page.png`, dan `jejak-acuan-medsos-studio-lengkap.png`.

## 1. Repo acuan (untuk `NOTICE`) & batasan lingkup MVP

- **gitroomhq/postiz-app (AGPL-3.0, pola saja — tanpa salin kode; Polotno dilarang dan dihindari)** (`https://github.com/gitroomhq/postiz-app`):
  - `apps/frontend/src/components/launches/` (`launches.component.tsx`, `calendar.tsx`, `filters.tsx`, `add.provider.component.tsx`, `reconnect.suggested.tsx`): panel kanal, alur `Tambah kanal`, langkah kedua pemilihan Page (`isBetweenSteps`), tampilan kalender `Minggu` & `Daftar`, filter status, dan tombol `Sambung ulang` (`design/acuan-ui-nasel.md:20,37,57`).
  - `prisma/schema.prisma` & `integrations/social/*.provider.ts`: status kanal (`aktif`, `nonaktif`/`disabled`, `perlu_sambung_ulang`/`refreshNeeded`, `pilih_halaman`/`isBetweenSteps`) dan status posting (`draf`, `terjadwal`, `terbit`, `gagal`).
- **InvenTree (MIT, sudah di `NOTICE`)**: penamaan & token warna badge status `ColorEnum`.
- **frappe/crm (AGPL-3.0, pola saja — sudah di `NOTICE`)**: daftar kartu mobile `< md`.

**Batasan lingkup MVP (`design/catatan-review-v2.md:432` + Aturan #6 tanpa efek keluar/kredensial nyata):**

1. **Tampilan v1:** `Kalender` mode **Daftar** dan **Minggu**, daftar **Kanal**, buat/ubah draf posting (termasuk lampiran poster Studio yang sudah `disetujui`), serta penjadwalan lewat persetujuan.
2. **Tanpa kredensial OAuth nyata & tanpa efek kirim keluar:** Nacel menyimpan metadata kanal & jadwal internal saja (tidak menyimpan token OAuth Meta/TikTok/Threads, tidak menjalankan posting keluar nyata ke platform atau Postiz; `Rule 6`).
3. **Di luar cakupan Medsos v1 (masuk §10 Usulan):** tampilan `Hari`/`Bulan`, tab `Analitik` (`platform-analytics`), tab `Kotak masuk` DM/komentar (`chatwoot/chatwoot`), OAuth/Postiz live sync, alur klarifikasi hipotesis H1–H3, dan `Badge kemampuan publish/analytics` (`tanpa repo` di `acuan-ui-nasel.md:57`).

## 2. Urutan menu, rute, dan pembaruan spesifikasi

- Pembaruan `docs/spesifikasi-teknis.md`: menambahkan bagian **5.9 Medsos** sebelum migrasi `0026_medsos.sql`.
- Rute di `src/routes/(app)/medsos/`:
  1. **Kalender & Daftar (`/medsos`)**: daftar kanal (`+ Tambah kanal`, pilih Page untuk `pilih_halaman`, ubah status / `Sambung ulang`), banner peringatan jika ada kanal `perlu_sambung_ulang` atau `pilih_halaman`, pengalih tampilan `Daftar | Minggu`, filter status & kanal, tombol `Hari ini` & navigasi minggu, serta `+ Buat posting`.
  2. **Detail posting (`/medsos/[id]`)**: pratinjau judul, teks caption, poster Studio tertaut (jika ada), daftar kanal target, status, keterangan persetujuan fail-closed, serta aksi `Ubah draf`, `Jadwalkan` (R2), dan `Batalkan`.

## 3. Model data dan migrasi (`0026_medsos.sql`)

Semua tabel tenant memakai PK gabungan `(workspace_id, id)`, FK gabungan `(workspace_id, induk_id)`, `ENABLE` + `FORCE ROW LEVEL SECURITY` dengan `(SELECT current_workspace_id())`, `GRANT` kolom sempit untuk `nacel_app`, `status text + CHECK`, dan kolom provenance.

### 3.1 `social_channels`

| Kolom                                                 | Tipe & batasan                                                                                                  |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `id`, `workspace_id`                                  | `uuid`, PK `(workspace_id, id)`                                                                                 |
| `platform`                                            | `text NOT NULL CHECK (platform IN ('facebook', 'instagram', 'threads', 'tiktok'))`                              |
| `display_name`                                        | `text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 80)`                                       |
| `handle`                                              | `text NOT NULL CHECK (char_length(btrim(handle)) BETWEEN 1 AND 120)`                                            |
| `page_name`                                           | `text CHECK (page_name IS NULL OR char_length(btrim(page_name)) BETWEEN 1 AND 120)`                             |
| `status`                                              | `text NOT NULL DEFAULT 'aktif' CHECK (status IN ('aktif', 'nonaktif', 'perlu_sambung_ulang', 'pilih_halaman'))` |
| `note`                                                | `text CHECK (note IS NULL OR char_length(btrim(note)) <= 300)`                                                  |
| `version`, `created_by_*`, `created_at`, `updated_at` | standar tenant                                                                                                  |

Indeks & batasan:

- `CREATE UNIQUE INDEX social_channels_platform_handle_key ON social_channels (workspace_id, platform, lower(btrim(handle)))`.
- `CHECK (status = 'pilih_halaman' OR platform IN ('threads', 'tiktok') OR page_name IS NOT NULL)` (Facebook & Instagram wajib memilih Page sebelum status menjadi `aktif`).
- `GRANT SELECT, INSERT ON social_channels TO nacel_app`.
- `GRANT UPDATE (display_name, page_name, status, note, version, updated_at) ON social_channels TO nacel_app`.

### 3.2 `social_posts` & `social_post_targets`

**`social_posts`**

| Kolom                                                 | Tipe & batasan                                                                                                         |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `id`, `workspace_id`                                  | `uuid`, PK `(workspace_id, id)`                                                                                        |
| `title`                                               | `text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120)`                                                    |
| `caption`                                             | `text NOT NULL CHECK (char_length(btrim(caption)) BETWEEN 1 AND 2200)`                                                 |
| `poster_id`                                           | `uuid` nullable, FK `(workspace_id, poster_id)` → `posters (workspace_id, id)`                                         |
| `scheduled_at`                                        | `timestamptz` nullable                                                                                                 |
| `status`                                              | `text NOT NULL DEFAULT 'draf' CHECK (status IN ('draf', 'terjadwal', 'terbit', 'gagal', 'kedaluwarsa', 'dibatalkan'))` |
| `error_reason`                                        | `text CHECK (error_reason IS NULL OR char_length(btrim(error_reason)) <= 300)`                                         |
| `approved_by`                                         | `uuid` nullable, FK `(workspace_id, approved_by)` → `workspace_members (workspace_id, user_id)`                        |
| `approved_at`                                         | `timestamptz` nullable                                                                                                 |
| `version`, `created_by_*`, `created_at`, `updated_at` | standar tenant                                                                                                         |

Batasan tambahan `social_posts`:

- `CHECK (status <> 'terjadwal' OR scheduled_at IS NOT NULL)`.
- `GRANT SELECT, INSERT ON social_posts TO nacel_app`.
- `GRANT UPDATE (title, caption, poster_id, scheduled_at, status, error_reason, approved_by, approved_at, version, updated_at) ON social_posts TO nacel_app`.

**`social_post_targets`**

| Kolom                                               | Tipe & batasan                                            |
| --------------------------------------------------- | --------------------------------------------------------- |
| `workspace_id`, `post_id`, `channel_id`             | `uuid NOT NULL`, PK `(workspace_id, post_id, channel_id)` |
| FK `(workspace_id, post_id)` → `social_posts`       | —                                                         |
| FK `(workspace_id, channel_id)` → `social_channels` | —                                                         |

`GRANT SELECT, INSERT, DELETE ON social_post_targets TO nacel_app`.

## 4. Registri aksi gerbang (`registry.ts`)

| Aksi                         | Kelas                   | target `base_versions`                                                  | Aturan & efek                                                                                                                                                                                                                                        |
| ---------------------------- | ----------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `social_channel.create`      | R1                      | —                                                                       | Mendaftarkan kanal (`facebook`/`instagram` masuk status `'pilih_halaman'` bila `pageName` kosong atau `'aktif'` bila sudah diisi; `threads`/`tiktok` langsung `'aktif'`; tanpa token/OAuth nyata).                                                   |
| `social_channel.select_page` | R1                      | `social_channels`                                                       | Mengisi `page_name`, memindah `'pilih_halaman'` → `'aktif'`, menaikkan `version`.                                                                                                                                                                    |
| `social_channel.set_status`  | R1                      | `social_channels`                                                       | Mengubah status kanal ke `'aktif'`, `'nonaktif'`, atau `'perlu_sambung_ulang'` (ditolak jika `'pilih_halaman'` belum punya `page_name`), menaikkan `version`.                                                                                        |
| `social_post.create_draft`   | R1                      | `social_channels` (+ `posters` bila ada)                                | Menyimpan `draf` posting dan `social_post_targets` (tidak memposting ke luar).                                                                                                                                                                       |
| `social_post.update_draft`   | R1                      | `social_posts`, `social_channels` (+ `posters` bila ada)                | Mengubah `title`, `caption`, `posterId`, `scheduledAt`, dan target hanya saat `status = 'draf'`, menaikkan `social_posts.version`.                                                                                                                   |
| `social_post.schedule`       | **R2**                  | `social_posts`, seluruh `social_channels` target (+ `posters` bila ada) | Fail-closed: wajib `status = 'draf'`, minimal 1 target kanal berstatus `'aktif'`, poster berstatus `'disetujui'` (bila terlampir), dan `scheduledAt > now()`; menandai `'terjadwal'` tanpa mengirim keluar di MVP; menaikkan `social_posts.version`. |
| `social_post.cancel`         | R1 / **R2** (`riskFor`) | `social_posts`                                                          | R1 saat `draf`, **R2** saat `terjadwal` (ditentukan di `resolveBaseTargets`/handler); menandai `'dibatalkan'`, menaikkan `social_posts.version`.                                                                                                     |

**R3 (tetap dilarang, tanpa handler):** kirim/terbit langsung ke API media sosial tanpa persetujuan, hapus permanen jadwal terbit.

## 5. Tool baca agen (`tools.ts`) & plugin Hermes (`nacel-tools`)

- `list_social_channels({ platform?, status? })` (R0): daftar kanal workspace beserta platform, nama, handle, `pageName`, status, `version`.
- `list_social_posts({ channelId?, status?, search?, limit? })` (R0): daftar posting terbaru dengan ringkasan `caption` dipangkas `clip`, jadwal, status, dan kanal target.
- `get_social_post({ postId })` (R0): detail satu posting lengkap dengan daftar target kanal, status poster tertaut, `caption` (dipangkas `clip`), dan `version`.
- `submit_proposal`: memperbarui daftar aksi R1/R2 Medsos pada `hermes/plugins/nacel-tools/__init__.py`.

## 6. Sketsa UI & aturan mobile (375px-first)

### 6.1 Komponen & aturan mobile

- Memakai komponen yang ada (`ModulePage`, `ActionSheet`, `Field`, `Select`, `SavedNotice`, `Button`, `Input`, `Textarea`), breakpoint `md`, tombol/input `h-11` (`text-base` di mobile), status memakai label teks + token `ColorEnum` (`Aktif` hijau, `Pilih Page` kuning, `Perlu disambung ulang` kuning, `Nonaktif` netral, `Draf` netral, `Terjadwal` biru, `Terbit` hijau, `Gagal` merah, `Kedaluwarsa`/`Dibatalkan` netral).

### 6.2 `/medsos` — Kanal & jadwal posting Daftar / Minggu (Komit 1)

```text
Medsos & engagement                      [+ Tambah kanal] [+ Buat posting]
Jadwal posting dan kanal media sosial (simulasi jadwal internal; tanpa posting keluar).
------------------------------------------------------------------------------
[Banner jika ada kanal 'perlu_sambung_ulang' atau 'pilih_halaman':
 "X kanal menunggu dipilih Page / perlu disambung ulang" -> tombol aksi cepat]
------------------------------------------------------------------------------
Desktop: 2 kolom (kiri: daftar Kanal + aksi Pilih Page/Sambung ulang; kanan: Kalender)
Mobile (< md): strip horizontal chip Kanal + switcher [Daftar | Minggu] + filter Status/Kanal
------------------------------------------------------------------------------
Mode Daftar (Desktop md+, 5 kolom):
| Jadwal | Kanal | Posting | Status | Dibuat / disetujui |

Mode Daftar (Mobile < md, daftar kartu — 3 kolom kunci + status):
+------------------------------------------+
| Jum, 18 Des 19.00 · Instagram [Terjadwal]|
| Diskon rayon 15%                         |
+------------------------------------------+
Kolom yang disembunyikan ke /medsos/[id] di mobile (< md): Dibuat/disetujui, poster tertaut.

Mode Minggu (Desktop: grid 7 hari Sen–Min; Mobile: daftar hari per tanggal Sen–Min):
Menampilkan kartu posting tiap hari dalam minggu terpilih + tombol [< Minggu] [Hari ini] [Minggu >].

Keadaan kosong (ModulePage):
- Tanpa kanal: "Belum ada kanal medsos" -> [+ Tambah kanal].
- Ada kanal tanpa posting: "Belum ada posting" -> [+ Buat posting].
```

### 6.3 `/medsos/[id]` — Detail & persetujuan jadwal (Komit 1)

- Menampilkan header `title` + badge `status`, daftar kanal target, `scheduledAt` (label tanggal Indonesia), kartu pratinjau `caption` + gambar poster Studio (`/studio/berkas/[renderFileId]` bila terlampir), kotak peringatan pengikatan hash (`"Persetujuan mengikat isi, poster, kanal, dan jadwal. Tanpa persetujuan sebelum jam tayang, posting tidak dijadwalkan."`), serta tombol `Ubah draf` (`ActionSheet` saat `draf`), `Jadwalkan` (`ActionSheet` konfirmasi saat `draf`), dan `Batalkan`.

| Bagian layar                                                                                        | Jejak acuan                                                                                             |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Daftar kanal kiri + `+ Tambah kanal` + 2 langkah `Pilih Page` (`isBetweenSteps`)                    | `design/acuan-ui-nasel.md:20,37,57`, `v2-medsos-tambah-kanal.png`, `v2-medsos-pilih-page.png`, `Postiz` |
| Status kanal (`aktif`, `nonaktif`, `perlu_sambung_ulang`, `pilih_halaman`) + banner `Sambung ulang` | `design/acuan-ui-nasel.md:57`, `v2-medsos-sambung-ulang.png`, `m-medsos.png`, `Postiz`                  |
| Tampilan v1 `Daftar` & `Minggu` + `Hari ini` + filter status                                        | `design/catatan-review-v2.md:432`, `v2-medsos.png`, `v2-medsos-daftar.png`, `Postiz launches`           |
| Modal `Buat posting` multi-kanal + poster Studio + catatan tidak langsung tayang                    | `v2-medsos-buat-posting.png`, `jejak-acuan-medsos-studio-lengkap.png`                                   |
| Panel `Detail jadwal` + ikatan persetujuan fail-closed                                              | `v2-medsos-detail-jadwal.png`, `design/catatan-review-v2.md:196-208`                                    |

## 7. Aturan integritas, kunci & anti-eksekusi terlambat

1. **Fail-closed jadwal lewat waktu**: baik pada saat pengajuan `social_post.schedule` maupun di dalam `execute` (setelah operator menyetujui), jika `scheduled_at <= now()` atau salah satu kanal target tidak lagi `aktif`, eksekusi ditolak dengan `ActionError` (status posting tetap `draf`; tidak pernah menerbitkan/menjadwalkan mundur ke masa lalu).
2. **Validasi poster Studio**: jika `posterId` diisi saat `schedule`, poster wajib berstatus `'disetujui'` (`poster.approve` telah memvalidasi harga jual terkini); jika harga produk berubah atau poster diubah menjadi status lain saat proposal menunggu, perubahan versi `posters` di `resolveBaseTargets` membuat proposal R2 `digantikan`.
3. **Urutan penguncian (`FOR UPDATE`)**: `social_posts` → `social_channels` (urut `id ASC`) → `posters`.
4. **Immutability setelah terjadwal**: `social_post.update_draft` menolak perubahan bila `status !== 'draf'`, sehingga isi posting yang sudah disetujui tidak bisa diganti diam-diam.

## 8. Strategi pengujian (`tests/tenancy/medsos.test.ts` + `tests/tenancy/agent.test.ts`)

1. **Tenant isolation & composite FK**: dua workspace tidak saling melihat `social_channels`, `social_posts`, atau `social_post_targets`; FK silang workspace (`channel_id`, `post_id`, `poster_id`) ditolak DB (`23503`); narrow `GRANT` menolak `UPDATE platform` atau `DELETE social_posts`.
2. **Alur kanal & Page**: Facebook/Instagram tanpa `pageName` masuk `'pilih_halaman'` dan tidak bisa dipakai untuk `schedule` hingga `social_channel.select_page` dijalankan.
3. **Penjadwalan fail-closed & poster**: `social_post.schedule` menolak jadwal lewat waktu, menolak kanal nonaktif/butuh sambung ulang, dan menolak poster yang belum `disetujui`.
4. **R2 stale approval (`digantikan`)**: jika posting diubah (`update_draft`), kanal diubah status/di-sambung-ulang (`set_status`), atau poster berubah versi saat R2 `social_post.schedule` menunggu, persetujuan menjadi `digantikan`.
5. **Agent tool isolation**: `list_social_channels`, `list_social_posts`, `get_social_post` terisolasi per workspace, memangkas caption, dan `submit_proposal` untuk `social_post.schedule` selalu berstatus `menunggu`.

## 9. Rencana komit per menu

1. **Komit 1 — Kanal & jadwal Medsos**: `docs/spesifikasi-teknis.md` (§5.9), `NOTICE` (`gitroomhq/postiz-app` AGPL-3.0 pola saja), `migrations/0026_medsos.sql`, `src/lib/medsos/*`, `src/lib/server/medsos/*`, `registry.ts`, rute `/medsos` & `/medsos/[id]`, `tests/tenancy/medsos.test.ts`.
2. **Komit 2 — Tool baca agen & Hermes**: `src/lib/server/agent/tools.ts`, `hermes/plugins/nacel-tools/__init__.py`, `plugin.yaml`, `hermes/tests/test_nacel_tools.py`, `tests/tenancy/agent.test.ts`.

## 10. Usulan untuk pemilik (di luar Medsos v1, tidak dibuat di kode)

1. **OAuth nyata & sinkronisasi jadwal ke server Postiz (`gitroomhq/postiz-app`)**: perlu penampungan OAuth terenkripsi & outbox worker untuk terhubung ke Meta/Threads/TikTok nyata (sesuai Aturan #6 MVP tanpa efek keluar/kredensial nyata).
2. **Tampilan kalender `Hari` & `Bulan` penuh**: ditunda pasca-v1 sesuai keputusan pemangkasan v1 (`Daftar & Minggu`, `design/catatan-review-v2.md:432`).
3. **Tab `Analitik` (`platform-analytics`)**: kartu metrik, grafik tren harian, dan posting terbaik (`v2-medsos-analitik*.png`), ditunda pasca-v1 karena membutuhkan metrik platform langsung.
4. **Tab `Kotak masuk` DM & komentar (`chatwoot/chatwoot` non-enterprise)**: membutuhkan webhook/izin DM Instagram/Facebook nyata; ditunda pasca-v1.
5. **Badge kemampuan publish/analytics (`tanpa repo`)** dan **alur klarifikasi H-1 dengan hipotesis H1–H3 (`hermes-agent clarify_tool.py`)**: ditunda ke fase lanjutan setelah jadwal dasar stabil.
