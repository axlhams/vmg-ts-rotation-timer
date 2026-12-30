# VMG TS Rotation Timer

Aplikasi desktop ringan untuk Windows berbasis **Tauri v2 + Node.js sidecar** (tanpa Electron) untuk Talent Supervisor (TS) memantau host secara bergantian (*round-robin*) tanpa batas maksimal jumlah host.

## Fitur Utama

- **Unlimited Host Queue**: Tambah, edit (nama & override durasi per host), hapus, reorder (*drag & drop* maupun tombol `▲`/`▼`), search/filter untuk antrian besar (4, 20, 100+ host), dan import/export JSON maupun TXT (satu host per baris, format opsional `Nama | 15`).
  - Default awal: `Rhea`, `Zoe`, `Luna`, `Freya` (bisa dikosongkan/ganti kapan saja).
- **Custom Durasi & Wall-Clock Delta**: Default `25` menit global + override opsional per host. Countdown dihitung dari timestamp (`targetEndAt - Date.now()`), sehingga tetap akurat saat window di-background, lag, atau PC sleep.
- **Kontrol Rotasi & Infinite Loop**: `Start` / `Pause` / `Resume` (`Spasi`), `Prev` (`Alt+←`), `Next` (`Alt+→`), `+5m` (`Alt++`), `Reset` (`Alt+R`). Otomatis berputar ke host berikutnya dan kembali ke host pertama tanpa henti.
- **Studio-Safe Alert (Zero-Audio Default)**: Default **visual-only** — border flash, banner `NOW: <Host> • NEXT: <Host>`, peringatan 60 detik terakhir (amber), dan countdown di title bar Windows. Toggle opsional tersedia untuk bunyi chime lembut dan notifikasi Windows Toast.
- **Persistence Lokal (JSON via Node.js Sidecar)**: Menyimpan daftar host, durasi, `activeIndex`, `remainingMs` / `remainingSeconds`, `running`, `targetEndAt`, `settings`, dan `rotationLog` (200 entri terakhir) secara atomik ke:
  - Windows: `%APPDATA%\VMG-TS-Rotation-Timer\state.json`
  - Fallback aman jika file korup (backup otomatis ke `state.json.corrupt-<timestamp>.json`).
- **Compact Dark Widget**: Ukuran awal `356 × 470` dengan tombol **PIN (Always on Top)** dan drawer lipat `Host` / `Log` / `Set`.

## Struktur Folder

```text
vmg-ts-rotation-timer/
├── package.json
├── scripts/
│   └── build-sidecar.ps1        # Build standalone Windows sidecar via Node SEA
├── sidecar/
│   ├── index.cjs                # State machine rotasi + NDJSON RPC + atomic JSON persistence (zero deps)
│   ├── sea-config.json          # Konfigurasi Node.js Single Executable Application
│   └── test.cjs                 # Unit test state machine, delta, loop, 150 host, persistence
├── src/
│   ├── index.html               # UI widget ringkas + drawer
│   ├── styles.css               # Tema monochrome marble dark + visual alert flash
│   ├── state.js                 # Formatter, import/export parser, wall-clock helper
│   └── app.js                   # Bridge Tauri v2 (plus fallback localStorage saat preview browser)
└── src-tauri/
    ├── Cargo.toml
    ├── build.rs
    ├── tauri.conf.json          # externalBin: ["binaries/vmg-sidecar"]
    ├── capabilities/
    │   └── default.json         # Izin window, notification, dan shell sidecar
    ├── binaries/                # Tempat hasil vmg-sidecar-x86_64-pc-windows-msvc.exe
    ├── icons/                   # icon.png & icon.ico
    └── src/
        ├── main.rs
        └── lib.rs               # Lifecycle sidecar (bundled exe + fallback dev `node sidecar/index.cjs`)
```

## Prasyarat Windows

1. **Node.js 22 LTS** (atau 20.12+ untuk fitur Node SEA)
2. **Rust (`rustup`)** dengan toolchain `x86_64-pc-windows-msvc`
3. **Visual Studio Build Tools** (*Desktop development with C++*)
4. **WebView2 Runtime** (biasanya sudah ada di Windows 10/11)

## Build & Run di Windows (PowerShell)

### 1. Install dependency & jalankan unit test sidecar

```powershell
cd vmg-ts-rotation-timer
npm install
npm run test:sidecar
```

### 2. Mode Development (tanpa perlu compile sidecar `.exe` dulu)

Pada mode debug/dev, Rust otomatis menjalankan `node sidecar/index.cjs` secara tersembunyi (`CREATE_NO_WINDOW`) jika binary sidecar belum di-build:

```powershell
npm run dev
```

### 3. Build Release Windows (`.exe` / NSIS / MSI + Bundled Sidecar)

#### Opsi A — Otomatis via GitHub Actions (Direkomendasikan, tanpa install Rust di PC)

Workflow [`.github/workflows/release-windows.yml`](.github/workflows/release-windows.yml) otomatis menjalankan unit test, membangun `vmg-sidecar.exe` dengan Node.js 22 SEA, lalu menghasilkan installer NSIS (`.exe`) dan MSI (`.msi`):

- **Push ke `main`** atau klik **Actions → Build Windows Installer → Run workflow**: installer tersedia di bagian **Artifacts** (`VMG-TS-Rotation-Timer-Windows`).
- **Push tag versi (`v1.0.0`)**: otomatis membuat **GitHub Release** lengkap dengan file `.exe` & `.msi`.

#### Opsi B — Build lokal di Windows (PowerShell)

Build binary Node.js sidecar terlebih dahulu (menghasilkan `src-tauri\binaries\vmg-sidecar-x86_64-pc-windows-msvc.exe`), lalu build Tauri v2:

```powershell
npm run build:sidecar
npm run build
```

Hasil installer ada di:
- `src-tauri\target\release\bundle\nsis\`
- `src-tauri\target\release\bundle\msi\`

## Verifikasi Cepat

1. **Unit test state machine**: Jalankan `npm run test:sidecar` — memastikan 7 test lulus (default 4 host, rollover & loop, catch-up sleep multi-hari, override durasi + `+5m`/pause/resume/prev/next, 150 host + reorder + delete, queue kosong aman, atomic save/corrupt recovery).
2. **Uji cepat rotasi di UI**:
   - Buka drawer **Queue → Set**, ubah durasi global ke `0.1` menit (`6` detik), centang *"Terapkan ke host aktif"*, klik **Set**.
   - Klik **Start** → tunggu 6 detik: pastikan banner `NOW: Zoe • NEXT: Luna` muncul dengan border flash **tanpa suara**.
   - Cek **Log** untuk melihat entri `AUTO Rhea → Zoe`.
3. **Uji persistence & restart**:
   - Saat timer berjalan, tutup aplikasi lalu buka kembali. Timer otomatis melanjutkan sisa waktu berdasarkan *wall-clock* dari `%APPDATA%\VMG-TS-Rotation-Timer\state.json`.
4. **Uji 100+ host**:
   - Buka drawer **Queue → Host → Import**, tempel 100+ nama host (satu per baris), klik **Replace**, lalu coba kotak pencarian dan drag-and-drop.
5. **Reset kembali ke default**:
   - Buka **Set → Reset Default (Rhea, Zoe, Luna, Freya)** (klik 2x untuk konfirmasi).

## Catatan Keamanan Studio

- `audioEnabled` dan `toastEnabled` **mati (`false`) secara default** agar aman digunakan di ruang studio TikTok LIVE.
- Jika ingin suara chime halus atau notifikasi native Windows, aktifkan manual di tab **Set** (langsung tersimpan ke `state.json`).
