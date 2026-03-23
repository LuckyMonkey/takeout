#!/bin/sh
set -eu

ROOT_DIR="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"

if [ -f "$ROOT_DIR/.env" ]; then
  set -a
  . "$ROOT_DIR/.env"
  set +a
fi

MOUNTPOINT="${1:-${MEDIA_ROOT:-$ROOT_DIR/data/media}}"

if ! findmnt "$MOUNTPOINT" >/dev/null 2>&1; then
  echo "coldcast: media mount missing at $MOUNTPOINT" >&2
  exit 1
fi

mkdir -p \
  "$MOUNTPOINT/downloads" \
  "$MOUNTPOINT/Movies" \
  "$MOUNTPOINT/Shows" \
  "$MOUNTPOINT/TV" \
  "$MOUNTPOINT/Music" \
  "$MOUNTPOINT/Photo" \
  "$MOUNTPOINT/originals" \
  "$MOUNTPOINT/takeout" \
  "$MOUNTPOINT/transcodes" \
  "$MOUNTPOINT/incoming" \
  "$MOUNTPOINT/watch"

cd "$(dirname "$0")/.."
docker compose up -d
