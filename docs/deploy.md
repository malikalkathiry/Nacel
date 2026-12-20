# Deploy Nacel

Web berjalan di Railway (Singapura). Worker dan Hermes berjalan di box instabox. Database Postgres di Neon. Adapter SvelteKit adalah `adapter-node` (`npm run build`, lalu `npm start`).

## 1. Database (Neon)

1. Buat proyek Postgres, lalu terapkan peran dan migrasi dengan koneksi langsung:
   - `npm run db:roles` (butuh `ADMIN_DATABASE_URL`, `NACEL_MIGRATOR_PASSWORD`, `NACEL_APP_PASSWORD`, `NACEL_WORKER_PASSWORD`)
   - `npm run db:migrate` (butuh `MIGRATOR_DATABASE_URL`)
2. Web memakai URL pooled (`DATABASE_URL`, peran `nacel_app`). Worker memakai URL langsung (`WORKER_DATABASE_URL`, peran `nacel_worker`).

## 2. Web (Railway)

Proyek Railway `nacel`, layanan `web`, region Singapura, sumber repo GitHub cabang `main` (deploy otomatis tiap push). Start `npm start`, health check `/masuk`.

| Variabel                                                  | Isi                                          |
| --------------------------------------------------------- | -------------------------------------------- |
| `DATABASE_URL`                                            | URL pooled Neon, peran `nacel_app`           |
| `RATE_LIMIT_PEPPER`                                       | string acak panjang                          |
| `AGENT_TOOL_KEY`                                          | sama dengan `NACEL_TOOL_KEY` di Hermes       |
| `SECRETS_KEY`, `SECRETS_KEY_VERSION`                      | `openssl rand -base64 32`, dan `1`           |
| `DEMO_LOGIN_ENABLED`, `AGENT_GLOBAL_ENABLED`              | `true`                                       |
| `AGENT_DAILY_LIMIT_WORKSPACE`, `AGENT_DAILY_LIMIT_GLOBAL` | opsional, bawaan 40 dan 300                  |
| `PORT`, `HOST`, `ORIGIN`                                  | `8080`, `0.0.0.0`, alamat publik tanpa slash |

Raw Editor Railway mengganti seluruh daftar variabel, jadi tempel semua variabel sekaligus, bukan sebagian.

## 3. Worker (box instabox)

Layanan systemd `nacel-worker` menjalankan `node worker/index.ts` dengan `~/nacel.env`: `WORKER_DATABASE_URL`, `SECRETS_KEY`, `SECRETS_KEY_VERSION`, `HERMES_API_URL` (`http://127.0.0.1:8642`), `HERMES_API_KEY`, `AGENT_GLOBAL_ENABLED`, `FIGCRAFT_BIN` (opsional).

## 4. Hermes memanggil Nacel

Di env Hermes (kontainer `hermes`, bukan repositori) isi `NACEL_WEB_URL` (URL publik web) dan `NACEL_TOOL_KEY` (sama dengan `AGENT_TOOL_KEY`), lalu restart kontainer. Jangan menimpa env atau plugin HECTIC.

## 5. Deploy

Web: push ke `main`. Worker: `./scripts/deploy-box.sh` (tambahkan `--migrate` bila ada migrasi baru untuk Neon produksi).

## Aturan kunci

`SECRETS_KEY` identik di web dan worker, hanya ada di variabel lingkungan, dan dicadangkan di password manager. Kehilangan kunci membuat kredensial tersimpan tidak bisa dibuka. Rotasi: naikkan `SECRETS_KEY_VERSION` dan isi `SECRETS_PREVIOUS_KEYS` dengan `1:<kunci lama>`.
