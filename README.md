# Takeout 🥡

`Takeout` is a portable media black box:

- input: torrent RSS feeds, magnet links, or torrent URLs
- processing: Transmission downloads originals and the flow worker converts them immediately
- output: universal `H.264/AAC MP4` files on removable storage for browser watch, DLNA, PS3, cheap projectors, phones, and car use

GitHub: `https://github.com/LuckyMONkey/takeout.git`

## Black-box contract

Give `Takeout` torrent RSS.

It will:

1. pull new torrent items into Transmission
2. save original source files into `originals/`
3. generate universal watch-anywhere files into `takeout/`
4. serve those files to browsers with Jellyfin
5. serve the same takeout library to DLNA clients with Gerbera
6. keep everything on the mounted media root so the card can be removed and used elsewhere

## Stack

| Service | Container | Default port | Purpose | Auth |
| --- | --- | --- | --- | --- |
| Portal | `takeout-portal` | `32400` | main control page and intake UI | none |
| Jellyfin | `takeout-jellyfin` | `8096` | browser playback | first-run admin setup |
| Transmission | `takeout-transmission` | `9091` | torrent client and RSS target | `TRANSMISSION_USER` / `TRANSMISSION_PASS` |
| Gerbera | `takeout-gerbera` | `49494` | DLNA server and web UI | none |
| File Browser | `takeout-filebrowser` | `8087` | raw SD card file browser | set up on first run |
| RSS watcher | `takeout-rss` | `5050` | RSS polling status and feed persistence | none |
| Flow worker | `takeout-flow` | none | ffmpeg conversion loop | none |

## Compatibility target

Takeout-ready exports are tuned for the widest practical playback support:

- max `1080p`
- `H.264`
- `AAC stereo`
- `MP4`
- `faststart`
- `yuv420p`

That is the safe baseline for:

- iPhone
- Firefox
- PS3 over DLNA
- cheap projectors
- random USB/SD video players

4K source files can still land in `originals/`. The original stays untouched and a downscaled universal export is written into `takeout/`.

## Media flow

```text
RSS feed / magnet / torrent URL
  -> takeout-rss or portal intake
  -> takeout-transmission
  -> MEDIA_ROOT/originals
  -> takeout-flow ffmpeg conversion
  -> MEDIA_ROOT/takeout
  -> Jellyfin browser watch + Gerbera DLNA
```

`Takeout` does not replace originals with transcodes. It preserves the highest-quality source while producing a universal copy for easy playback.

## Storage layout

`MEDIA_ROOT` defaults to `./data/media` for generic deployments.

On the fridge, it is currently:

- `/home/fridge/media-takeout`

Folders:

- `originals/` source downloads from Transmission
- `takeout/` universal exports ready to move between devices
- `downloads/` optional staging area
- `incoming/` incomplete torrent data
- `watch/` Transmission watch folder
- `transcodes/` temporary ffmpeg workspace
- `Movies/`, `Shows/`, `TV/`, `Music/`, `Photo/` optional curated library folders

## Portal controls

The portal now supports:

- manual torrent intake by pasted magnet or torrent URL
- `.torrent` file upload from the portal
- RSS feed add/remove without rebuilds
- immediate `Poll RSS Now`
- immediate `Run Takeout Scan`
- live summary of media libraries on the mounted storage

RSS feeds are persisted in runtime state, not baked into the image.

## Deploy anywhere

1. Copy the project.
2. Edit `.env`.
3. Point `MEDIA_ROOT` at the storage path you want.
4. Run the stack.

```bash
cd /path/to/takeout
cp .env.example .env
./scripts/takeout-up.sh
```

If you do not use removable media, the default `./data/media` bind path works as a self-contained local data directory.

## Fridge deployment

The fridge is using:

- `MEDIA_ROOT=/home/fridge/media-takeout`
- `MEDIA_PUBLIC_ORIGIN=http://fridge.local:32400`
- `JELLYFIN_URL=http://fridge.local:8096/web/`
- `TRANSMISSION_WEB_URL=http://fridge.local:9091/transmission/web/`
- `GERBERA_URL=http://fridge.local:49494/`
- `FILEBROWSER_URL=http://fridge.local:8087/`
- `RSS_URL=http://fridge.local:5050/`

## Environment

Important variables:

- `MEDIA_ROOT`
- `MEDIA_PUBLIC_ORIGIN`
- `JELLYFIN_URL`
- `TRANSMISSION_WEB_URL`
- `GERBERA_URL`
- `FILEBROWSER_URL`
- `RSS_URL`
- `TRANSMISSION_USER`
- `TRANSMISSION_PASS`
- `RSS_FEED_URLS`
- `RSS_POLL_SECONDS`
- `TARGET_HEIGHT`
- `TARGET_CRF`

`RSS_FEED_URLS` is only a seed. After first boot, the portal-managed feed list lives in runtime state and can be edited live.

## SD card setup

If you want to wipe and prep a removable SD card for `Takeout`:

```bash
sudo ./scripts/setup-sd-card.sh /dev/mmcblk0 /mount/path LABEL
```

The script:

- wipes the target card
- formats it as `exFAT`
- mounts it
- creates the Takeout directory tree

`exFAT` is used so the media card remains easy to move to other devices.

## Runtime verification

Typical checks:

```bash
docker compose ps
curl -sSI http://127.0.0.1:32400/
curl -sS http://127.0.0.1:5050/
curl -sSI http://127.0.0.1:8096/
curl -sS http://127.0.0.1:9091/transmission/web/
```

## Repo notes

- local repo path: `/home/fridge/docker/media-hub`
- preferred startup script: `./scripts/takeout-up.sh`
- old `coldcast-up.sh` is kept as a compatibility wrapper
