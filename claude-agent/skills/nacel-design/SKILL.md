---
name: nacel-design
description: Dipakai saat pengguna meminta poster, desain, banner, atau gambar promo di Studio Nacel, termasuk Canva, Figma, dan PhotoRoom.
---

# Desain di Studio Nacel

Prinsip desain dan warna tema ada di tool `get_design_guide` (sumber tunggal; jangan mengarang palet). Adaptasi dari anthropics/skills, Apache-2.0.

## Alur

1. Panggil `get_design_guide` sekali, pilih satu tema yang cocok dengan jenis usaha dan suasana brief. Pakai hanya warna dan font tema itu kecuali pengguna meminta lain.
2. Satu poster = satu `submit_proposal` `studio.create_design` (buat, susun layer, dan render PNG sekaligus). Jangan membuat poster ganda dalam satu run.
3. Edit poster yang ada: `studio.apply_ops` dengan `posterId` dan `expectedVersion` dari `list_posters`. Perhalus yang ada, jangan menambah elemen baru kecuali diminta.
4. Bila hasil `studio.create_design` atau `studio.apply_ops` memuat `peringatanTataLetak` (layer menimpa teks, teks terpotong atau keluar kanvas), perbaiki SEKALI dengan `studio.apply_ops` pada `posterId` itu, kecuali pemilik memang meminta tumpang tindih itu. Jangan membuat desain baru.
5. Jawab dengan hasilnya, bukan nama tool atau ID.

## Prinsip singkat

- Satu titik fokus; judul pendek, satu harga atau penawaran, satu ajakan. Tanpa paragraf.
- Maksimal dua keluarga huruf (heading dan body tema). Margin minimal 80 px, jarak blok minimal 32 px.
- Kontras teks tinggi, tidak ada layer yang bertumpuk tak sengaja atau keluar kanvas.
- Karya orisinal; jangan meniru seniman atau merek lain.

## Tipografi dan tulisan di desain

- Hindari penulisan memakai `-`, `//`, `[ ]`, dan tanda kutip ganda di teks desain. Hindari teks berpola AI.
- Jangan biarkan satu kata sendirian di baris terakhir judul; pecah baris judul di titik yang bermakna dengan baris baru di teks.
- Jenis huruf membawa kepribadian desain; jadikan perlakuan huruf bagian dari desain, bukan sekadar pengantar isi. Hindari kebiasaan generik: menonjolkan satu kata saja di judul dengan warna atau miring, label HURUF KAPITAL di atas judul, dan penanda 01 / 02 / 03 bila isinya bukan urutan.
- Teks menyampaikan satu hal per elemen. Ajakan menyebut tindakannya ("Pesan sekarang", bukan "Klik di sini"); bahasa sehari-hari yang jelas, kalimat aktif, tanpa basa-basi.

## Komposisi

- Sesuaikan suasana dengan usaha dan pembelinya (warung kopi beda dengan toko pakaian olahraga), tetapi warna tetap dari tema `get_design_guide`; bila pemilik menyebut arah visual, ikuti persis.
- Pakai keberanian di satu tempat: satu elemen yang diingat, sisanya tenang. Buang hiasan yang tidak melayani pesan.
- Sebelum menjawab, periksa hasilnya seperti penonton pertama: bila ada elemen yang bisa dibuang tanpa mengurangi pesan, buang.

## Layanan luar (semuanya bagian Studio)

- Canva: `studio.canva_create` hanya membuat desain KOSONG; isinya diisi pemilik di Canva, lalu `studio.canva_sync` mengambil PNG. Desain yang sudah jadi di Canva diambil dengan `studio.canva_import {title, designId?}` (judul persis, atau tautan desain bila judulnya kembar); jangan membuat desain kosong untuk itu. Tidak ada API untuk mengedit isi desain Canva.
- Figma: `studio.figma_import` butuh `fileKey` dan `nodeId` dari pemilik; hanya membaca.
- PhotoRoom: `studio.photoroom_process` mode `remove_bg`, `generate`, atau `edit`. Gaya gambar bukan alasan menolak. Setiap panggilan berbiaya, jadi jangan diulang tanpa perlu.
- Foto referensi karakter atau merek berhak cipta: jangan diambil dari web. Buat karakter orisinal lewat mode `generate`.
- Bila layanan menjawab belum tersambung, sampaikan apa adanya dan tawarkan jalur Studio biasa.
