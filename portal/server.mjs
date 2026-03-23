import { createServer } from 'node:http';
import { access, mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const PORT = Number(process.env.PORT || 32400);
const DATA_ROOT = process.env.DATA_ROOT || '/data';
const STATE_ROOT = process.env.STATE_ROOT || '/state';
const STACK_NAME = process.env.STACK_NAME || 'Takeout';
const STORAGE_PATH_LABEL = process.env.STORAGE_PATH_LABEL || DATA_ROOT;
const MEDIA_PUBLIC_ORIGIN = process.env.MEDIA_PUBLIC_ORIGIN || `http://localhost:${PORT}`;
const FEEDS_PATH = join(STATE_ROOT, 'feeds.txt');
const RSS_POLL_TRIGGER = join(STATE_ROOT, 'rss-poll-now');
const CONVERT_TRIGGER = join(STATE_ROOT, 'convert-now');
const DEFAULT_FEEDS = parseFeedList(process.env.RSS_FEED_URLS || '');

const LIBRARIES = [
  { id: 'originals', title: 'Originals', path: 'originals', tone: 'rose' },
  { id: 'takeout', title: 'Takeout Ready', path: 'takeout', tone: 'blue' },
  { id: 'downloads', title: 'Downloads', path: 'downloads', tone: 'amber' },
  { id: 'movies', title: 'Movies', path: 'Movies', tone: 'emerald' },
  { id: 'shows', title: 'Shows', path: 'Shows', tone: 'violet' }
];

function parseFeedList(text) {
  const seen = new Set();
  const feeds = [];
  for (const entry of String(text)
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean)) {
    if (!/^https?:\/\//i.test(entry)) continue;
    if (seen.has(entry)) continue;
    seen.add(entry);
    feeds.push(entry);
  }
  return feeds;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildTargets(feedCount) {
  return [
    { id: 'jellyfin', label: 'Browser Watch', badge: '1080p / Phone / Firefox', url: process.env.JELLYFIN_URL || 'http://localhost:8096/web/' },
    { id: 'gerbera', label: 'DLNA', badge: 'PS3 / Projector', url: process.env.GERBERA_URL || 'http://localhost:49494/' },
    { id: 'transmission', label: 'Transmission', badge: 'Torrent Intake', url: process.env.TRANSMISSION_WEB_URL || 'http://localhost:9091/transmission/web/' },
    { id: 'rss', label: 'RSS Watcher', badge: `${feedCount} feeds`, url: process.env.RSS_URL || 'http://localhost:5050/' },
    { id: 'filebrowser', label: 'File Browser', badge: 'SD Card Files', url: process.env.FILEBROWSER_URL || 'http://localhost:8087/' }
  ];
}

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  response.end(JSON.stringify(body, null, 2));
}

function sendHtml(response, body) {
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  response.end(body);
}

function sendRedirect(response, location) {
  response.writeHead(303, {
    Location: location,
    'Cache-Control': 'no-store'
  });
  response.end();
}

function parseBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

function parseFormBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))));
    request.on('error', reject);
  });
}

function readRequestBuffer(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

async function parseMultipartForm(request) {
  const contentType = String(request.headers['content-type'] || '');
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!boundaryMatch) {
    throw new Error('missing multipart boundary');
  }

  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const body = await readRequestBuffer(request);
  const marker = Buffer.from(`--${boundary}`);
  const result = { fields: new Map(), files: [] };

  let cursor = 0;
  while (cursor < body.length) {
    const boundaryIndex = body.indexOf(marker, cursor);
    if (boundaryIndex === -1) break;
    cursor = boundaryIndex + marker.length;

    if (body.subarray(cursor, cursor + 2).equals(Buffer.from('--'))) {
      break;
    }
    if (body.subarray(cursor, cursor + 2).equals(Buffer.from('\r\n'))) {
      cursor += 2;
    }

    const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'), cursor);
    if (headerEnd === -1) break;
    const headerText = body.subarray(cursor, headerEnd).toString('utf8');
    cursor = headerEnd + 4;

    const nextBoundary = body.indexOf(marker, cursor);
    if (nextBoundary === -1) break;
    let partBody = body.subarray(cursor, nextBoundary);
    if (partBody.subarray(-2).equals(Buffer.from('\r\n'))) {
      partBody = partBody.subarray(0, partBody.length - 2);
    }

    const disposition = headerText
      .split('\r\n')
      .find((line) => line.toLowerCase().startsWith('content-disposition:'));
    if (!disposition) {
      cursor = nextBoundary;
      continue;
    }

    const nameMatch = disposition.match(/name="([^"]+)"/i);
    if (!nameMatch) {
      cursor = nextBoundary;
      continue;
    }
    const fieldName = nameMatch[1];
    const fileMatch = disposition.match(/filename="([^"]*)"/i);

    if (fileMatch && fileMatch[1]) {
      result.files.push({
        fieldName,
        filename: fileMatch[1],
        contentType: headerText.match(/content-type:\s*([^\r\n]+)/i)?.[1] || 'application/octet-stream',
        buffer: Buffer.from(partBody)
      });
    } else {
      result.fields.set(fieldName, partBody.toString('utf8'));
    }

    cursor = nextBoundary;
  }

  return result;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

async function ensureStateRoot() {
  await mkdir(STATE_ROOT, { recursive: true });
}

async function readFeeds() {
  try {
    return parseFeedList(await readFile(FEEDS_PATH, 'utf8'));
  } catch {
    if (!DEFAULT_FEEDS.length) return [];
    return writeFeeds(DEFAULT_FEEDS);
  }
}

async function writeFeeds(feeds) {
  const normalized = parseFeedList(feeds.join('\n'));
  await ensureStateRoot();
  await writeFile(FEEDS_PATH, normalized.length ? `${normalized.join('\n')}\n` : '', 'utf8');
  return normalized;
}

async function removeFeed(feed) {
  const normalizedFeed = String(feed || '').trim();
  const feeds = await readFeeds();
  return writeFeeds(feeds.filter((entry) => entry !== normalizedFeed));
}

async function queueAction(triggerPath) {
  await ensureStateRoot();
  await writeFile(triggerPath, `${Date.now()}\n`, 'utf8');
}

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function walkSummary(rootPath, depth = 1) {
  let files = 0;
  let folders = 0;
  let bytes = 0;
  let newest = null;
  const extensions = new Map();
  let entries = [];
  try {
    entries = await readdir(rootPath, { withFileTypes: true });
  } catch {
    return { files, folders, bytes, newest, topTypes: [] };
  }

  for (const entry of entries) {
    const fullPath = join(rootPath, entry.name);
    if (entry.isDirectory()) {
      folders += 1;
      if (depth > 0) {
        const nested = await walkSummary(fullPath, depth - 1);
        files += nested.files;
        folders += nested.folders;
        bytes += nested.bytes;
        newest = !newest || (nested.newest && nested.newest.timestamp > newest.timestamp) ? nested.newest : newest;
        for (const type of nested.topTypes) {
          extensions.set(type.ext, (extensions.get(type.ext) || 0) + type.count);
        }
      }
      continue;
    }
    if (!entry.isFile()) continue;
    files += 1;
    try {
      const fileStat = await stat(fullPath);
      bytes += fileStat.size;
      const modified = fileStat.mtimeMs;
      if (!newest || modified > newest.timestamp) {
        newest = { name: entry.name, timestamp: modified };
      }
    } catch {
      continue;
    }
    const extension = extname(entry.name).toLowerCase() || '(none)';
    extensions.set(extension, (extensions.get(extension) || 0) + 1);
  }

  const topTypes = Array.from(extensions.entries())
    .sort((left, right) => right[1] - left[1])
    .slice(0, 4)
    .map(([ext, count]) => ({ ext, count }));

  return { files, folders, bytes, newest, topTypes };
}

async function buildPortalSummary() {
  const feeds = await readFeeds();
  const libraries = await Promise.all(
    LIBRARIES.map(async (library) => {
      const fullPath = join(DATA_ROOT, library.path);
      const summary = await walkSummary(fullPath, library.path === 'downloads' ? 1 : 2);
      return {
        ...library,
        path: fullPath,
        ...summary
      };
    })
  );

  const totalBytes = libraries.reduce((sum, library) => sum + library.bytes, 0);
  const totalFiles = libraries.reduce((sum, library) => sum + library.files, 0);
  return {
    title: STACK_NAME,
    subtitle: 'Portable fridge media on the SD card',
    storagePath: STORAGE_PATH_LABEL,
    mediaPublicOrigin: MEDIA_PUBLIC_ORIGIN,
    targets: buildTargets(feeds.length),
    feeds,
    libraries,
    actions: {
      rssQueued: await fileExists(RSS_POLL_TRIGGER),
      convertQueued: await fileExists(CONVERT_TRIGGER)
    },
    badges: [
      '🥡 Takeout',
      'Black Box',
      'RSS In',
      'Torrent Intake',
      'DLNA',
      'Browser Watch',
      '1080p',
      'H.264',
      'AAC',
      'MP4'
    ],
    totals: {
      totalBytes,
      totalFiles
    }
  };
}

async function transmissionRpc(method, args = {}) {
  const url = process.env.TRANSMISSION_RPC_URL || 'http://takeout-transmission:9091/transmission/rpc';
  const user = process.env.TRANSMISSION_USER || 'fridge';
  const pass = process.env.TRANSMISSION_PASS || 'fridge';
  const auth = Buffer.from(`${user}:${pass}`).toString('base64');
  const payload = { method, arguments: args };

  let sessionId = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
        ...(sessionId ? { 'X-Transmission-Session-Id': sessionId } : {})
      },
      body: JSON.stringify(payload)
    });
    if (response.status === 409) {
      sessionId = response.headers.get('x-transmission-session-id') || '';
      continue;
    }
    if (!response.ok) {
      throw new Error(`Transmission RPC failed with ${response.status}`);
    }
    return response.json();
  }
  throw new Error('Transmission RPC session negotiation failed');
}

async function queueTorrentSource(source) {
  const normalized = String(source || '').trim();
  if (!normalized) {
    throw new Error('missing torrent source');
  }
  return transmissionRpc('torrent-add', {
    filename: normalized,
    'download-dir': '/downloads'
  });
}

async function queueTorrentFile(file) {
  if (!file?.buffer?.length) {
    throw new Error('missing torrent file');
  }
  if (!/\.torrent$/i.test(file.filename || '')) {
    throw new Error('upload must be a .torrent file');
  }
  return transmissionRpc('torrent-add', {
    metainfo: file.buffer.toString('base64'),
    paused: false,
    'download-dir': '/downloads'
  });
}

function renderFlash(searchParams) {
  const ok = searchParams.get('ok');
  const error = searchParams.get('error');
  if (!ok && !error) return '';
  const toneClass = error ? 'flash error' : 'flash ok';
  const message = error || ok || '';
  return `<div class="${toneClass}">${escapeHtml(message)}</div>`;
}

function renderPage(summary, searchParams) {
  const flashMarkup = renderFlash(searchParams);
  const badgeMarkup = summary.badges.map((badge) => `<span class="badge">${escapeHtml(badge)}</span>`).join('');
  const feedMarkup = summary.feeds.length
    ? summary.feeds.map((feed) => `
      <li class="feed-item">
        <span class="feed-url">${escapeHtml(feed)}</span>
        <form method="post" action="/api/feeds/remove">
          <input type="hidden" name="feed" value="${escapeHtml(feed)}" />
          <button class="ghost danger" type="submit">Remove</button>
        </form>
      </li>
    `).join('')
    : '<li class="feed-empty">No RSS feeds configured yet</li>';
  const linkMarkup = summary.targets.map((target) => `
    <a class="service-card" href="${escapeHtml(target.url)}" target="_blank" rel="noreferrer">
      <div class="service-badge">${escapeHtml(target.badge)}</div>
      <div class="service-title">${escapeHtml(target.label)}</div>
      <div class="service-url">${escapeHtml(target.url)}</div>
    </a>
  `).join('');
  const libraryMarkup = summary.libraries.map((library) => `
    <article class="library-card ${library.tone}">
      <div class="library-kicker">${escapeHtml(library.title)}</div>
      <div class="library-metric">${library.files} files</div>
      <div class="library-detail">${formatBytes(library.bytes)} · ${library.folders} folders</div>
      <div class="library-path">${escapeHtml(library.path)}</div>
      <div class="library-detail">${library.newest ? `Latest: ${escapeHtml(library.newest.name)}` : 'Waiting for media'}</div>
    </article>
  `).join('');

  return `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>${escapeHtml(summary.title)}</title>
      <style>
        :root { --bg:#f6f3ea; --ink:#111111; --muted:rgba(17,17,17,0.58); --line:rgba(17,17,17,0.12); --card:rgba(255,255,255,0.86); --red:#d24f45; --blue:#1d66e5; --gold:#b98917; --green:#1d8f5f; --violet:#6f57d9; }
        * { box-sizing:border-box; }
        body { margin:0; color:var(--ink); font-family:"Trebuchet MS","Segoe UI",sans-serif; background:
          radial-gradient(circle at 1px 1px, rgba(17,17,17,0.08) 1px, transparent 0) 0 0/18px 18px,
          linear-gradient(180deg, rgba(255,255,255,0.9), rgba(246,243,234,0.98)); }
        main { max-width:1180px; margin:0 auto; padding:28px 18px 42px; }
        .hero { display:grid; gap:18px; grid-template-columns:1.3fr 1fr; align-items:start; }
        .panel, .service-card, .library-card, .control-card { border:2px solid var(--line); border-radius:26px; background:var(--card); box-shadow:0 18px 34px rgba(15,23,42,0.08), 0 2px 8px rgba(15,23,42,0.06); }
        .panel { padding:24px; }
        .eyebrow, .section-title, .library-kicker, .service-badge { font-size:11px; font-weight:900; letter-spacing:0.24em; text-transform:uppercase; color:var(--muted); }
        h1 { margin:8px 0 12px; font-size:clamp(2.2rem, 6vw, 4.8rem); line-height:0.93; letter-spacing:-0.07em; }
        .lede { margin:0; max-width:56ch; color:var(--muted); line-height:1.55; }
        .badge-row { display:flex; flex-wrap:wrap; gap:10px; margin-top:18px; }
        .badge { display:inline-flex; align-items:center; border:1px solid var(--line); border-radius:999px; padding:8px 12px; background:rgba(255,255,255,0.8); font-size:0.82rem; font-weight:800; }
        .grid { display:grid; gap:14px; }
        .service-grid { grid-template-columns:repeat(auto-fit, minmax(190px, 1fr)); }
        .library-grid { grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); margin-top:14px; }
        .control-grid { grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); margin-top:16px; }
        .service-card, .library-card, .control-card { display:block; padding:16px; color:inherit; text-decoration:none; }
        .service-title, .library-metric { margin-top:10px; font-size:1.15rem; font-weight:900; letter-spacing:-0.03em; }
        .service-url, .library-detail, .library-path, .control-body { margin-top:8px; color:var(--muted); font-size:0.84rem; line-height:1.45; word-break:break-word; }
        .section-title { margin:28px 0 12px; }
        .control-card form { display:grid; gap:10px; margin-top:14px; }
        .control-card input, .control-card button { width:100%; border-radius:16px; border:2px solid var(--line); padding:12px 14px; font:inherit; }
        .control-card button { font-weight:900; background:linear-gradient(135deg, #1d66e5, #55a5ff); color:white; border-color:transparent; cursor:pointer; }
        .ghost { background:rgba(255,255,255,0.92) !important; color:var(--ink) !important; border-color:var(--line) !important; }
        .danger { color:var(--red) !important; }
        .compose-note, .status-line { margin-top:10px; color:var(--muted); font-size:0.82rem; }
        .feed-list { list-style:none; margin:12px 0 0; padding:0; display:grid; gap:10px; }
        .feed-item { display:flex; gap:12px; align-items:center; justify-content:space-between; padding:10px 12px; border:1px solid var(--line); border-radius:18px; background:rgba(255,255,255,0.82); }
        .feed-url { min-width:0; overflow-wrap:anywhere; font-size:0.84rem; color:var(--ink); }
        .feed-empty { color:var(--muted); list-style:none; }
        .action-row { display:grid; gap:10px; grid-template-columns:1fr 1fr; }
        .flash { margin-bottom:18px; padding:14px 16px; border-radius:18px; border:2px solid var(--line); font-weight:800; }
        .flash.ok { background:rgba(29,143,95,0.12); color:#165c3d; }
        .flash.error { background:rgba(210,79,69,0.12); color:#7b271f; }
        .rose { background:linear-gradient(180deg, rgba(255,255,255,0.88), rgba(210,79,69,0.08)); }
        .blue { background:linear-gradient(180deg, rgba(255,255,255,0.88), rgba(29,102,229,0.08)); }
        .amber { background:linear-gradient(180deg, rgba(255,255,255,0.88), rgba(185,137,23,0.08)); }
        .emerald { background:linear-gradient(180deg, rgba(255,255,255,0.88), rgba(29,143,95,0.08)); }
        .violet { background:linear-gradient(180deg, rgba(255,255,255,0.88), rgba(111,87,217,0.08)); }
        @media (max-width: 880px) { .hero, .action-row { grid-template-columns:1fr; } }
      </style>
    </head>
    <body>
      <main>
        ${flashMarkup}
        <section class="hero">
          <div class="panel">
            <div class="eyebrow">🥡 ${escapeHtml(summary.title)}</div>
            <h1>RSS in.<br />Universal video out.</h1>
            <p class="lede">Takeout acts like a black box: RSS feeds or manual torrent links go in, source files land on the SD card, and universal watch-anywhere MP4 files come out ready for Jellyfin, DLNA, PS3, iPhone, Firefox, and cheap projectors.</p>
            <div class="badge-row">${badgeMarkup}</div>
            <div class="badge-row">
              <span class="badge">${summary.totals.totalFiles} tracked files</span>
              <span class="badge">${formatBytes(summary.totals.totalBytes)} on media</span>
              <span class="badge">${escapeHtml(summary.storagePath)}</span>
            </div>
          </div>
          <div class="control-card">
            <div class="section-title">Quick Intake</div>
            <div class="control-body">Paste a magnet link or torrent URL and forward it straight into Transmission.</div>
            <form method="post" action="/api/torrent">
              <input name="source" placeholder="magnet:?xt=urn:btih:... or https://example/file.torrent" />
              <button type="submit">Queue Link</button>
            </form>
            <form method="post" action="/api/torrent-file" enctype="multipart/form-data">
              <input name="torrent" type="file" accept=".torrent,application/x-bittorrent" />
              <button type="submit" class="ghost">Upload Torrent File</button>
            </form>
            <div class="status-line">Manual intake is direct to Transmission. RSS feed count: ${summary.feeds.length}</div>
          </div>
        </section>
        <div class="section-title">Controls</div>
        <section class="grid control-grid">
          <article class="control-card">
            <div class="section-title">RSS Feeds</div>
            <div class="control-body">Add torrent RSS URLs here. The watcher persists them and keeps polling without a rebuild.</div>
            <form method="post" action="/api/feeds">
              <input name="feed" placeholder="https://example.com/feed.xml" />
              <button type="submit">Add RSS Feed</button>
            </form>
            <ul class="feed-list">${feedMarkup}</ul>
          </article>
          <article class="control-card">
            <div class="section-title">Run Now</div>
            <div class="control-body">Force an immediate RSS poll or Takeout scan instead of waiting for the normal timers.</div>
            <div class="action-row">
              <form method="post" action="/api/actions/poll-now">
                <button type="submit">Poll RSS Now</button>
              </form>
              <form method="post" action="/api/actions/convert-now">
                <button type="submit" class="ghost">Run Takeout Scan</button>
              </form>
            </div>
            <div class="status-line">Queued now: RSS ${summary.actions.rssQueued ? 'yes' : 'no'} · Scan ${summary.actions.convertQueued ? 'yes' : 'no'}</div>
          </article>
        </section>
        <div class="section-title">Services</div>
        <section class="grid service-grid">${linkMarkup}</section>
        <div class="section-title">SD Card Libraries</div>
        <section class="grid library-grid">${libraryMarkup}</section>
      </main>
    </body>
  </html>`;
}

function isJsonRequest(request) {
  const contentType = String(request.headers['content-type'] || '');
  return contentType.includes('application/json');
}

function flashLocation(requestUrl, key, message) {
  const target = new URL('/', MEDIA_PUBLIC_ORIGIN);
  target.searchParams.set(key, message);
  return `${target.pathname}${target.search}`;
}

const server = createServer(async (request, response) => {
  const requestUrl = new URL(request.url || '/', MEDIA_PUBLIC_ORIGIN);

  if (request.method === 'POST' && requestUrl.pathname === '/api/torrent') {
    try {
      let source = '';
      if (isJsonRequest(request)) {
        const body = await parseBody(request);
        source = String(body.source || '').trim();
      } else {
        const body = await parseFormBody(request);
        source = String(body.get('source') || '').trim();
      }
      const result = await queueTorrentSource(source);
      if (isJsonRequest(request)) {
        sendJson(response, 200, result);
      } else {
        sendRedirect(response, flashLocation(requestUrl, 'ok', 'Torrent queued in Transmission'));
      }
      return;
    } catch (error) {
      if (isJsonRequest(request)) {
        sendJson(response, 500, { error: error instanceof Error ? error.message : 'torrent add failed' });
      } else {
        sendRedirect(response, flashLocation(requestUrl, 'error', error instanceof Error ? error.message : 'torrent add failed'));
      }
      return;
    }
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/torrent-file') {
    try {
      const multipart = await parseMultipartForm(request);
      const torrentFile = multipart.files.find((file) => file.fieldName === 'torrent') || multipart.files[0];
      await queueTorrentFile(torrentFile);
      sendRedirect(response, flashLocation(requestUrl, 'ok', 'Torrent file uploaded to Transmission'));
      return;
    } catch (error) {
      sendRedirect(response, flashLocation(requestUrl, 'error', error instanceof Error ? error.message : 'torrent upload failed'));
      return;
    }
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/feeds') {
    try {
      const body = isJsonRequest(request) ? await parseBody(request) : await parseFormBody(request);
      const feed = String(isJsonRequest(request) ? body.feed : body.get('feed') || '').trim();
      if (!/^https?:\/\//i.test(feed)) throw new Error('feed must be an http or https URL');
      const feeds = await readFeeds();
      await writeFeeds([...feeds, feed]);
      if (isJsonRequest(request)) {
        sendJson(response, 200, { ok: true, feeds: await readFeeds() });
      } else {
        sendRedirect(response, flashLocation(requestUrl, 'ok', 'RSS feed added'));
      }
      return;
    } catch (error) {
      if (isJsonRequest(request)) {
        sendJson(response, 400, { error: error instanceof Error ? error.message : 'feed add failed' });
      } else {
        sendRedirect(response, flashLocation(requestUrl, 'error', error instanceof Error ? error.message : 'feed add failed'));
      }
      return;
    }
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/feeds/remove') {
    try {
      const body = isJsonRequest(request) ? await parseBody(request) : await parseFormBody(request);
      const feed = String(isJsonRequest(request) ? body.feed : body.get('feed') || '').trim();
      await removeFeed(feed);
      if (isJsonRequest(request)) {
        sendJson(response, 200, { ok: true, feeds: await readFeeds() });
      } else {
        sendRedirect(response, flashLocation(requestUrl, 'ok', 'RSS feed removed'));
      }
      return;
    } catch (error) {
      if (isJsonRequest(request)) {
        sendJson(response, 400, { error: error instanceof Error ? error.message : 'feed remove failed' });
      } else {
        sendRedirect(response, flashLocation(requestUrl, 'error', error instanceof Error ? error.message : 'feed remove failed'));
      }
      return;
    }
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/actions/poll-now') {
    await queueAction(RSS_POLL_TRIGGER);
    if (isJsonRequest(request)) {
      sendJson(response, 200, { ok: true, action: 'rss-poll-now' });
    } else {
      sendRedirect(response, flashLocation(requestUrl, 'ok', 'RSS poll queued'));
    }
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/actions/convert-now') {
    await queueAction(CONVERT_TRIGGER);
    if (isJsonRequest(request)) {
      sendJson(response, 200, { ok: true, action: 'convert-now' });
    } else {
      sendRedirect(response, flashLocation(requestUrl, 'ok', 'Takeout scan queued'));
    }
    return;
  }

  if (requestUrl.pathname === '/api/summary') {
    sendJson(response, 200, await buildPortalSummary());
    return;
  }

  if (requestUrl.pathname === '/api/feeds') {
    sendJson(response, 200, { feeds: await readFeeds() });
    return;
  }

  sendHtml(response, renderPage(await buildPortalSummary(), requestUrl.searchParams));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`takeout portal listening on ${PORT}`);
});
