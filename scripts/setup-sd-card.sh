#!/bin/sh
set -eu

ROOT_DIR="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"

if [ -f "$ROOT_DIR/.env" ]; then
  set -a
  . "$ROOT_DIR/.env"
  set +a
fi

DEVICE="${1:-/dev/mmcblk0}"
PARTITION="${DEVICE}p1"
MOUNTPOINT="${2:-${MEDIA_ROOT:-$ROOT_DIR/data/media}}"
LABEL="${3:-FRIDGE128}"

umount "$PARTITION" 2>/dev/null || true
wipefs -a "$DEVICE"

cat <<'EOF' | sfdisk "$DEVICE"
label: dos
,
EOF

udevadm settle
mkfs.exfat -n "$LABEL" "$PARTITION"
mkdir -p "$MOUNTPOINT"
uuid="$(blkid -s UUID -o value "$PARTITION")"
grep -v "$MOUNTPOINT" /etc/fstab > /etc/fstab.tmp || true
mv /etc/fstab.tmp /etc/fstab
printf 'UUID=%s %s exfat defaults,nofail,uid=1000,gid=1000,umask=0022,noatime 0 0\n' "$uuid" "$MOUNTPOINT" >> /etc/fstab
mount "$MOUNTPOINT"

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
