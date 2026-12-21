# Ekstensi Browser Nacel (Chrome & Brave)

Ekstensi Manifest V3 ini menggantikan skrip terminal `nacel-companion.ts` untuk pengguna biasa di **Google Chrome** maupun **Brave**.

## Cara Pasang (Testing / Lokal)

1. Buka `brave://extensions` (di Brave) atau `chrome://extensions` (di Chrome).
2. Aktifkan **Developer mode** di pojok kanan atas.
3. Klik **Load unpacked**, lalu pilih folder `extension/` ini.
4. Klik ikon **Nacel Pendamping** di toolbar browser.

## Cara Pakai

1. Buka `https://nacell-id.vercel.app/koneksi` → klik **Sambungkan pendamping lokal** → salin **kode pairing** yang muncul.
2. Tempel kode pairing ke popup ekstensi **Nacel Pendamping** → klik **Hubungkan Browser**.
3. Klik **Buka Halaman Login Sosmed** jika belum login di browser tersebut, lalu klik **Sinkronkan Sekarang** (atau biarkan browser aktif; ekstensi mengecek tugas otomatis tiap 2 menit).
4. Untuk mencabut perangkat, klik **Putuskan di Browser Ini** di popup ekstensi dan **Putuskan pendamping** di `/koneksi`.
