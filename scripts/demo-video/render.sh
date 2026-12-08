#!/usr/bin/env bash
# Nagrywa wideo-prezentację OSINT-IG → demo-prezentacja.mp4 (1920x1080, 30 kl./s).
# Wymaga: zbudowanej aplikacji (npm run build), Playwright z Chromium, ffmpeg.
#   bash scripts/demo-video/render.sh
# Scenariusz (sceny, napisy, pauzy) jest w scripts/demo-video/record.cjs.
set -euo pipefail
cd "$(dirname "$0")/../.."
HERE=scripts/demo-video
PORT=${PORT:-8123}
WORK="$(mktemp -d)"
cp -r "$HERE/data" "$WORK/data"          # kopia — nagranie zmienia ustawienia presetów
rm -rf "$HERE/raw"

OSINT_DATA_DIR="$WORK/data" PORT=$PORT OSINT_STATIC_DIR=dist node api/server.js > "$WORK/server.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null; rm -rf "$WORK"' EXIT
sleep 2

DEMO_URL="http://127.0.0.1:$PORT" node "$HERE/record.cjs"

RAW="$(ls "$HERE"/raw/*.webm | head -1)"
TRIM=1.3   # pierwsze klatki to ładowanie strony, zanim pojawi się plansza tytułowa
DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$RAW")
LEN=$(awk "BEGIN{print $DUR-$TRIM}")
FADE=$(awk "BEGIN{print $LEN-0.8}")
ffmpeg -v error -y -ss $TRIM -i "$RAW" -t "$LEN" \
  -vf "fps=30,scale=1920:1080:flags=lanczos,format=yuv420p,fade=t=in:st=0:d=0.5,fade=t=out:st=$FADE:d=0.8" \
  -c:v libx264 -preset slow -crf 20 -movflags +faststart -an demo-prezentacja.mp4
echo "Gotowe: demo-prezentacja.mp4"
