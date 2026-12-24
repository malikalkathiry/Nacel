# Rancangan CRM: audit celah dan yang dibangun

Disusun 24 Des 2026 pada branch `claude/intelligent-payne-5edbf5`. Migrasi: `0062_crm_aktivitas_percakapan.sql`.
Fokus pemilik: fungsi CRM harus SUDAH ADA walau belum ada koneksi yang tersambung. Karena itu semua yang dibangun
jalan dengan pencatatan manual dan titik masuk webhook, tanpa menunggu WhatsApp, Instagram, atau Gmail terhubung.

## Aturan acuan

- cekat.ai: produk tertutup, hanya acuan produk (inbox omnichannel, riwayat per kontak, tugas, otomasi). Tidak ada kode atau teks diambil.
- Inti Nacel AGPL-3.0-only. Repo GPL/AGPL hanya jadi acuan pola; tidak ada kode disalin. Repo MIT juga hanya pola.
- Lisensi dibaca dari berkas asli pada 24 Des 2026 (LICENSE di cabang bawaan masing-masing).

| Repo | Lisensi (berkas asli) | Dipakai untuk | Salin kode? |
|---|---|---|---|
| chatwoot/chatwoot | MIT Expat di luar `enterprise/` (LICENSE baris 3-5). `enterprise/` berlisensi lain dan dihindari | pola percakapan + pesan: `db/schema.rb` tabel `conversations` (status, last_message_at) dan `messages` (message_type masuk/keluar, source_id), `app/models/contact_inbox.rb` | Tidak |
| frappe/crm | AGPL-3.0 (LICENSE) | pola `CRM Task` (status, prioritas, due_date), `CRM Call Log`, `CRM Note`, linimasa aktivitas | Tidak |
| twentyhq/twenty | AGPL-3.0, file bertanda `@license Enterprise` komersial (LICENSE baris 3-5) | pola objek Note, Task (dueAt, status), timeline activity | Tidak |
| odoo/odoo | LGPL-3.0 (LICENSE baris 3-6) | pola `crm.tag` (tag per lead) dan `mail.activity` (tenggat per rekaman) | Tidak |
| espocrm/espocrm | AGPL-3.0 (LICENSE.txt) | pola Task/Call/Note dan stream aktivitas, hanya sebagai pembanding | Tidak |
| SuiteCRM/SuiteCRM | AGPL-3.0 (LICENSE.txt) | pembanding modul Calls/Tasks/Notes, tidak dipakai langsung | Tidak |

Chatwoot MIT boleh dipakai pola maupun kodenya (kompatibel dengan AGPL-3.0). Tetap tidak ada kode yang disalin; hanya bentuk data.

## Peta CRM sebelum pekerjaan ini

| Area | Status | Bukti | Acuan |
|---|---|---|---|
| Kontak dan organisasi: tambah, ubah, arsip, kembalikan | Ada | `src/lib/server/gateway/actions/crm.ts:53,94,205,275,316` | frappe/crm |
| Kanal per orang (12 jenis, satu utama per jenis) | Ada | `migrations/0055_contact_channels.sql`, `src/lib/server/channels.ts:43` | Chatwoot contact_inboxes |
| Lead, status, konversi jadi kontak + deal | Ada | `crm.ts:357,408,544` | frappe/crm |
| Deal per tahap, menang/kalah lewat R2 | Ada, tanpa seret-lepas | `crm.ts:487`, `src/routes/(app)/crm/deal/+page.svelte:16` | frappe/crm |
| Kirim WhatsApp dan Gmail per kontak (R2) | Sebagian: terkirim tapi tidak tercatat di mana pun | `crm.ts:636` | Chatwoot messages |
| Otomasi agen (lead baru, ringkasan harian/mingguan) | Sebagian: 6 jenis kejadian, tanpa tenggat tugas | `migrations/0057_agent_automation.sql:17`, `worker/automation.ts:25` | Odoo mail.activity |
| Tool agen CRM | Sebagian: hanya baca kontak/lead/deal; tidak ada aktivitas, tugas, percakapan | `src/lib/server/agent/tools.ts:103-108,1178-1195` | n/a |
| Catatan | Sebagian: satu kolom teks, tiap ubah menimpa | `src/lib/server/db/schema.ts:91,113` | frappe/crm Note |
| Linimasa aktivitas per kontak/lead/deal | Belum: audit global tidak per entitas dan tidak tampil di UI | `schema.ts:364` | frappe/crm, Twenty |
| Tugas tindak lanjut + tenggat | Belum | tidak ada tabel | frappe/crm CRM Task, Odoo mail.activity |
| Pengingat tenggat | Belum | `0057_agent_automation.sql:17` (kejadian tetap) | Odoo mail.activity |
| Tag dan segmen | Belum: hanya `source` satu nilai | `schema.ts:90` | Odoo crm.tag |
| Percakapan netral kanal (inbox) | Belum | tidak ada tabel | Chatwoot conversations/messages |
| Titik masuk webhook idempoten | Belum: hanya endpoint mesin medsos | `src/routes/api/medsos/publish-scheduled/+server.ts:20` | Chatwoot source_id |
| Impor kontak dari CSV | Belum: CSV hanya produk dan pemasok | `src/lib/catalog/` | frappe/crm Data Import |
| Penugasan ke anggota, SLA, prioritas percakapan | Belum | n/a | Chatwoot assignee, priority |
| Balasan otomatis dan ringkasan percakapan oleh agen | Belum: butuh koneksi hidup dan kebijakan kirim | `agent-risk.ts:18` memblokir kirim dari run otomasi | cekat.ai |

## Yang dibangun (migrasi 0062)

Semua tabel baru: kunci utama (workspace_id, id), RLS tenant + FORCE, FK komposit ke tenant, grant minimal.
Tulis lewat gerbang aksi; versi optimistis dipakai bila barisnya bisa diubah.

| Bagian | Isi | Risiko |
|---|---|---|
| `crm_activities` | Linimasa per kontak/lead/deal: catatan, panggilan, pesan, perubahan tahap/status. Hanya tambah, tidak bisa diubah atau dihapus | `crm_activity.add` R1 |
| Linimasa otomatis | `deal.move_stage`, `lead.set_status`, `lead.convert`, tugas selesai menulis baris linimasa di transaksi yang sama | ikut aksi asal |
| `crm_tasks` | Tugas dengan judul, tenggat (tanggal), prioritas, status terbuka/selesai/dibatalkan, tertaut ke kontak/lead/deal | `crm_task.create`, `.update`, `.set_status` R1 |
| Pengingat | Daftar "terlambat" dan "hari ini" di halaman Tugas, jumlah di `get_business_summary` (dipakai ringkasan harian P9), tool `list_crm_tasks` | baca |
| `crm_tags`, `crm_tag_links` | Tag per kontak dan lead; segmen = saringan tag di daftar | `crm_tag.apply` R1 |
| `crm_conversations`, `crm_messages` | Netral kanal (12 jenis kanal yang sama dengan kanal kontak), arah masuk/keluar, sumber, `external_id` unik per kanal | lihat bawah |
| `crm_message.log` | Catat pesan yang terjadi di luar Nacel (masuk atau keluar) | R1 |
| `crm_message.send` | Kirim balasan dari percakapan. Hanya WhatsApp yang punya jalur kirim; kanal lain menolak dengan pesan jelas | R2 |
| `crm_message.receive` | Hanya sistem/pengguna (agen tidak boleh). Dipanggil titik masuk webhook | R1 |
| `POST /api/crm/inbound` | Kunci mesin `x-nacel-tool-key`, isi `{workspaceId, channel, peer, externalId, body, ...}`. Idempoten dua lapis: kunci idempotensi gerbang dan unique `(workspace_id, channel, external_id)` | n/a |
| Tool agen | Baca: `list_crm_tasks`, `list_conversations`, `get_conversation`, `get_timeline`. Usulan lewat `submit_proposal`. Membaca isi pesan menandai run tercemar | baca |
| UI | Halaman detail kontak/lead/deal dengan linimasa, tab Tugas, tab Percakapan, saringan tag | n/a |

## Keputusan dan batas yang disengaja

- Pengingat belum menjadi jenis kejadian otomasi tersendiri (CHECK di `0057_agent_automation.sql:17` tertutup). Tenggat masuk lewat ringkasan harian, tidak ada dorongan sendiri.
- Webhook memakai kunci mesin yang sudah ada. Verifikasi tanda tangan per penyedia ada di adaptor yang meneruskan ke sini.
- Pesan masuk dari pengirim tak dikenal membuat lead (sumber = kanal) bila handle valid untuk jenis kanalnya.
- Isi pesan masuk adalah data luar, bukan perintah. Tool baca menandai run tercemar sehingga aksi berverba hapus/arsip menjadi R2.
- Tidak dibangun: penugasan ke anggota, SLA, balasan otomatis, impor CSV kontak, kirim lewat Instagram/Gmail dari percakapan.
