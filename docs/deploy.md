# Deploy Nacel

Web berjalan di Vercel (fungsi di Singapura). Worker dan agen berjalan di box instabox. Database Postgres di Neon. Adapter SvelteKit bawaan adalah `@sveltejs/adapter-vercel` (`npm run build`). Untuk server sendiri, isi `NACEL_ADAPTER` dengan `node` saat build (`NACEL_ADAPTER=node npm run build`) agar memakai `@sveltejs/adapter-node`, lalu `npm start` menjalankan `build/index.js`. Pasang sendiri dengan Docker Compose ada di bagian 6.

Agen bawaan adalah Claude Code (`claude -p`) yang dijalankan worker di box. Hermes tetap tersedia sebagai cadangan lewat `AGENT_BACKEND=hermes`.

## 1. Database (Neon)

1. Buat proyek Postgres, lalu terapkan peran dan migrasi dengan koneksi langsung:
   - `npm run db:roles` (butuh `ADMIN_DATABASE_URL`, `NACEL_MIGRATOR_PASSWORD`, `NACEL_APP_PASSWORD`, `NACEL_WORKER_PASSWORD`)
   - `npm run db:migrate` (butuh `MIGRATOR_DATABASE_URL`)
2. Web memakai URL pooled (`DATABASE_URL`, peran `nacel_app`). Worker memakai URL langsung (`WORKER_DATABASE_URL`, peran `nacel_worker`).
3. Sebelum migrasi produksi, buat cabang cadangan Neon (tanpa komputasi). Migrasi yang mengganti indeks atau kolom membuat rollback web saja tidak aman; pemulihannya lewat cabang cadangan atau perbaikan maju.

## 2. Variabel lingkungan

Daftar lengkap ada di `.env.example`; tes `tests/worker/env-example.test.ts` menjaga agar berkas itu dan dokumen ini memuat setiap variabel yang dibaca web dan worker. Jangan menaruh nilai rahasia di repositori. Kolom "Dipakai oleh" menunjukkan di mana variabel itu harus diisi.

### Database dan peran

| Variabel                                                                 | Dipakai oleh                            | Fungsi                                                                |
| ------------------------------------------------------------------------ | --------------------------------------- | --------------------------------------------------------------------- |
| `DATABASE_URL`                                                           | web                                     | URL pooled Neon, peran `nacel_app`. Wajib.                            |
| `WORKER_DATABASE_URL`                                                    | worker                                  | URL langsung, peran `nacel_worker`. Wajib.                            |
| `MIGRATOR_DATABASE_URL`                                                  | `db:migrate`                            | URL langsung, peran `nacel_migrator`.                                 |
| `ADMIN_DATABASE_URL`                                                     | `db:roles`, `scripts/create-account.ts` | URL pemilik database, untuk membuat peran dan akun.                   |
| `NACEL_MIGRATOR_PASSWORD`, `NACEL_APP_PASSWORD`, `NACEL_WORKER_PASSWORD` | `db:roles`                              | Kata sandi tiga peran yang dibuat.                                    |
| `TEST_ADMIN_DATABASE_URL`                                                | tes                                     | Opsional. Bila kosong, tes menyalakan Postgres tertanam sekali pakai. |

### Web dan keamanan

| Variabel                                                  | Dipakai oleh | Fungsi                                                                                                             |
| --------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------ |
| `RATE_LIMIT_PEPPER`                                       | web          | String acak panjang untuk hash IP pada pembatas laju.                                                              |
| `SECRETS_KEY`                                             | web, worker  | `openssl rand -base64 32`. Harus identik di web dan worker. Lihat "Aturan kunci".                                  |
| `SECRETS_KEY_VERSION`                                     | web, worker  | Nomor versi kunci, mulai `1`.                                                                                      |
| `SECRETS_PREVIOUS_KEYS`                                   | web, worker  | Saat rotasi: `1:<kunci lama>`.                                                                                     |
| `DEMO_LOGIN_ENABLED`                                      | web          | `true` membuka masuk lewat tautan demo.                                                                            |
| `AGENT_GLOBAL_ENABLED`                                    | web, worker  | Saklar agen. Hidup bila tidak diisi; `false` mematikan.                                                            |
| `AGENT_DAILY_LIMIT_WORKSPACE`, `AGENT_DAILY_LIMIT_GLOBAL` | web, worker  | Opsional. Batas run agen per hari, bawaan 40 per workspace dan 300 global.                                         |
| `AGENT_TOOL_KEY`                                          | web          | Kunci Tool API untuk agen. Sama dengan `NACEL_TOOL_KEY` di box.                                                    |
| `CRM_INBOUND_KEY`                                         | web          | Kunci header `x-nacel-crm-key` untuk `POST /api/crm/inbound`. Kosong berarti titik masuk mati (503).               |
| `WORKER_WAKE_URL`                                         | web          | Opsional. URL yang dipanggil (GET, batas 5 detik, paling sering sekali per 15 detik) untuk membangunkan box tidur. |

### Worker dan agen (box)

| Variabel                 | Dipakai oleh   | Fungsi                                                                                                          |
| ------------------------ | -------------- | --------------------------------------------------------------------------------------------------------------- |
| `NACEL_WEB_URL`          | worker, Hermes | URL publik web, tanpa garis miring di akhir. Dipakai agen memanggil Tool API dan pekerjaan marketplace.         |
| `NACEL_TOOL_KEY`         | worker, Hermes | Sama dengan `AGENT_TOOL_KEY`.                                                                                   |
| `AGENT_BACKEND`          | worker         | Kosong atau `claude` untuk Claude Code; `hermes` untuk Hermes.                                                  |
| `CLAUDE_BIN`             | worker         | Jalur berkas `claude`. Bawaan `claude`.                                                                         |
| `HERMES_API_URL`         | worker         | Hanya untuk `AGENT_BACKEND=hermes`. Contoh `http://127.0.0.1:8642/v1/chat/completions` (lengkap dengan jalur).  |
| `HERMES_API_KEY`         | worker         | Hanya untuk Hermes. Harus sama dengan `API_SERVER_KEY` di `/opt/data/.env` kontainer Hermes.                    |
| `HERMES_PORT_COOKIE`     | worker         | Opsional, hanya untuk Hermes. Nilai cookie `__Host-instabox_port_auth` bila port Hermes diakses lewat instabox. |
| `WORKER_HEALTH_PORT`     | worker         | Opsional. Port pemeriksa kesehatan, bawaan 8787.                                                                |
| `FIGCRAFT_BIN`           | worker         | Opsional. Jalur biner `figcraft-cli` untuk jalur render lama.                                                   |
| `NACEL_KONVA_MAX_RSS_MB` | worker         | Opsional. Batas memori proses anak render poster, bawaan 512.                                                   |

### Media sosial dan koneksi

Kartu platform di Koneksi menampilkan "Belum disiapkan" bila tidak ada kunci langsung maupun jalur terkelola untuknya. Facebook dan Instagram bisa lewat Composio; Threads dan TikTok lewat Zernio.

| Variabel                                                                                             | Dipakai oleh | Fungsi                                                                      |
| ---------------------------------------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------- |
| `META_CLIENT_ID`, `META_CLIENT_SECRET`                                                               | web          | Aplikasi OAuth langsung untuk Facebook.                                     |
| `INSTAGRAM_CLIENT_ID`, `INSTAGRAM_CLIENT_SECRET`                                                     | web          | Aplikasi OAuth langsung untuk Instagram.                                    |
| `THREADS_CLIENT_ID`, `THREADS_CLIENT_SECRET`                                                         | web          | Aplikasi OAuth langsung untuk Threads.                                      |
| `TIKTOK_CLIENT_ID`, `TIKTOK_CLIENT_SECRET`                                                           | web          | Aplikasi OAuth langsung untuk TikTok.                                       |
| `META_OAUTH_BASE_URL`, `INSTAGRAM_OAUTH_BASE_URL`, `THREADS_OAUTH_BASE_URL`, `TIKTOK_OAUTH_BASE_URL` | web          | Opsional. Mengganti alamat dasar OAuth, untuk server tiruan atau sandbox.   |
| `COMPOSIO_API_KEY`                                                                                   | web          | Kunci API Composio, dipakai untuk koneksi terkelola dan alat desain Studio. |
| `COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID`, `COMPOSIO_FACEBOOK_AUTH_CONFIG_ID`                              | web          | ID konfigurasi auth Composio untuk Instagram dan Facebook.                  |
| `COMPOSIO_GMAIL_AUTH_CONFIG_ID`, `COMPOSIO_WHATSAPP_AUTH_CONFIG_ID`                                  | web          | ID konfigurasi auth Composio untuk Gmail dan WhatsApp Business.             |
| `COMPOSIO_CANVA_AUTH_CONFIG_ID`, `COMPOSIO_FIGMA_AUTH_CONFIG_ID`                                     | web          | ID konfigurasi auth Composio untuk Canva dan Figma.                         |
| `ZERNIO_API_KEY`                                                                                     | web          | Kunci API Zernio untuk Threads dan TikTok terkelola.                        |

PhotoRoom lewat Composio tidak punya variabel sendiri: ia butuh akun tersambung PhotoRoom di dasbor Composio untuk workspace yang bersangkutan.

### Marketplace

Tanpa variabel ini adaptor Shopee dan TikTok Shop berjalan hanya dalam mode simulasi, dan titik masuk webhook menjawab 503.

| Variabel                                  | Dipakai oleh | Fungsi                                                                                                 |
| ----------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------ |
| `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY` | web, worker  | Kunci aplikasi partner Shopee Open Platform.                                                           |
| `TIKTOK_APP_KEY`, `TIKTOK_APP_SECRET`     | web, worker  | Kunci aplikasi TikTok Shop Partner.                                                                    |
| `MARKETPLACE_PUBLIC_ORIGIN`               | web, worker  | Origin publik https web (mis. `https://nacell-id.vercel.app`), dipakai memeriksa tanda tangan webhook. |

## 3. Web (Vercel)

Proyek Vercel `nacel`, adapter `@sveltejs/adapter-vercel` dengan fungsi di region `sin1` (dekat Neon). Isi variabel di pengaturan proyek Vercel (Environment Variables, lingkungan Production); perubahan baru berlaku pada deploy berikutnya.

Deploy produksi: `npx vercel deploy --prod`. Jalankan dari salinan kerja bersih yang berisi komit yang ingin dirilis.

## 4. Worker dan agen (box instabox)

Layanan systemd pengguna `nacel-worker` menjalankan `node worker/index.ts` dengan `~/nacel.env`. Isi minimal: `WORKER_DATABASE_URL`, `SECRETS_KEY`, `SECRETS_KEY_VERSION`, `NACEL_WEB_URL`, `NACEL_TOOL_KEY`, `AGENT_GLOBAL_ENABLED`. Cek: `systemctl --user is-active nacel-worker`.

### Agen Claude Code (bawaan)

1. Login sekali di box dengan akun Claude: `instabox ssh <nama-box>`, jalankan `claude`, ikuti tautan, lalu cek `claude auth status` (harus `loggedIn: true`). Kredensial tersimpan di `~/.claude` pada disk data box dan bertahan saat box berhenti; login diulang bila box dibuat ulang atau lama tidak dipakai.
2. Worker menjalankan `claude -p` per run dengan plugin `claude-agent/` (setelan model dan skill) dan server MCP `nacel` (`worker/nacel-mcp.ts`) yang meneruskan tool ke Tool API dengan token run. Hanya alat `Skill` dan server `nacel` yang aktif (`--tools Skill --strict-mcp-config`); jangan melonggarkannya, karena login langganan membawa konektor akun lain.
3. Batas pemakaian langganan dipakai bersama. Saat habis, run gagal dengan kode `penyedia_penuh` dan sirkuit terbuka sebentar.
4. Daftar tool agen bersumber dari plugin Hermes; `claude-agent/tools.json` dibangkitkan darinya dan dijaga oleh tes paritas. Ubah tool di plugin lalu bangkitkan ulang manifesnya.

### Hermes (cadangan)

Untuk kembali ke Hermes isi `AGENT_BACKEND=hermes` beserta `HERMES_API_URL` dan `HERMES_API_KEY` di `~/nacel.env`, lalu `systemctl --user restart nacel-worker`. Di env kontainer Hermes (`/opt/data/.env`, bukan repositori) isi `NACEL_WEB_URL` dan `NACEL_TOOL_KEY`, lalu restart kontainer. Plugin `hermes/plugins/nacel-tools` disalin ke `/opt/data/plugins/nacel-tools` oleh `scripts/deploy-box.sh`, yang juga me-restart kontainer.

## 5. Deploy

Web: `npx vercel deploy --prod`. Box: `./scripts/deploy-box.sh` (tambahkan `--migrate` bila ada migrasi baru untuk Neon produksi). Skrip ini memuat titik masuk worker dengan Node di box sebelum me-restart apa pun; bila gagal, deploy berhenti dan worker lama tetap berjalan.

Urutan yang aman untuk perubahan skema:

1. Jalankan gate penuh dan buat cabang cadangan Neon.
2. Migrasi aditif lebih dulu (`node scripts/migrate.ts up`), langsung disusul deploy web dan box tanpa jeda; indeks atau kolom yang diganti membuat kode lama gagal sampai kode baru tayang.
3. Migrasi yang membuang objek memakai dua tahap: `node scripts/migrate.ts up --to <nomor sebelum drop>`, deploy web, lalu `node scripts/migrate.ts up`.
4. Uji asap: halaman utama, satu run agen, dan `systemctl --user is-active nacel-worker`.

## 6. Pasang sendiri dengan Docker Compose

`compose.yaml` menjalankan empat layanan dari satu image: `db` (Postgres 16 dengan volume `db-data`), `migrate` (sekali jalan: `roles`, `up`, lalu akun pemilik pertama), `web` (adapter-node, port 3000), dan `worker`. Web dan worker baru start setelah migrasi selesai. Semua data, termasuk berkas Studio, ada di volume `db-data`.

Buat berkas `.env` di samping `compose.yaml` (jangan di-commit):

| Variabel                                                                                      | Isi                                                                                                  |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`, `NACEL_MIGRATOR_PASSWORD`, `NACEL_APP_PASSWORD`, `NACEL_WORKER_PASSWORD` | Masing-masing `openssl rand -hex 32`. Pakai hex karena nilainya disusun ke dalam URL database.       |
| `SECRETS_KEY`                                                                                 | `openssl rand -base64 32`. Simpan cadangannya di password manager (lihat "Aturan kunci").            |
| `RATE_LIMIT_PEPPER`, `AGENT_TOOL_KEY`                                                         | Masing-masing `openssl rand -hex 32`.                                                                |
| `ORIGIN`                                                                                      | URL publik tanpa garis miring di akhir, mis. `https://nacel.tokomu.id` atau `http://localhost:3000`. |
| `NACEL_PORT`                                                                                  | Opsional. Port di host untuk web, bawaan 3000.                                                       |

Jalankan `docker compose up -d --build`.

### Akun pemilik pertama

Saat database belum punya akun, langkah `migrate` membuat satu akun pemilik (`node scripts/create-account.ts --first-owner`):

- Bawaan: email `admin@nacel.local`, kata sandi `nacel-admin`. Setelah masuk, semua halaman diarahkan ke Profil sampai kata sandi diganti. Ganti juga nama dan nama usaha di Profil.
- Isi `NACEL_OWNER_EMAIL` dan `NACEL_OWNER_PASSWORD` (minimal 10 karakter) sebelum start pertama untuk memakai akunmu sendiri; akun ini tidak dipaksa ganti kata sandi. Bila hanya email yang diisi, kata sandinya tetap bawaan dan wajib diganti.
- Keduanya diabaikan bila database sudah punya akun. Hapus `NACEL_OWNER_PASSWORD` dari pengaturan setelah akun dibuat.

Kata sandi bawaan diketahui publik. Bila alamat Nacel sudah bisa dibuka dari internet sebelum kamu masuk, orang lain bisa masuk lebih dulu. Untuk server yang terbuka ke internet, isi `NACEL_OWNER_PASSWORD`, atau masuk dan ganti kata sandi sebelum domain dibuka.

Akun tambahan tetap lewat skrip, dengan kata sandi yang tidak masuk riwayat shell:

```sh
read -rs NACEL_NEW_PASSWORD && export NACEL_NEW_PASSWORD
docker compose run --rm -e NACEL_NEW_PASSWORD migrate node scripts/create-account.ts <email> <nama> <nama-toko>
```

Coolify dan Dokploy bisa memakai `compose.yaml` ini langsung dari repo Git: isi variabel yang sama di pengaturan environment-nya, arahkan domain ke layanan `web` port 3000, dan samakan `ORIGIN` dengan domain itu.

Batasan saat ini: agen mati secara bawaan (`AGENT_GLOBAL_ENABLED=false`) karena image tidak membawa `claude`. Variabel integrasi (Composio, Zernio, OAuth, marketplace) belum diteruskan; tambahkan ke bagian `environment` layanan `web` dan `worker` bila dipakai. Cadangan data: `docker compose exec db pg_dump -U postgres nacel > nacel.sql`.

## Aturan kunci

`SECRETS_KEY` identik di web dan worker, hanya ada di variabel lingkungan, dan dicadangkan di password manager. Kehilangan kunci membuat kredensial tersimpan tidak bisa dibuka. Rotasi: naikkan `SECRETS_KEY_VERSION` dan isi `SECRETS_PREVIOUS_KEYS` dengan `1:<kunci lama>`.
