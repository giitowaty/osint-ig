#!/usr/bin/env bash
# Instalacja dodatków do „Analizy AI” w OSINT-IG (macOS / Linux).
#   bash scripts/install-ai.sh
# Instaluje: Ollama, ffmpeg, whisper.cpp + model mowy ggml-base.bin, model AI
# dobrany do komputera, Tesseract z polskim (napisy z klatek) i model embeddingów
# nomic-embed-text (grupy podobnych rolek); zapisuje ścieżki w ~/.osint-ig/ai/config.json.
# Można uruchomić ponownie — pomija to, co już jest.
set -euo pipefail

AI="$HOME/.osint-ig/ai"
mkdir -p "$AI/models" "$AI/whisper"
step() { printf '\n\033[36m== %s\033[0m\n' "$1"; }
has() { command -v "$1" >/dev/null 2>&1; }
OS="$(uname -s)"

if [ "$OS" = "Darwin" ]; then
  has brew || { echo "Zainstaluj Homebrew (https://brew.sh) i uruchom skrypt ponownie."; exit 1; }
  step "1-3/6 Ollama, ffmpeg, whisper.cpp, Tesseract (Homebrew)"
  for f in ollama ffmpeg whisper-cpp tesseract tesseract-lang; do brew list "$f" >/dev/null 2>&1 || brew install "$f"; done
  brew services start ollama >/dev/null 2>&1 || true
  WHISPER="$(command -v whisper-cli || true)"
else
  step "1/6 Ollama"
  has ollama || curl -fsSL https://ollama.com/install.sh | sh
  step "2/6 ffmpeg i Tesseract (napisy z klatek, z polskim)"
  if has apt-get; then sudo apt-get update && sudo apt-get install -y ffmpeg tesseract-ocr tesseract-ocr-pol
  elif has dnf; then sudo dnf install -y ffmpeg tesseract tesseract-langpack-pol
  elif has pacman; then sudo pacman -S --needed --noconfirm ffmpeg tesseract tesseract-data-pol tesseract-data-eng
  else echo "Zainstaluj ffmpeg i tesseract (z językiem polskim) menedżerem pakietów swojej dystrybucji."; fi
  step "3/6 whisper.cpp (kompilacja)"
  WHISPER="$(command -v whisper-cli || true)"
  if [ -z "$WHISPER" ] && [ ! -x "$AI/whisper/build/bin/whisper-cli" ]; then
    has git && has cmake && (has g++ || has clang++) || { echo "Do kompilacji whisper.cpp potrzebne: git, cmake, g++ (np. sudo apt-get install -y git cmake build-essential)."; exit 1; }
    rm -rf "$AI/whisper/src" && git clone --depth 1 https://github.com/ggml-org/whisper.cpp "$AI/whisper/src"
    cmake -S "$AI/whisper/src" -B "$AI/whisper/build" -DCMAKE_BUILD_TYPE=Release >/dev/null
    cmake --build "$AI/whisper/build" -j --config Release --target whisper-cli
  fi
  [ -z "$WHISPER" ] && WHISPER="$AI/whisper/build/bin/whisper-cli"
fi

if [ ! -f "$AI/models/ggml-base.bin" ]; then
  echo "Pobieram model mowy ggml-base.bin (~142 MB)..."
  curl -fL -o "$AI/models/ggml-base.bin.part" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin
  mv "$AI/models/ggml-base.bin.part" "$AI/models/ggml-base.bin"
fi

step "4/6 Model AI (dobrany do komputera)"
if [ "$OS" = "Darwin" ]; then RAM=$(( $(sysctl -n hw.memsize) / 1073741824 )); else RAM=$(( $(awk '/MemTotal/{print $2}' /proc/meminfo) / 1048576 )); fi
VRAM=0
if has nvidia-smi; then VRAM=$(( $(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | head -1 | tr -d ' ') / 1024 )) || VRAM=0; fi
if [ "$VRAM" -ge 8 ] || { [ "$OS" = "Darwin" ] && [ "$(uname -m)" = "arm64" ] && [ "$RAM" -ge 16 ]; }; then MODEL="qwen2.5vl:7b"
elif [ "$RAM" -ge 8 ] || [ "$VRAM" -gt 0 ]; then MODEL="gemma3:4b"; else MODEL="gemma3:1b"; fi
echo "RAM: ${RAM} GB, VRAM NVIDIA: ${VRAM} GB -> model $MODEL"
curl -fsS -m 3 http://127.0.0.1:11434/api/tags >/dev/null 2>&1 || { (ollama serve >/dev/null 2>&1 &); sleep 5; }
ollama pull "$MODEL"
step "5/6 Model embeddingów (grupy podobnych rolek, ~0,3 GB)"
ollama pull nomic-embed-text
step "6/6 Zapis ustawień"

# Zapis ścieżek dla OSINT-IG (łączy z istniejącymi ustawieniami).
CFG="$AI/config.json" MODEL="$MODEL" WHISPER="$WHISPER" FFMPEG="$(command -v ffmpeg || true)" TESS="$(command -v tesseract || true)" WMODEL="$AI/models/ggml-base.bin" \
python3 - <<'EOF' || echo "Brak python3 — ustaw ścieżki ręcznie w Baza znajomych → Silnik AI."
import json, os
p = os.environ["CFG"]
c = json.load(open(p)) if os.path.exists(p) else {}
c.update({k: v for k, v in {"model": os.environ["MODEL"], "whisperCmd": os.environ["WHISPER"], "whisperModel": os.environ["WMODEL"], "ffmpeg": os.environ["FFMPEG"], "tesseract": os.environ["TESS"]}.items() if v})
json.dump(c, open(p, "w"), indent=1)
EOF
printf '\n\033[32mGotowe. Uruchom ponownie OSINT-IG i otwórz Baza znajomych → Silnik AI.\033[0m\n'
