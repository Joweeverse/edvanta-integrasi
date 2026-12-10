## Kesepakatan Integrasi API: Edvanta × Kiwi (TheHistoryOfIndonesia) × LingoGo

Disepakati oleh tiga kelompok untuk Tugas 3 TST II3160 × PAWM II3140 (Desember 2026).

### 1. Siapa memanggil siapa

| Pemanggil | Dipanggil | Endpoint | Untuk apa |
|---|---|---|---|
| Edvanta (layanan integrasi, Vercel) | Kiwi `https://kiwi.stei.site` | `GET /api/public/learning-path`, `GET /api/public/eras` | Halaman Jelajah dan bagian "Sejarah terkait" di Kelas Bahasa Wisata |
| Edvanta (layanan integrasi, Vercel) | LingoGo `https://lingogo.stei.site` | `GET /api/cities?q=&ui=&limit=`, `GET /api/cities/{kode}/phrasebook?lang=&ui=&pron=` | Pencarian kota, Buku Frasa, dan materi serta kuis Kelas Bahasa Wisata |
| Kiwi, LingoGo | Edvanta `https://edvanta.stei.site/api` | `GET /api/classes`, `GET /api/classes/{id}` (baca, dengan X-API-Key) | Menampilkan daftar kelas Edvanta di aplikasi mitra. Isi materi dan kuis hanya untuk pengguna Edvanta yang login |

### 2. Autentikasi

- Setiap panggilan antarserver membawa header `X-API-Key: <kunci>`.
- Setiap kelompok membuat kunci untuk kelompok yang memanggilnya. Kunci dikirim lewat jalur pribadi dan tidak pernah di-commit ke repo.
- Kunci Kiwi dan LingoGo untuk Edvanta disimpan di environment variable Vercel (`KIWI_API_KEY`, `LINGO_API_KEY`) dan di konfigurasi gateway STB Edvanta.
- Kunci Edvanta untuk Kiwi dan LingoGo disimpan di `api_keys.conf` gateway Edvanta, satu kunci per kelompok. Kunci dapat dicabut tanpa restart (`nginx -s reload`).
- Aplikasi mobile tidak pernah membawa API key. Pengguna aplikasi memakai Bearer token Edvanta.

### 3. Format dan aturan

- Respons dalam JSON (UTF-8). Galat memakai kode HTTP standar dengan badan `{"error": "..."}`.
- Batas laju Edvanta: 10 permintaan per detik per IP, burst 20. Kelebihannya dibalas `429`.
- Perubahan endpoint atau format diberitahukan ke kelompok lain paling lambat 2 hari sebelum berlaku.

### 4. Bila salah satu layanan mati

- Edvanta memakai batas waktu 3,5 detik per panggilan dan menyimpan cache selama 5 menit. Data lama boleh dipakai sampai 24 jam saat mitra mati.
- Saat mitra tidak dapat dihubungi, Edvanta membalas `502 PARTNER_DOWN`. Aplikasi menampilkan pesan dengan tombol Coba lagi dan tidak crash.
- Kelas Bahasa Wisata tetap berjalan tanpa Kiwi: bagian sejarahnya dikosongkan. Fitur ini membutuhkan LingoGo.

### 5. Anggota kelompok

| Kelompok | Anggota |
|---|---|
| Edvanta (K02) | Johanes Sebastian Siddhadeza (18224062), Claudia Melati Krid (18224032) |
| Kiwi (TheHistoryOfIndonesia) | Keisha Sakura Widjaja (18224002), Zahra Zahidah Putri Ruchwijaya (18224058) |
| LingoGo | Fathimah Nurhumaida Ramadhani (18223052), Azfar Arafi Shofyan (18224096) |
