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
- **Perbandingan XLSX referensi** — setiap frekuensi dicocokkan dengan data izin
  dari file XLSX laporan Postel: status registrasi (`match` / `mismatch` /
  `unregistered`) dan nama client. Nama yang salah tulis tetap dikenali sebagai
  `similar` (mis. `PERMAY` vs `PERMAI`) memakai skor kemiripan (threshold 0.82,
  PT/CV/TBK/PERSERO diabaikan).
- **Nomor plotter** — kolom `No` mengikuti urutan penomoran marker di plotter chart.
- **Deteksi selisih chart vs table** — menandai frekuensi yang muncul di chart
  tapi tidak di tabel, atau sebaliknya.
- **Baris chart-only** — marker yang salah auto-identifikasi (puncak/lembah
  sempit yang tidak masuk tabel dashboard) tetap tampil di panel dan bisa
  dipilih untuk dihapus.
- **Perbarui XLSX** — upload file laporan terbaru langsung dari panel; tersimpan
  persisten di `chrome.storage.local` (tidak dikirim ke mana pun).
- **Export CSV** — hasil analisa beserta status, sub status, client halaman,
  client XLSX, dan keterangan. CSV juga menyertakan frekuensi XLSX yang tidak
  terdeteksi di scan (`state = ref_only`) sebagai laporan cakupan.
- **Semua frekuensi** — checkbox untuk menampilkan seluruh baris tanpa filter:
  baris scan (table + chart-only) ditambah frekuensi XLSX yang tidak terdeteksi
  di scan, ditandai `ref-only` (tidak bisa dihapus).
- **Indikator loading** — overlay spinner saat memuat/menghapus/membaca XLSX.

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
4. Gunakan filter (`tidak terdaftar`, `client beda`, `similar`, `puncak sempit`,
   `chart-only`) untuk menyaring baris.
5. Centang baris yang ingin dihapus → **Hapus terpilih**, atau **Hapus semua
   OFF AIR**.
6. **Export CSV** untuk dokumentasi.

## Struktur

| File | Fungsi |
|---|---|
| `manifest.json` | Definisi extension MV3 |
| `inject.js` | Bridge dunia MAIN: menangkap `window.dataAll` dan URL gridtable |
| `content.js` | Panel UI + seluruh aksi (analisa, hapus, export) |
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
