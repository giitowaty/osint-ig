# Instalacja dodatkow do "Analizy AI" w OSINT-IG (Windows 10/11).
#
# Uruchom w PowerShell (zwykly uzytkownik wystarczy; winget moze zapytac o zgode):
#   powershell -ExecutionPolicy Bypass -File scripts\install-ai.ps1
#
# Instaluje: Ollama (silnik modeli AI), ffmpeg (klatki i dzwiek), whisper.cpp
# (transkrypcja mowy) + model mowy ggml-base.bin, model AI dobrany do
# tego komputera, Tesseract (napisy z klatek, z jezykiem polskim) i model
# embeddingow nomic-embed-text (grupy podobnych rolek).
# Na koncu zapisuje sciezki w ~/.osint-ig/ai/config.json.
# Skrypt mozna uruchomic ponownie — pomija to, co juz jest.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"   # szybsze Invoke-WebRequest
$ai = Join-Path $env:USERPROFILE ".osint-ig\ai"
New-Item -ItemType Directory -Force -Path (Join-Path $ai "models"), (Join-Path $ai "whisper") | Out-Null

function Step($t) { Write-Host "`n== $t" -ForegroundColor Cyan }
function RefreshPath { $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User") }
function Has($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }

if (-not (Has "winget")) {
  Write-Host "Brak winget (Instalator aplikacji). Zainstaluj 'App Installer' ze Sklepu Microsoft i uruchom skrypt ponownie." -ForegroundColor Red
  exit 1
}

Step "1/6 Ollama (silnik modeli AI)"
if (Has "ollama") { "Ollama juz jest." } else {
  winget install -e --id Ollama.Ollama --accept-source-agreements --accept-package-agreements
  RefreshPath
}

Step "2/6 ffmpeg (klatki i dzwiek z wideo)"
if (Has "ffmpeg") { "ffmpeg juz jest." } else {
  winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
  RefreshPath
}
$ffmpeg = (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source
if (-not $ffmpeg) {
  # winget dodaje ffmpeg do PATH dopiero w nowym oknie — poszukaj w jego katalogu pakietow.
  $ffmpeg = (Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Recurse -Filter ffmpeg.exe -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
}

Step "3/6 whisper.cpp + model mowy"
$wdir = Join-Path $ai "whisper"
$wexe = Get-ChildItem $wdir -Recurse -Filter whisper-cli.exe -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $wexe) {
  $rel = Invoke-RestMethod "https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest" -Headers @{ "User-Agent" = "osint-ig" }
  $asset = $rel.assets | Where-Object { $_.name -eq "whisper-bin-x64.zip" } | Select-Object -First 1
  if (-not $asset) { throw "Nie znalazlem whisper-bin-x64.zip w wydaniu $($rel.tag_name) — pobierz recznie: https://github.com/ggml-org/whisper.cpp/releases" }
  $zip = Join-Path $env:TEMP "whisper-bin-x64.zip"
  Write-Host "Pobieram $($asset.name) ($($rel.tag_name))..."
  Invoke-WebRequest $asset.browser_download_url -OutFile $zip
  Expand-Archive -Force $zip $wdir
  Remove-Item $zip
  $wexe = Get-ChildItem $wdir -Recurse -Filter whisper-cli.exe | Select-Object -First 1
} else { "whisper.cpp juz jest." }
$wmodel = Join-Path $ai "models\ggml-base.bin"
if (-not (Test-Path $wmodel)) {
  Write-Host "Pobieram model mowy ggml-base.bin (~142 MB)..."
  Invoke-WebRequest "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin" -OutFile "$wmodel.part"
  Move-Item -Force "$wmodel.part" $wmodel
} else { "Model mowy juz jest." }

Step "4/6 Model AI (dobrany do komputera)"
$ramGB = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
$vramGB = 0
if (Has "nvidia-smi") {
  try { $vramGB = [math]::Round(([int](nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | Select-Object -First 1)) / 1024) } catch {}
}
if ($vramGB -ge 8) { $model = "qwen2.5vl:7b" } elseif ($ramGB -ge 8 -or $vramGB -gt 0) { $model = "gemma3:4b" } else { $model = "gemma3:1b" }
Write-Host "RAM: $ramGB GB, karta NVIDIA: $(if ($vramGB) { "$vramGB GB" } else { 'brak' }) -> model $model"

try { Invoke-RestMethod "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 | Out-Null } catch {
  Write-Host "Uruchamiam Ollame w tle..."
  Start-Process ollama -ArgumentList "serve" -WindowStyle Hidden
  Start-Sleep -Seconds 5
}
ollama pull $model

Step "5/6 Model embeddingow (grupy podobnych rolek, ~0,3 GB)"
ollama pull nomic-embed-text

Step "6/6 Tesseract (napisy z klatek)"
$tess = (Get-Command tesseract -ErrorAction SilentlyContinue).Source
if (-not $tess -and (Test-Path "$env:ProgramFiles\Tesseract-OCR\tesseract.exe")) { $tess = "$env:ProgramFiles\Tesseract-OCR\tesseract.exe" }
if (-not $tess) {
  winget install -e --id UB-Mannheim.TesseractOCR --accept-source-agreements --accept-package-agreements
  if (Test-Path "$env:ProgramFiles\Tesseract-OCR\tesseract.exe") { $tess = "$env:ProgramFiles\Tesseract-OCR\tesseract.exe" }
} else { "Tesseract juz jest." }
if ($tess) {
  $tessdata = Join-Path (Split-Path $tess) "tessdata"
  if (-not (Test-Path (Join-Path $tessdata "pol.traineddata"))) {
    try {
      Invoke-WebRequest "https://github.com/tesseract-ocr/tessdata_fast/raw/main/pol.traineddata" -OutFile (Join-Path $tessdata "pol.traineddata")
      "Dodano jezyk polski."
    } catch {
      Write-Host "Nie moge zapisac w $tessdata (potrzebne uprawnienia administratora). Pobierz pol.traineddata z https://github.com/tesseract-ocr/tessdata_fast i wrzuc do tego folderu — bez tego OCR czyta tylko po angielsku." -ForegroundColor Yellow
    }
  }
}

# Zapis sciezek dla OSINT-IG (laczy z istniejacymi ustawieniami).
$cfgPath = Join-Path $ai "config.json"
$cfg = if (Test-Path $cfgPath) { Get-Content $cfgPath -Raw | ConvertFrom-Json } else { [pscustomobject]@{} }
$cfg | Add-Member -Force -NotePropertyName model -NotePropertyValue $model
if ($wexe) { $cfg | Add-Member -Force -NotePropertyName whisperCmd -NotePropertyValue $wexe.FullName }
$cfg | Add-Member -Force -NotePropertyName whisperModel -NotePropertyValue $wmodel
if ($ffmpeg) { $cfg | Add-Member -Force -NotePropertyName ffmpeg -NotePropertyValue $ffmpeg }
if ($tess) { $cfg | Add-Member -Force -NotePropertyName tesseract -NotePropertyValue $tess }
$cfg | ConvertTo-Json | Set-Content -Encoding UTF8 $cfgPath

Write-Host "`nGotowe. Uruchom ponownie OSINT-IG i otworz Baza znajomych -> Silnik AI: wszystkie pozycje powinny miec zielony znaczek." -ForegroundColor Green
