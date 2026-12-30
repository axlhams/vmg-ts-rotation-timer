# Builds the standalone Node.js sidecar executable for Tauri v2 Windows bundling
# using Node.js Single Executable Application (SEA) (Node 20.12+ / 22+ recommended).
#
# Output:
#   src-tauri\binaries\vmg-sidecar-x86_64-pc-windows-msvc.exe

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$TargetTriple = "x86_64-pc-windows-msvc"
$BinDir = Join-Path $Root "src-tauri\binaries"
$OutExe = Join-Path $BinDir "vmg-sidecar-$TargetTriple.exe"
$SeaConfig = Join-Path $Root "sidecar\sea-config.json"
$SeaBlob = Join-Path $Root "sidecar\sea-prep.blob"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js tidak ditemukan di PATH. Install Node.js 22 LTS terlebih dahulu."
}

$NodeVersion = node -v
Write-Host "[1/5] Using Node.js $NodeVersion" -ForegroundColor Cyan

New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

Write-Host "[2/5] Generating SEA blob..." -ForegroundColor Cyan
node --experimental-sea-config $SeaConfig
if ($LASTEXITCODE -ne 0) {
    throw "Gagal membuat SEA blob dari $SeaConfig"
}

Write-Host "[3/5] Copying Node.js runtime to $OutExe..." -ForegroundColor Cyan
node -e "require('fs').copyFileSync(process.execPath, process.argv[1])" $OutExe
if ($LASTEXITCODE -ne 0) {
    throw "Gagal menyalin binary Node.js"
}

Write-Host "[4/5] Removing default signature (if signtool is available)..." -ForegroundColor Cyan
$SigntoolPath = $null
$SigntoolCmd = Get-Command signtool -ErrorAction SilentlyContinue
if ($SigntoolCmd) {
    $SigntoolPath = $SigntoolCmd.Source
} else {
    $KitSigntools = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending
    if ($KitSigntools) {
        $SigntoolPath = $KitSigntools[0].FullName
    }
}
if ($SigntoolPath) {
    & $SigntoolPath remove /s $OutExe
} else {
    Write-Host "      signtool tidak ditemukan — lanjut inject (warning signature aman untuk dev/internal)." -ForegroundColor Yellow
}

Write-Host "[5/5] Injecting SEA blob with postject..." -ForegroundColor Cyan
npx --yes postject $OutExe NODE_SEA_BLOB $SeaBlob `
    --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
if ($LASTEXITCODE -ne 0) {
    throw "Gagal inject blob via postject"
}

if (Test-Path $SeaBlob) {
    Remove-Item $SeaBlob -Force
}

Write-Host ""
Write-Host "Selesai! Sidecar siap di-bundle oleh Tauri v2:" -ForegroundColor Green
Write-Host "  $OutExe" -ForegroundColor White
