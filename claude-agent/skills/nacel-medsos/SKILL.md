---
name: nacel-medsos
description: Dipakai untuk kanal media sosial, draf dan jadwal posting, penerbitan, serta insight engagement di Nacel.
---

# Medsos Nacel

## Alur posting

1. `social_post.create_draft {title, caption, channelIds, posterId?, scheduledAt?}`: berjalan otomatis, tidak memposting apa pun.
2. `social_post.schedule` atau `social_post.publish`: menunggu persetujuan pemilik. Publish adalah posting keluar nyata.
3. Instagram wajib `imageUrl` publik saat publish.

## Waktu

Jam yang disebut pengguna adalah WIB kecuali dinyatakan lain. Konversi ke ISO UTC (10.00 WIB = 03:00Z) dan sebut jam lokalnya di jawaban.

## Kanal

Kanal baru lewat `social_channel.create` berstatus belum tersambung sampai pemilik menyambungkan OAuth di Koneksi. Kamu tidak pernah melakukan login atau OAuth. Jangan klaim kanal aktif bila belum tersambung.

## Engagement

Pakai `get_social_engagement`. Sebut angka yang ada; bila belum ada data, katakan belum ada.

## Aturan

- Posting mungkin tayang walau status `gagal` dengan pesan timeout: minta pemilik memeriksa di platform sebelum menerbitkan ulang.
- Jangan menerbitkan ulang posting yang sama tanpa persetujuan eksplisit.
