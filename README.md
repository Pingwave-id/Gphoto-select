# Google Photos Select All — v2.3

Chrome extension untuk **memilih semua foto & video di Google Photos (library) tanpa terkecuali**, lalu **mengunduhnya per batch** memakai tombol Download bawaan Google Photos. Dibuat untuk akun besar (> 5.000 file): seleksi puluhan ribu file sekaligus lalu download satu ZIP rawan gagal/timeout, karena itu alurnya per batch.

## Cara kerja

1. Extension scroll dari atas library ke bawah **satu putaran penuh**, mengikuti infinite-scroll Google Photos sampai benar-benar dasar.
2. Setiap foto/video yang masuk viewport dipilih dengan aman:
   - ID unik tiap file dilacak (dari `data-id`, URL foto, atau URL thumbnail).
   - File yang **sudah terpilih tidak pernah diklik lagi** (penyebab seleksi hilang/toggle-OFF di versi lama).
   - File yang sudah terdownload pada batch sebelumnya **dilewati**, termasuk setelah tab di-reload (riwayat disimpan di `localStorage`).
3. Setelah satu batch penuh (default 500), panel:
   - mengklik **Download** bawaan Google Photos (otomatis membuka menu **More options ⋮** bila tombol Download tidak ada di header seleksi — di akun asli memang di sanalah Download berada, dicari dengan polling sampai menu benar-benar muncul),
   - menunggu (default 20 detik, bisa diubah) — bila dialog konfirmasi Download atau progress ZIP Google terbuka, panel **mengklik konfirmasi** dan menunggu sampai dialog/progress selesai (maks. +180 detik) sebelum lanjut,
   - membersihkan seleksi (tombol X/back Google Photos, lalu Escape, lalu toggle manual),
   - menandai file batch itu sebagai selesai, lalu **melanjutkan scroll dari posisi terakhir** — tidak mengulang dari atas.
4. Di dasar infinite-scroll, sisa batch (< 1 batch) di-flush terakhir. Status akhir menampilkan jumlah selesai dan jumlah yang gagal.

Panel mengambang ada di pojok kanan bawah halaman Google Photos. Popup toolbar hanya remote control (Mulai/Stop/Pause/Select Visible/Clear + pantauan status) dan tidak lagi menduplikasi logika seleksi.

## Cara install

1. Buka `chrome://extensions/`
2. Aktifkan **Developer mode**
3. Klik **Load unpacked**, pilih folder `google-photos-select-all`
4. Buka <https://photos.google.com/photos> — panel muncul di pojok kanan bawah. Bila tab dibuka sebelum extension dipasang, reload tab (F5).

## Cara pakai

1. Pastikan halaman library utama (`photos.google.com/photos`) terbuka dan **tab tetap aktif** (jangan pindah tab / tutup tab selama proses).
2. Atur di panel:
   - **Ukuran batch** — default 500. Bila ZIP gagal dibuat Google (sering terjadi bila isinya banyak video besar), turunkan ke **100–250**.
   - **Jeda tunggu download** — default 20 detik. Naikkan bila batch besar lambat disiapkan Google.
   - **Auto-klik Download** — matikan bila ingin download manual tiap batch (panel akan pause dan menunggu tombol "Sudah Download, Lanjut").
   - **Lewati file yang sudah terdownload** — biarkan selalu aktif agar bisa resume.
3. Klik **▶ Mulai Batch Download — SEMUA File**. Pantau counter: `Batch x/500 • Selesai N • Gagal N`.
4. ZIP per batch akan turun ke folder Downloads Chrome seperti download biasa.
5. Bila proses berhenti di tengah (tab tertutup, Chrome restart, dll.): buka lagi library Photos, klik **Mulai** — file yang sudah selesai otomatis dilewati.
6. Tombol lain: **⏸ Pause/Resume**, **⬛ STOP** (seleksi saat ini *tidak* dibersihkan otomatis), **✓ Visible** (pilih yang terlihat saja), **✗ Clear**, **🗑 Reset Riwayat** (hapus daftar selesai agar lain kali mengulang dari file pertama).

Tips:

- Set zoom browser **50%** sebelum mulai: lebih banyak thumbnail ter-render, proses lebih cepat.
- Jangan klik apa pun di halaman Google Photos selama batch menunggu/download.
- Akun > 5.000 file dengan banyak video bisa memakan waktu lama (klik per file + jeda scroll + waktu Google menyiapkan ZIP). Biarkan berjalan.

## Troubleshooting

| Gejala | Penyebab & tindakan |
| --- | --- |
| Zip batch tidak terunduh padahal panel lanjut | Batch terlalu besar / jeda tunggu kurang. Turunkan batch (100–250), naikkan jeda tunggu (30–60 dtk), ulangi — file yang belum selesai akan dicoba lagi kecuali sudah terlanjur ditandai selesai; bila perlu reset riwayat manual untuk batch itu. |
| Status: "TOMBOL DOWNLOAD GOOGLE TIDAK DITEMUKAN" | v2.1 otomatis mencoba jalur **More options (⋮) di toolbar seleksi → Download**. Bila tetap gagal: klik **More options (⋮)** di toolbar Google Photos secara manual, klik **Download**, lalu tekan **"Sudah Download, Lanjut"** di panel. Kirim juga hasil Debug (di bawah). |
| Status: "seleksi belum bersih" | Klik tombol X/back di header Google Photos (atau tombol **✗ Clear** di panel), lalu Resume. |
| "GAGAL select: N file" di status akhir | Scroll ke posisi file-file itu, zoom 50%, klik Mulai lagi — yang gagal dicoba ulang, yang sudah selesai dilewati. |
| Panel tidak muncul | Reload tab. Panel hanya dibuat di `photos.google.com`. |
| Tidak ada file terpilih sama sekali | Klik **🔍 Debug** di panel: file `gp-selectall-debug.json` akan terdownload dan detail struktur masuk console (F12). Kirim file itu untuk perbaikan selector. |

## Kenapa v1 diganti total

Kode v1 punya bug struktural untuk ribuan file:

- Fase "select while scrolling" mengklik **semua** foto di DOM setiap putaran — foto yang sudah terpilih ter-toggle **OFF** lagi.
- Strategi pencarian foto hanya berjalan bila strategi sebelumnya mengembalikan nol, jadi video/jenis lain terlewat.
- Penghitungan mengandalkan jumlah elemen DOM, padahal Google Photos memakai list virtual (elemen lama dibuang saat scroll) — perhitungan "selesai memuat" salah dan proses berhenti di tengah.
- Logika seleksi terduplikasi berbeda antara `content.js` dan `popup.js`.

v2 memperbaiki semuanya di satu mesin status: pelacakan per-ID, verifikasi tiap klik, batching + download native, dan resume berbasis riwayat.

## Perbaikan v2.1 (berdasarkan Debug akun asli)

Tiga penyebab proses berhenti di batch kecil pada v2.0, semuanya terlihat dari `gp-selectall-debug.json`:

1. **Item palsu dari sidebar** — tab partner berisi foto profil (`lh3.googleusercontent.com/a/...`) ikut terdeteksi sebagai foto dan selalu gagal di-select. v2.1 hanya menerima item yang punya anchor `/photo/` atau tepat 1 checkbox + 1 thumbnail.
2. **Scroller salah tangkap** — div sidebar kecil (`SHMIQd zZBH7c`) terdeteksi sebagai scroller utama, sehingga loop mengira sudah di dasar. v2.1 membuat semua kandidat scrollable berlomba skor (jumlah link/thumbnail foto di dalamnya) dan ada upaya penyelamatan bila deteksi dasar ternyata palsu.
3. **Download tidak ada di header** — di akun asli tombol Download hanya ada di dalam menu **More options (⋮)**. v2.1 mengklik menu itu lalu item Download-nya secara otomatis.

## Perbaikan v2.2 (auto-scroll tidak berjalan di akun asli)

Debug v2.1 di akun asli menunjukkan daftar kandidat scroller hanya berisi sidebar — scroller grid utama tidak lolos filter karena elemennya bukan `div/main/section` (Google Photos memakai elemen kustom seperti `c-wiz`) dan/atau `overflow`-nya bukan `auto/scroll`. Akibatnya yang ter-scroll programatis hanya sidebar dan pengguna harus scroll manual. v2.2 menambahkan semua **ancestor item foto** sebagai kandidat scroller (tag apa pun), melonggarkan syarat overflow untuk kandidat tersebut, memperketat validasi cache scroller (harus benar-benar memuat foto), memakai viewport window bila scroller tidak terpercaya, dan menambah fallback `window.scrollTo`.

## Perbaikan v2.3 (batch download & seleksi bersih di akun asli)

Debug v2.2 membuktikan scroller utama (`C-WIZ`, scrollHeight 541.078) kini benar terdeteksi dan auto-scroll berjalan (`seenCount` 523) — tapi ada tiga jalur yang belum pernah teruji di akun asli dan menjadi titik gagal berikutnya:

1. **Dialog konfirmasi Download tidak ditangani.** Di Google Photos asli, klik Download pada banyak file bisa membuka dialog konfirmasi + progress penyiapan ZIP. v2.2 hanya menunggu tetap 20 detik lalu clear seleksi — clear di tengah dialog bisa gagal atau membatalkan ZIP. v2.3 mengklik tombol konfirmasi di dalam dialog tersebut dan menunggu dialog/progress selesai (maks. +180 detik di luar jeda panel).
2. **"Seleksi bersih" hanya diverifikasi dari DOM.** Google Photos memakai list virtual: foto terpilih yang ter-scroll keluar dibuang dari DOM, tetapi seleksinya tetap hidup di model internal Google. v2.2 bisa menyatakan bersih padahal seleksi off-DOM masih ada — lalu batch berikutnya ikut terunduh. v2.3 memverifikasi juga hilangnya toolbar seleksi (tombol **Clear selection**/exit/back di bar atas hanya muncul saat ada seleksi internal).
3. **Menu More options dicari sekali.** Menu Closure membuka tidak sinkron; v2.3 melakukan polling ±3,5 detik dan mengklik ulang More bila menu belum muncul. Item yang baru saja di bawah lipatan viewport (overscan virtualizer) kini juga diproses dengan margin 50% viewport agar tidak terbuang DOM sebelum sempat dipilih.

## Pengembangan / tes

- `tests/fixture.html` — tiruan Google Photos + driver autotest. Meniru akun asli: Download hanya ada di dalam menu **More options** (tidak di header), toolbar seleksi (**Clear selection** + More) hanya tampil saat ada foto terpilih, ada tab partner palsu di sidebar yang harus ditolak, dan scroller grid adalah elemen kustom `<c-wiz>` (bukan div) dengan sidebar yang ikut scrollable.
- `node tests/run-fixture-test.mjs` (jalankan dari folder extension `google-photos-select-all`) — menjalankannya di Chrome headless via DevTools Protocol (Node ≥ 22, tanpa dependensi npm). Berhasil bila output berakhir `PASS`: 120 file tiruan ter-select tanpa toggle-off dalam batch `[25,25,25,25,20]` lewat menu More options, viewer tidak pernah terbuka, item di DOM tepat 120, dan tidak ada yang gagal.
- Selector foto sengaja berlapis (checkbox tunggal di ancestor, `data-latest-bg`, `img googleusercontent`, link `/photo/`, `role=listitem/gridcell`) karena struktur DOM Google Photos dapat berubah sewaktu-waktu. Bila Google mengubahnya lagi, perbarui lewat tombol Debug.

## Catatan

Extension ini hanya mengotomatiskan klik UI di akun kamu sendiri dan memakai Download bawaan Google Photos. Semua file tetap harus lolos aturan penyimpanan/unduhan akunmu di Google.
