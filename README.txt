EDVANTA INTEGRASI (layanan integrasi, di luar STB)
Tugas Besar II3160 TST x II3140 PAWM, kelas K02, kelompok Edvanta
Johanes Sebastian Siddhadeza (18224062) dan Claudia Melati Krid (18224032)

URL layanan   : https://edvanta-integrasi.vercel.app
Cek kesehatan : https://edvanta-integrasi.vercel.app/api/health
Status mitra  : https://edvanta-integrasi.vercel.app/api/integrasi/status
Repositori    : https://github.com/Joweeverse/edvanta-integrasi
Layanan inti  : https://edvanta.stei.site/api  (dokumentasi: https://edvanta.stei.site/api/docs/)


1. TUJUAN
Layanan ini menghubungkan aplikasi Edvanta dengan dua kelompok lain:
  - Kiwi / TheHistoryOfIndonesia  (jalur belajar sejarah: era, bab, video)
  - LingoGo                        (kota, bahasa daerah, buku frasa)
Layanan ini TIDAK berjalan di STB. Ia di-deploy di Vercel (serverless) sehingga beban dan kegagalan
integrasi tidak mengganggu STB, dan kunci API milik kelompok lain tidak pernah ada di aplikasi (APK) maupun di Git.

Fitur layanan gabungan: KELAS BAHASA WISATA.
Untuk satu kota, layanan ini menggabungkan tiga sumber menjadi satu paket belajar:
  - LingoGo : buku frasa kota      -> materi teks dan kuis pilihan ganda yang dibuat otomatis
  - Edvanta : kelas mentor terkait -> rekomendasi kelas (dicari dari nama kota, provinsi, dan bahasa)
  - Kiwi    : bab sejarah terkait  -> konteks budaya (bab yang menyebut kota atau provinsinya)
Siswa memakai paket ini untuk latihan sebelum bepergian. Mentor dapat mengimpornya menjadi materi dan kuis
di kelasnya sendiri, sehingga data kelompok lain benar-benar menjadi isi kelas Edvanta.
Selain itu, tab Jelajah menampilkan jalur sejarah (Kiwi) serta pencarian kota dan buku frasa (LingoGo).


2. ARSITEKTUR

  Aplikasi Edvanta (APK)
     | HTTPS + Bearer token pengguna Edvanta
     v
  Layanan Integrasi (Vercel, di luar STB)
     |-- memeriksa token ke Edvanta (POST /api/auth/auth-refresh, batas 3 detik), hasil disimpan 60 detik
     |-- cache 5 menit; bila mitra mati memakai data basi (best-effort, lihat bagian 5)
     |-- timeout 3,5 detik, 1 kali coba ulang; total satu permintaan paling lama 10 detik
     |-- menyisipkan X-API-Key milik mitra (dari Environment Variables Vercel)
     |-- mencatat log tiap pemanggilan
     |           |
     v           v
   Kiwi        LingoGo
   (X-API-Key) (X-API-Key)

  Jalur cadangan: bila layanan integrasi tidak terjangkau, aplikasi memakai gateway Edvanta di STB
  (/api/partner/history/... dan /api/partner/lingo/...). Bila keduanya gagal, aplikasi menampilkan
  salinan data terakhir yang tersimpan di ponsel.


3. ENDPOINT (hanya GET)

  Terbuka:
    GET /api/health                                   status layanan integrasi
    GET /api/integrasi/status                         memeriksa /api/health milik Kiwi dan LingoGo (bukti ketersediaan)

  Wajib header "Authorization: Bearer <token login Edvanta>":
    GET /api/integrasi/history/learning-path          -> Kiwi  GET /api/public/learning-path
    GET /api/integrasi/history/eras                   -> Kiwi  GET /api/public/eras
    GET /api/integrasi/lingo/cities?q=&ui=id&limit=   -> LingoGo GET /api/cities
    GET /api/integrasi/lingo/cities/{kode}/phrasebook?ui=id&pron=id&lang=
                                                      -> LingoGo GET /api/cities/{kode}/phrasebook
    GET /api/integrasi/kelas-wisata/{kode}?lang=&soal=5
                                                      LAYANAN GABUNGAN (lihat di bawah)
    GET /api/integrasi/log                            hingga 100 pemanggilan terakhir di instance ini (tanpa kunci mitra)

  Respons kelas-wisata (dibuat oleh layanan ini, bukan respons mitra):
    { kota, bahasa, jumlahFrasa,
      materi: { title, content },                       teks pelajaran dari buku frasa LingoGo
      kuis: { title, passing_score: 60, questions: [ { question, options, answer } ] },
                                                        format sama dengan koleksi quizzes Edvanta
      kelasTerkait: [ { id, title, category, mentor } ], dari Edvanta, memakai token pengguna
      sejarahTerkait: [ { era, step, title, videoUrl } ], dari Kiwi
      sumber: { lingogo: MISS|HIT|STALE, kiwi: ...|gagal, edvanta: ok|gagal } }
    LingoGo wajib (502 bila mati tanpa cache, 404 bila kota tidak ada). Bila Edvanta atau Kiwi gagal,
    paket tetap dibuat dan bagian itu kosong, ditandai di "sumber".
    Pilihan jawaban diacak secara deterministik, jadi soal yang sama selalu sama urutannya.

  Respons jalur lain sama dengan respons asli mitra (tidak diubah). Header tambahan:
    X-Cache: HIT | MISS | STALE      X-Partner: kiwi | lingo      X-Cache-Age: detik (untuk STALE)

  Kode galat:
    401 UNAUTHORIZED     token Edvanta tidak ada/tidak valid
    503 EDVANTA_DOWN     server Edvanta (STB) tidak dapat dihubungi saat memeriksa token
    404                  jalur tidak dikenal, atau data tidak ditemukan di mitra (diteruskan)
    405                  selain GET
    502 PARTNER_DOWN     mitra tidak tersedia dan tidak ada cache: "Layanan <nama> sedang tidak tersedia, coba lagi nanti"
    500 CONFIG_MISSING   kunci mitra belum diatur di server

  Hanya jalur dan parameter di atas yang diteruskan ke mitra (daftar putih).


4. KESEPAKATAN DENGAN KELOMPOK LAIN
  (Teks yang sama kami minta dicantumkan di README masing-masing kelompok.)

  4.1 Kiwi (TheHistoryOfIndonesia) - https://kiwi.stei.site/api
      Yang kami pakai : GET /api/public/learning-path (dan /api/public/eras)
      Autentikasi     : header X-API-Key (satu kunci untuk Edvanta, diberikan Kiwi)
      Cara pakai      : GET saja, dari server layanan integrasi, tidak pernah dari aplikasi
      Bila mitra mati : Edvanta memakai data terakhir yang tersimpan atau menampilkan pesan jelas
      Yang Kiwi pakai : [ISI: bila Kiwi memakai GET https://edvanta.stei.site/api/classes dengan X-API-Key Edvanta, tulis di sini]
      Status tertulis : [ISI: tautan/bagian README Kiwi yang memuat kesepakatan ini, tanggal]

  4.2 LingoGo - https://lingogo.stei.site/api
      Yang kami pakai : GET /api/cities, GET /api/cities/{kode}/phrasebook
      Autentikasi     : header X-API-Key (satu kunci untuk Edvanta, diberikan LingoGo)
      Cara pakai      : GET saja, dari server layanan integrasi
      Bila mitra mati : cache 24 jam, lalu pesan jelas
      Yang LingoGo pakai : [ISI: bila LingoGo memakai API Edvanta, tulis di sini]
      Status tertulis : [ISI: tautan/bagian README LingoGo yang memuat kesepakatan ini, tanggal]

  4.3 Yang Edvanta sediakan untuk kelompok lain
      GET https://edvanta.stei.site/api/classes dengan X-API-Key (daftar kelas, hanya kurikulum, isi materi tidak ikut).
      Dokumentasi: https://edvanta.stei.site/api/docs/ . Kunci diberikan per kelompok dan dapat dicabut.


5. KETAHANAN TERHADAP GANGGUAN
  Timeout            3,5 detik per panggilan ke mitra, 3 detik untuk cek token ke Edvanta
  Coba ulang         1 kali untuk galat server (5xx) atau timeout, hanya bila sisa waktu cukup
  Batas total        10 detik per permintaan (di bawah timeout aplikasi 12 detik); maxDuration Vercel 15 detik
  Cache segar        5 menit (tidak memanggil mitra lagi)
  Data basi          dipakai bila mitra mati (header X-Cache: STALE), paling lama 24 jam.
                     Catatan: cache dan log tersimpan di memori fungsi Vercel, jadi hanya bertahan selama
                     instance masih hangat (hilang saat cold start). Ini lapisan best-effort; lapisan yang
                     tahan lama adalah salinan data terakhir di ponsel (aplikasi).
  Pesan galat        JSON jelas (502 PARTNER_DOWN) bila tidak ada cache
  Pengamanan kunci   kunci mitra hanya di Environment Variables Vercel; tidak pernah dikirim ke aplikasi,
                     tidak muncul di log, tidak ada di Git
  Cadangan           gateway STB dan salinan data di ponsel (lihat bagian 2)
  Uji otomatis       20 uji (node --test) mencakup autentikasi, Edvanta mati (503), cache, data basi, 502, timeout,
                     batas waktu total, daftar putih jalur, pemastian kunci tidak bocor ke log, dan layanan gabungan
                     kelas-wisata (penggabungan 3 sumber, kebenaran kunci jawaban, gagal sebagian). Jalankan: npm test


6. DEPLOY DI VERCEL
  1. Unggah folder ini ke repositori GitHub baru (mis. edvanta-integrasi). Berkas .env tidak ikut.
  2. Di vercel.com: Add New > Project > impor repositori tersebut. Framework: Other. Build command kosong.
  3. Settings > Environment Variables, isi:
       KIWI_API_KEY    = <kunci dari kelompok Kiwi>
       LINGO_API_KEY   = <kunci dari kelompok LingoGo>
     (EDVANTA_BASE, KIWI_BASE, LINGO_BASE sudah memiliki nilai bawaan yang benar)
  4. Deploy. Uji: buka [URL]/api/health dan [URL]/api/integrasi/status.
  5. Salin URL ke aplikasi: variabel EXPO_PUBLIC_INTEGRASI_URL di eas.json (profile preview), lalu build ulang APK.

  Menjalankan lokal: KIWI_API_KEY=... LINGO_API_KEY=... node local.js  (port 3100)


7. BUKTI PEMANGGILAN
  Tempel di sini atau lampirkan di laporan (diambil saat Kiwi dan LingoGo hidup):
  [ISI: screenshot [URL]/api/integrasi/status  (kedua mitra up)]
  [ISI: screenshot Vercel > Logs yang memuat baris JSON "partner":"kiwi" dan "partner":"lingo" dengan status 200]
  [ISI: screenshot layar Jelajah di aplikasi menampilkan data Kiwi dan LingoGo]
  [ISI: screenshot saat mitra mati: pesan jelas atau data dari cache (X-Cache: STALE)]
  [ISI: hasil curl, contoh]
     curl -H "Authorization: Bearer <token>" "[URL]/api/integrasi/history/learning-path"

Kesepakatan integrasi API: lihat KESEPAKATAN_API.md