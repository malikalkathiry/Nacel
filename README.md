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

| Variabel                                      | Dipakai oleh | Fungsi                                                 |
| --------------------------------------------- | ------------ | ------------------------------------------------------ |
| `DATABASE_URL`                                | web          | koneksi Postgres, peran `nacel_app`                    |
| `RATE_LIMIT_PEPPER`                           | web          | rahasia acak untuk hash IP pada pembatas laju          |
| `DEMO_LOGIN_ENABLED`                          | web          | `true` membuka masuk lewat tautan demo                 |
| `AGENT_GLOBAL_ENABLED`                        | web, worker  | `true` menyalakan agen                                 |
| `AGENT_TOOL_KEY`                              | web          | sama dengan `NACEL_TOOL_KEY` di Hermes                 |
| `SECRETS_KEY`, `SECRETS_KEY_VERSION`          | web, worker  | kunci brankas (`openssl rand -base64 32`) dan versinya |
| `WORKER_DATABASE_URL`                         | worker       | koneksi Postgres, peran `nacel_worker`                 |
| `HERMES_API_URL`, `HERMES_API_KEY`            | worker       | alamat dan kunci API Hermes                            |
| `ADMIN_DATABASE_URL`, `MIGRATOR_DATABASE_URL` | migrasi      | pembuatan peran dan penerapan migrasi                  |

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

## Keamanan konektor MCP

Endpoint `/api/mcp` membatasi laju permintaan lewat tabel `rate_limits` di Postgres (`check_rate_limit`, bersama lintas instance Vercel) sebelum lookup token maupun `withWorkspace`: 60 permintaan per 60 detik per token MCP (`initialize`, `tools/list`, dan `tools/call` baca maupun usul), 240 permintaan per 60 detik per alamat IP, dan 20 permintaan per 60 detik per alamat IP untuk header otorisasi hilang atau tidak sesuai format token. Permintaan yang melewati batas ditolak dengan HTTP `429`, header `Retry-After`, dan galat JSON-RPC `-32029`.

## Lisensi dan penghargaan

AGPL-3.0, mengikuti frappe/crm. Pola dan komponen dari proyek terbuka lain (InvenTree, frappe/crm, frappe/hrms, Bigcapital, shadcn-svelte, pdfme, Timefold, OR-Tools, MetaMCP, imapflow, mailparser, figcraft, better-auth, modelcontextprotocol/typescript-sdk) beserta lisensinya dicantumkan di `NOTICE`.
