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

| Variabel                                         | Dipakai oleh | Fungsi                                                                                          |
| ------------------------------------------------ | ------------ | ----------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                   | web          | koneksi Postgres, peran `nacel_app`                                                             |
| `RATE_LIMIT_PEPPER`                              | web          | rahasia acak untuk hash IP pada pembatas laju                                                   |
| `DEMO_LOGIN_ENABLED`                             | web          | `true` membuka masuk lewat tautan demo                                                          |
| `AGENT_GLOBAL_ENABLED`                           | web, worker  | `true` menyalakan agen                                                                          |
| `MEDSOS_BROWSER_ENABLED`                         | web, worker  | `true` menyalakan mode eksperimen browser (bawaan mati/`false`)                                 |
| `MEDSOS_BROWSER_ALLOW_NO_SANDBOX`                | worker       | `true` mengizinkan Chromium `--no-sandbox` jika sandbox OS tidak tersedia (bawaan mati/`false`) |
| `AGENT_TOOL_KEY`                                 | web          | sama dengan `NACEL_TOOL_KEY` di Hermes                                                          |
| `SECRETS_KEY`, `SECRETS_KEY_VERSION`             | web, worker  | kunci brankas (`openssl rand -base64 32`) dan versinya                                          |
| `WORKER_DATABASE_URL`                            | worker       | koneksi Postgres, peran `nacel_worker`                                                          |
| `HERMES_API_URL`, `HERMES_API_KEY`               | worker       | alamat dan kunci API Hermes                                                                     |
| `META_CLIENT_ID`, `META_CLIENT_SECRET`           | web          | OAuth Facebook Login (Page Facebook)                                                            |
| `INSTAGRAM_CLIENT_ID`, `INSTAGRAM_CLIENT_SECRET` | web          | Instagram App ID & Secret untuk Business Login for Instagram                                    |
| `THREADS_CLIENT_ID`, `THREADS_CLIENT_SECRET`     | web          | Threads App ID & Secret untuk OAuth Threads API (`THREADS_OAUTH_BASE_URL` opsional untuk tes)   |
| `TIKTOK_CLIENT_ID`, `TIKTOK_CLIENT_SECRET`       | web          | OAuth TikTok                                                                                    |
| `ADMIN_DATABASE_URL`, `MIGRATOR_DATABASE_URL`    | migrasi      | pembuatan peran dan penerapan migrasi                                                           |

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

Di `/koneksi`, kartu **Eksperimen pendamping lokal (tanpa API resmi)** terpisah dari kartu OAuth untuk akun toko yang belum bisa memakai API resmi:

- **Status jujur:** belum terbukti terhadap Instagram sungguhan; saat uji spike dari IP datacenter `box-2432c9`, `https://www.instagram.com/accounts/login/` langsung mengembalikan `HTTP/2 429`. Seluruh alur yang teruji saat ini memakai situs tiruan lokal. Otomasi browser berisiko membuat platform membatasi atau memblokir akun.

### Menjalankan pendamping di komputer sendiri

- **Pendekatan utama (pendamping lokal):** login dan pembacaan berjalan langsung di komputer operator memakai **profil browser khusus Nacel** (`~/.local/share/nacel-companion/profiles/<channelId>` lewat `launchPersistentContext`), **bukan** profil Chrome harian user dan **tidak pernah** menyambung ke Chrome berjalan lewat CDP (`connectOverCDP`) agar tidak menyentuh sesi lain milik user. Hanya skrip tetap (`scripts/nacel-companion.ts`) yang membaca halaman; tidak ada agen LLM yang menggerakkan browser, dan penjadwalan posting tetap selalu lewat persetujuan `R2`.
- **Prasyarat komputer operator:** Node.js terpasang dan pasang Chromium Playwright dengan menjalankan `npx playwright install chromium`. Pendamping berjalan dengan sandbox browser normal (**tanpa `--no-sandbox`**).
- **Langkah menjalankan:**
  1. Di `/koneksi`, klik _Sambungkan pendamping lokal_ untuk menerbitkan kode pairing sekali pakai (`nmbc_...`, TTL 10 menit, hanya `code_hash` tersimpan di server).
  2. Jalankan `node scripts/nacel-companion.ts --url <alamat Nacel> --code <kode>`. Kode ditukar lewat `POST /api/pendamping/pairing` menjadi token pendamping (`nmcp_...`, 192-bit, terikat ke workspace dan kanal, hanya `token_hash` di server) yang disimpan lokal di `~/.config/nacel-companion/config.json` (izin berkas `0600`), lalu membuka Chromium berkepala pada profil khusus Nacel untuk login langsung (termasuk 2FA). **Tidak ada cookie sesi atau kata sandi yang dikirim ke server atau dicatat di log.**
  3. Jalankan `node scripts/nacel-companion.ts --watch` (atau `--once`) di komputer Anda. Pendamping memeriksa tugas jatuh tempo lewat `GET /api/pendamping/tugas` dan mengirim hasil bacaan (komentar, mention, metrik profil) lewat `POST /api/pendamping/hasil` melalui HTTPS bertoken tanpa memegang kredensial basis data (berlaku saklar global `MEDSOS_BROWSER_ENABLED`, jeda acak `45–75` detik, batas `6` bacaan per kanal per hari, serta batas laju per IP dan token). Jalankan `--login` bila perlu menyelesaikan checkpoint/login ulang di profil lokal, atau klik _Putuskan pendamping_ di `/koneksi` untuk mencabut token.
- **Batas jujur & status kesalahan:** komputer operator harus menyala dan terhubung internet saat sinkronisasi berjalan. Status kanal `Perlu verifikasi` hanya dipakai bila sesi lokal ditolak (checkpoint atau `HTTP 429`), sedangkan kegagalan konfigurasi lokal (misalnya Chromium belum terpasang) dicatat sebagai _Keadaan pendamping_ tanpa mengubah status kanal. Rujukan: `playwright-core` (Apache-2.0) `launchPersistentContext` dan pola kode pairing sekali pakai dari `scripts/connect-social.ts` (F); celah acuan: protokol HTTPS `GET /api/pendamping/tugas`, `POST /api/pendamping/hasil`, dan runner `scripts/nacel-companion.ts` tidak memakai repo rujukan terpisah karena belum ada implementasi permisif yang setara.
- **Mode lanjutan F (opsional eksplisit):** jalur unggah `storageState` terenkripsi (`scripts/connect-social.ts` -> `POST /api/koneksi/browser/upload`) dipertahankan hanya bila operator mencentang pilihan mode lanjutan F secara eksplisit pada dialog sambung.
- **Brankas & isolasi worker (untuk mode lanjutan F):** cookie sesi dienkripsi AES-256-GCM di `workspace_secrets` (`SECRETS_KEY`). Worker induk membaca `ciphertext`/`nonce`/`key_version` beserta satu kunci versi terkait, lalu mengirimkannya melalui pipa `stdin` (bukan `argv`, `process.env`, log, maupun pesan IPC `process.send`) ke proses anak `worker/social-browser-child.ts` yang mendekripsi cookie di memori proses anak (`env` minimal tanpa `DATABASE_URL` maupun `SECRETS_KEY`). Proses anak berjalan dalam process group (`PGID`) terpisah dengan Node `--permission`, pemantauan RSS agregat grup proses (`Node + Chromium`, batas `512` MB), dan timeout `SIGKILL` ke seluruh grup proses (`30` detik). Kemampuan awal hanya baca (komentar, mention, metrik profil), berbatas 1 sesi serentak, jeda acak `45–75` detik, dan maksimal `6` bacaan per kanal per hari; setiap respons `HTTP 429` atau checkpoint mengubah status ke `Perlu verifikasi` agar operator menyelesaikan verifikasi langsung di komputernya. Posting tetap selalu lewat persetujuan `R2`, tersedia tombol _Putuskan sesi_, dan saklar global `MEDSOS_BROWSER_ENABLED` **mati secara bawaan** (`false`) sampai operator menyalakannya (`true`).
- **Sandbox Chromium (gagal tertutup):** saat diuji di `box-2432c9` sebagai user `nacel-worker`, `/usr/bin/chromium --headless --disable-gpu --disable-dev-shm-usage` tanpa `--no-sandbox` gagal memuat halaman (`Network service crashed` / `net::ERR_ABORTED`). Karena itu worker **gagal tertutup**: tanpa `MEDSOS_BROWSER_ALLOW_NO_SANDBOX=true` (bawaan mati/`false`, nilai selain `'true'` ditolak), worker menolak menjalankan sesi tanpa mengubah status kanal, menampilkan alasan sebagai keadaan pembaca (`Pembaca belum aktif di server ini.`), dan mencatat audit paling banyak sekali per periode harian. Menyalakan `MEDSOS_BROWSER_ALLOW_NO_SANDBOX=true` menonaktifkan sandbox Chromium (`--no-sandbox`) saat membuka halaman eksternal yang tidak tepercaya bersama cookie sesi—jika renderer Chromium dieksploitasi, kode berbahaya berjalan sebagai user worker tanpa isolasi sandbox browser (dan Playwright masih memerlukan `--allow-child-process` pada proses anak Node). Bila operator tetap menyalakannya di server tanpa sandbox Chromium, sangat disarankan menjalankan worker di bawah pembatas OS tambahan seperti cgroup atau `systemd-run` dengan `MemoryMax` serta user OS terpisah tanpa akses rahasia lain.
- **Prasyarat host worker & operator:** perlu biner Chromium/Chrome lokal (`/usr/bin/chromium` sudah terpasang di `box-2432c9`), karena `npm install --ignore-scripts` memasang `playwright-core` tanpa mengunduh browser tambahan.

## OAuth media sosial & Business Login for Instagram

- **Status jujur:** jalur Business Login for Instagram baru diuji terhadap server tiruan lokal dan **belum diuji terhadap Meta asli** (tidak ada app key produksi dan akun penguji Meta selama pengembangan). Belum ada repo terbuka lain yang diadaptasi untuk modul ini; implementasi mengikuti pola OAuth `src/lib/server/medsos/oauth.ts` dan brankas `workspace_secrets`.
- **Rujukan dokumentasi Meta:** [Business Login for Instagram](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login) (ringkasan dokumen yang dirujuk saat implementasi: otorisasi ke `https://www.instagram.com/oauth/authorize`, tukar kode ke `https://api.instagram.com/oauth/access_token`, tukar token jangka panjang 60 hari & refresh ke `https://graph.instagram.com/access_token` dan `/refresh_access_token`, baca profil `/me?fields=id,user_id,username,account_type`).
- **Kredensial terpisah & tanpa fallback ke Facebook:** Business Login for Instagram memakai `INSTAGRAM_CLIENT_ID` dan `INSTAGRAM_CLIENT_SECRET` (Instagram App ID & Secret dari menu _Instagram > API setup with Instagram login_), terpisah dari `META_CLIENT_ID` dan `META_CLIENT_SECRET` (Facebook Login untuk Facebook Page). Jika env Instagram kosong, kartu Instagram tampil nonaktif dan tidak dialihkan ke Facebook Login.
- **Alasan tanpa PKCE:** dokumen Business Login jalur ini memakai penukaran server-to-server dengan `client_secret` dan tidak mendokumentasikan `code_challenge`; karena itu Nacel tidak mengirim parameter PKCE yang tidak didokumentasikan, tetapi tetap menegakkan `state` acak 256-bit yang di-hash dan terikat ke `workspace_id`, `user_id`, dan `session_id`, pemotongan akhiran `#_` pada `code`, pencegahan pemakaian ulang kode (`code_hash`), serta enkripsi AES-256-GCM di brankas.
- **Akun profesional & izin:** akun harus bertipe `BUSINESS` atau `MEDIA_CREATOR` (tidak memerlukan Facebook Page); akun pribadi (`PERSONAL`) ditolak dengan pesan untuk mengubah tipe akun menjadi Creator atau Business di pengaturan Instagram. Sambung awal hanya meminta `instagram_business_basic`; izin tambahan (`instagram_business_manage_insights`, `instagram_business_manage_comments`) hanya diminta lewat tombol _Sambung ulang untuk izin ini_ di pengaturan pantauan. Catatan izin: `instagram_business_manage_comments` di Meta mencakup kemampuan kelola (balas dan hapus komentar), bukan sekadar membaca.
- **Masa berlaku token 60 hari:** waktu kedaluwarsa disimpan di `social_channels.token_expires_at` dan brankas. Pembaharuan otomatis terjadwal di worker belum terpasang, sehingga tanpa sambung ulang atau job refresh berkala, token kedaluwarsa setelah ~60 hari dan status kanal otomatis beralih ke `Perlu disambung ulang` saat memuat halaman atau menjadwalkan posting.
- **Matriks pantauan (Insights & Mentions) dan prasyarat posting mendatang:**
  - _Insights:_ metrik akun/media di `graph.instagram.com` memerlukan `instagram_business_manage_insights` di samping `instagram_business_basic` (bukan terbuka dengan `instagram_business_basic` saja).
  - _Mentions:_ ringkasan dokumen Meta mencantumkan `GET /<IG_ID>/tags`, `GET /<IG_ID>?fields=mentioned_comment|mentioned_media`, dan `POST /<IG_ID>/mentions` memakai `instagram_business_basic` + `instagram_business_manage_comments` (Stories tidak didukung).
  - _Prasyarat posting gambar feed (belum diimplementasikan):_ Meta mengunduh `image_url` langsung dari server publik HTTPS tanpa login atau tantangan bot (butuh signed URL HMAC TTL pendek), format **JPEG** (bukan PNG/WebP — poster Konva Nacel perlu dikonversi PNG ke JPEG di rute penyaji), ukuran maksimal `8 MB`, rasio aspek `4:5` sampai `1.91:1`, lebar `320–1440 px`, ruang warna sRGB, serta memakai `user_id` dari `/me` (prioritas di `external_account_id`).
- **Rute publik dashboard Meta:** `/privacy` dan `/data-deletion` tersedia sebagai halaman statis publik (HTTP `200`, tanpa login) untuk pengisian kolom _Privacy Policy URL_ dan _User Data Deletion_ pada mode Development.

### Prasyarat aplikasi Meta untuk akun uji/demo

1. Buat aplikasi di Meta for Developers dalam mode pengembangan (_Development_), lalu tambahkan produk **Instagram** (`API setup with Instagram login`).
2. Di bagian _Business login settings_, salin **Instagram App ID** (`INSTAGRAM_CLIENT_ID`) dan **Instagram App Secret** (`INSTAGRAM_CLIENT_SECRET`).
3. Daftarkan **Redirect URI** persis sama: `http://localhost:5173/medsos/oauth/callback` untuk lokal dan `https://<domain-aplikasi>/medsos/oauth/callback` untuk produksi, serta isi `/privacy` dan `/data-deletion` bila form pengaturan aplikasi mewajibkannya.
4. Tambahkan akun Instagram yang akan dipakai sebagai **Instagram Tester** di menu _App roles > Roles_ dan terima undangannya di pengaturan akun Instagram (_Apps and websites > Tester invites_). Dengan status _Standard Access_, semua akun penguji dapat menyambung tanpa menunggu App Review (App Review / _Advanced Access_ baru dibutuhkan untuk akun pengguna publik lain).
5. Pastikan akun Instagram uji sudah diubah menjadi akun profesional (**Business** atau **Creator**) di aplikasi Instagram sebelum login OAuth.

### OAuth Threads (`Threads API`, per 21 Des 2026)

- **Status jujur:** jalur OAuth Threads baru diuji terhadap server tiruan lokal dan **belum diuji terhadap Threads sungguhan** (tidak ada app key produksi maupun akun Threads Tester aktif selama pengembangan).
- **Rujukan dokumentasi resmi Meta (dibaca langsung 21 Des 2026):**
  - [Get started](https://developers.facebook.com/documentation/threads/get-started), [Get access tokens](https://developers.facebook.com/documentation/threads/get-started/get-access-tokens-and-permissions), [Long-lived tokens](https://developers.facebook.com/documentation/threads/get-started/long-lived-tokens), [Profiles](https://developers.facebook.com/documentation/threads/threads-profiles), [Overview](https://developers.facebook.com/documentation/threads/overview), [Customize Threads API use case](https://developers.facebook.com/documentation/development/create-an-app/threads-use-case).
  - Alur yang terverifikasi di dokumen: otorisasi `GET https://threads.com/oauth/authorize` -> tukar kode ke token jangka pendek (1 jam) di `POST https://graph.threads.com/oauth/access_token` (bersihkan akhiran `#_` dari `code`) -> tukar token jangka panjang (60 hari) di `GET https://graph.threads.com/access_token?grant_type=th_exchange_token` -> refresh token di `GET https://graph.threads.com/refresh_access_token?grant_type=th_refresh_token` -> baca profil di `GET https://graph.threads.com/v1.0/me?fields=id,username,name`.
- **Kredensial terpisah & tanpa PKCE/fallback:** memakai `THREADS_CLIENT_ID` (**Threads App ID**) dan `THREADS_CLIENT_SECRET` (**Threads App Secret**) dari _App settings > Basic_, terpisah dari `META_CLIENT_ID` dan `INSTAGRAM_CLIENT_ID` (tidak ada fallback antar penyedia). Dokumen OAuth Threads memakai penukaran server-to-server `client_secret` tanpa `code_challenge`, sehingga Nacel menegakkan `state` acak 256-bit terikat sesi/workspace, pemakaian tunggal kode (`code_hash`), serta enkripsi brankas AES-256-GCM.
- **Scope minimum & batas 90 hari:** sambung awal hanya meminta `threads_basic`. Izin tambahan saat sambung ulang untuk pantauan saat ini hanya meminta `threads_manage_insights` (`threads_read_replies` dan `threads_manage_replies` tidak diminta sebelum pembacaan balasan diimplementasikan, serta komentar/mention tetap belum aktif). Token jangka panjang berlaku 60 hari (refresh minimal setelah 24 jam sebelum kedaluwarsa), sedangkan grant izin berlaku 90 hari—perpanjangan grant 90 hari lewat refresh token hanya berlaku untuk profil publik, bukan profil privat.
- **Batas laju terdokumentasi:** kuota panggilan app `4800 * impressions` per 24 jam per pasangan app/user (minimum `impressions` = 10), kuota terbit `250` post per 24 jam dan `1.000` balasan per 24 jam.
- **Prasyarat aplikasi Meta & akun tester:**
  1. Buat atau buka aplikasi Meta dengan use case **Access the Threads API**, lalu salin **Threads App ID** (`THREADS_CLIENT_ID`) dan **Threads App Secret** (`THREADS_CLIENT_SECRET`).
  2. Daftarkan **Redirect URI** secara persis (cocok persis termasuk trailing slash) di _Use cases > Access the Threads API > Settings > Client OAuth Settings_: `https://<domain-aplikasi>/medsos/oauth/callback` untuk produksi (contoh dokumen resmi memakai `https://`; penerimaan `http://localhost` pada panel dashboard Threads belum terverifikasi tanpa aplikasi Meta aktif, sementara `THREADS_OAUTH_BASE_URL` dipakai untuk server tiruan lokal).
  3. Untuk mode pengembangan tanpa App Review, tambahkan akun Threads di _App roles > Roles > Threads Testers_ lalu terima undangan dari _Account Settings > Website permissions_ di Threads (`https://www.threads.com/settings/account`). Dokumen Meta membedakan profil publik vs privat tanpa mewajibkan akun Business/Creator (berbeda dari Instagram Login); pengguna umum tanpa role aplikasi tetap membutuhkan **App Review** dan aplikasi dipublikasikan.
- **Rujukan repo & lisensi:** [`fbsamples/threads_api`](https://github.com/fbsamples/threads_api) (lisensi sampel resmi Meta Platforms di berkas `LICENSE` repo tersebut) dirujuk hanya untuk konvensi host dan parameter OAuth Threads tanpa menyalin kode; alur integrasi Nacel memperluas `src/lib/server/medsos/oauth.ts` (yang sebelumnya mengacu `better-auth` MIT dan `metamcp` MIT di `NOTICE`).

## Lisensi dan penghargaan

AGPL-3.0, mengikuti frappe/crm. Pola dan komponen dari proyek terbuka lain (InvenTree, frappe/crm, frappe/hrms, Bigcapital, shadcn-svelte, pdfme, Timefold, OR-Tools, MetaMCP, imapflow, mailparser, figcraft, better-auth) beserta lisensinya dicantumkan di `NOTICE`.
