# Deploy Nacel

Web berjalan di Vercel (fungsi di Singapura). Worker dan Hermes berjalan di box instabox. Database Postgres di Neon. Adapter SvelteKit adalah `@sveltejs/adapter-vercel` (`npm run build`).

## 1. Database (Neon)

1. Buat proyek Postgres, lalu terapkan peran dan migrasi dengan koneksi langsung:
   - `npm run db:roles` (butuh `ADMIN_DATABASE_URL`, `NACEL_MIGRATOR_PASSWORD`, `NACEL_APP_PASSWORD`, `NACEL_WORKER_PASSWORD`)
   - `npm run db:migrate` (butuh `MIGRATOR_DATABASE_URL`)
2. Web memakai URL pooled (`DATABASE_URL`, peran `nacel_app`). Worker memakai URL langsung (`WORKER_DATABASE_URL`, peran `nacel_worker`).

## 2. Web (Vercel)

Proyek Vercel `nacel`, adapter `@sveltejs/adapter-vercel` dengan fungsi di region `sin1` (dekat Neon). Variabel diisi oleh `vercel-env-push.sh` dari berkas lokal rahasia, tanpa menampilkan nilainya.

| Variabel                                                  | Isi                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------- |
| `DATABASE_URL`                                            | URL pooled Neon, peran `nacel_app`                            |
| `RATE_LIMIT_PEPPER`                                       | string acak panjang                                           |
| `AGENT_TOOL_KEY`                                          | sama dengan `NACEL_TOOL_KEY` di Hermes                        |
| `SECRETS_KEY`, `SECRETS_KEY_VERSION`                      | `openssl rand -base64 32`, dan `1`                            |
| `DEMO_LOGIN_ENABLED`, `AGENT_GLOBAL_ENABLED`              | `true`                                                        |
| `AGENT_DAILY_LIMIT_WORKSPACE`, `AGENT_DAILY_LIMIT_GLOBAL` | opsional, bawaan 40 dan 300                                   |
| `COMPOSIO_API_KEY`                                        | kunci API Composio (Instagram, Facebook, Gmail)               |
| `COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID`                       | Auth Config ID Composio untuk Instagram (akun Kreator/Bisnis) |
| `COMPOSIO_FACEBOOK_AUTH_CONFIG_ID`                        | Auth Config ID Composio untuk Facebook                        |
| `COMPOSIO_GMAIL_AUTH_CONFIG_ID`                           | Auth Config ID Composio untuk Gmail                           |
| `ZERNIO_API_KEY`                                          | kunci API Zernio (Threads, TikTok)                            |

### Koneksi OAuth Terkelola (Composio & Zernio)

- **Composio** (`https://backend.composio.dev/api/v3`): dipakai untuk menghubungkan **Instagram** (wajib akun Kreator/Bisnis), **Facebook**, dan **Gmail** dari menu **Koneksi** tanpa setup Client ID/Secret manual per user.
- **Zernio** (`https://zernio.com/api/v1`): dipakai untuk menghubungkan **Threads** dan **TikTok** menggunakan profil default pada akun Zernio (`GET /profiles`).
- Pengaturan routing backend ada di `src/lib/server/medsos/managed-oauth.ts`.

Deploy produksi: `npx vercel deploy --prod`.

## 3. Worker (box instabox)

Layanan systemd `nacel-worker` menjalankan `node worker/index.ts` dengan `~/nacel.env`: `WORKER_DATABASE_URL`, `SECRETS_KEY`, `SECRETS_KEY_VERSION`, `HERMES_API_URL` (`http://127.0.0.1:8642/v1/chat/completions`, lengkap dengan jalurnya), `HERMES_API_KEY` (harus sama dengan `API_SERVER_KEY` di `/opt/data/.env` kontainer Hermes), `AGENT_GLOBAL_ENABLED`, `FIGCRAFT_BIN` (opsional).

## 4. Hermes memanggil Nacel

Di env Hermes (kontainer `hermes`, bukan repositori) isi `NACEL_WEB_URL` (URL publik web) dan `NACEL_TOOL_KEY` (sama dengan `AGENT_TOOL_KEY`), lalu restart kontainer. Hermes membaca variabel dari `/opt/data/.env` di kontainer. Plugin `hermes/plugins/nacel-tools` disalin ke `/opt/data/plugins/nacel-tools` oleh `scripts/deploy-box.sh`, yang juga me-restart kontainer.

## 5. Deploy

Web: `npx vercel deploy --prod`. Worker: `./scripts/deploy-box.sh` (tambahkan `--migrate` bila ada migrasi baru untuk Neon produksi).

Untuk deploy dua tahap (migrasi aditif sebelum drop): jalankan `node scripts/migrate.ts up --to 0041`, deploy web, lalu jalankan `node scripts/migrate.ts up`.

## Aturan kunci

`SECRETS_KEY` identik di web dan worker, hanya ada di variabel lingkungan, dan dicadangkan di password manager. Kehilangan kunci membuat kredensial tersimpan tidak bisa dibuka. Rotasi: naikkan `SECRETS_KEY_VERSION` dan isi `SECRETS_PREVIOUS_KEYS` dengan `1:<kunci lama>`.
