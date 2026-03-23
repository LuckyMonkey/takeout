import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path


STATE_PATH = Path(os.environ.get("STATE_PATH", "/state/seen.json"))
FEEDS_PATH = Path(os.environ.get("FEEDS_PATH", "/state/feeds.txt"))
POLL_TRIGGER = Path(os.environ.get("POLL_TRIGGER_PATH", "/state/rss-poll-now"))
POLL_SECONDS = int(os.environ.get("RSS_POLL_SECONDS", "600"))
RPC_URL = os.environ.get("TRANSMISSION_RPC_URL", "http://takeout-transmission:9091/transmission/rpc")
RPC_USER = os.environ.get("TRANSMISSION_USER", "fridge")
RPC_PASS = os.environ.get("TRANSMISSION_PASS", "fridge")
SEED_FEEDS = [entry.strip() for entry in os.environ.get("RSS_FEED_URLS", "").replace("\n", ",").split(",") if entry.strip()]


def normalize_feeds(entries):
    normalized = []
    seen = set()
    for entry in entries:
        feed = str(entry).strip()
        if not feed or not feed.startswith(("http://", "https://")):
            continue
        if feed in seen:
            continue
        seen.add(feed)
        normalized.append(feed)
    return normalized


def ensure_feeds_file():
    FEEDS_PATH.parent.mkdir(parents=True, exist_ok=True)
    if FEEDS_PATH.exists():
        return
    seeded = normalize_feeds(SEED_FEEDS)
    FEEDS_PATH.write_text("\n".join(seeded) + ("\n" if seeded else ""))


def read_feeds():
    ensure_feeds_file()
    return normalize_feeds(FEEDS_PATH.read_text().splitlines())


def load_state():
    if not STATE_PATH.exists():
        return {"seen": []}
    try:
        return json.loads(STATE_PATH.read_text())
    except Exception:
        return {"seen": []}


def save_state(state):
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    STATE_PATH.write_text(json.dumps(state, indent=2))


def rpc(method, arguments):
    auth = urllib.request.HTTPBasicAuthHandler()
    auth.add_password("transmission", RPC_URL, RPC_USER, RPC_PASS)
    opener = urllib.request.build_opener(auth)
    payload = json.dumps({"method": method, "arguments": arguments}).encode("utf-8")
    session_id = ""

    for _ in range(2):
        request = urllib.request.Request(RPC_URL, data=payload, method="POST")
        request.add_header("Content-Type", "application/json")
        if session_id:
            request.add_header("X-Transmission-Session-Id", session_id)
        try:
            with opener.open(request, timeout=30) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            if error.code == 409:
                session_id = error.headers.get("X-Transmission-Session-Id", "")
                continue
            raise
    raise RuntimeError("Transmission session negotiation failed")


def item_id(item):
    for tag_name in ("guid", "id", "link", "title"):
        node = item.find(tag_name)
        if node is not None and node.text:
            return node.text.strip()
    return None


def item_target(item):
    enclosure = item.find("enclosure")
    if enclosure is not None and enclosure.attrib.get("url"):
        return enclosure.attrib["url"]
    link = item.find("link")
    if link is not None and link.text:
        return link.text.strip()
    return None


def poll_feed(url, state):
    with urllib.request.urlopen(url, timeout=30) as response:
        document = ET.fromstring(response.read())

    new_seen = set(state["seen"])
    added = 0
    for item in document.findall(".//item"):
        identifier = item_id(item)
        target = item_target(item)
        if not identifier or not target or identifier in new_seen:
            continue
        parsed_target = urllib.parse.urlparse(target)
        if not (
            target.startswith("magnet:")
            or target.endswith(".torrent")
            or "torrent" in parsed_target.path.lower()
        ):
            continue
        rpc("torrent-add", {"filename": target, "download-dir": "/downloads"})
        new_seen.add(identifier)
        added += 1

    state["seen"] = list(new_seen)[-2000:]
    return added


def clear_poll_trigger():
    if POLL_TRIGGER.exists():
        POLL_TRIGGER.unlink()
        return True
    return False


def serve_status():
    import http.server
    import socketserver

    bind = os.environ.get("RSS_BIND", "0.0.0.0")
    port = int(os.environ.get("RSS_PORT", "5050"))

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/" and self.path != "/status":
                self.send_response(404)
                self.end_headers()
                return
            body = json.dumps(
                {
                    "feeds": read_feeds(),
                    "pollSeconds": POLL_SECONDS,
                    "pollQueued": POLL_TRIGGER.exists(),
                },
                indent=2,
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            return

    with socketserver.TCPServer((bind, port), Handler) as server:
        server.serve_forever()


def main():
    threading.Thread(target=serve_status, daemon=True).start()
    state = load_state()
    ensure_feeds_file()

    while True:
        feeds = read_feeds()
        state_changed = False
        for feed in feeds:
            try:
                added = poll_feed(feed, state)
                if added:
                    state_changed = True
            except Exception as error:
                print(f"rss feed error for {feed}: {error}", flush=True)
        if state_changed:
            save_state(state)

        waited = 0
        while waited < POLL_SECONDS:
          if clear_poll_trigger():
              break
          time.sleep(1)
          waited += 1


if __name__ == "__main__":
    main()
