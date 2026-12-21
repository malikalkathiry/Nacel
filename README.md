# Nacel

Business OS (ERP + CRM) open-source untuk UMKM Indonesia. Satu operator dan satu agen AI (Hermes) menjalankan toko: agen menyiapkan data dan usulan, operator menyetujui setiap aksi yang berdampak, server yang mengeksekusi, dan semuanya tercatat di Audit.

- Aplikasi berjalan: https://nacell-id.vercel.app
- Lisensi: AGPL-3.0

## Fitur utama

- **Agen dengan persetujuan manusia.** Hermes memanggil alat Nacel, memecah tugas, lalu mengajukan usulan. Aksi yang mengubah data (R1) dan aksi berdampak (R2) lewat gerbang persetujuan. Hermes tidak pernah memegang kredensial maupun menulis langsung ke basis data.
- **Modul bisnis:** Dasbor, Stok (lokasi, batch, kedaluwarsa), CRM (lead, deal, kontak, organisasi), Penjualan (pesanan, impor laporan marketplace), Kas (rekening, kategori, impor mutasi, pembaca email bank), Staf (jadwal shift), Studio (poster dari lapisan, bukan gambar AI), Medsos (kanal dan jadwal posting), Koneksi, dan Profil.
- **Isolasi antar-workspace di basis data.** Row level security (ENABLE + FORCE) pada semua tabel bisnis, dibuktikan oleh tes isolasi.
- **Brankas kredensial terenkripsi.** AES-256-GCM per workspace. Hanya worker yang bisa membuka isinya, dan tidak ada rahasia di kolom basis data, UI, log, maupun keluaran agen.
- **Audit append-only** untuk setiap aksi, termasuk persetujuan dan penolakan.

## Tech stack

SvelteKit 2 dan Svelte 5, TypeScript, Tailwind CSS, shadcn-svelte, Drizzle ORM, Postgres 16 (Neon di produksi), pg-boss untuk antrean, Hermes sebagai agen (plugin `hermes/plugins/nacel-tools`), Vercel untuk web, dan worker Node di server terpisah.

## Prasyarat sistem

Node 24 atau lebih baru dan npm. Tes dan pengembangan lokal memakai Postgres 16 bawaan paket `embedded-postgres`, jadi Docker tidak diperlukan.

## Variabel lingkungan

Salin `.env.example` menjadi `.env.local`. Jangan memasukkan rahasia ke repositori.

| Variabel                                      | Dipakai oleh | Fungsi                                                                                          |
| --------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                | web          | koneksi Postgres, peran `nacel_app`                                                             |
| `RATE_LIMIT_PEPPER`                           | web          | rahasia acak untuk hash IP pada pembatas laju                                                   |
| `DEMO_LOGIN_ENABLED`                          | web          | `true` membuka masuk lewat tautan demo                                                          |
| `AGENT_GLOBAL_ENABLED`                        | web, worker  | `true` menyalakan agen                                                                          |
| `MEDSOS_BROWSER_ENABLED`                      | web, worker  | `true` menyalakan mode eksperimen browser (bawaan mati/`false`)                                 |
| `MEDSOS_BROWSER_ALLOW_NO_SANDBOX`             | worker       | `true` mengizinkan Chromium `--no-sandbox` jika sandbox OS tidak tersedia (bawaan mati/`false`) |
| `AGENT_TOOL_KEY`                              | web          | sama dengan `NACEL_TOOL_KEY` di Hermes                                                          |
| `SECRETS_KEY`, `SECRETS_KEY_VERSION`          | web, worker  | kunci brankas (`openssl rand -base64 32`) dan versinya                                          |
| `WORKER_DATABASE_URL`                         | worker       | koneksi Postgres, peran `nacel_worker`                                                          |
| `HERMES_API_URL`, `HERMES_API_KEY`            | worker       | alamat dan kunci API Hermes                                                                     |
| `ADMIN_DATABASE_URL`, `MIGRATOR_DATABASE_URL` | migrasi      | pembuatan peran dan penerapan migrasi                                                           |

## Memulai

```sh
npm install
npm run db:dev
npm run dev
```

`npm run db:dev` menjalankan Postgres bawaan di port 54329, membuat peran, menerapkan migrasi, membuat satu akun demo, menulis `.env.local`, dan mencetak tautan masuk demo. Untuk agen lokal, jalankan `npx jiti scripts/fake-hermes.ts` (pengganti Hermes) dan `node --env-file=.env.local worker/index.ts`.

Perintah lain:

```sh
npm test
npm run lint
npm run check
npm run build
```

Panduan deploy web, worker, dan Hermes ada di `docs/deploy.md`.

## Contoh penggunaan

1. Buka aplikasi dan masuk dengan akun demo (lihat bawah).
2. Buka `/agen` dan tulis permintaan, misalnya "buat pesanan untuk pelanggan Budi, dua kaus ukuran M".
3. Agen memecah tugas, mencari produk dan kontak lewat alat read-only, lalu mengajukan usulan aksi.
4. Operator membuka persetujuan, memeriksa rincian, dan menyetujui atau menolak. Server baru mengeksekusi setelah disetujui, dan hasilnya tercatat di Audit.

## Akun demo

Workspace demo ("Toko Demo") sengaja kosong, tanpa data contoh.

- Alamat masuk: https://nacell-id.vercel.app/masuk
- Email: `demo@nacel.example`
- Kata sandi: `NacelDemo2026`
- Tautan masuk sekali pakai (berlaku sampai 1 Maret 2027): https://nacell-id.vercel.app/demo/enter#DDwqq_NxAhECzrp6vSlx-nqy7UNf1rO7e-d107y-66E

Akun demo tidak bisa mengganti kata sandi atau nama.

## Tes isolasi

`tests/tenancy` membuktikan bahwa satu workspace tidak bisa membaca, mengubah, atau mengacu data workspace lain, termasuk lewat view, Audit, dan worker pg-boss. Setiap modul baru wajib melewati tes ini.

## Keamanan renderer Studio

Renderer Konva di worker menjalankan proses anak terpisah (`worker/konva-child.ts`) dengan variabel lingkungan minimal (tanpa `DATABASE_URL`, kunci brankas, maupun kunci Hermes), preflight dimensi raster sebelum decode, batas RSS 512 MB, timeout `SIGKILL` 30 detik, serta izin Node `--permission` hanya baca ke modul Studio, dependensi, dan `static/fonts`. Batasan: flag `--allow-addons` diaktifkan untuk memuat addon native `@napi-rs/canvas`, sehingga isolasi syscall native penuh tetap bergantung pada batas container/OS di host worker.

## Eksperimen browser media sosial (belum terbukti terhadap Instagram sungguhan)

Di `/koneksi`, kartu **Eksperimen browser (tanpa API resmi)** terpisah dari kartu OAuth untuk akun toko yang belum bisa memakai API resmi:

- **Status jujur:** belum terbukti terhadap Instagram sungguhan; saat uji spike dari IP datacenter `box-2432c9`, `https://www.instagram.com/accounts/login/` langsung mengembalikan `HTTP/2 429`. Seluruh alur yang teruji saat ini memakai situs tiruan lokal. Otomasi browser berisiko membuat platform membatasi atau memblokir akun.
- **Alur Opsi A:** operator menekan _Sambungkan lewat komputer saya_ untuk membuat kode sekali pakai (`nmbc_...`, TTL 10 menit, hanya hash disimpan), lalu menjalankan `node scripts/connect-social.ts --url <alamat> --platform <instagram|facebook|tiktok> --code <kode>` di komputer sendiri. Skrip memakai `playwright-core` (Apache-2.0) + Chromium/Chrome/Brave lokal dengan sandbox browser normal (tanpa `--no-sandbox`), menyaring cookie hanya untuk domain platform (`<= 16.368` byte, tanpa menyimpan cookie di disk), lalu mengunggahnya via `POST /api/koneksi/browser/upload` (token-only tanpa Cookie/Origin, berbatas laju IP/kode).
- **Brankas & isolasi worker:** cookie sesi dienkripsi AES-256-GCM di `workspace_secrets` (`SECRETS_KEY`). Worker induk membaca `ciphertext`/`nonce`/`key_version` beserta satu kunci versi terkait, lalu mengirimkannya melalui pipa `stdin` (bukan `argv`, `process.env`, log, maupun pesan IPC `process.send`) ke proses anak `worker/social-browser-child.ts` yang mendekripsi cookie di memori proses anak (`env` minimal tanpa `DATABASE_URL` maupun `SECRETS_KEY`). Proses anak berjalan dalam process group (`PGID`) terpisah dengan Node `--permission`, pemantauan RSS agregat grup proses (`Node + Chromium`, batas `512` MB), dan timeout `SIGKILL` ke seluruh grup proses (`30` detik). Kemampuan awal hanya baca (komentar, mention, metrik profil), berbatas 1 sesi serentak, jeda acak `45–75` detik, dan maksimal `6` bacaan per kanal per hari; setiap respons `HTTP 429` atau checkpoint mengubah status ke `Perlu verifikasi` agar operator menyelesaikan verifikasi langsung di komputernya. Posting tetap selalu lewat persetujuan `R2`, tersedia tombol _Putuskan sesi_, dan saklar global `MEDSOS_BROWSER_ENABLED` **mati secara bawaan** (`false`) sampai operator menyalakannya (`true`).
- **Sandbox Chromium (gagal tertutup):** saat diuji di `box-2432c9` sebagai user `nacel-worker`, `/usr/bin/chromium --headless --disable-gpu --disable-dev-shm-usage` tanpa `--no-sandbox` gagal memuat halaman (`Network service crashed` / `net::ERR_ABORTED`). Karena itu worker **gagal tertutup**: tanpa `MEDSOS_BROWSER_ALLOW_NO_SANDBOX=true` (bawaan mati/`false`, nilai selain `'true'` ditolak), worker menolak menjalankan sesi tanpa mengubah status kanal, menampilkan alasan sebagai keadaan pembaca (`Pembaca belum aktif di server ini.`), dan mencatat audit paling banyak sekali per periode harian. Menyalakan `MEDSOS_BROWSER_ALLOW_NO_SANDBOX=true` menonaktifkan sandbox Chromium (`--no-sandbox`) saat membuka halaman eksternal yang tidak tepercaya bersama cookie sesi—jika renderer Chromium dieksploitasi, kode berbahaya berjalan sebagai user worker tanpa isolasi sandbox browser (dan Playwright masih memerlukan `--allow-child-process` pada proses anak Node). Bila operator tetap menyalakannya di server tanpa sandbox Chromium, sangat disarankan menjalankan worker di bawah pembatas OS tambahan seperti cgroup atau `systemd-run` dengan `MemoryMax` serta user OS terpisah tanpa akses rahasia lain.
- **Prasyarat host worker & operator:** perlu biner Chromium/Chrome lokal (`/usr/bin/chromium` sudah terpasang di `box-2432c9`), karena `npm install --ignore-scripts` memasang `playwright-core` tanpa mengunduh browser tambahan.

## Lisensi dan penghargaan

AGPL-3.0, mengikuti frappe/crm. Pola dan komponen dari proyek terbuka lain (InvenTree, frappe/crm, frappe/hrms, Bigcapital, shadcn-svelte, pdfme, Timefold, OR-Tools, MetaMCP, imapflow, mailparser, figcraft, better-auth) beserta lisensinya dicantumkan di `NOTICE`.
