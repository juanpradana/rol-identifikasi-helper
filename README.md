# ROL Identifikasi Helper

Extension browser (Chrome/Edge, Manifest V3) untuk mempercepat pekerjaan identifikasi
spektrum frekuensi radio di dashboard ROL Postel (`rol.postel.go.id/identifikasi`).

Dibuat oleh [juanpradana](https://github.com/juanpradana).

## Preview

Tampilan panel helper di kanan bawah dashboard ROL (data contoh):

![Preview panel ROL Identifikasi Helper](docs/preview-panel.png)

## Fitur

- **Hapus massal marker** — centang beberapa baris lalu hapus sekaligus
  (dashboard asli hanya mengizinkan hapus satu per satu).
- **Hapus semua OFF AIR** — satu klik untuk semua baris ber-sub status OFF AIR
  yang benar-benar punya tombol delete di dashboard (aturan `is_editable` dan
  pengecualian band broadcast diikuti apa adanya).
- **Select all / Unselect all** — centang atau buang centang semua baris yang
  terlihat di tabel panel sekaligus.
- **Perubahan massal Client Name** — pilih baris, isi Client name baru
  (autocomplete dari `/api/identifikasi/listclient` di dashboard, atau ketik
  manual), lalu kirim `type=UPD` ke semua baris yang dipilih. Field identifikasi
  lain (freq, level, status, emisi, service, dsb.) dipertahankan dari nilai
  asli baris. `client_id` diambil dari pilihan SIMS; kalau tidak ada, fallback
  ke `sims_client_id` tiap baris.
- **Perubahan massal status & sub status** — aturan form edit dashboard
  diikuti: BERIZIN (1) dan INTERNASIONAL (4) tidak punya sub status (dik
  kosongkan); IDENTIFIKASI LEBIH LANJUT (9) hanya boleh KADALUARSA, OFF AIR,
  TANPA IZIN; sub status OFF AIR bisa diberi Status Off Air "Tidak Sedang
  Digunakan", "Tidak Digunakan Lagi/Dismantle", "Tidak ada Informasi".
- **Perubahan massal teknis** — dropdown Service, Sub Service, Kelas Emisi,
  dan Kelas Stasiun. Opsi Sub Service diambil dari
  `/api/identifikasi/subservice?sims_service_id=`, opsi Kelas Emisi/Stasiun
  dari `/api/identifikasi/emisiequip?sims_subservice_id=`, digabung dengan
  nilai unik dari baris yang tampil. Kosongkan field = ikut nilai asli baris.
  Ganti Service tanpa memilih Sub Service baru akan mengosongkan sub service.
- **Perbandingan XLSX referensi** — setiap frekuensi dicocokkan dengan data izin
  dari file XLSX laporan Postel: status registrasi (`match` / `mismatch` /
  `unregistered`) dan nama client. Nama yang salah tulis tetap dikenali sebagai
  `similar` (mis. `PERMAY` vs `PERMAI`) memakai skor kemiripan (threshold 0.82,
  PT/CV/TBK/PERSERO diabaikan).
- **Nomor plotter** — kolom `No` mengikuti urutan penomoran marker di plotter chart.
- **Tandai tabel vs chart** — baris yang ada di tabel tapi belum ada di plotter
  chart diberi label `table-only`; baris yang ada di chart tapi tidak di tabel
  diberi `chart-only`. Detail selisih ditampilkan di kotak Chart vs Table.
- **Baris chart-only** — marker yang salah auto-identifikasi (puncak/lembah
  sempit yang tidak masuk tabel dashboard) tetap tampil di panel dan bisa
  dipilih untuk dihapus.
- **Perbarui XLSX** — upload file laporan terbaru langsung dari panel; tersimpan
  persisten di `chrome.storage.local` (tidak dikirim ke mana pun).
- **Export CSV** — hasil analisa beserta status, sub status, client halaman,
  client XLSX, dan keterangan. CSV juga menyertakan frekuensi XLSX yang tidak
  terdeteksi di scan (`state = ref_only`) sebagai laporan cakupan.
- **Semua frekuensi** — checkbox untuk menampilkan seluruh baris **dalam
  rentang plotter chart** (berdasarkan `freq_start`/`freq_end`), baris scan
  ditambah frekuensi XLSX yang tidak terdeteksi di scan, ditandai
  `ref-only` (tidak bisa dihapus). Frekuensi di luar rentang plotter tidak
  ikut muncul di tabel extension.
- **Indikator loading** — overlay spinner saat memuat/menghapus/membaca XLSX/
  update client name/status.
- **Panel bisa digeser** — seret header panel (`ROL Identifikasi Helper (geser)`)
  untuk memindahkannya; posisi disimpan di `chrome.storage.local` sehingga
  tetap di tempat yang sama saat halaman dibuka lagi. Tombol `↺` mengembalikan
  panel ke pojok kanan bawah.
- **Badge update versi** — saat panel dibuka, extension membandingkan versi
  terpasang dengan `manifest.json` di repository GitHub (cache 6 jam). Kalau
  versi GitHub lebih baru, muncul badge oranye "Update vX tersedia" di header
  panel + label `update vX` di tombol launcher. Butuh host permission
  `raw.githubusercontent.com` (baca file manifest publik saja).

## Instalasi

1. Unduh / clone repo ini.
2. Buka `chrome://extensions` (atau `edge://extensions`).
3. Nyalakan **Developer mode** (kanan atas).
4. Klik **Load unpacked** → pilih folder repo ini.
5. Buka halaman identifikasi ROL, pilih pita frekuensi, klik **Filter** —
   tombol **ROL Helper** muncul di kanan bawah.

## Pemakaian

1. Klik **ROL Helper** → panel terbuka.
2. (Opsional) **Perbarui XLSX** untuk memakai laporan terbaru; tanpa upload,
   extension memakai `reference-freq.json` bawaan (contoh dummy).
3. **Muat & Analisa** — panel mengambil data tabel + chart halaman dan
   menampilkan hasil pencocokan.
4. Gunakan filter (`tidak terdaftar`, `client beda`, `similar`, `client kosong`,
   `cocok`, `chart-only`, `table-only`, `puncak sempit`, `semua frekuensi`)
   untuk menyaring baris.
5. Centang baris → **Hapus terpilih**, **Hapus semua OFF AIR**,
   **Ganti client name terpilih**, atau **Ganti status terpilih**.
6. **Export CSV** untuk dokumentasi.

## Struktur

| File | Fungsi |
|---|---|
| `manifest.json` | Definisi extension MV3 |
| `inject.js` | Bridge dunia MAIN: menangkap `window.dataAll` dan URL gridtable |
| `content.js` | Panel UI + seluruh aksi (analisa, hapus, export, edit massal) |
| `logic.js` | Logika murni tanpa DOM (normalisasi, lookup, similarity, klasifikasi) |
| `background.js` | Service worker: serve referensi dari `storage.local` / bawaan |
| `reference-freq.json` | Contoh data referensi dummy (bukan data asli) |
| `vendor/xlsx.full.min.js` | SheetJS 0.20.3 untuk membaca XLSX di browser |

## Membuat `reference-freq.json` dari XLSX

File bawaan hanyalah contoh. Untuk memakai data asli, jalankan di folder repo:

```powershell
py -3.12 build_reference.py "C:\path\to\GENERAL_REPORT_POSTEL_BY_PROVINCE_YYYYMMDD.xlsx"
```

Script Python ini butuh `openpyxl` (`pip install openpyxl`). Hasilnya
`reference-freq.json` yang bisa langsung dimuat ulang oleh extension
(atau upload XLSX-nya langsung dari panel).

> **Jangan commit XLSX asli atau `reference-freq.json` hasil konversi data
> nyata** — keduanya berisi data pelanggan/izin. Keduanya sudah masuk
> `.gitignore`.

## Privasi & keamanan

- Extension hanya berkomunikasi dengan `rol.postel.go.id` (host permission
  tunggal), memakai sesi login browser pengguna sendiri.
- Tidak ada data yang dikirim ke server pihak ketiga; XLSX diparse lokal di
  browser.
- Tidak ada kredensial, cookie, atau data scan yang disimpan di repo ini.

## Lisensi

MIT
