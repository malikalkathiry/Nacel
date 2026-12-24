# Jembatan WhatsApp Web (opsional, tidak aktif)

Meneruskan pesan WhatsApp yang masuk ke CRM Nacel lewat `POST /api/crm/inbound`. Memakai [whatsapp-web.js](https://github.com/pedroslopez/whatsapp-web.js) (Apache-2.0), pustaka tak resmi yang menjalankan WhatsApp Web di Chromium.

Tidak terpasang bersama Nacel, tidak dijalankan di server mana pun, dan tidak tersambung ke WhatsApp asli kecuali kamu menjalankannya sendiri dengan `--live`.

## Peringatan

whatsapp-web.js tidak berafiliasi dengan WhatsApp. WhatsApp menyatakan menautkan akun ke versi tak resmi melanggar ketentuan layanannya dan akun bisa diblokir. Jalur resmi adalah WhatsApp Business Platform (Cloud API); jembatan ini hanya pilihan untuk yang menanggung risikonya sendiri.

## Mode

- `npm run simulasi`: mengirim tiga pesan sintetis ke titik masuk CRM. Tidak memuat whatsapp-web.js dan tidak menyentuh WhatsApp.
- `npm run live`: menyambung ke WhatsApp lewat kode QR (dicetak sebagai teks; ubah jadi gambar dengan `npx qrcode-terminal "<teks>"`), lalu meneruskan pesan pribadi yang masuk. Grup dan pesan keluar diabaikan. Butuh `npm install` di folder ini; sesi tersimpan di `.wwebjs_auth/` (jangan dibagikan).

## Variabel

| Variabel             | Isi                                               |
| -------------------- | ------------------------------------------------- |
| `NACEL_URL`          | Alamat Nacel, mis. `https://nacell-id.vercel.app` |
| `CRM_INBOUND_KEY`    | Sama dengan kunci di server Nacel                 |
| `NACEL_WORKSPACE_ID` | ID workspace tujuan                               |

Pakai data sintetis untuk demo; pesan pelanggan asli adalah data pribadi.
