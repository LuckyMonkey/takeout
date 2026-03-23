#!/bin/sh
set -eu

SOURCE_ROOT="${SOURCE_ROOT:-/media/originals}"
TARGET_ROOT="${TARGET_ROOT:-/media/takeout}"
STATE_ROOT="${STATE_ROOT:-/state}"
SCAN_SECONDS="${SCAN_SECONDS:-45}"
TARGET_HEIGHT="${TARGET_HEIGHT:-1080}"
CRF="${CRF:-20}"
TRIGGER_FILE="$STATE_ROOT/convert-now"

is_video() {
  case "${1##*.}" in
    mp4|mkv|avi|mov|m4v|wmv|mpg|mpeg|ts|webm|m2ts|flv)
      return 0
      ;;
  esac
  return 1
}

scan_once() {
  find "$SOURCE_ROOT" -type f | while IFS= read -r source; do
    is_video "$source" || continue
    rel="${source#$SOURCE_ROOT/}"
    base="${rel%.*}.mp4"
    target="$TARGET_ROOT/$base"
    lock="$target.lock"
    mkdir -p "$(dirname "$target")"
    [ -f "$target" ] && continue
    [ -f "$lock" ] && continue
    : > "$lock"

    height="$(ffprobe -v error -select_streams v:0 -show_entries stream=height -of csv=p=0 "$source" | head -n 1 || echo 0)"
    vf=""
    if [ "${height:-0}" -gt "$TARGET_HEIGHT" ]; then
      vf="-vf scale=-2:$TARGET_HEIGHT"
    fi

    if ffmpeg -y -i "$source" $vf -map 0:v:0 -map 0:a:0? -c:v libx264 -preset medium -crf "$CRF" -profile:v high -level 4.0 -pix_fmt yuv420p -movflags +faststart -c:a aac -b:a 192k -ac 2 "$target"; then
      rm -f "$lock"
    else
      rm -f "$target" "$lock"
    fi
  done
}

mkdir -p "$TARGET_ROOT" "$STATE_ROOT"

while true; do
  if [ -f "$TRIGGER_FILE" ]; then
    rm -f "$TRIGGER_FILE"
  fi
  scan_once
  waited=0
  while [ "$waited" -lt "$SCAN_SECONDS" ]; do
    if [ -f "$TRIGGER_FILE" ]; then
      rm -f "$TRIGGER_FILE"
      break
    fi
    sleep 1
    waited=$((waited + 1))
  done
done
