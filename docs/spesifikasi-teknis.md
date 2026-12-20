# Spesifikasi teknis Nacel (MVP)

Status: draf 2, 19 Des 2026 (setelah tinjauan agy dan ChatGPT dan pemungutan suara, lihat bagian 14). Dokumen ini mengikat urutan pembangunan MVP. Keputusan produk ada di `PRODUCT.md`, rancangan layar di `design/nasel-v2.figcraft`, catatan keputusan di `design/catatan-review-v2.md`.

## 1. Tujuan dan batas

Nacel adalah Business OS (ERP + CRM) open-source untuk UMKM Indonesia yang dioperasikan satu operator dan satu agen (Hermes). Agen membaca keadaan bisnis, menyiapkan data dan usulan, operator menyetujui aksi yang berdampak, server mengeksekusi, dan semuanya tercatat di Audit.

Aturan yang tidak boleh dilanggar kode apa pun:

1. Agen tidak pernah memindahkan uang (transfer, refund, pencairan). Handler untuk aksi itu tidak ada.
2. Aksi berdampak keluar atau tidak bisa dibatalkan hanya berjalan setelah persetujuan operator yang divalidasi server.
3. Agen tidak punya jalur tulis selain mengirim usulan lewat gerbang aksi.
4. `workspace_id` selalu diambil dari sesi atau token di server, tidak pernah dari parameter yang bisa diisi klien atau agen.
5. Antarmuka tidak pernah memalsukan angka atau baris: semuanya dibaca dari basis data, dan workspace baru kosong dengan keadaan kosong. Data contoh hanya ada di workspace demo (`is_demo = true`) yang diisi skrip seed lewat gerbang aksi yang sama dan diberi lencana `Mode Demo`.
6. Setiap fitur mengikuti repo acuan yang tertulis di `design/acuan-ui-nasel.md` dan catatan 20 sampai 25. Fitur tanpa repo dilaporkan sebagai celah.

Juri tidak mendaftar dan tidak login: mereka membuka akun demo lewat kode QR (bagian 3a). Jalur demo emas yang harus bekerja paling dulu dan paling kokoh: (a) utama: juri memindai QR dan masuk ke workspace demo yang sudah berisi data contoh, meminta agen memeriksa stok rendah dan mengusulkan PO restok, operator menyetujui, server mengubah status PO menjadi Dipesan, semuanya tampil di Audit; (b) sekunder: juri memindai QR workspace kosong, memberi tahu agen lewat chat tentang pemasok dan produknya, agen menyiapkan record (R1), lalu mengusulkan PO dan seterusnya sama.

Di luar MVP (ditunda, menu tetap ada): perubahan struktur ERP oleh agen, API resmi marketplace, riset pasar, 2FA, multi-email, token API, Kanban, impor CSV CRM, editor visual Studio, pengiriman jadwal shift ke staf, pengiriman email PO ke pemasok.

## 2. Arsitektur

```
Browser (SvelteKit, shadcn-svelte)
   | HTTPS: halaman, form actions, pembacaan progres agen (polling pendek)
SvelteKit di Vercel (fungsi pendek, tanpa proses panjang)
   |   +-- Gerbang aksi (proposal -> persetujuan -> eksekusi -> audit)
   |   +-- Tool API (baca, kirim usulan)  <---- token pendek per jalankan ---- Hermes
   |   +-- membuat agent_run dan job di antrean
   |
Postgres di Neon (RLS per workspace; endpoint pooled untuk web, langsung untuk worker dan migrasi)
   |
Worker selalu hidup di VPS instabox (pg-boss; memanggil Hermes; menyimpan agent_events; efek luar lewat outbox)
Hermes (VPS instabox, API kompatibel OpenAI)      figcraft-cli (headless, Studio)      Object storage (lampiran, poster)
```

| Komponen                  | Pilihan                                                                                                            | Acuan atau catatan                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Web dan server            | SvelteKit + TypeScript, Tailwind, shadcn-svelte, di Vercel                                                         | tema Sage dan gading dari mockup                                                                      |
| Basis data                | Postgres 16 di Neon, Row Level Security                                                                            | OWASP Multi-Tenant Security Cheat Sheet; keputusan 14                                                 |
| ORM dan migrasi           | Drizzle ORM (MIT) untuk tipe, migrasi SQL tulis tangan untuk peran, RLS, dan view                                  | kandidat, divalidasi saat kerangka dibuat                                                             |
| Antrean                   | pg-boss (MIT), worker di VPS instabox                                                                              | job selalu membawa `workspace_id`                                                                     |
| Autentikasi               | Sesi kustom mengikuti pola Lucia (tabel `sessions`, hash SHA-256, `node:crypto` scrypt), tanpa pustaka autentikasi | diputuskan 19 Des; Better Auth tetap terbuka untuk M7 (OAuth, 2FA) lewat folder `src/lib/server/auth` |
| Validasi                  | Zod                                                                                                                | skema parameter tiap aksi                                                                             |
| Agen                      | Hermes (Nous Hermes Agent) di VPS instabox                                                                         | tool bawaan Hermes tidak diganti; plugin `nacel-tools` hanya menambah                                 |
| Studio                    | figcraft-cli headless (storytold/figcraft, Apache-2.0 atau MIT)                                                    | `render`, `export`, `run` resep JSON; belum diuji di server deploy                                    |
| Impor laporan marketplace | pola importer InvenTree (MIT)                                                                                      | tahap Penjualan                                                                                       |

## 3. Multi-tenant dan keamanan data

Setiap juri dan setiap pengguna punya workspace sendiri. Kebocoran lintas workspace adalah risiko tertinggi; satu kebocoran lebih fatal daripada seluruh fitur demo yang belum selesai.

1. Semua tabel bisnis, termasuk tabel anak (`contact_identities`, `supplier_prices`, `purchase_order_lines`, `agent_messages`, `agent_events`), punya `workspace_id uuid NOT NULL` dan indeks yang diawali `workspace_id`.
2. RLS aktif dan dipaksa (`ENABLE` dan `FORCE ROW LEVEL SECURITY`). Kebijakan gagal-tertutup: `workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid`. Konteks kosong berarti tidak ada baris, bukan galat dan bukan workspace bawaan.
3. Integritas relasi antar workspace dijaga basis data: tabel tenant memakai kunci utama gabungan `(workspace_id, id)` dan setiap tabel anak memakai kunci asing gabungan `(workspace_id, induk_id)`. RLS saja tidak mencegah relasi silang workspace. Kunci utama gabungan juga menutup celah penebakan UUID lintas workspace lewat galat duplikat. Keunikan bisnis selalu per workspace (SKU, nomor PO, kunci idempotensi, identitas kanal).
4. Empat peran, tidak ada yang superuser atau `BYPASSRLS`: `nacel_migrator` (pemilik objek dan menjalankan migrasi), `nacel_app` (web, runtime), `nacel_worker` (worker; anggota `nacel_app` ditambah hak penuh atas skema antrean pg-boss), dan `nacel_gate` (tanpa login; pemilik tiga fungsi gerbang). Peran runtime tidak memiliki tabel, tidak bisa membuat objek, dan punya `statement_timeout` dan `idle_in_transaction_session_timeout`. Hak tulis minimal: ledger stok hanya `INSERT`; master data tanpa `DELETE` (arsip lewat `archived_at`); `UPDATE` pada `workspaces` dan `users` dibatasi per kolom (tanpa `is_demo`, `slug`, `email`); `workspaces` dan `workspace_members` hanya bisa dibuat lewat fungsi gerbang.
5. Setiap permintaan dan setiap job membuka transaksi dan menjalankan `set_config('app.workspace_id', $1, true)`; hanya itu konteksnya (tidak ada konteks pengguna di basis data). `withWorkspace(pool, {userId, workspaceId}, fn)` memeriksa keanggotaan lewat fungsi `is_workspace_member` sebelum menjalankan `fn`; `withWorkspaceAsSystem` untuk worker memakai `workspaceId` dari baris job yang dibuat server. Nilai konteks tidak pernah berasal dari prompt atau keluaran Hermes. Konteks transaksi bukan pertahanan mutlak terhadap SQL injection atau aplikasi yang sudah dikompromikan, jadi semua kueri berparameter. `current_workspace_id()` gagal-tertutup: nilai kosong atau bukan UUID berarti tidak ada baris.
6. Semua view memakai `WITH (security_invoker = true)` dan menyertakan `workspace_id` di `GROUP BY` (contoh `stock_levels`). Tes tenancy mencakup view.
7. Tabel identitas (`users`, kelak `sessions`, `accounts`) bukan tabel tenant dan tidak memakai kebijakan workspace; hak tulisnya dibatasi per kolom. Pencarian keanggotaan dan pembuatan workspace memakai tiga fungsi `SECURITY DEFINER` sempit milik `nacel_gate` (`create_workspace_for_user`, `is_workspace_member`, `resolve_user_workspaces`) dengan `search_path` terkunci dan hak eksekusi hanya untuk peran runtime. Kebijakan `workspaces` dan `workspace_members` hanya mengizinkan baris workspace aktif, kecuali bagi `nacel_gate` (`current_user`). `create_workspace_for_user` membangkitkan UUID workspace di dalam basis data. Penyedia Postgres terkelola tidak perlu superuser untuk pola ini.
8. `audit_events` hanya boleh `INSERT` dan `SELECT` (dengan RLS) untuk `nacel_app` (`REVOKE UPDATE, DELETE, TRUNCATE`). Tabel milik pg-boss berada di skema terpisah yang hanya bisa diakses `nacel_worker`; aplikasi web tidak boleh membaca atau menulis antrean secara langsung. Cara web mengantre job (fungsi `SECURITY DEFINER` sempit yang memaksa `workspace_id` dari konteks, atau RLS pada tabel job) diputuskan di M3 sebelum job bisnis pertama, dan payload job hanya memuat id referensi.
9. Berkas (lampiran, poster) disimpan dengan kunci `workspaces/{workspace_id}/...` dan diakses lewat URL bertanda tangan yang dibuat server setelah memeriksa kepemilikan.
10. Tes wajib (CI dan sebelum rilis), dan tidak ada modul baru ditambahkan sebelum kelimanya lulus (ditambah tes QR di bagian 3a): (a) dua pengguna membuat dua workspace dan kueri lewat Drizzle dan `withWorkspace` hanya melihat miliknya; (b) kunci asing lintas workspace ditolak basis data; (c) worker pg-boss tidak bisa membaca atau mengubah data workspace lain; (d) view stok dan halaman Audit tidak membocorkan data lintas workspace; (e) percobaan akses memakai UUID milik workspace lain lewat setiap rute, tool agen, dan job ditolak.

## 3a. Akun demo dan masuk lewat QR

Keputusan pemilik: juri tanpa login. Beberapa akun demo dibuat sebelumnya dan dibuka lewat kode QR.

1. Tabel non-tenant `demo_access_tokens(id, token_hash UNIQUE, workspace_id, user_id, label, expires_at, revoked_at, use_count, last_used_at)`. Token 256-bit acak (CSPRNG, base64url); yang disimpan hanya `SHA-256(token)`. Token mentah tidak pernah disimpan di basis data, log, atau repositori. Pencarian lewat fungsi `SECURITY DEFINER` sempit `resolve_demo_token(p_token_hash)` dengan `search_path` terkunci.
2. Tautan: `https://<domain>/demo/enter#<token>`. Fragmen `#` tidak ikut terkirim ke log atau `Referer`. Halaman `/demo/enter` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`) membaca fragmen di klien lalu `POST /api/demo/exchange`; tidak ada penukaran lewat `GET` supaya pratinjau tautan tidak membuat sesi.
3. Token bisa dipakai berulang sampai kedaluwarsa (19 Jan 2027 23:59 WIB) atau dicabut. Setiap penukaran menerbitkan sesi cookie baru dan umur sesi dipotong agar tidak melewati `expires_at` token. Pencabutan per token, sakelar global `DEMO_LOGIN_ENABLED=false`, dan skrip pencabutan semua sesi akun demo.
4. Pembatasan laju penukaran per IP dan per token.
5. Kolam workspace demo (akses privat: satu QR per workspace; akses publik: kolam bersama yang dialokasikan dan direset berkala lewat skrip admin) (bukan salin-saat-dipindai, yang berisiko bug pemetaan kunci dan rantai audit, kebocoran kuota, dan serangan penulisan): 6 workspace berisi data contoh, 1 workspace kosong untuk mendemokan agen mengirim data, dan 2 cadangan. Bila hanya satu QR diperbolehkan, endpoint penukaran memberi slot yang bebas atau paling lama menganggur dan mengikatnya ke sesi juri.
6. Akun demo (`users.is_demo`, `workspaces.is_demo`, dipaksa di server): boleh seluruh operasional inti, chat Hermes, persetujuan, Jeda agen, dan ekspor Audit. Ditolak 403: ubah email atau kata sandi, hapus akun, ubah atau hapus workspace, mencabut sesi lain, efek luar nyata (email, webhook, posting; hanya simulasi), dan unggahan dibatasi (2 MB per berkas, 10 berkas per workspace).
7. Aturan lomba (software-development.md): aplikasi harus dapat diakses tanpa hambatan otorisasi hingga 19 Jan 2027, disertai akun demo bila perlu; README wajib memuat bagian "demo credentials"; QR pada poster (dipakai pemilih umum 11 sampai 19 Jan) wajib dapat dibuka tanpa login; reset dan penambahan akun demo berdata dummy, restart, dan pengisian ulang kuota tidak dihitung perubahan karya. Karena itu ada dua jenis akses. Akses publik: tautan demo dan kredensial demo (email dan kata sandi akun demo) yang sengaja ditulis di README dan poster, menuju kolam workspace demo bersama yang dibatasi ketat (laju, kuota, akun demo tidak bisa mengubah akun, efek luar simulasi); dianggap bocor sejak awal. Akses privat: token QR khusus (pemilik, juri bila diminta panitia) yang tidak pernah masuk repositori publik; dibuat saat deploy, dicetak ke terminal operator, dibagikan lewat kanal privat.
8. Seed: skrip deterministik (`scripts/seed-demo.ts`) yang membuat workspace lewat `create_workspace_for_user` lalu mengeksekusi data lewat gerbang aksi dan handler yang sama dengan kunci idempotensi deterministik (bukan `INSERT` mentah), sehingga nomor urut, stok, hash, dan rantai Audit konsisten. Seed memuat usaha fiktif, 2 sampai 3 pemasok dengan harga, 5 produk dengan 2 di bawah `min_stock`, satu PO historis Selesai sebagai sumber stok, beberapa kontak, lead, dan deal. Data fiktif jelas (`@example.invalid`, nomor `+628110000001`) dan boleh ada di repositori publik. Tidak ada proposal `menunggu` di seed karena kedaluwarsa 24 jam.
9. Lencana `Mode Demo` dari `workspaces.is_demo` ("Workspace demo dengan data contoh, pengiriman keluar dinonaktifkan"), sejalan dengan prinsip produk "jujur soal lingkungan".
10. Reset: tidak ada tombol reset di UI dan tidak pernah `DELETE` atau `TRUNCATE` pada `audit_events`. Workspace demo yang kotor diganti lewat skrip admin: buat workspace baru dengan seed baru (rantai audit baru dari `seq = 1`), arahkan `demo_access_tokens.workspace_id` QR lama ke workspace baru, cabut sesi lama, dan arsipkan workspace lama. QR yang sudah dibagikan tidak berubah.
11. Mitigasi kontaminasi antar-juri: satu QR per juri atau panel; spanduk dengan tombol "Lanjutkan agen" saat `agent_paused = true`; tombol "Obrolan baru" untuk memulai `agent_thread` bersih.
12. Tes tambahan: token workspace A tidak membuka workspace B; token dicabut atau kedaluwarsa ditolak; sesi tidak melewati kedaluwarsa token; mutasi terlarang akun demo ditolak.

## 4. Autentikasi dan pendaftaran

1. Pendaftaran mandiri tetap ada di kode untuk instalasi self-host, dikendalikan variabel lingkungan `SELF_SIGNUP_ENABLED` (bawaan `true` untuk self-host; `false` di instans hosted lomba supaya pendaftar asing tidak menghabiskan langganan model). Verifikasi email dan pengirim email adalah bagian pendaftaran mandiri dan ditunda sampai setelah MVP, karena juri memakai akun demo (bagian 3a).
2. Pembuatan pengguna, `workspace`, dan keanggotaan `owner` terjadi dalam satu transaksi lewat `create_workspace_for_user`. Bila gagal, tidak ada sisa.
3. Pembatasan laju: pendaftaran, masuk, dan pemulihan kata sandi per IP dan per email. Penguncian sementara setelah percobaan gagal berulang.
4. Sesi (M1): token acak 256-bit, hanya hash SHA-256 yang disimpan; cookie `HttpOnly`, `SameSite=Lax`, `Secure` dan awalan `__Host-` pada HTTPS; masuk lewat QR (`/demo/enter#token` dan `POST /api/demo/exchange`) atau email dan kata sandi (scrypt, parameter di dalam hash); umur sesi demo dipotong oleh kedaluwarsa token, maksimum 20 sesi aktif per token; pembatas laju di Postgres per IP dan per token atau email; CSRF lewat `Origin` dan `Sec-Fetch-Site`; semua tabel auth hanya bisa dijangkau lewat fungsi gerbang. Daftar sesi aktif dan pencabutan di Profil > Keamanan menyusul.
5. Satu peran di MVP (`owner`). Tabel `workspace_members` tetap ada agar tidak perlu migrasi bila peran bertambah. Staf bukan pengguna.
6. Pengaturan usaha (zona waktu operasional, mata uang) milik workspace, bukan profil pengguna. Jabatan adalah metadata profil, bukan peran akses.

## 4a. Pengaman pemakaian model

Hermes memakai langganan Codex yang dibagi semua akun demo; langganan tetap punya batas pemakaian dan limit laju penyedia. Keputusan pemilik: kuota per workspace dilonggarkan. Pengaman yang tetap wajib agar satu juri atau bot tidak menghabiskannya untuk semua:

1. Satu jalankan agen aktif per workspace, dijamin basis data: `CREATE UNIQUE INDEX ON agent_runs (workspace_id) WHERE status IN ('antre', 'berjalan')`.
2. Konkurensi global worker 2 sampai 3 jalankan serentak.
3. Batas per menit (sekitar 3 sampai 4 pesan per workspace dan per IP), panjang prompt maksimal sekitar 2.000 karakter, langkah tool maksimal 8 sampai 10 per jalankan, dan waktu habis keras 90 sampai 120 detik.
4. Plafon harian global dan plafon longgar per workspace di `usage_counters` (cukup untuk puluhan jalur emas per hari), dan sakelar global `AGENT_GLOBAL_ENABLED` sebagai rem darurat tanpa redeploy.
5. Saat penyedia membalas 429 atau batas pemakaian habis: tidak mencoba ulang agresif (satu jeda singkat), jalankan ditandai `gagal` dengan kode terstruktur, pemutus sirkuit 60 sampai 120 detik, dan pesan jujur di chat ("Batas pemakaian layanan AI sedang penuh. Stok, PO, Persetujuan, dan Audit tetap berfungsi"). Semua operasi manual tetap berjalan lewat gerbang aksi.
6. Konfigurasi model cadangan disiapkan di Hermes (Claude, Gemini, atau gateway) supaya operator bisa berpindah dalam hitungan menit tanpa mengubah kode Nacel. Koneksi Hermes ke model diuji sejak M3: Codex CLI di mesin pengembangan sempat menolak model bawaan `gpt-6.2-sol` pada autentikasi akun ChatGPT, jadi jangan menganggap jalur langganan di VPS otomatis berfungsi.

## 4b. Banjir permintaan

Banjir permintaan palsu adalah risiko ketersediaan dan biaya, bukan pembobolan akun: token QR 256-bit tidak bisa ditebak. Pertahanannya berlapis dan tidak bergantung pada pustaka sesi yang dipakai.

1. Tepi: Vercel menerapkan mitigasi DDoS otomatis dan menyediakan aturan firewall (pembatasan laju per IP, blokir ASN atau negara) yang diatur di dasbor; Cloudflare gratis di depan Vercel adalah cadangan. Kuota paket gratis (pemanggilan fungsi, transfer) bisa habis oleh banjir, jadi pemantauan kuota dan alarm wajib. Batas dan fitur firewall di paket yang dipakai perlu dicek sebelum penjurian.
2. Penolakan murah lebih dulu, tanpa menyentuh basis data: metode, `Origin`, `Content-Type`, ukuran badan (batas kecil), dan format token (Zod). Hanya permintaan berformat sah yang boleh mencari hash di basis data (pencarian indeks unik, murah). Pembatas laju per instans di memori sebagai penyaring awal; pembatas di basis data hanya untuk permintaan yang lolos penyaringan, supaya pembatas itu sendiri tidak menjadi beban tulis.
3. Pemegang token sah tidak boleh membanjiri tabel `sessions`: jumlah sesi aktif per token dibatasi (misalnya 20; sesi paling lama dicabut), pembatas laju per token, dan job pembersih sesi kedaluwarsa.
4. Basis data: pooler transaksi, `statement_timeout` dan `idle_in_transaction_session_timeout` per peran, batas komputasi Neon. Sakelar `DEMO_LOGIN_ENABLED=false` dan `AGENT_GLOBAL_ENABLED=false` mematikan jalur masuk dan agen tanpa redeploy.
5. Biaya model tidak terjangkau banjir tanpa sesi: agen hanya bisa dipanggil oleh sesi sah dan tunduk pada bagian 4a.
6. Uji beban sederhana (misalnya autocannon atau k6) pada endpoint penukaran dan halaman utama sebelum 6 Jan, dengan angka yang dicatat.

## 5. Model data (MVP)

Konvensi:

1. Kunci utama tabel tenant `(workspace_id, id)` dengan `id uuid` default basis data `gen_random_uuid()` (aplikasi boleh menyuplai UUID v4 sendiri bila perlu, misalnya untuk transaksi induk-anak dan idempotensi).
2. Waktu `timestamptz`. Uang `bigint` rupiah bulat (`*_idr`). Kuantitas `numeric(14,3)`. Total dihitung server dengan pembulatan tetap (`ROUND` setengah ke atas ke rupiah penuh).
3. Kolom `version int` pada entitas yang diacu persetujuan. Mengubah baris anak (misalnya baris PO) menaikkan versi induk.
4. Status disimpan sebagai `text` dengan `CHECK` (nilai mengikuti papan Kanal dan status baku), bukan enum Postgres.
5. Kolom `created_by_type` (`user`, `agent`, `system`), `created_by_id`, dan `created_by_proposal_id` pada data yang dibuat lewat gerbang aksi. Master data punya `archived_at` agar pembatalan satu klik cukup mengarsipkan, bukan menghapus.
6. Penomoran per workspace (`PO-0001`) lewat tabel `workspace_sequences(workspace_id, name, last_value)` yang dikunci `FOR UPDATE`.
7. Kunci asing gabungan `(workspace_id, induk_id)` pada semua relasi (bagian 3 butir 3). Kunci atau galat basis data tidak pernah diteruskan ke klien apa adanya.

### 5.1 Inti dan akun

| Tabel                                                                            | Kolom penting                                                                                               |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `workspaces`                                                                     | id, name, slug, category, timezone, currency (`IDR`), locale, `agent_paused`, `agent_paused_at`, created_at |
| `users`, `sessions`, `accounts` (dikelola pustaka autentikasi, tanpa RLS tenant) | id, email, email_verified, created_at                                                                       |
| `user_profiles`                                                                  | user_id, display_name, job_title, phone, location, language, regional_format                                |
| `workspace_members`                                                              | workspace_id, user_id, role (`owner`)                                                                       |
| `workspace_sequences`                                                            | workspace_id, name, last_value                                                                              |
| `usage_counters`                                                                 | workspace_id, day, tokens_in, tokens_out, runs                                                              |

### 5.2 Pelanggan (CRM)

| Tabel                | Kolom penting                                                                                                                                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `organizations`      | id, workspace_id, name, industry, website, notes, archived_at, version                                                                                                                                         |
| `contacts`           | id, workspace_id, name, business_name, phone_e164, email, source, notes, organization_id (nullable), archived_at, version                                                                                      |
| `contact_identities` | workspace_id, contact_id, channel, handle, verified (tahap Penjualan; unik `(workspace_id, channel, handle)`)                                                                                                  |
| `leads`              | id, workspace_id, name, business_name, phone_e164, email, source, status (`baru`, `dihubungi`, `tertarik`, `tidak_cocok`), converted_contact_id, converted_deal_id, version                                    |
| `deals`              | id, workspace_id, title, contact_id, organization_id, stage (`kualifikasi`, `kirim_contoh`, `penawaran`, `negosiasi`, `siap_ditutup`, `menang`, `kalah`), value_idr, lost_reason, expected_close_date, version |

Kontak adalah satu-satunya master pelanggan bersama Penjualan. Nama atau nomor pembeli yang tersensor pada laporan marketplace tidak digabung otomatis ke kontak yang ada. Tiap pesanan menyimpan salinan nama dan nomor pembeli saat transaksi.

### 5.3 Stok dan pembelian (jalur demo emas)

| Tabel                  | Kolom penting                                                                                                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `suppliers`            | id, workspace_id, name, phone_e164, email, address, lead_time_days, notes, archived_at, version                                                                                                                               |
| `products`             | id, workspace_id, sku (boleh kosong; unik per workspace bila ada), name, unit (teks bebas dengan saran di UI: `m`, `kg`, `pcs`, `lusin`, `liter`), min_stock, reorder_qty, status, archived_at, version                       |
| `supplier_prices`      | id, workspace_id, supplier_id, product_id, unit_price_idr, min_qty                                                                                                                                                            |
| `stock_movements`      | id, workspace_id, product_id, qty_delta (`CHECK qty_delta <> 0`), reason (`penerimaan`, `penyesuaian`, `penjualan`, `retur`, `rusak`), po_line_id (nullable), source_key (unik per workspace, kunci idempotensi), occurred_at |
| `purchase_orders`      | id, workspace_id, number, supplier_id, status (`draf`, `dipesan`, `ditahan`, `selesai`, `dibatalkan`, `hilang`, `retur`), total_idr, expected_at, note, version                                                               |
| `purchase_order_lines` | id, workspace_id, po_id, product_id, qty, unit_price_idr, received_qty, `CHECK (qty > 0 AND unit_price_idr >= 0 AND received_qty >= 0 AND received_qty <= qty)`                                                               |

Stok saat ini adalah jumlah `qty_delta` per produk lewat view `stock_levels` (`security_invoker`, indeks `(workspace_id, product_id)`), tidak pernah kolom yang ditimpa. Stok bertambah hanya saat barang benar-benar diterima (aksi `po.receive`, idempoten lewat `source_key`); status Dipesan tidak mengubah stok. Penerimaan sebagian memakai `received_qty` per baris. Untuk mencegah stok negatif pada transaksi bersamaan, baris produk dikunci `FOR UPDATE` sebelum menulis ledger.

### 5.4 Agen, persetujuan, audit

| Tabel               | Kolom penting                                                                                                                                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agent_threads`     | id, workspace_id, user_id, title, created_at (satu riwayat untuk semua menu)                                                                                                                                                                                                                                             |
| `agent_runs`        | id, workspace_id, thread_id, status (`antre`, `berjalan`, `selesai`, `gagal`, `dihentikan`), model, tokens_in, tokens_out, started_at, finished_at, error                                                                                                                                                                |
| `agent_messages`    | id, workspace_id, run_id, role (`user`, `assistant`, `tool`), content (jsonb), created_at                                                                                                                                                                                                                                |
| `agent_events`      | workspace_id, run_id, seq, type (`teks`, `tool`, `usulan`, `status`), payload (jsonb), created_at (dibaca browser untuk progres)                                                                                                                                                                                         |
| `proposals`         | id, workspace_id, thread_id, run_id, proposer_type, action_type, risk_class, params (jsonb), payload_hash, base_versions (jsonb), summary, impacts (jsonb), status, expires_at, decided_at, decided_by, approved_payload_hash, decision_reason, executed_at, result (jsonb), error, idempotency_key (unik per workspace) |
| `outbox_events`     | id, workspace_id, proposal_id, kind, payload (jsonb), status, provider_ref, attempts, created_at (efek luar, bagian 6.4)                                                                                                                                                                                                 |
| `audit_events`      | id, workspace_id, seq, occurred_at, actor_type, actor_id, event_type, entity_type, entity_id, proposal_id, before (jsonb), after (jsonb), prev_hash, hash                                                                                                                                                                |
| `audit_chain_heads` | workspace_id (kunci), last_seq, last_hash                                                                                                                                                                                                                                                                                |

Tabel penjualan, impor laporan, kas, dan medsos akan mendapat bagian sendiri sebelum dikerjakan. Statusnya sudah baku di papan Kanal dan status baku.

### 5.5 Staf dan shift

Staf adalah data orang yang diberi shift, bukan pengguna aplikasi. Penyelesai jadwal otomatis, tampilan timeline, dan pengiriman jadwal ke staf ditunda setelah MVP.

| Tabel               | Kolom penting                                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `staff_members`     | id, workspace_id, name, phone_e164, role_title, notes, archived_at, version                                                                                                                                              |
| `shift_types`       | id, workspace_id, name, start_time, end_time, archived_at, version. `start_time <> end_time`; shift yang melewati tengah malam adalah `end_time < start_time`, tanpa kolom penanda                                       |
| `shift_assignments` | id, workspace_id, staff_id, shift_type_id, work_date, start_time, end_time (salinan dari jenis shift saat ditetapkan), status (`draf`, `dirilis`), version. Mengubah jam jenis shift tidak mengubah shift yang sudah ada |

Aturan: satu staf tidak boleh punya dua shift yang tumpang tindih, termasuk shift malam hari D dengan shift pagi hari D+1 (pemeriksaan mencakup tanggal sebelum, sama, dan sesudah, dengan baris staf dikunci `FOR UPDATE`). Dua shift pada hari yang sama boleh bila tidak tumpang tindih. Staf atau jenis shift yang diarsipkan tidak bisa diberi shift baru, tetapi tetap tampil di roster bulan yang sudah memuat shiftnya. Shift hanya berstatus `draf` yang bisa dihapus; roster dirilis per bulan dan shift `dirilis` hanya bisa dibaca di MVP.

Acuan fitur: frappe/hrms (GPL-3.0; hanya fitur, tanpa salinan kode), Timefold employee scheduling dan OR-Tools `shift_scheduling_sat` untuk penyelesai jadwal tahap berikutnya.

### 5.6 Penjualan dan pesanan

Pesanan lintas kanal (`shopee`, `tokopedia`, `tiktok_shop`, `whatsapp`, `toko`, `lainnya`) memakai `contacts` sebagai satu-satunya master pelanggan bersama CRM. Diskon, ongkir, biaya admin marketplace, dan pajak berada di luar cakupan MVP; `total_idr` selalu dihitung di server dari jumlah baris pesanan.

| Tabel               | Kolom penting                                                                                                                                                                                                                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sales_orders`      | id, workspace_id, seq, number (`SO-0001`), channel, external_ref (unik parsial per `(workspace_id, channel, lower(external_ref))`), contact_id (nullable), buyer_name, buyer_phone, buyer_handle, buyer_censored, status (`menunggu`, `diproses`, `dikirim`, `ditahan`, `selesai`, `dibatalkan`, `diretur`), total_idr, ordered_on, target_on, note, version |
| `sales_order_lines` | id, workspace_id, order_id, product_id (unik per pesanan), qty, unit_price_idr, shipped_qty, returned_qty, `CHECK (qty > 0 AND unit_price_idr >= 0 AND shipped_qty >= 0 AND shipped_qty <= qty AND returned_qty >= 0 AND returned_qty <= shipped_qty)`                                                                                                       |

Aturan: `sales_order_lines` tidak dapat diubah setelah pesanan dibuat (pesanan belum dikirim dibatalkan lalu dibuat ulang; pesanan sudah dikirim dikoreksi lewat retur). Pengiriman (`sales_order.ship`, R2) mengunci produk `FOR UPDATE` dalam urutan `product_id ASC`, memotong stok secara eksplisit per `(location_id, batch, expires_on)` atau otomatis FEFO (`expires_on ASC NULLS LAST`) tanpa saldo negatif, serta mencatat `stock_movements` (`reason = 'penjualan'`, `so_line_id`, `source_key`). Retur (`sales_order.return`, R2) memulihkan stok ke bucket pengiriman asal secara eksplisit atau otomatis kebalikan FEFO (`reason = 'retur'`). Pembeli tersensor (`*` atau `xxx`) ditandai `buyer_censored = true` dan tidak boleh ditautkan ke `contacts`.

Acuan fitur: InvenTree (MIT; `SalesOrderTable`, `SalesOrderStatus`, `SalesOrderShipment`, dan `importer`), frappe/crm (AGPL-3.0; pola master kontak dan daftar mobile, tanpa salinan kode).

### 5.7 Kas

Modul kas minimum mencakup rekening kas/bank/marketplace manual, uang masuk dan keluar, saldo berjalan, kategori masuk/keluar, tab Belum dikategorikan, impor CSV/TSV mutasi rekening, dan pencocokan/rekonsiliasi manual (tidak mengklaim double-entry penuh dan tanpa label metode QRIS/e-wallet).

| Tabel               | Kolom penting                                                                                                                                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cash_accounts`     | id, workspace_id, name, account_type (`kas`, `bank`, `marketplace`), account_number_last4, opening_balance_idr, archived_at, version                                                                                                                                                                                     |
| `cash_categories`   | id, workspace_id, name, kind (`masuk`, `keluar`), archived_at, version; `UNIQUE (workspace_id, id, kind)`                                                                                                                                                                                                                |
| `cash_transactions` | id, workspace_id, seq, number (`KAS-0001`), account_id, category_id (FK gabungan ke jenis kategori), direction (`masuk`, `keluar`), trx_kind, amount_idr, trx_date, external_ref, description, status (`draf`, `terbit`, `dicocokkan`, `dibatalkan`), matched_transaction_id, sales_order_id, purchase_order_id, version |

Saldo tiap rekening dihitung lewat view `cash_account_balances` (`security_invoker = true`) dari `opening_balance_idr` ditambah mutasi `terbit` (baris `draf`, `dicocokkan`, dan `dibatalkan` tidak mengubah saldo). Agen menerbitkan transaksi hanya melalui persetujuan operator (R2); R3 `payment.transfer`, `payment.refund`, dan `payout.release` tetap tanpa handler.

Acuan fitur: bigcapitalhq/bigcapital (AGPL-3.0; hanya pola `CashFlowAccounts`, `AccountTransactions`, `cashflowOptions`, `BankingCategorize`, `BankingMatching`, `Reconciliation`, dan `Import` non-EE; tanpa salin kode dan tanpa folder `ee/`).

### 5.8 Koneksi dan status sistem

Halaman Koneksi menyatukan status kesehatan layanan agen, jalur impor/aturan mutasi kas, status marketplace, dan status media sosial secara jujur tanpa menyimpan kredensial IMAP, app-password, atau token OAuth di basis data maupun UI.

| Tabel                  | Kolom penting                                                                                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `worker_heartbeats`    | worker_id (PK), hermes_ok, last_error_code, last_seen_at, hermes_checked_at (non-tenant, `gate_only`, ditulis `nacel_worker` via `SECURITY DEFINER`)                                                  |
| `workspace_connectors` | id, workspace_id, domain (`kas`), connector_key (`kas_email_notifikasi`), cash_account_id (FK gabungan), mailbox_hint, sender_filter, effective_from, status (`menunggu_server`, `nonaktif`), version |

Aturan: `nacel_app` hanya membaca detak jantung terbaru lewat fungsi `latest_worker_heartbeat()`; hanya `nacel_worker` yang dapat memanggil `record_worker_heartbeat(...)`. Pengubahan aturan email mutasi (`connector.configure_bank_email`, R2) dan reaktivasi (`connector.set_status` ke `menunggu_server`, R2) wajib persetujuan operator bila diajukan agen, dan aturan hanya berfungsi sebagai preferensi non-rahasia (`status = 'menunggu_server'`) hingga pembaca IMAP terenkripsi disetujui di tahap berikutnya.

### 5.9 Medsos

Modul Medsos mengelola metadata kanal resmi (`facebook`, `instagram`, `threads`, `tiktok`) dan jadwal posting internal (mode `Daftar` dan `Minggu`) tanpa menyimpan kredensial OAuth nyata maupun mengirim efek keluar ke platform pada MVP.

| Tabel                 | Kolom penting                                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `social_channels`     | id, workspace_id, platform (`facebook`, `instagram`, `threads`, `tiktok`), display_name, handle, page_name (wajib sebelum `aktif` untuk Facebook/Instagram), status (`aktif`, `nonaktif`, `perlu_sambung_ulang`, `pilih_halaman`), note, version |
| `social_posts`        | id, workspace_id, title, caption, poster_id (FK gabungan ke `posters`), scheduled_at, status (`draf`, `terjadwal`, `terbit`, `gagal`, `kedaluwarsa`, `dibatalkan`), error_reason, approved_by, approved_at, version                              |
| `social_post_targets` | workspace_id, post_id, channel_id (PK gabungan `(workspace_id, post_id, channel_id)`, FK gabungan ke `social_posts` dan `social_channels`)                                                                                                       |

Aturan: penjadwalan (`social_post.schedule`, R2) bersifat fail-closed—wajib berstatus `draf`, `scheduled_at > now()`, setiap kanal target berstatus `aktif`, dan poster Studio terlampir (bila ada) berstatus `disetujui`; perubahan isi posting, status kanal target, atau versi poster sebelum persetujuan membuat proposal R2 menjadi `digantikan`. `social_post.cancel` berisiko R1 saat `draf` dan R2 saat `terjadwal`.

Acuan fitur: gitroomhq/postiz-app (AGPL-3.0; hanya pola UI/status dari `launches` (`calendar.tsx`, `filters.tsx`, `add.provider.component.tsx`, `reconnect.suggested.tsx`), `schema.prisma`, dan `integrations/social/*.provider.ts`, tanpa salinan kode dan tanpa editor Polotno).

## 6. Gerbang aksi (proposal, persetujuan, eksekusi, audit)

Satu-satunya jalur agen menulis data. Pengguna yang bekerja langsung di UI juga memakai handler aksi yang sama (tanpa langkah persetujuan bila pengguna sendiri yang menekan tombol), sehingga logika bisnis dan audit tidak terbagi dua.

### 6.1 Kelas risiko

| Kelas | Arti                                                                                                                                                                                  | Perlakuan                                                                                                                                                                                                                                                                                                                                             |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R0    | Baca                                                                                                                                                                                  | Langsung. Tidak membuat proposal.                                                                                                                                                                                                                                                                                                                     |
| R1    | Tulis kecil yang bisa dibatalkan, tanpa dampak keluar (buat pemasok, produk, kontak, lead, PO berstatus Draf)                                                                         | Disetujui otomatis oleh kebijakan server dan dieksekusi sinkron dalam transaksi pengiriman usulan. Record dibuat dengan `created_by_proposal_id`, tercatat di Audit, dan bisa dibatalkan satu klik dengan mengarsipkan selama belum terikat PO Dipesan. Hasil (`entity_id`, `version`) dikembalikan ke Hermes supaya langkah berikutnya bisa merujuk. |
| R2    | Berdampak keluar atau sulit dibatalkan (menandai PO Dipesan, mengubah deal ke Menang atau Kalah, penerimaan barang, penyesuaian stok, aksi massal, finalisasi roster, posting medsos) | Wajib persetujuan operator.                                                                                                                                                                                                                                                                                                                           |
| R3    | Dilarang (memindahkan uang, refund, pencairan, hapus permanen massal, ubah struktur ERP di MVP)                                                                                       | Handler tidak ada. Usulan ditolak server dan dicatat sebagai percobaan.                                                                                                                                                                                                                                                                               |

Kelas risiko ditetapkan server dari registri aksi di kode, bukan dipilih Hermes dan bukan pengaturan pengguna. Tidak ada pengaturan yang menurunkan R2 menjadi R1. Keputusan D5 (R1 otomatis) berlaku.

### 6.2 Siklus hidup proposal

```
dibuat -> (R1) disetujui_kebijakan -> dieksekusi -> berhasil | gagal
dibuat -> menunggu -> disetujui -> dieksekusi -> berhasil | gagal
                   -> ditolak
                   -> kedaluwarsa (24 jam tanpa jawaban = dibatalkan, bukan disetujui)
                   -> digantikan / basi (isi atau versi entitas berubah)
                   -> dibatalkan (operator atau Jeda agen sebelum disetujui)
```

Kedaluwarsa dihitung saat persetujuan dan saat eksekusi (`expires_at > now()`), bukan hanya oleh job penyapu.

### 6.3 Isi proposal dan ikatan persetujuan

1. `action_type` harus ada di registri. `params` divalidasi skema Zod milik aksi itu. Parameter berlebih ditolak.
2. `payload_hash` = SHA-256 dari JSON kanonik (`workspace_id`, `action_type`, `params`, `base_versions`, versi kebijakan).
3. Server mengisi dan memvalidasi `base_versions` dari entitas yang dituju (agen hanya menyebut id target); untuk aksi pembuatan `base_versions` boleh kosong. Hermes tidak menyusun versi sendiri.
4. Endpoint persetujuan menerima `payload_hash` yang ditampilkan di kartu persetujuan. Dalam satu transaksi: `SELECT ... FOR UPDATE` pada proposal, cocokkan hash yang dikirim dengan hash tersimpan, periksa `expires_at > now()`, periksa `workspaces.agent_paused = false` (`FOR SHARE`), lalu simpan `approved_payload_hash`.
5. `idempotency_key` unik per workspace. Kunci sama dengan `payload_hash` berbeda ditolak (409); dengan hash sama mengembalikan proposal yang ada.
6. Ringkasan dan dampak untuk kartu persetujuan dibuat server dari `params` (bukan teks bebas dari agen), supaya yang dilihat operator sama dengan yang dijalankan.

### 6.4 Eksekusi

Satu transaksi per eksekusi: kunci baris proposal (`FOR UPDATE`), pastikan status `disetujui` atau `disetujui_kebijakan`, hitung ulang hash dan bandingkan dengan `approved_payload_hash`, periksa `base_versions`. Handler aksi berjalan di dalam `SAVEPOINT`. Bila handler gagal: `ROLLBACK TO SAVEPOINT`, lalu proposal ditandai `gagal` dengan galat, audit dicatat, dan transaksi di-commit (kegagalan tercatat, perubahan bisnis tidak). Bila berhasil: audit sebelum dan sesudah, status `berhasil`. Eksekusi kedua untuk proposal yang sama tidak mengubah apa pun. Bila versi entitas berubah sejak proposal dibuat, proposal menjadi `digantikan` dan tidak dipaksakan.

Aksi dengan efek luar (misalnya mengirim email ke pemasok, tahap setelah MVP) tidak bisa dibuat atomik dengan basis data. Polanya transactional outbox: perubahan bisnis dan baris `outbox_events` ditulis dalam satu transaksi; worker memproses outbox secara idempoten dengan `provider_ref`; audit membedakan `eksekusi_diminta`, `eksekusi_berhasil`, `eksekusi_gagal`. Di MVP, `po.place` hanya mengubah status internal menjadi Dipesan dan menyiapkan teks pesan siap salin; tidak ada pengiriman luar.

### 6.5 Audit

Hanya tambah, tahan-ubah (tamper-evident), bukan tahan-rusak (tamper-proof): administrator basis data yang berkuasa masih dapat menulis ulang seluruh rantai. Setiap peristiwa menyimpan `hash = SHA-256(prev_hash || isi)` per workspace. Urutan dijaga `audit_chain_heads`: dalam transaksi yang sama dengan perubahan bisnis, kunci baris head (`FOR UPDATE`) di langkah paling akhir sebelum commit, hitung `seq` dan hash, sisipkan peristiwa, perbarui head. Jangkar hash ke penyimpanan independen ditunda sampai setelah MVP. Peristiwa mencakup: usulan dibuat, disetujui otomatis, disetujui, ditolak, kedaluwarsa, digantikan, dieksekusi, gagal, Jeda agen, percobaan R3. Layar Audit hanya baca (SELECT dengan RLS) dan menyediakan ekspor.

### 6.6 Jeda agen

`workspaces.agent_paused = true` menolak token agen baru, menolak pengiriman usulan baru, tidak memulai jalankan baru di worker, dan membatalkan usulan yang masih menunggu. Usulan yang sudah disetujui dan sedang atau akan dieksekusi tetap berjalan dan operator diberi tahu. Melanjutkan agen mengembalikan penerimaan jalankan baru.

### 6.7 Registri aksi awal

| Aksi                                                              | Kelas | Catatan                                                           |
| ----------------------------------------------------------------- | ----- | ----------------------------------------------------------------- |
| `contact.create`, `lead.create`, `organization.create`            | R1    |                                                                   |
| `supplier.create`, `product.create`, `supplier_price.set`         | R1    |                                                                   |
| `po.create_draft`                                                 | R1    | Total dihitung server                                             |
| `po.place` (Draf menjadi Dipesan, menyiapkan pesan untuk pemasok) | R2    | MVP: status internal dan teks salin; pengiriman email setelah MVP |
| `po.receive` (penerimaan barang, menambah stok)                   | R2    | Idempoten lewat `source_key`                                      |
| `deal.set_stage` ke Menang atau Kalah                             | R2    | Alasan kalah wajib                                                |
| `staff.create`, `staff.update`, `staff.archive`                   | R1    |                                                                   |
| `shift_type.create`, `shift_type.update`, `shift_type.archive`    | R1    |                                                                   |
| `shift.assign`, `shift.remove`                                    | R1    | Hanya shift draf; tumpang tindih ditolak                          |
| `roster.release` (satu bulan, draf menjadi dirilis)               | R2    | Terikat ke versi shift draf bulan itu                             |
| `stock.adjust`                                                    | R2    | Mengubah angka stok                                               |
| aksi massal apa pun                                               | R2    |                                                                   |
| aksi uang                                                         | R3    | Tidak ada handler                                                 |

## 7. Integrasi Hermes

Hermes adalah layanan terpisah (API kompatibel OpenAI) di VPS instabox. Penyedia model tidak dikunci (Codex, Claude, Gemini, atau gateway) dan diatur lewat konfigurasi Hermes. Tool bawaan Hermes tidak diganti. Nacel hanya menambah plugin `nacel-tools`. Plugin dan berkas lingkungan proyek HECTIC di box yang sama tidak boleh ditimpa; Nacel memakai berkas dan plugin sendiri.

### 7.1 Alur chat (agen berjalan di luar permintaan web)

Keputusan 14: jalankan agen tidak bergantung pada umur satu fungsi Vercel.

1. Operator mengirim pesan di panel chat. Server (Vercel) mengecek kuota dan Jeda agen, membuat `agent_runs` berstatus `antre`, menyimpan pesan pengguna, dan membuat job pg-boss dengan `workspace_id` dari sesi. Respons langsung dikembalikan ke browser dengan `run_id`.
2. Worker di VPS instabox mengambil job, memulai transaksi tenant lewat `withWorkspace`, menerbitkan token jalankan, memanggil Hermes, dan menyimpan keluaran bertahap ke `agent_events` (potongan teks diringkas per interval, bukan per token).
3. Hermes memakai tool Nacel dengan token jalankan. Tool baca (R0) mengembalikan data workspace. Tool `submit_proposal` mengirim usulan ke gerbang aksi (bagian 6).
4. Browser membaca `agent_events` berdasarkan `run_id` dan urutan `seq` lewat polling pendek (sekitar 1 sampai 2 detik selama jalankan aktif, berhenti setelah selesai). Kartu persetujuan inline muncul dari event `usulan` dan dari menu Persetujuan.
5. Setelah persetujuan, eksekusi berjalan di server dan hasilnya tampil di chat dan Audit. Jalankan agen tidak menunggu persetujuan manusia; usulan R2 menjadi `menunggu` dan jalankan selesai.
6. Blok `finally` pada worker selalu menutup `agent_runs`, mencabut token jalankan, dan mencatat pemakaian token, termasuk bila Hermes terputus atau melewati batas waktu.

### 7.2 Token jalankan

Token opak berformat `api-` + 40 karakter base32, berlaku 180 detik, dikirim worker ke Hermes sebagai id sesi (`X-Hermes-Session-Id`) dan diteruskan plugin ke Tool API bersama kunci tool bersama. Server hanya menyimpan hash SHA-256 (`run_tokens`) yang terikat `workspace_id`, `user_id`, dan `run_id`, dan mencabutnya saat jalankan selesai, saat reaper menutup run macet, atau saat Jeda agen. Tool tidak pernah menerima `workspace_id` sebagai parameter. Token yang bocor hanya berlaku untuk satu workspace dan satu jalankan.

### 7.3 Tool API

| Tool                                                                                         | Kelas | Fungsi                                |
| -------------------------------------------------------------------------------------------- | ----- | ------------------------------------- |
| `list_products`, `get_stock`, `list_suppliers`, `list_purchase_orders`, `get_purchase_order` | R0    | Baca                                  |
| `list_leads`, `get_lead`, `list_deals`, `get_deal`, `get_contact`                            | R0    | Baca                                  |
| `list_staff`, `list_shift_types`, `list_shifts` (per bulan)                                  | R0    | Baca                                  |
| `get_agent_context`                                                                          | R0    | Ringkasan workspace dan versi entitas |
| `submit_proposal(action_type, params, idempotency_key)`                                      | R1/R2 | Satu-satunya jalur tulis              |

MCP internal membungkus tool baca yang sama (baca-saja) untuk klien MCP lain di masa depan. Tool tulis tidak pernah diekspos lewat MCP.

### 7.4 Hermes dan worker di VPS instabox

Keputusan pemilik: Hermes berjalan di box instabox (saat ini `box-2432c9`, kontainer Docker `hermes`, port 8642). Worker pg-boss berjalan sebagai proses terpisah di VPS instabox (kontainer atau layanan sendiri, supaya restart salah satu tidak mematikan yang lain).

1. Worker memanggil Hermes lewat alamat lokal atau URL port yang dipublikasikan dengan kunci API server; kunci hanya ada di variabel lingkungan worker. Hermes memanggil Tool API Nacel lewat URL publik Nacel (Vercel) dengan token jalankan, lewat HTTPS.
2. Worker memakai koneksi langsung (bukan pooled) ke Neon bila memakai `LISTEN/NOTIFY`; polling tetap jalan sebagai cadangan. Ukuran pool worker kecil (2 sampai 3) agar tidak menghabiskan koneksi.
3. Berkas lingkungan dan plugin Nacel terpisah dari yang dipakai proyek HECTIC di box yang sama.
4. Ketersediaan, risiko nyata: box yang ada sekarang tampak berada di paket gratis (status `suspended`, jeda idle 30 menit, batas jalan 480 menit, hanya satu pilihan ukuran 4 vCPU / 8 GiB). Pada paket gratis, box berhenti sendiri saat idle dan setelah batas jalan, dan permintaan masuk tidak bisa membangunkannya selama masa tunggu (5 sampai 20 menit, lalu 60 sampai 135 menit bila berulang). Karena worker dan Hermes sama-sama di box ini, antrean agen ikut berhenti. Selama penjurian 6 sampai 19 Jan, juri bisa menemukan agen tidak aktif berjam-jam. Ini belum dikonfirmasi di dasbor; paket dan harga dicek pemilik. Paket berbayar tidak punya batas jalan dan masa tunggu, dan jeda idle bisa dimatikan (keputusan D7).
5. Perilaku Nacel saat Hermes atau worker tidak tersedia: `agent_runs` yang menggantung melewati batas waktu menjadi `gagal`, chat menampilkan keadaan jelas ("agen sedang tidak aktif"), dan semua fitur non-agen tetap bekerja. Nacel mencoba membangunkan box lewat API instabox dengan kunci API terbatas bila tidak sedang masa tunggu. Tidak ada usulan palsu atau balasan karangan.
6. Pemeriksaan kesehatan: Nacel memeriksa Hermes dan worker (detak jantung di basis data) dan menampilkan statusnya di Koneksi.
7. Rahasia (kunci API server Hermes, kunci instabox) tidak pernah dicetak, dicatat, atau dimasukkan ke repositori.

## 8. Studio poster (setelah jalur emas)

Template poster berbentuk dokumen `.figcraft` dengan slot bernama (judul, harga, foto). Server merender lewat `figcraft-cli render`, mengisi slot dari form dan dari agen. Foto katalog tidak masuk poster otomatis, hanya yang dipilih atau dilampirkan operator. Poster hasil menjadi draf yang diajukan lewat gerbang aksi sebelum diposting. Diuji 20 Des 2026 di box instabox (x86_64, glibc 2.41): resep ke PNG 1080x1350 dalam 0,3 dtk, foto 23 MB aman, 8 render paralel aman. Hasil piksel tidak identik antar mesin, jadi render hanya terjadi di worker dan tes tidak membandingkan hash. Vercel tidak cocok menjalankannya (biner 122 MiB); worker VPS instabox menjalankannya.

Tahap 1 (dibangun): template di kode (`src/lib/studio/templates.ts`, bukan tabel), tabel `posters` dan `poster_files` (berkas di Postgres `bytea`, batas 2 MB per unggahan dan 10 unggahan per workspace, render lama dihapus saat render baru selesai), aksi `poster.create_draft` dan `poster.update_slots` (R1), `poster.approve` (R2, harga dicek ulang ke `products.sell_price_idr`). Status: antre, merender, siap, disetujui, gagal. Worker mengambil antrean lewat fungsi `SECURITY DEFINER` (migrasi 0010), menulis hasil hanya bila `posters.version` cocok, dan pembersih menggagalkan render macet. Berkas disajikan lewat `/studio/berkas/[id]` setelah pemeriksaan sesi dan RLS (bukan URL bertanda tangan).

## 9. Struktur repositori

```
src/
  lib/
    server/
      db/            skema, withWorkspace, migrasi
      auth/          konfigurasi autentikasi, sesi, pembatas laju
      gateway/       registri aksi, kebijakan risiko, proposal, eksekusi, audit
      actions/       handler per aksi (contact, supplier, product, po, deal)
      agent/         pembuatan run, token jalankan, kuota, pembacaan agent_events
      tools/         Tool API untuk Hermes, MCP baca-saja
    components/      shadcn-svelte, komponen layar
  routes/            halaman, form actions, rute API
migrations/          SQL (peran, RLS, view, fungsi SECURITY DEFINER, tabel)
worker/              proses pg-boss di VPS (klien Hermes, outbox, jalankan agen); Python OR-Tools (Shift, setelah MVP)
tests/               tenancy, gerbang, e2e jalur emas
docs/                dokumen ini
LICENSE              AGPL-3.0
```

Aturan kode: tanpa komentar kecuali atribusi atau satu baris alasan yang tidak terlihat dari kode (aturan proyek). Kode yang diadaptasi dari repo lain memakai header sumber, lisensi, dan apa yang diadaptasi.

## 10. Pengujian

| Jenis                       | Isi                                                                                                                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tenancy                     | Lima tes bagian 3 butir 10; RLS tanpa pengaturan konteks; kunci asing silang; view; Audit; worker                                                                                          |
| Gerbang                     | Hash tidak cocok, versi berubah, replay, kunci idempotensi sama dengan hash berbeda, kedaluwarsa, Jeda agen, R3 ditolak, eksekusi ganda, kegagalan handler tercatat tanpa perubahan bisnis |
| Audit                       | Rantai hash utuh, penulisan paralel tidak bercabang, UPDATE dan DELETE ditolak                                                                                                             |
| Agen                        | Tool tulis tidak ada selain `submit_proposal`; token dicabut berfungsi; kuota; satu jalankan aktif per workspace                                                                           |
| E2E                         | Jalur demo emas dari pendaftaran sampai Audit; keadaan kosong tiap menu                                                                                                                    |
| Aksesibilitas dan responsif | Lebar 360, 390, 768, 1024, desktop; target sentuh 44 px; `prefers-reduced-motion`                                                                                                          |

## 11. Operasi

1. Deploy: aplikasi web di Vercel (keputusan pemilik 19 Des), fungsi pendek tanpa proses panjang; basis data Neon (keputusan 14); Hermes dan worker di VPS instabox (bagian 7.4). Aplikasi harus hidup sampai 19 Jan 2027.
2. Neon: wilayah Singapura; endpoint pooled untuk web, endpoint langsung untuk worker dan migrasi; fungsi Vercel diletakkan di wilayah dekat basis data. Paket gratis tidak aman untuk masa penjurian: worker yang terus polling menjaga komputasi tetap aktif dan dapat menghabiskan kuota jam komputasi, dan komputasi tidur setelah 5 menit tanpa aktivitas. Disarankan paket berbayar dengan scale-to-zero dimatikan selama penjurian (keputusan D9). Klaim kuota dan perilaku paket perlu diuji.
3. Batas Vercel (dari ChatGPT, keyakinan tinggi, perlu diuji pada proyek): durasi fungsi bawaan dan maksimum 300 detik pada Hobby, maksimum 800 detik pada Pro. Karena agen berjalan di worker, batas ini tidak mengikat jalur chat.
4. Cadangan Postgres dan uji pemulihan sebelum 6 Jan. Pemantauan galat dan ketersediaan, endpoint kesehatan, log terstruktur tanpa rahasia.
5. Rahasia hanya di variabel lingkungan atau penyimpanan rahasia; tidak pernah dicetak atau dicatat.
6. Repositori publik memerlukan README dengan 9 bagian yang diminta lomba dan tautan hidup tanpa dinding login atau akun demo. Video demo bukan bagian repositori dan diurus terpisah nanti.

## 12. Urutan pembangunan

| Tahap | Isi                                                                                                                                                                       | Selesai bila                                                            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| M0    | Kerangka SvelteKit di Vercel, token tema, cangkang aplikasi, CI, Neon, peran basis data, RLS, view, fungsi SECURITY DEFINER                                               | Lima tes tenancy lulus                                                  |
| M1    | Sesi kustom mengikuti pola Lucia, masuk lewat QR dan lewat email + kata sandi akun demo (scrypt), `create_workspace_for_user`, workspace kosong, keadaan kosong tiap menu | Tes tenancy dua workspace dan tes QR dan kata sandi demo lulus lewat UI |
| M2    | Gerbang aksi, audit berantai, registri aksi awal, layar Persetujuan dan Audit                                                                                             | Tes gerbang dan audit lulus                                             |
| M3    | Worker di VPS, plugin `nacel-tools` untuk Hermes, token jalankan, kuota, panel chat, `agent_events`, kartu persetujuan inline                                             | Agen mengirim usulan R1 dan R2                                          |
| M4    | Stok dan PO (jalur emas), Dashboard, skrip seed demo lewat gerbang aksi, kolam workspace demo dan QR                                                                      | E2E jalur emas lulus di workspace demo dan workspace kosong             |
| M5    | CRM (Lead, Deal, Kontak, Organisasi), Penjualan dan impor laporan                                                                                                         | Halaman dasar semua menu ada                                            |
| M6    | Kas, Medsos, Shift, Studio, Koneksi                                                                                                                                       | Halaman dasar semua menu ada                                            |
| M7    | Detail setelah MVP: Kanban, impor CSV CRM, 2FA, editor Studio, solver Shift, email PO, perubahan struktur ERP                                                             | Dikerjakan setelah M0 sampai M6 stabil                                  |

Semua menu muncul sejak M1 sebagai halaman dasar yang jujur (keadaan kosong dan fungsi inti), tanpa tombol mati dan tanpa data rekaan.

## 13. Keputusan terbuka

| Kode | Keputusan                                                   | Usulan awal                                                                                                                                                                                                                           |
| ---- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D7   | Paket instabox untuk box Hermes dan worker selama penjurian | Paket gratis dipakai selama pengembangan dengan pemeliharaan manual (bangunkan box saat kerja); keputusan berbayar atau tidak diambil paling lambat sekitar 1 Jan 2027, karena penjurian 6 sampai 19 Jan tidak bisa dipelihara manual |
| D9   | Paket Neon selama penjurian                                 | Idem: gratis saat pengembangan (jalankan worker hanya saat perlu atau longgarkan polling agar kuota jam komputasi tidak habis); berbayar dengan scale-to-zero dimatikan diputuskan sebelum penjurian                                  |

Sudah diputuskan: D1 juri masuk lewat QR akun demo, pendaftaran mandiri ditutup di instans hosted (pemilik); D2 kuota per workspace dilonggarkan, pengaman global tetap wajib (pemilik, bagian 4a); D3 lisensi AGPL-3.0 mengikuti frappe/crm (pemilik); D4a deploy di Vercel (pemilik); D5 R1 otomatis, R2 wajib persetujuan; D6 PO berhenti di status Dipesan dan teks salin; D4b dan D8 dan keputusan model data lewat pemungutan suara (bagian 14).

## 14. Hasil pemungutan suara (agy, ChatGPT, Claude)

Aturan pemilik: sepakat atau suara terbanyak.

| Kode | Pertanyaan          | agy                                  | ChatGPT                                 | Claude                      | Putusan                                                                                                                                    |
| ---- | ------------------- | ------------------------------------ | --------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| V1   | Kunci utama         | uuidv7 dari aplikasi                 | uuid v4 default DB                      | uuid v4 default DB          | UUID v4 default DB; aplikasi boleh menyuplai v4                                                                                            |
| V2   | Stok                | ledger + view                        | ledger + view                           | ledger + view               | Ledger + view `security_invoker`                                                                                                           |
| V3   | Persetujuan         | di baris `proposals`                 | di baris `proposals`                    | di baris `proposals`        | Di baris `proposals`, plus `approved_payload_hash`                                                                                         |
| V4   | Audit               | rantai hash per workspace            | rantai hash per workspace               | rantai hash per workspace   | Rantai hash dengan `audit_chain_heads`                                                                                                     |
| V5   | Tenancy             | satu skema + RLS                     | satu skema + RLS                        | satu skema + RLS            | Satu skema + RLS + kunci asing gabungan                                                                                                    |
| V6   | Tipe status         | text + CHECK                         | text + CHECK                            | text + CHECK                | Text + CHECK                                                                                                                               |
| P1   | Postgres (D4b)      | Supabase hanya Postgres              | Neon                                    | Neon                        | Neon; alasan saya: integrasi Vercel, percabangan basis data untuk tes tenancy, dan keduanya sama-sama butuh paket berbayar untuk penjurian |
| P2   | Worker pg-boss (D8) | worker selalu hidup di host terpisah | idem                                    | idem                        | Worker selalu hidup di VPS instabox                                                                                                        |
| P3   | Chat                | SSE lewat fungsi Vercel              | agen di luar permintaan web, UI polling | agen di luar permintaan web | Agen di worker, UI membaca `agent_events` lewat polling pendek                                                                             |

Temuan peninjauan yang sudah dimasukkan ke draf 2: view tanpa `security_invoker` membocorkan lintas workspace; tabel anak tanpa `workspace_id` dan kunci asing yang tidak mengikat tenant; kunci idempotensi unik global; kontradiksi rollback dan pencatatan kegagalan; balapan rantai audit; eksekusi R1 sinkron agar Hermes menerima id; `base_versions` disusun server; penomoran PO dan pembulatan rupiah; bootstrap RLS saat daftar dan masuk; pengikatan hash persetujuan, kedaluwarsa, dan balapan Jeda agen; pembatalan R1 lewat arsip; unit produk bebas; indeks unik satu jalankan aktif; kendala CHECK; outbox untuk efek luar; penerimaan barang terpisah dari status PO; worker sebagai jalur pintas tenancy.
