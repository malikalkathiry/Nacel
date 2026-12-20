# Deploy Nacel

Web, worker, dan Hermes berjalan di satu box instabox. Database Postgres di Neon. Adapter SvelteKit adalah `adapter-node` (`npm run build`, lalu `npm start`).

## 1. Database (Neon)

1. Buat proyek Postgres, lalu terapkan peran dan migrasi dengan koneksi langsung:
   - `npm run db:roles` (butuh `ADMIN_DATABASE_URL`, `NACEL_MIGRATOR_PASSWORD`, `NACEL_APP_PASSWORD`, `NACEL_WORKER_PASSWORD`)
   - `npm run db:migrate` (butuh `MIGRATOR_DATABASE_URL`)
2. Web memakai URL pooled (`DATABASE_URL`, peran `nacel_app`). Worker memakai URL langsung (`WORKER_DATABASE_URL`, peran `nacel_worker`).

## 2. Web (box instabox)

1. Kirim kode ke box dan pasang dependensi: `npm install --ignore-scripts`, lalu `npm run build`.
2. Env di `~/nacel-web.env` (izin 600, di luar repositori):

| Variabel                                                  | Isi                                       |
| --------------------------------------------------------- | ----------------------------------------- |
| `DATABASE_URL`                                            | URL pooled, peran `nacel_app`             |
| `RATE_LIMIT_PEPPER`                                       | string acak panjang                       |
| `AGENT_TOOL_KEY`                                          | sama dengan `NACEL_TOOL_KEY` di Hermes    |
| `SECRETS_KEY`, `SECRETS_KEY_VERSION`                      | `openssl rand -base64 32`, dan `1`        |
| `DEMO_LOGIN_ENABLED`, `AGENT_GLOBAL_ENABLED`              | `true`                                    |
| `AGENT_DAILY_LIMIT_WORKSPACE`, `AGENT_DAILY_LIMIT_GLOBAL` | opsional, bawaan 40 dan 300               |
| `PORT`, `HOST`, `ORIGIN`                                  | `3000`, `0.0.0.0`, URL publik tanpa slash |

3. Jalankan sebagai layanan systemd pengguna `nacel-web` (`node build/index.js`, `EnvironmentFile=~/nacel-web.env`).
4. Publikasikan port: `instabox port publish <box> 3000 --public`. URL yang dicetak menjadi `ORIGIN` dan `NACEL_WEB_URL`.

## 3. Worker (box instabox)

Layanan systemd `nacel-worker` menjalankan `node worker/index.ts` dengan `~/nacel.env`: `WORKER_DATABASE_URL`, `SECRETS_KEY`, `SECRETS_KEY_VERSION`, `HERMES_API_URL` (`http://127.0.0.1:8642`), `HERMES_API_KEY`, `AGENT_GLOBAL_ENABLED`, `FIGCRAFT_BIN` (opsional).

## 4. Hermes memanggil Nacel

Di env Hermes (kontainer `hermes`, bukan repositori) isi `NACEL_WEB_URL` (URL publik web) dan `NACEL_TOOL_KEY` (sama dengan `AGENT_TOOL_KEY`), lalu restart kontainer. Jangan menimpa env atau plugin HECTIC.

## 5. Menjaga box tetap bangun

Box paket gratis berhenti setelah 30 menit diam. Pasang pemantau eksternal (misalnya UptimeRobot) yang mengakses `<URL publik>/masuk` tiap 5 menit, atau naikkan ke paket yang mengizinkan `instabox auto-suspend <box> 0`.

## Aturan kunci

`SECRETS_KEY` identik di web dan worker, hanya ada di variabel lingkungan, dan dicadangkan di password manager. Kehilangan kunci membuat kredensial tersimpan tidak bisa dibuka. Rotasi: naikkan `SECRETS_KEY_VERSION` dan isi `SECRETS_PREVIOUS_KEYS` dengan `1:<kunci lama>`.

`render.yaml` di repositori adalah cadangan bila web dipindah ke Render.
