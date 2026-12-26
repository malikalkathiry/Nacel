# Nacel

Business OS (ERP + CRM) open-source untuk UMKM Indonesia. Satu operator dan satu agen AI (Claude Code) menjalankan toko: agen menyiapkan data dan usulan, operator menyetujui setiap aksi yang berdampak, server yang mengeksekusi, dan semuanya tercatat di Audit.

- Aplikasi berjalan: https://nacell-id.vercel.app
- Lisensi: AGPL-3.0

## Fitur utama

- **Agen dengan persetujuan manusia.** Agen (Claude Code lewat server MCP `nacel`) memanggil alat Nacel, memecah tugas, lalu mengajukan usulan. Aksi yang mengubah data (R1) dan aksi berdampak (R2) lewat gerbang persetujuan. Agen tidak pernah memegang kredensial maupun menulis langsung ke basis data.
- **Aturan agen** (ditegakkan di gerbang persetujuan, bukan di prompt):
  - R1 (ubah satu data) langsung jalan; R2 (berdampak) menunggu persetujuanmu. Kirim dan terbit ke luar selalu R2, dan agen tidak pernah memindahkan uang.
  - Setelah agen membaca email, pesan CRM, atau lampiran (teks maupun foto), seluruh percakapan itu dianggap tercemar: arsip, hapus, batal, lepas, ubah status, dan impor otomatis jadi R2. Percakapan baru mulai bersih.
  - Paling banyak 5 aksi otomatis per run, dan impor lebih dari 10 baris selalu menunggu persetujuan.
  - Run otomasi hanya menyiapkan usulan; kirim email, kirim WhatsApp, dan terbit posting diblokir.
- **Modul bisnis:** Dasbor, Stok (lokasi, batch, kedaluwarsa), CRM (lead, deal, kontak, organisasi), Penjualan (pesanan, impor laporan marketplace), Kas (rekening, kategori, impor mutasi, pembaca email bank), Staf (jadwal shift), Studio (poster dari lapisan, bukan gambar AI), Medsos (kanal dan jadwal posting), Koneksi, dan Profil.
- **Isolasi antar-workspace di basis data.** Row level security (ENABLE + FORCE) pada semua tabel bisnis, dibuktikan oleh tes isolasi.
- **Brankas kredensial terenkripsi.** AES-256-GCM per workspace. Hanya worker yang bisa membuka isinya, dan tidak ada rahasia di kolom basis data, UI, log, maupun keluaran agen.
- **Audit append-only** untuk setiap aksi, termasuk persetujuan dan penolakan.

## Tech stack

SvelteKit 3 dan Svelte 5, TypeScript, Tailwind CSS, shadcn-svelte, Drizzle ORM, Postgres 16 (Neon di produksi), pg-boss untuk antrean, Claude Code (Sonnet 5.5) sebagai agen bawaan lewat server MCP (`claude-agent/`) dengan Hermes sebagai cadangan manual (plugin `hermes/plugins/nacel-tools`), Docker Compose untuk pasang sendiri, Vercel untuk web, dan worker Node di server terpisah.

## Prasyarat sistem

Node 24 atau lebih baru dan npm. Tes dan pengembangan lokal memakai Postgres 16 bawaan paket `embedded-postgres`, jadi Docker tidak diperlukan. Docker dan Docker Compose hanya untuk pasang sendiri di server. Agen bawaan butuh CLI `claude` terpasang dan masuk di mesin worker.

## Variabel lingkungan

Salin `.env.example` menjadi `.env.local`, atau biarkan `npm run db:dev` menulisnya untuk pengembangan lokal. Jangan memasukkan rahasia ke repositori. Variabel inti:

| Variabel                                      | Dipakai oleh | Fungsi                                                 |
| --------------------------------------------- | ------------ | ------------------------------------------------------ |
| `DATABASE_URL`                                | web          | koneksi Postgres, peran `nacel_app`                    |
| `WORKER_DATABASE_URL`                         | worker       | koneksi Postgres, peran `nacel_worker`                 |
| `ADMIN_DATABASE_URL`, `MIGRATOR_DATABASE_URL` | migrasi      | pembuatan peran dan penerapan migrasi                  |
| `RATE_LIMIT_PEPPER`                           | web          | rahasia acak untuk hash IP pada pembatas laju          |
| `SECRETS_KEY`, `SECRETS_KEY_VERSION`          | web, worker  | kunci brankas (`openssl rand -base64 32`) dan versinya |
| `AGENT_TOOL_KEY`, `NACEL_TOOL_KEY`            | web, worker  | kunci Tool API agen; kedua nilainya sama               |
| `NACEL_WEB_URL`                               | worker       | URL publik web                                         |
| `AGENT_BACKEND`, `CLAUDE_BIN`                 | worker       | pilihan agen: Claude Code (bawaan) atau Hermes         |
| `AGENT_GLOBAL_ENABLED`                        | web, worker  | saklar agen; `false` mematikan                         |
| `DEMO_LOGIN_ENABLED`                          | web          | `true` membuka masuk lewat tautan demo                 |

### Mendapatkan kunci

Semua kunci di bawah opsional kecuali bagian inti. Tanpa kuncinya, kartu platform di halaman Koneksi tampil "Belum disiapkan" dan fitur lain tetap jalan.

| Untuk apa                                                     | Variabel                                                                                  | Cara dan tautan                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Basis data (inti)                                             | `DATABASE_URL`, `WORKER_DATABASE_URL`                                                     | Lokal: otomatis lewat `npm run db:dev`. Produksi: buat proyek di [Neon](https://console.neon.tech) lalu salin string koneksinya ([panduan](https://neon.com/docs/connect/connect-from-any-app)).                                                                                                       |
| Kunci rahasia (inti)                                          | `SECRETS_KEY`, `AGENT_TOOL_KEY`, `NACEL_TOOL_KEY`, `RATE_LIMIT_PEPPER`, `CRM_INBOUND_KEY` | Buat sendiri, tidak perlu daftar di mana pun: `openssl rand -base64 32`. `AGENT_TOOL_KEY` dan `NACEL_TOOL_KEY` harus sama.                                                                                                                                                                             |
| Agen Claude Code                                              | `CLAUDE_BIN`                                                                              | Pasang CLI `claude` dan masuk ke akunmu di mesin worker: [panduan awal](https://code.claude.com/docs/en/quickstart).                                                                                                                                                                                   |
| Hosting web (opsional)                                        | semua variabel web                                                                        | Di Vercel, isi lewat [Environment Variables](https://vercel.com/docs/environment-variables).                                                                                                                                                                                                           |
| Composio (Facebook, Instagram, Gmail, WhatsApp, Canva, Figma) | `COMPOSIO_API_KEY`, `COMPOSIO_*_AUTH_CONFIG_ID`                                           | Buat proyek di [dasbor Composio](https://platform.composio.dev) dan salin kunci API-nya ([panduan](https://docs.composio.dev/docs/quickstart)). ID konfigurasi: tab _Auth Configs_, _Create Auth Config_, pilih toolkit ([panduan](https://docs.composio.dev/docs/tools-direct/authenticating-tools)). |
| Threads dan TikTok terkelola                                  | `ZERNIO_API_KEY`                                                                          | Daftar di [Zernio](https://zernio.com), dokumentasinya di [docs.zernio.com](https://docs.zernio.com).                                                                                                                                                                                                  |
| Facebook Login langsung                                       | `META_CLIENT_ID`, `META_CLIENT_SECRET`                                                    | Buat aplikasi di [Meta for Developers](https://developers.facebook.com/apps), salin App ID dan App Secret.                                                                                                                                                                                             |
| Instagram Business Login                                      | `INSTAGRAM_CLIENT_ID`, `INSTAGRAM_CLIENT_SECRET`                                          | Di aplikasi Meta yang sama, produk Instagram, menu _API setup with Instagram login_: [panduan](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login).                                                                                    |
| Threads langsung                                              | `THREADS_CLIENT_ID`, `THREADS_CLIENT_SECRET`                                              | Use case _Access the Threads API_, App ID dan App Secret di _App settings > Basic_: [panduan](https://developers.facebook.com/documentation/threads/get-started).                                                                                                                                      |
| TikTok langsung                                               | `TIKTOK_CLIENT_ID`, `TIKTOK_CLIENT_SECRET`                                                | Daftarkan aplikasi di [TikTok for Developers](https://developers.tiktok.com/portal/apps), salin Client Key dan Client Secret.                                                                                                                                                                          |
| Marketplace Shopee                                            | `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY`                                                 | Daftar sebagai partner di [Shopee Open Platform](https://open.shopee.com), dokumentasinya di [sini](https://open.shopee.com/documents).                                                                                                                                                                |
| Marketplace TikTok Shop                                       | `TIKTOK_APP_KEY`, `TIKTOK_APP_SECRET`                                                     | Daftar di [TikTok Shop Partner Center](https://partner.tiktokshop.com), dokumentasinya di [sini](https://partner.tiktokshop.com/docv2).                                                                                                                                                                |
| Alamat publik web                                             | `ORIGIN`, `NACEL_WEB_URL`, `MARKETPLACE_PUBLIC_ORIGIN`                                    | Alamat https tempat web kamu dipasang, tanpa garis miring di akhir.                                                                                                                                                                                                                                    |

Redirect URI OAuth dan prasyarat akun penguji Meta ada di `docs/integrasi-medsos-dan-keamanan.md`.

Fungsi lengkap tiap variabel (OAuth media sosial, Composio, Zernio, marketplace, batas, dan lainnya), siapa yang memakainya, dan nilai bawaannya ada di `docs/deploy.md`, bagian "Variabel lingkungan". Tes menjaga agar `.env.example` dan dokumen itu memuat setiap variabel yang dibaca kode.

## Memulai

### Tanpa Docker (pengembangan lokal)

Jalankan di **dua terminal terpisah** (tidak perlu membuat `.env` secara manual):

```sh
# Terminal 1 — biarkan tetap terbuka sampai muncul "Database dev siap di port 54329"
npm install
npm run db:dev

# Terminal 2 — jalankan setelah Terminal 1 siap
npm run dev
```

`npm run db:dev` menjalankan Postgres bawaan di port `54329`, membuat peran, menerapkan migrasi, membuat akun pemilik lokal (`admin@nacel.local` dengan kata sandi bawaan `nacel-admin`, sama seperti Docker), membuat akun demo (`demo@nacel.example`), menulis `.env.local`, dan mencetak tautan masuk demo (`http://localhost:5199/demo/enter#...`). Pastikan `npm run db:dev` sudah siap sebelum menjalankan `npm run dev` agar `.env.local` terbaca dan login tidak gagal (500).

Untuk masuk di lokal:

- **Pakai akun pemilik lokal (sama seperti Docker):** buka `/masuk` lalu login dengan email `admin@nacel.local` dan kata sandi `nacel-admin`. Setelah masuk pertama kali, kamu akan otomatis diarahkan ke Profil untuk mengganti kata sandi. _(Jika sebelumnya sudah pernah menjalankan `npm run db:dev`, hapus folder `.embedded-postgres` sekali lalu jalankan ulang agar akun ini dibuat.)_
- **Pakai tautan demo (tanpa password):** salin tautan demo dari Terminal 1 lalu sesuaikan port-nya ke port `npm run dev` (bawaan Vite `5173`, misalnya `http://localhost:5173/demo/enter#...`).
- **Pakai email & kata sandi lain:** saat `npm run db:dev` berjalan, buat akun lokal tambahan lewat:

  ```sh
  ADMIN_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/nacel_dev \
  DATABASE_URL=$(grep '^DATABASE_URL=' .env.local | cut -d= -f2-) \
  NACEL_NEW_PASSWORD="passwordkamu" \
  node scripts/create-account.ts email@kamu.local "Nama" "Nama Toko"
  ```

Untuk agen lokal, jalankan worker di terminal ketiga dengan `node --env-file=.env.local worker/index.ts`. Agen bawaan memakai CLI `claude`; tanpa itu, isi `AGENT_BACKEND=hermes` di `.env.local` lalu jalankan `npx jiti scripts/fake-hermes.ts` sebagai pengganti Hermes.

Perintah lain:

```sh
npm test
npm run lint
npm run check
npm run build
```

Panduan deploy web, worker, agen Claude Code, dan Hermes ada di `docs/deploy.md`.

### Pasang sendiri di server (Docker Compose)

`docker compose up -d --build` menjalankan database, migrasi, web, dan worker dari satu image; Coolify dan Dokploy bisa memakai `compose.yaml` langsung dari repo. Langkah, variabel, dan pembuatan akun pemilik ada di `docs/deploy.md` bagian 6. Batasan: agen mati secara bawaan (`AGENT_GLOBAL_ENABLED=false`) karena image tidak membawa `claude`.

## Contoh penggunaan

1. Buka aplikasi dan masuk dengan akun demo (lihat bawah).
2. Buka `/agen` dan tulis permintaan, misalnya "buat pesanan untuk pelanggan Budi, dua kaus ukuran M".
3. Agen memecah tugas, mencari produk dan kontak lewat alat read-only, lalu mengajukan usulan aksi.
4. Operator membuka persetujuan, memeriksa rincian, dan menyetujui atau menolak. Server baru mengeksekusi setelah disetujui, dan hasilnya tercatat di Audit.

## Akun demo

Workspace demo ("Toko Demo") berisi data uji hasil pengujian (produk, pesanan, kontak, poster), bukan data contoh yang disiapkan khusus.

- Alamat masuk: https://nacell-id.vercel.app/masuk
- Email: `demo@nacel.example`
- Kata sandi: `NacelDemo2026`
- Tautan masuk demo (bisa dipakai berulang, sampai 20 sesi aktif; berlaku sampai 1 Maret 2027): https://nacell-id.vercel.app/demo/enter#DDwqq_NxAhECzrp6vSlx-nqy7UNf1rO7e-d107y-66E

Akun demo tidak bisa mengganti kata sandi atau nama.

## Tes isolasi

`tests/tenancy` membuktikan bahwa satu workspace tidak bisa membaca, mengubah, atau mengacu data workspace lain, termasuk lewat view, Audit, dan worker pg-boss. Setiap modul baru wajib melewati tes ini.

## Catatan teknis

Keamanan renderer Studio, serta OAuth Instagram dan Threads beserta batas yang belum diuji terhadap Meta asli, ada di `docs/integrasi-medsos-dan-keamanan.md`.

## Lisensi dan penghargaan

AGPL-3.0, mengikuti frappe/crm. Pola dan komponen dari proyek terbuka lain (InvenTree, frappe/crm, frappe/hrms, Bigcapital, shadcn-svelte, pdfme, Timefold, OR-Tools, MetaMCP, figcraft, better-auth) beserta lisensinya dicantumkan di `NOTICE`.
