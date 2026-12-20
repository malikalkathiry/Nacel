# Deploy Nacel

Aplikasi web berjalan di Vercel (`@sveltejs/adapter-vercel` sudah diatur di `vite.config.ts`). Worker berjalan terpisah di VPS instabox. Database Postgres di Neon.

## 1. Database (Neon)

1. Buat proyek Postgres, lalu terapkan peran dan migrasi dengan `MIGRATOR_DATABASE_URL` (koneksi langsung):
   - `npm run db:roles`
   - `npm run db:migrate`
2. Siapkan dua URL: pooled untuk web (`DATABASE_URL`), langsung untuk worker (`WORKER_DATABASE_URL`).

## 2. Vercel (web)

1. Import repositori, preset SvelteKit, build `npm run build`.
2. Isi variabel di Settings, Environment Variables (Production, tandai Sensitive):

| Variabel                                                  | Isi                                            |
| --------------------------------------------------------- | ---------------------------------------------- |
| `DATABASE_URL`                                            | URL pooled, peran `nacel_app`                  |
| `RATE_LIMIT_PEPPER`                                       | string acak panjang                            |
| `SECRETS_KEY`                                             | `openssl rand -base64 32` (sama dengan worker) |
| `SECRETS_KEY_VERSION`                                     | `1`                                            |
| `AGENT_TOOL_KEY`                                          | string acak, sama dengan yang dipakai Hermes   |
| `AGENT_GLOBAL_ENABLED`                                    | `true`                                         |
| `AGENT_DAILY_LIMIT_WORKSPACE`, `AGENT_DAILY_LIMIT_GLOBAL` | batas harian                                   |
| `DEMO_LOGIN_ENABLED`                                      | `true` selama penjurian lomba                  |

3. Redeploy setelah mengubah variabel.

## 3. Worker (instabox)

Perintah: `npm run worker`. Variabel yang dibaca worker:

`WORKER_DATABASE_URL`, `SECRETS_KEY`, `SECRETS_KEY_VERSION`, `HERMES_API_URL`, `HERMES_API_KEY`, `HERMES_PORT_COOKIE`, `AGENT_GLOBAL_ENABLED`, `FIGCRAFT_BIN`.

Simpan di berkas lingkungan di box (di luar repositori) dan jalankan worker sebagai layanan terpisah dari kontainer `hermes`.

## 4. Hermes memanggil Nacel

Di env Hermes (kontainer `hermes`, bukan repositori) isi `NACEL_WEB_URL` (alamat publik Vercel, tanpa garis miring akhir) dan `NACEL_TOOL_KEY` (sama dengan `AGENT_TOOL_KEY` di Vercel), lalu restart kontainer. Jangan menimpa env atau plugin HECTIC.

## Aturan kunci

`SECRETS_KEY` identik di web dan worker, hanya ada di variabel lingkungan, dan dicadangkan di password manager. Kehilangan kunci membuat kredensial tersimpan tidak bisa dibuka. Rotasi: naikkan `SECRETS_KEY_VERSION` dan isi `SECRETS_PREVIOUS_KEYS` dengan `1:<kunci lama>`.
