# Nacel

Business OS (ERP + CRM) open-source untuk UMKM Indonesia, dioperasikan satu operator dan satu agen (Hermes). Agen menyiapkan data dan usulan, operator menyetujui aksi yang berdampak, server mengeksekusi, dan semuanya tercatat di Audit.

Status: M0 (fondasi). Kerangka aplikasi, isolasi antar-workspace di basis data, dan lima tes isolasi. Fitur bisnis dibangun bertahap, lihat `docs/spesifikasi-teknis.md` bagian 12.

## Dokumen

- `PRODUCT.md`: keputusan produk dan lingkup MVP.
- `docs/spesifikasi-teknis.md`: arsitektur, model data, gerbang aksi, integrasi Hermes, tahap pembangunan.

## Pengembangan

Kebutuhan: Node 24 atau lebih baru dan npm. Tes basis data memakai Postgres 16 bawaan paket `embedded-postgres`, tanpa Docker.

```sh
npm install
npm run dev
npm test
npm run lint
npm run check
npm run build
```

## Basis data

Salin `.env.example` menjadi `.env.local` dan isi nilainya sendiri. Jangan memasukkan rahasia ke repositori.

```sh
npm run db:roles
npm run db:migrate
```

Untuk pengembangan lokal tanpa server Postgres, `npm run db:dev` menjalankan Postgres bawaan di port 54329, membuat peran, menerapkan migrasi, membuat satu akun demo, menulis `.env.local`, dan mencetak tautan masuk demo. Biarkan berjalan, lalu jalankan `npm run dev` di terminal lain.

Variabel lingkungan aplikasi: `DATABASE_URL` (peran `nacel_app`), `DEMO_LOGIN_ENABLED` (`true` membuka masuk lewat QR demo), dan `RATE_LIMIT_PEPPER` (rahasia acak untuk hash IP pada pembatas laju).

`db:roles` membuat peran `nacel_migrator` dan `nacel_app` memakai `ADMIN_DATABASE_URL`. `db:migrate` menerapkan `migrations/*.sql` memakai `MIGRATOR_DATABASE_URL`. Aplikasi berjalan sebagai `nacel_app`, yang bukan pemilik tabel dan tanpa `BYPASSRLS`.

## Agen

Chat agen ada di `/agen`. Web hanya mengantre pesan lewat `enqueue_agent_run`; worker (`npm run worker`) mengambil run dari pg-boss, memanggil Hermes, dan menutup run. Hermes memakai plugin `hermes/plugins/nacel-tools` untuk membaca data dan mengajukan usulan lewat Tool API `/api/agent/tools/[tool]`. Perubahan berdampak (R2) menunggu persetujuan operator; R3 ditolak.

Variabel worker: `WORKER_DATABASE_URL` (peran `nacel_worker`), `HERMES_API_URL`, `HERMES_API_KEY`, `HERMES_PORT_COOKIE` (opsional). Variabel web: `AGENT_TOOL_KEY` (sama dengan `NACEL_TOOL_KEY` di env Hermes), `AGENT_GLOBAL_ENABLED` (`false` mematikan agen), `AGENT_DAILY_LIMIT_WORKSPACE`, `AGENT_DAILY_LIMIT_GLOBAL`. Env plugin Hermes: `NACEL_WEB_URL`, `NACEL_TOOL_KEY`. Jangan menimpa env atau plugin HECTIC di kotak yang sama.

Lokal: jalankan `npm run db:dev`, `npm run db:seed-demo`, `npm run dev`, lalu `npx jiti scripts/fake-hermes.ts` (pengganti Hermes untuk pengembangan) dan `node --env-file=.env.local worker/index.ts`. Tes plugin: `cd hermes/tests && python3 -m unittest test_nacel_tools`.

## Tes isolasi

`tests/tenancy` membuktikan bahwa satu workspace tidak bisa membaca, mengubah, atau mengacu data workspace lain, termasuk lewat view, Audit, dan worker pg-boss. Setiap modul baru wajib melewati tes ini.

## Lisensi

AGPL-3.0, mengikuti frappe/crm. Komponen UI di `src/lib/components/ui` berasal dari shadcn-svelte (MIT), lihat `NOTICE`.
