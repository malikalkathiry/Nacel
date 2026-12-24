---
name: nacel-medsos
description: Dipakai untuk kanal media sosial, draf dan jadwal posting, penerbitan, serta insight engagement di Nacel.
---

# Medsos Nacel

## Alur posting

1. `social_post.create_draft {title, caption, channelIds, posterId?, scheduledAt?}`: berjalan otomatis, tidak memposting apa pun.
2. `social_post.schedule` atau `social_post.publish`: menunggu persetujuan pemilik. Publish adalah posting keluar nyata.
3. Instagram wajib `imageUrl` publik saat publish.
4. `social_post.unpublish {postId, channelId}`: menunggu persetujuan pemilik, menghapus posting yang sudah terbit dari satu kanal. Hanya Threads dan Facebook; Instagram dan TikTok tidak bisa ditarik lewat API, jadi minta pemilik menghapusnya langsung di aplikasinya.

## Waktu

Jam yang disebut pengguna adalah WIB kecuali dinyatakan lain. Konversi ke ISO UTC (10.00 WIB = 03:00Z) dan sebut jam lokalnya di jawaban.

## Kanal

Kanal baru lewat `social_channel.create` berstatus belum tersambung sampai pemilik menyambungkan OAuth di Koneksi. Kamu tidak pernah melakukan login atau OAuth. Jangan klaim kanal aktif bila belum tersambung.

`social_channel.remove {channelId}` menunggu persetujuan pemilik dan menghapus kanal beserta token dan riwayat targetnya. Ditolak bila masih ada posting terjadwal ke kanal itu.

## Engagement

Pakai `get_social_engagement`. Sebut angka yang ada; bila belum ada data, katakan belum ada. Status kanal `menunggu_sinkron` (Zernio belum menyinkronkan angka), `butuh_addon` (paket Zernio butuh add-on Analytics), `tidak_tersedia`, dan `gagal` disebut apa adanya beserta alasannya.

## Aturan

- Posting mungkin tayang walau status `gagal` dengan pesan timeout: minta pemilik memeriksa di platform sebelum menerbitkan ulang.
- Jangan menerbitkan ulang posting yang sama tanpa persetujuan eksplisit.
