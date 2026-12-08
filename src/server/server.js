// A thin "clip intelligence" layer in front of the real FileBrowser Quantum
// instance. FileBrowser already handles accounts, uploads, downloads, and
// previews — this process does the one thing it can't: search by AI-generated
// scene labels (from the Video Clipper's analysis pipeline), and trigger that
// analysis on new footage.
//
// For a seamless experience there is only ONE url users ever visit — this
// server's port. FileBrowser itself is reverse-proxied through unchanged
// (including streaming video downloads/range-requests), and a "Search Clips"
// link is injected directly into FileBrowser's own pages so the tool is one
// click away instead of a separate app on a separate port.
const express = require('express');
const cookieParser = require('cookie-parser');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { createProxyMiddleware, responseInterceptor } = require('http-proxy-middleware');

const config = require('./serverConfig');
const { requireFbAuth, requireScriptApiKey } = require('./filebrowserAuth');
const fb = require('./filebrowserClient');
const { detectScenes } = require('../main/sceneDetect');
const { labelSegment, translateSegments } = require('../main/openrouter');
const { loadSegments, saveSegments } = require('../main/segmentsStore');
const { mergeSimilarSegments } = require('../main/mergeSegments');
const ffmpegLib = require('../main/ffmpeg');
const { matchBeatsToSegments } = require('../main/openrouter');
const { buildFcpxml } = require('../main/fcpxml');
const { startAutoUpdateChecks, checkForUpdate } = require('./autoUpdate');
const { getCachedPath, getCachedPathIfReady } = require('./footageCache');

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.mov', '.avi', '.ts', '.flv', '.webm']);

// Real scripts (see e.g. a YouTube tips video script) aren't one beat per
// line — they're blank-line-separated paragraphs under headers like
// "Segment 3: The vehicle menu", occasionally with an explicit shot note
// like "[B-ROLL: ...]" or "(Record slow motion shot of...)". Splitting on
// every line would shatter a single paragraph into disconnected sentence
// fragments with no shared context; a header line has no footage of its own
// to match. So: split on blank lines (paragraphs), collapse each paragraph's
// internal line breaks to spaces, and drop paragraphs that are just a bare
// section header.
const HEADING_ONLY = /^(segment\s+\d+\s*:.*|intro|outro)$/i;
function splitIntoBeats(transcript) {
  return String(transcript)
    .split(/\r?\n\s*\r?\n+/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .filter((p) => !HEADING_ONLY.test(p));
}

const app = express();
app.use(cookieParser());

// Packaged by pkg, express.static's internals (fs.Stats/realpath checks)
// don't reliably work against its read-only virtual snapshot — extract the
// public assets to a real temp dir once at startup and serve from there.
// pkg's snapshot fs doesn't support readdirSync on bundled asset directories
// (ENOENT even though the files themselves are there), so the file list has
// to be named explicitly — keep in sync with src/server/public/.
const PUBLIC_FILES = ['app.js', 'i18n.js', 'index.html', 'style.css', 'watch.css', 'watch.html', 'watch.js', 'timeline.html', 'timeline.js'];

function resolvePublicDir() {
  const snapshotDir = path.join(__dirname, 'public');
  if (!process.pkg) return snapshotDir;
  const extractedDir = path.join(os.tmpdir(), 'gta-clip-dashboard', 'public');
  fs.mkdirSync(extractedDir, { recursive: true });
  for (const name of PUBLIC_FILES) {
    fs.copyFileSync(path.join(snapshotDir, name), path.join(extractedDir, name));
  }
  return extractedDir;
}
const publicDir = resolvePublicDir();

// ---- Our own UI, at /search ----
// no-store on everything we serve ourselves — this UI changes often during
// development and stale cached JS/CSS/HTML has caused confusing "it's not
// updating" reports more than once; the proxied FileBrowser responses are
// untouched by this (that's FileBrowser's own caching to manage).
const noCache = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

app.get('/search', noCache, (req, res) => res.sendFile(path.join(publicDir, 'index.html')));
app.use('/search', noCache, express.static(publicDir));

// Clip Search is the day-to-day tool now — land here instead of FileBrowser's
// own file-manager UI. Registered before the catch-all FileBrowser proxy
// below, so it takes the exact "/" path and everything else (/files/, /login,
// /settings, etc.) still falls through to FileBrowser untouched.
app.get('/', noCache, (req, res) => res.sendFile(path.join(publicDir, 'index.html')));

// ---- Our own API, at /api/clipsearch/* (kept out of FileBrowser's /api/* namespace) ----

const api = express.Router();
api.use(express.json());

// Remote force-update: curl -X POST https://<host>/api/update/force -H "x-api-key: <scriptApiKey>"
api.post('/update/force', requireScriptApiKey, async (req, res) => {
  const result = await checkForUpdate(true);
  res.json(result);
});

api.get('/me', requireFbAuth, (req, res) => {
  res.json({ username: req.fbUsername, admin: req.fbIsAdmin, canUpload: canUpload(req) });
});

api.get('/settings', requireFbAuth, (req, res) => {
  const settings = {
    clipsFolder: config.get('clipsFolder'),
    cacheFolder: config.get('cacheFolder'),
    cacheMaxGB: config.get('cacheMaxGB'),
    fbBaseUrl: config.get('fbBaseUrl'),
    fbSource: config.get('fbSource'),
  };
  // API key (and the restricted-users list) are admin-only — non-admins
  // (whoever else is logged into FileBrowser) shouldn't be able to read
  // them back out through this endpoint.
  if (req.fbIsAdmin) {
    settings.openrouterApiKey = config.get('openrouterApiKey');
    settings.openrouterModel = config.get('openrouterModel');
    settings.restrictedUsernames = config.get('restrictedUsernames');
    settings.scriptApiKey = config.get('scriptApiKey');
  }
  res.json(settings);
});

api.post('/settings', requireFbAuth, (req, res) => {
  if (!req.fbIsAdmin) return res.status(403).json({ error: 'FileBrowser admin required' });
  if (req.body.clipsFolder !== undefined) config.set('clipsFolder', req.body.clipsFolder);
  if (req.body.cacheFolder !== undefined) config.set('cacheFolder', req.body.cacheFolder);
  if (req.body.cacheMaxGB !== undefined) config.set('cacheMaxGB', Number(req.body.cacheMaxGB) || 100);
  if (req.body.openrouterApiKey !== undefined) config.set('openrouterApiKey', req.body.openrouterApiKey);
  if (req.body.openrouterModel !== undefined) config.set('openrouterModel', req.body.openrouterModel);
  if (req.body.restrictedUsernames !== undefined) config.set('restrictedUsernames', req.body.restrictedUsernames);
  res.json({ ok: true });
});

// Sidecar files live next to their video in the same folder — a nested clip
// like "Cannon/clip.mp4" has its sidecar at "Cannon/clip.segments.json", not
// at the root. Keep the directory prefix, only swap the filename's stem.
function sidecarNameFor(name) {
  const slash = name.lastIndexOf('/');
  const dir = slash === -1 ? '' : name.slice(0, slash + 1);
  const base = slash === -1 ? name : name.slice(slash + 1);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return `${dir}${stem}.segments.json`;
}

// Three roles, not just admin/non-admin:
//   - admin (FileBrowser's own admin flag): sees and uploads everything.
//   - restricted (username listed in config's restrictedUsernames): confined
//     to their own folder — named after their username — for every
//     clip-related action, but can upload within it.
//   - editor (everyone else, the default for a non-admin account): full
//     read/export/download access to everything, same as admin, but cannot
//     upload at all.
// This can't rely on FileBrowser's own per-user scopes alone: the endpoints
// below run ffmpeg directly against the local filesystem using whatever path
// shows up in the URL, which bypasses FileBrowser's permission system
// entirely. So this is the actual enforcement for restricted users — the
// only thing stopping one from reading or operating on another user's clips
// by calling the API directly instead of clicking through the UI.
function restrictedUsernameList() {
  return String(config.get('restrictedUsernames') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
function isRestrictedUser(username) {
  return restrictedUsernameList().includes(username);
}
function canUpload(req) {
  return req.fbIsAdmin || isRestrictedUser(req.fbUsername);
}
// '' means unrestricted (admin or editor) — a non-empty root confines a
// restricted user to that folder.
function userRootFor(req) {
  if (req.fbIsAdmin) return '';
  if (isRestrictedUser(req.fbUsername)) return `${req.fbUsername}/`;
  return '';
}
function isWithinOwnFolder(req, name) {
  const root = userRootFor(req);
  return !root || name === root.slice(0, -1) || name.startsWith(root);
}
// For routes with a wildcard clip-path param (req.params[0]).
function requireOwnFolder(req, res, next) {
  const name = decodeURIComponent(req.params[0]);
  if (!isWithinOwnFolder(req, name)) {
    return res.status(403).json({ error: 'You can only access clips inside your own folder.' });
  }
  next();
}

// ffprobe-ing every clip's duration on every single /clips load (dozens to
// hundreds of subprocess spawns, repeated on every page load/poll) was the
// biggest part of why the clip list was slow — a clip's duration never
// changes unless the file itself is replaced, so this caches it keyed by
// size+mtime and only re-probes when those don't match what's cached.
const durationCache = new Map(); // videoPath -> { key: "size:mtimeMs", duration }
async function cachedProbeDuration(videoPath) {
  const stat = fs.statSync(videoPath);
  const key = `${stat.size}:${stat.mtimeMs}`;
  const cached = durationCache.get(videoPath);
  if (cached && cached.key === key) return cached.duration;
  const duration = await ffmpegLib.probeDuration(videoPath);
  durationCache.set(videoPath, { key, duration });
  return duration;
}

api.get('/clips', requireFbAuth, async (req, res) => {
  try {
    const files = await fb.listRoot(req.fbToken);
    let videos = files.filter((f) => VIDEO_EXTS.has(path.extname(f.name).toLowerCase()));
    const root = userRootFor(req);
    if (root) videos = videos.filter((f) => f.name.startsWith(root));
    const sidecarNames = new Set(files.filter((f) => f.name.endsWith('.segments.json')).map((f) => f.name));

    const clips = await Promise.all(
      videos.map(async (v) => {
        const sidecarName = sidecarNameFor(v.name);
        let localVideoPath = null;
        try {
          localVideoPath = localPathFor(v.name);
        } catch (e) { /* no local clips folder configured — falls back to FileBrowser's API below */ }

        let segments = [];
        if (localVideoPath) {
          // Local disk read, not another round trip through FileBrowser's
          // API — this server already needs direct filesystem access for
          // ffmpeg, and skipping N parallel HTTP calls (one per analyzed
          // clip) is a big chunk of why listing was slow on a real library.
          // Reads straight off disk rather than gating on FileBrowser's own
          // (cached) directory listing — a sidecar we just wrote ourselves
          // (fresh analysis, re-analysis, a manual edit) is on disk
          // immediately, but FileBrowser's listing cache can lag behind
          // until its next rescan, which made freshly-analyzed clips show
          // as empty until that catch-up happened.
          segments = loadSegments(localVideoPath) || [];
        } else if (sidecarNames.has(sidecarName)) {
          try {
            segments = JSON.parse(await fb.readFile(req.fbToken, sidecarName));
          } catch (e) { /* leave empty on parse/fetch failure */ }
        }
        let duration = null;
        try {
          duration = await cachedProbeDuration(localVideoPath || localPathFor(v.name));
        } catch (e) { /* no local clips folder configured, or probe failed — card just omits the duration badge */ }
        return {
          name: v.name,
          size: v.size,
          modified: v.modified,
          duration,
          analyzed: segments.length > 0,
          segments,
          fileUrl: fb.fileUrl(v.name),
          downloadUrl: `/api/resources/download?source=${encodeURIComponent(config.get('fbSource'))}&file=${encodeURIComponent('/' + v.name)}`,
        };
      })
    );
    res.json(clips.sort((a, b) => new Date(b.modified) - new Date(a.modified)));
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Wildcard (not :name) — a clip's relative path can include subfolders
// ("Cannon/clip.mp4"), which a plain :name param won't match past the "/".
api.get('/clip/*', requireFbAuth, requireOwnFolder, async (req, res) => {
  const name = decodeURIComponent(req.params[0]);
  const fbVideoUrl = `/api/resources/download?source=${encodeURIComponent(config.get('fbSource'))}&file=${encodeURIComponent('/' + name)}`;
  // Serve from the SSD footage cache when a mirror of this file already
  // exists (from an earlier analysis/thumbnail run) — same bytes, just read
  // off the fast drive instead of FileBrowser streaming them off the HDD.
  // Falls straight back to FileBrowser's own URL otherwise, so anything not
  // yet cached behaves exactly as before.
  let videoUrl = fbVideoUrl;
  let videoPath = null;
  try {
    videoPath = localPathFor(name);
    if (getCachedPathIfReady(videoPath)) {
      videoUrl = `/api/clipsearch/stream/${fb.encodePath(name)}`;
    }
  } catch (e) { /* no local clips folder configured — fall back to FileBrowser */ }

  // Read the sidecar straight off disk when a local clips folder is
  // configured — same reasoning as /clips above (skips a round trip through
  // FileBrowser's own API, and isn't subject to whatever auth quirks that
  // API's download route has for server-to-server Bearer-token calls, which
  // silently came back empty for subfolder clips even though the exact same
  // file downloaded fine via a logged-in browser's cookie session).
  let segments = null;
  if (videoPath) segments = loadSegments(videoPath);
  if (!segments) {
    const sidecarName = sidecarNameFor(name);
    const raw = await fb.tryReadFile(req.fbToken, sidecarName);
    if (raw) {
      try { segments = JSON.parse(raw); } catch (e) { /* leave empty */ }
    }
  }

  res.json({ name, segments: segments || [], videoUrl });
});

// Range-request video streaming straight off the SSD cache mirror — the
// playback equivalent of the thumbnail/analysis cache above. Only reachable
// for files already mirrored (see getCachedPathIfReady); anything else keeps
// going through FileBrowser's own download route instead.
const STREAM_CONTENT_TYPES = {
  '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo', '.webm': 'video/webm', '.ts': 'video/mp2t', '.flv': 'video/x-flv',
};
api.get('/stream/*', requireFbAuth, requireOwnFolder, async (req, res) => {
  const name = decodeURIComponent(req.params[0]);
  let videoPath;
  try {
    videoPath = localPathFor(name);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  const cachedPath = getCachedPathIfReady(videoPath);
  if (!cachedPath) return res.status(404).json({ error: 'Not cached' });

  const stat = fs.statSync(cachedPath);
  const contentType = STREAM_CONTENT_TYPES[path.extname(cachedPath).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;

  if (!range) {
    res.writeHead(200, { 'Content-Length': stat.size, 'Content-Type': contentType, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(cachedPath).pipe(res);
    return;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match) return res.status(416).set('Content-Range', `bytes */${stat.size}`).end();
  const start = match[1] ? parseInt(match[1], 10) : 0;
  const end = match[2] ? parseInt(match[2], 10) : stat.size - 1;
  if (start >= stat.size || end >= stat.size || start > end) {
    return res.status(416).set('Content-Range', `bytes */${stat.size}`).end();
  }
  res.writeHead(206, {
    'Content-Range': `bytes ${start}-${end}/${stat.size}`,
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1,
    'Content-Type': contentType,
  });
  fs.createReadStream(cachedPath, { start, end }).pipe(res);
});

// Renames one segment's label in place. Reads/writes the sidecar directly
// off disk (same as analysis does) rather than through FileBrowser's API —
// keeps a single source of truth for segment edits and avoids a round trip.
const RENAMEABLE_FIELDS = new Set(['label', 'labelPt']);

api.post('/clip/*/rename', requireFbAuth, requireOwnFolder, async (req, res) => {
  const name = decodeURIComponent(req.params[0]);
  const { index, label, field } = req.body || {};
  const targetField = field === undefined ? 'label' : field;
  if (typeof index !== 'number' || typeof label !== 'string' || !RENAMEABLE_FIELDS.has(targetField)) {
    return res.status(400).json({ error: 'index (number), label (string), and an optional field ("label" or "labelPt") are required' });
  }
  let videoPath;
  try {
    videoPath = localPathFor(name);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  const segments = loadSegments(videoPath) || [];
  if (!segments[index]) return res.status(404).json({ error: 'No such segment' });
  segments[index][targetField] = label;
  saveSegments(videoPath, segments);
  res.json({ ok: true });
});

// Marks a stretch of the recording (e.g. a game menu/pause screen) as
// hidden — never edits the actual video file, just flags it in the sidecar
// so the UI can skip past it in the timeline/list/playback. Three actions:
//   - add: a brand-new manually-drawn range becomes its own segment, isMenu
//     true, tagged source:'manual-menu' so "unhide" knows to delete it
//     outright rather than leave a stray "Menu"-labeled segment behind.
//   - toggle: flips isMenu on an existing (usually AI-detected) segment.
//   - remove: deletes a manual-menu segment entirely (the "unhide" for ones
//     created via 'add').
api.post('/clip/*/menu', requireFbAuth, requireOwnFolder, async (req, res) => {
  const name = decodeURIComponent(req.params[0]);
  const { action, start, end, index } = req.body || {};
  let videoPath;
  try {
    videoPath = localPathFor(name);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  const segments = loadSegments(videoPath) || [];

  if (action === 'add') {
    if (typeof start !== 'number' || typeof end !== 'number' || end <= start) {
      return res.status(400).json({ error: 'start and end (seconds, end > start) are required' });
    }
    segments.push({ start, end, label: 'Menu', labelPt: 'Menu', isMenu: true, source: 'manual-menu' });
    segments.sort((a, b) => a.start - b.start);
  } else if (action === 'toggle') {
    if (typeof index !== 'number' || !segments[index]) return res.status(404).json({ error: 'No such segment' });
    segments[index].isMenu = !segments[index].isMenu;
  } else if (action === 'remove') {
    if (typeof index !== 'number' || !segments[index]) return res.status(404).json({ error: 'No such segment' });
    segments.splice(index, 1);
  } else if (action === 'bulkHide') {
    // "Auto-hide menus" checkbox — flips isMenu on every already-labeled
    // segment whose name matches, idempotently (not a toggle), so flipping
    // the checkbox on/off repeatedly can't un-hide something hidden by hand.
    const { indices } = req.body || {};
    if (!Array.isArray(indices)) return res.status(400).json({ error: 'indices (array) is required' });
    indices.forEach((idx) => { if (segments[idx]) segments[idx].isMenu = true; });
  } else {
    return res.status(400).json({ error: 'action must be "add", "toggle", "remove", or "bulkHide"' });
  }

  saveSegments(videoPath, segments);
  res.json({ segments });
});

const baseDir = process.pkg ? path.dirname(process.execPath) : __dirname;
const thumbsDir = path.join(baseDir, 'data', 'thumbnails');
fs.mkdirSync(thumbsDir, { recursive: true });

api.get('/thumbnail/*', requireFbAuth, requireOwnFolder, async (req, res) => {
  const fileName = decodeURIComponent(req.params[0]);
  const t = Math.max(0, parseFloat(req.query.t) || 1);
  let videoPath;
  try {
    videoPath = localPathFor(fileName);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  if (!fs.existsSync(videoPath)) return res.status(404).end();

  const key = crypto.createHash('md5').update(`${fileName}:${t.toFixed(1)}`).digest('hex');
  const thumbPath = path.join(thumbsDir, `${key}.jpg`);
  if (!fs.existsSync(thumbPath)) {
    try {
      const readPath = await getCachedPath(videoPath);
      await ffmpegLib.extractThumbnail(readPath, t, thumbPath);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  }
  res.sendFile(thumbPath);
});

// One shared queue for everything — clicking "Analyze" on a single clip and
// clicking "Analyze All" both just add work to it instead of two separate
// systems that reject each other with "already analyzing X". A single
// worker processes it in order; anything already queued or in progress is
// never added twice.
let queue = []; // [{ name, videoPath }] — pending, not yet started
let current = null; // { name, progress } — the one actively running, or null
let completed = []; // [{ name, status: 'done'|'error'|'cancelled', error? }] since the queue last went empty
let cancelRequested = false;
let processing = false;
let currentProc = null; // the live scene-detect child process, if any — lets stop kill it immediately instead of waiting for it to finish

function localPathFor(fileName) {
  const folder = config.get('clipsFolder');
  if (!folder || !fs.existsSync(folder)) throw new Error('No local clips folder configured — needed to run ffmpeg directly on disk.');
  return path.join(folder, fileName);
}

// Shared by both the single-file endpoint and the batch job below. Reports
// progress through onProgress and exposes the live child process through
// setProc so a stop request can kill it immediately rather than waiting for
// the current clip to finish on its own.
async function analyzeOneFile(videoPath, { onProgress, setProc } = {}) {
  // Scene detection reads the whole file once, then sample-frame extraction
  // seeks into it again for every detected segment (3 seeks each — hundreds
  // for a long recording). Mirroring it to a fast local drive first means
  // all of that seeking lands on the SSD instead of a spinning disk.
  const readPath = await getCachedPath(videoPath);
  const rawSegments = await detectScenes(readPath, () => {}, (proc) => { if (setProc) setProc(proc); });
  if (setProc) setProc(null);
  const apiKey = config.get('openrouterApiKey');
  const model = config.get('openrouterModel') || 'google/gemini-3.5-flash-lite';
  const os = require('os');
  const tmpBase = path.join(os.tmpdir(), 'clip-server', path.basename(videoPath, path.extname(videoPath)));

  // Each segment's frame-grab + labeling call is independent of every other
  // one, but used to run one at a time — for a long recording with 80+
  // detected cuts that's 80+ sequential OpenRouter round trips (seconds
  // each), almost all of it spent waiting on network latency rather than
  // doing anything CPU/disk-bound. A small worker pool overlaps those waits
  // instead, cutting wall-clock time roughly by the pool size.
  const LABEL_CONCURRENCY = 5;
  const segments = new Array(rawSegments.length);
  let completed = 0;
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const i = nextIndex++;
      if (i >= rawSegments.length) return;
      const seg = rawSegments[i];
      let label = `Clip ${i + 1}`;
      let description = '';
      let labelPt = '';
      let descriptionPt = '';
      if (apiKey) {
        try {
          const frameDir = path.join(tmpBase, `seg_${i}`);
          const frames = await ffmpegLib.extractSampleFrames(readPath, seg.start, seg.end, frameDir, 3);
          const result = await labelSegment(apiKey, model, frames);
          label = result.label;
          description = result.description;
          labelPt = result.labelPt;
          descriptionPt = result.descriptionPt;
          fs.rmSync(frameDir, { recursive: true, force: true });
        } catch (e) {
          label = `Clip ${i + 1} (labeling failed)`;
          description = String(e.message || e);
        }
      }
      segments[i] = { start: seg.start, end: seg.end, label, description, labelPt, descriptionPt };
      completed++;
      if (onProgress) onProgress({ current: completed, total: rawSegments.length });
    }
  }

  await Promise.all(Array.from({ length: Math.min(LABEL_CONCURRENCY, rawSegments.length) }, worker));
  // Scene-cut detection has no sense of "same moment" — a continuous chase
  // can land as a dozen few-second slivers that the AI then labels almost
  // identically. Collapse those before saving so the clip list isn't a wall
  // of near-duplicate tiny entries.
  const merged = mergeSimilarSegments(segments);
  saveSegments(videoPath, merged);
  return merged;
}

function isQueuedOrCurrent(name) {
  return (current && current.name === name) || queue.some((q) => q.name === name);
}

// The one worker. Starts itself whenever enqueue() adds to an idle queue,
// and keeps going — whether that's one clip from the single "Analyze"
// button or a hundred from "Analyze All" — until the queue is empty or a
// stop request cancels everything, entirely independent of any browser
// being open to watch it (same as a Scheduled Task keeps running after you
// log off).
async function processQueue() {
  processing = true;
  while (queue.length && !cancelRequested) {
    const item = queue.shift();
    current = { name: item.name, progress: null };
    console.log(`[analyze] starting: ${item.name}`);
    try {
      const segments = await analyzeOneFile(item.videoPath, {
        onProgress: (p) => { current.progress = p; },
        setProc: (proc) => { currentProc = proc; },
      });
      completed.push({ name: item.name, status: 'done' });
      console.log(`[analyze] done: ${item.name} — ${segments.length} segments`);
    } catch (e) {
      const cancelled = cancelRequested;
      completed.push({ name: item.name, status: cancelled ? 'cancelled' : 'error', error: cancelled ? undefined : e.message });
      console.error(`[analyze] ${cancelled ? 'cancelled' : 'failed'}: ${item.name}`, e);
    }
    current = null;
  }
  if (cancelRequested) {
    for (const item of queue) completed.push({ name: item.name, status: 'cancelled' });
    queue = [];
  }
  processing = false;
  cancelRequested = false;
}

// Returns only the names actually added (skips anything already queued or
// currently running) and kicks off the worker if it's sitting idle.
function enqueue(items) {
  const added = [];
  for (const item of items) {
    if (isQueuedOrCurrent(item.name)) continue;
    queue.push(item);
    added.push(item.name);
  }
  if (added.length && !processing) processQueue();
  return added;
}

// Stops everything — the in-progress clip (killed immediately, not waited
// out) and every clip still waiting in the queue. There's deliberately no
// "stop just this one" — a queue with one worker doesn't have a clean way
// to skip an item without either waiting for it or killing it, and killing
// it is exactly what "stop" already does.
// Registered before the /analyze/* wildcard below — Express matches routes
// in registration order, and * would otherwise swallow a POST to this exact
// path too (capturing "stop" as if it were a filename).
api.post('/analyze/stop', requireFbAuth, (req, res) => {
  if (!req.fbIsAdmin) return res.status(403).json({ error: 'FileBrowser admin required' });
  if (!current && !queue.length) return res.json({ stopped: false });
  cancelRequested = true;
  if (currentProc) {
    console.log('[analyze] killing in-progress scene detection to stop immediately');
    currentProc.kill();
    currentProc = null;
  }
  res.json({ stopped: true });
});

// Scene detection + per-segment AI labeling easily takes minutes for a real
// video — holding one HTTP request open until it's all done guarantees a
// Cloudflare 524 (its ~100s timeout) on anything but a trivially short clip,
// even though the analysis itself would have finished fine. So this just
// enqueues and returns immediately (202); the browser polls /analyze/status
// for progress/completion instead of waiting on a single long response.
api.post('/analyze/*', requireFbAuth, requireOwnFolder, async (req, res) => {
  const fileName = decodeURIComponent(req.params[0]);
  let videoPath;
  try {
    videoPath = localPathFor(fileName);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  if (!fs.existsSync(videoPath)) return res.status(404).json({ error: `${fileName} not found at ${videoPath}` });

  const added = enqueue([{ name: fileName, videoPath }]);
  res.status(202).json({ fileName, queued: added.length > 0 });
});

api.post('/analyze-all', requireFbAuth, async (req, res) => {
  if (!req.fbIsAdmin) return res.status(403).json({ error: 'FileBrowser admin required' });

  let files;
  try {
    files = await fb.listRoot(req.fbToken);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
  const videos = files.filter((f) => VIDEO_EXTS.has(path.extname(f.name).toLowerCase()));
  const sidecarNames = new Set(files.filter((f) => f.name.endsWith('.segments.json')).map((f) => f.name));
  const todo = videos.filter((v) => !sidecarNames.has(sidecarNameFor(v.name)));

  if (!todo.length) return res.status(200).json({ total: 0, message: 'Every clip is already analyzed.' });

  const items = [];
  for (const v of todo) {
    try {
      items.push({ name: v.name, videoPath: localPathFor(v.name) });
    } catch (e) { /* no local clips folder configured — skip, nothing else to do */ }
  }

  const added = enqueue(items);
  res.status(202).json({ total: items.length, added: added.length });
});

// Both bulk admin jobs below loop over every clip in the library and used to
// hold the HTTP request open until completely done — fine on a small
// library, but on a large one (minutes of work) that comfortably exceeds
// Cloudflare's ~100s tunnel timeout, which kills the connection with a 524
// even though the work is still running fine server-side. Same fix as the
// analyze queue already uses: kick the job off in the background, return
// immediately, and let the client poll a status endpoint for progress.
let translateJob = null; // { running, processed, total, updated, failed, skipped }
let mergeJob = null; // { running, processed, total, updated, failed, skipped, segmentsRemoved }

// Backfills Portuguese label/description onto clips that were analyzed
// before bilingual labeling existed, without re-running scene detection or
// AI vision labeling — just a cheap text-only translation of what's already
// in each sidecar file.
api.post('/translate-existing', requireFbAuth, async (req, res) => {
  if (!req.fbIsAdmin) return res.status(403).json({ error: 'FileBrowser admin required' });
  if (translateJob && translateJob.running) return res.status(409).json({ error: 'A translation job is already running.' });

  const apiKey = config.get('openrouterApiKey');
  const model = config.get('openrouterModel') || 'google/gemini-3.5-flash-lite';
  if (!apiKey) return res.status(400).json({ error: 'No OpenRouter API key set.' });

  let files;
  try {
    files = await fb.listRoot(req.fbToken);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
  const videos = files.filter((f) => VIDEO_EXTS.has(path.extname(f.name).toLowerCase()));
  const sidecarNames = new Set(files.filter((f) => f.name.endsWith('.segments.json')).map((f) => f.name));

  translateJob = { running: true, processed: 0, total: videos.length, updated: 0, failed: 0, skipped: 0 };
  res.status(202).json({ started: true });

  (async () => {
    const job = translateJob;
    for (const v of videos) {
      job.processed++;
      const sidecarName = sidecarNameFor(v.name);
      if (!sidecarNames.has(sidecarName)) continue;

      let segments;
      try {
        segments = JSON.parse(await fb.readFile(req.fbToken, sidecarName));
      } catch (e) {
        job.failed++;
        continue;
      }
      if (!segments.length || !segments.some((s) => s.label && !s.labelPt)) {
        job.skipped++;
        continue;
      }

      try {
        const videoPath = localPathFor(v.name);
        // Large clips translate in chunks (see translateSegments) — save
        // after every chunk so a late chunk's failure doesn't lose earlier ones.
        await translateSegments(apiKey, model, segments, (partial) => saveSegments(videoPath, partial));
        job.updated++;
        console.log(`[translate] updated ${v.name}`);
      } catch (e) {
        job.failed++;
        console.error(`[translate] failed for ${v.name}:`, e);
      }
    }
    job.running = false;
  })();
});

api.get('/translate-existing/status', requireFbAuth, (req, res) => {
  if (!req.fbIsAdmin) return res.status(403).json({ error: 'FileBrowser admin required' });
  res.json(translateJob || { running: false });
});

// Retroactively collapses already-analyzed clips' near-duplicate adjacent
// segments (see mergeSimilarSegments) — pure text heuristic, no AI call, so
// this is much faster than translate-existing above, but still loops over
// every clip and can take a while on a very large library.
api.post('/merge-similar', requireFbAuth, async (req, res) => {
  if (!req.fbIsAdmin) return res.status(403).json({ error: 'FileBrowser admin required' });
  if (mergeJob && mergeJob.running) return res.status(409).json({ error: 'A merge job is already running.' });

  let files;
  try {
    files = await fb.listRoot(req.fbToken);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
  const videos = files.filter((f) => VIDEO_EXTS.has(path.extname(f.name).toLowerCase()));
  const sidecarNames = new Set(files.filter((f) => f.name.endsWith('.segments.json')).map((f) => f.name));

  mergeJob = { running: true, processed: 0, total: videos.length, updated: 0, failed: 0, skipped: 0, segmentsRemoved: 0 };
  res.status(202).json({ started: true });

  (async () => {
    const job = mergeJob;
    for (const v of videos) {
      job.processed++;
      const sidecarName = sidecarNameFor(v.name);
      if (!sidecarNames.has(sidecarName)) continue;

      let segments;
      try {
        segments = JSON.parse(await fb.readFile(req.fbToken, sidecarName));
      } catch (e) {
        job.failed++;
        continue;
      }

      const merged = mergeSimilarSegments(segments);
      if (merged.length >= segments.length) {
        job.skipped++;
        continue;
      }

      try {
        const videoPath = localPathFor(v.name);
        saveSegments(videoPath, merged);
        job.segmentsRemoved += segments.length - merged.length;
        job.updated++;
        console.log(`[merge] ${v.name}: ${segments.length} -> ${merged.length} segments`);
      } catch (e) {
        job.failed++;
        console.error(`[merge] failed for ${v.name}:`, e);
      }
    }
    job.running = false;
  })();
});

api.get('/merge-similar/status', requireFbAuth, (req, res) => {
  if (!req.fbIsAdmin) return res.status(403).json({ error: 'FileBrowser admin required' });
  res.json(mergeJob || { running: false });
});

api.get('/analyze/status', requireFbAuth, (req, res) => {
  const root = userRootFor(req);
  if (!root) {
    return res.json({ current, queue: queue.map((q) => q.name), completed });
  }
  // A restricted user only sees their own folder's activity in the shared
  // queue — otherwise another user's filenames would leak through here even
  // though every other endpoint keeps them walled off.
  const mine = (name) => name.startsWith(root);
  res.json({
    current: current && mine(current.name) ? current : null,
    queue: queue.filter((q) => mine(q.name)).map((q) => q.name),
    completed: completed.filter((c) => mine(c.name)),
  });
});

// Fast lossless trim (stream-copy, no re-encode) into the same folder's
// "exports" subdir — FileBrowser already sees that folder, so the exported
// clip shows up there immediately, no separate pickup step needed.
api.post('/export/*', requireFbAuth, requireOwnFolder, async (req, res) => {
  const fileName = decodeURIComponent(req.params[0]);
  const { start, end, label } = req.body || {};
  if (typeof start !== 'number' || typeof end !== 'number' || end <= start) {
    return res.status(400).json({ error: 'start and end (seconds, end > start) are required' });
  }
  let videoPath;
  try {
    videoPath = localPathFor(fileName);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  if (!fs.existsSync(videoPath)) return res.status(404).json({ error: `${fileName} not found` });

  const safeName = String(label || 'clip').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 100) || 'clip';
  const outDir = path.join(path.dirname(videoPath), 'exports');
  const outPath = path.join(outDir, `${safeName}.mp4`);
  try {
    await ffmpegLib.exportClip(videoPath, start, end, outPath);
    res.json({
      fileName: path.basename(outPath),
      downloadUrl: `/api/resources/download?source=${encodeURIComponent(config.get('fbSource'))}&file=${encodeURIComponent('/exports/' + path.basename(outPath))}`,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Flattens every analyzed clip's segments into one searchable pool for
// transcript matching — same local-sidecar-read approach as /clips above,
// scoped to the requesting user's own root the same way.
async function buildSegmentPool(req) {
  const files = await fb.listRoot(req.fbToken);
  const root = userRootFor(req);
  let videos = files.filter((f) => VIDEO_EXTS.has(path.extname(f.name).toLowerCase()));
  if (root) videos = videos.filter((f) => f.name.startsWith(root));

  const pool = [];
  for (const v of videos) {
    let videoPath;
    try {
      videoPath = localPathFor(v.name);
    } catch (e) {
      continue; // no local clips folder configured
    }
    const segments = loadSegments(videoPath) || [];
    for (const seg of segments) {
      if (seg.isMenu) continue;
      pool.push({ name: v.name, videoPath, start: seg.start, end: seg.end, label: seg.label || '', description: seg.description || '' });
    }
  }
  return pool;
}

// Same pool as buildSegmentPool above, but walks the local clips folder
// directly on disk instead of going through FileBrowser's API — used by the
// script-auth /timeline/auto endpoint below, which has no FileBrowser token
// to call fb.listRoot() with.
function buildSegmentPoolFromDisk(root) {
  if (!root || !fs.existsSync(root)) throw new Error('No local clips folder configured.');
  const pool = [];
  function walk(dir, relDir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (VIDEO_EXTS.has(path.extname(entry.name).toLowerCase())) {
        const segments = loadSegments(full) || [];
        for (const seg of segments) {
          if (seg.isMenu) continue;
          pool.push({ name: rel, videoPath: full, start: seg.start, end: seg.end, label: seg.label || '', description: seg.description || '' });
        }
      }
    }
  }
  walk(root, '');
  return pool;
}

// Headless, one-shot version of match + export for an external script (a
// Premiere ExtendScript panel, a DaVinci Resolve Python script) to call
// directly — no browser session, no human review step in between. Give it a
// transcript, get back the FCPXML timeline ready to import.
api.post('/timeline/auto', requireScriptApiKey, async (req, res) => {
  const transcript = String(req.body?.transcript || '');
  const beats = splitIntoBeats(transcript);
  if (!beats.length) return res.status(400).json({ error: 'transcript must contain at least one non-empty paragraph' });

  const apiKey = config.get('openrouterApiKey');
  const model = config.get('openrouterModel') || 'google/gemini-3.5-flash-lite';
  if (!apiKey) return res.status(400).json({ error: 'No OpenRouter API key configured.' });

  let pool;
  try {
    pool = buildSegmentPoolFromDisk(config.get('clipsFolder'));
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  if (!pool.length) return res.status(400).json({ error: 'No analyzed clips found — run clip analysis first.' });

  let indices;
  try {
    indices = await matchBeatsToSegments(apiKey, model, beats, pool);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }

  const matched = indices.map((idx) => (idx === null ? null : pool[idx])).filter(Boolean);
  if (!matched.length) return res.status(422).json({ error: 'No beats matched any clip in the library.' });

  const resolved = [];
  for (const m of matched) {
    let sourceDuration = null;
    try {
      sourceDuration = await cachedProbeDuration(m.videoPath);
    } catch (e) { /* fall back to using `end` as the asset duration */ }
    resolved.push({ videoPath: m.videoPath, start: m.start, end: m.end, label: m.label, sourceDuration });
  }

  const fps = Number(req.body?.fps) || 30;
  const xml = buildFcpxml(resolved, { fps, projectName: req.body?.projectName || 'AI Timeline' });
  res.set('Content-Type', 'application/xml');
  res.set('Content-Disposition', 'attachment; filename="ai-timeline.fcpxml"');
  res.send(xml);
});

// Transcript -> timeline matching. Splits the transcript into one beat per
// non-empty line, sends the whole library's labeled segments as a catalog
// to the configured OpenRouter model, and gets back a best-fit segment (or
// null) per beat. Returns the match data only — no clips are exported or
// rendered here; that only happens on /timeline/export.
api.post('/timeline/match', requireFbAuth, async (req, res) => {
  const transcript = String(req.body?.transcript || '');
  const beats = splitIntoBeats(transcript);
  if (!beats.length) return res.status(400).json({ error: 'transcript must contain at least one non-empty paragraph' });

  const apiKey = config.get('openrouterApiKey');
  const model = config.get('openrouterModel') || 'google/gemini-3.5-flash-lite';
  if (!apiKey) return res.status(400).json({ error: 'No OpenRouter API key configured.' });

  let pool;
  try {
    pool = await buildSegmentPool(req);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
  if (!pool.length) return res.status(400).json({ error: 'No analyzed clips found — run clip analysis first.' });

  try {
    const indices = await matchBeatsToSegments(apiKey, model, beats, pool);
    const results = beats.map((text, i) => {
      const idx = indices[i];
      const m = idx === null ? null : pool[idx];
      return {
        text,
        match: m ? { name: m.name, start: m.start, end: m.end, label: m.label, description: m.description } : null,
      };
    });
    res.json({ beats: results });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Converts a confirmed list of timeline items (clip name + in/out points,
// already reviewed/edited by the user client-side) into an FCPXML file that
// imports as a real, editable timeline in Premiere Pro or DaVinci Resolve —
// referencing the original source files, no re-encoding.
api.post('/timeline/export', requireFbAuth, async (req, res) => {
  const items = req.body?.items;
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'items (non-empty array) is required' });

  const resolved = [];
  for (const item of items) {
    const { name, start, end, label } = item || {};
    if (typeof name !== 'string' || typeof start !== 'number' || typeof end !== 'number' || end <= start) {
      return res.status(400).json({ error: 'Each item needs name (string), start/end (numbers, end > start)' });
    }
    if (!isWithinOwnFolder(req, name)) {
      return res.status(403).json({ error: `Not allowed to use clip "${name}".` });
    }
    let videoPath;
    try {
      videoPath = localPathFor(name);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    let sourceDuration = null;
    try {
      sourceDuration = await cachedProbeDuration(videoPath);
    } catch (e) { /* fall back to using `end` as the asset duration */ }
    resolved.push({ videoPath, start, end, label, sourceDuration });
  }

  const fps = Number(req.body?.fps) || 30;
  const xml = buildFcpxml(resolved, { fps, projectName: req.body?.projectName || 'AI Timeline' });
  res.set('Content-Type', 'application/xml');
  res.set('Content-Disposition', 'attachment; filename="ai-timeline.fcpxml"');
  res.send(xml);
});

app.use('/api/clipsearch', api);

// ---- Intercept "open a video file" navigation with our own watch page ----
// FileBrowser normally opens its own in-app preview for /files/<source>/<path>;
// for video files we take over that exact URL instead, so clicking a clip in
// FileBrowser goes straight to video + AI-labeled scene list, not FileBrowser's
// own preview pane.

app.get('/files/:source/*', noCache, (req, res, next) => {
  const name = req.params[0];
  if (!name || !VIDEO_EXTS.has(path.extname(name).toLowerCase())) return next();
  res.sendFile(path.join(publicDir, 'watch.html'));
});

// ---- Reverse proxy to the real FileBrowser Quantum, same origin ----

const fbTarget = config.get('fbBaseUrl');

// Streaming proxy: untouched passthrough, used for FileBrowser's own API
// (including large video downloads/range-requests — must never be buffered).
// Mounted at root (not app.use('/api', ...)) — Express strips the mount path
// from req.url for path-mounted middleware, which would forward requests to
// FileBrowser missing their /api prefix. pathFilter sees the untouched url.
// changeOrigin is deliberately OFF: FileBrowser Quantum derives its session
// cookie's Domain from whatever Host header it sees on the request. With
// changeOrigin:true that header gets rewritten to the target's own host
// (localhost:8765), so behind a reverse proxy/tunnel with a different public
// hostname, Quantum issues the cookie for "localhost" — which the browser,
// actually sitting on the real hostname, never sends back. Every request
// after login then looks unauthenticated (401), including through the
// Cloudflare tunnel. Leaving the original Host header intact lets Quantum
// set the cookie for whatever hostname the browser is really using.
const streamingProxy = createProxyMiddleware({
  target: fbTarget,
  changeOrigin: false,
  ws: true,
  pathFilter: ['/api', '/public', '/webdav'],
});

// Uploads go straight at FileBrowser Quantum's own /api/resources (POST),
// not through our own /api/clipsearch routes — the client app talks to it
// directly so large files stream straight through the proxy below instead
// of being buffered by us. That means gating who's allowed to upload has to
// happen here, before the raw proxy, rather than in the api router above.
// Editors (non-admin, non-restricted) get full read/export/download access
// everywhere else but are blocked from this one endpoint.
app.post('/api/resources', requireFbAuth, (req, res, next) => {
  if (!canUpload(req)) return res.status(403).json({ error: 'Your account can view and download clips, but not upload them. Ask an admin.' });
  next();
}, streamingProxy);

app.use(streamingProxy);

// HTML proxy: buffers only the SPA shell/static-asset responses (never video
// bytes, which always go through /api above) so we can inject a link into them.
const htmlProxy = createProxyMiddleware({
  target: fbTarget,
  changeOrigin: false, // see streamingProxy above — same cookie-domain reason
  selfHandleResponse: true,
  on: {
    proxyRes: responseInterceptor(async (buffer, proxyRes) => {
      const contentType = proxyRes.headers['content-type'] || '';
      if (!contentType.includes('text/html')) return buffer;
      let html = buffer.toString('utf8');
      // FileBrowser's CSP blocks any inline <script> without a matching nonce
      // (it issues a fresh one per request) — without this our injected script
      // is silently dropped by the browser and nothing we add ever runs.
      const cspHeader = proxyRes.headers['content-security-policy'] || '';
      const nonceMatch = cspHeader.match(/'nonce-([^']+)'/);
      const nonceAttr = nonceMatch ? ` nonce="${nonceMatch[1]}"` : '';
      // FileBrowser's file clicks call preventDefault() and navigate via Vue
      // Router client-side (no real HTTP request), so our /files/:source/*
      // interception on the server never sees it. Detect that SPA navigation
      // and force a real page load so the request actually reaches our server.
      const redirectScript = `<script${nonceAttr}>(function(){
        var VIDEO_EXTS=['.mp4','.mkv','.mov','.avi','.ts','.flv','.webm'];
        function videoHref(href){
          var m=(href||'').match(/^\\/files\\/[^/]+\\/(.+)$/);
          if(!m) return false;
          var name=decodeURIComponent(m[1]).toLowerCase();
          return VIDEO_EXTS.some(function(ext){return name.endsWith(ext);});
        }
        function isVideoPath(p){ return videoHref(p); }
        function maybeRedirect(){ if(isVideoPath(location.pathname)) location.reload(); }
        var origPush=history.pushState, origReplace=history.replaceState;
        history.pushState=function(){origPush.apply(this,arguments);setTimeout(maybeRedirect,0);};
        history.replaceState=function(){origReplace.apply(this,arguments);setTimeout(maybeRedirect,0);};
        window.addEventListener('popstate',maybeRedirect);
        var lastPath=location.pathname;
        setInterval(function(){
          if(location.pathname!==lastPath){ lastPath=location.pathname; maybeRedirect(); }
        }, 200);
        // FileBrowser's default "popup preview" never changes the route at all —
        // it's a modal overlay toggled by Vue state, not navigation. So catch the
        // click itself, in the CAPTURE phase (before FileBrowser's own bubble-phase
        // handler runs), and take over navigation directly.
        document.addEventListener('click', function(e){
          var a = e.target.closest && e.target.closest('a[href]');
          if(!a) return;
          var href = a.getAttribute('href');
          // Same problem as the popup preview: our sidebar link (/search) and
          // any /search/* link aren't routes FileBrowser's own router knows,
          // so Vue swallows the click without navigating anywhere at all.
          var isOurs = href === '/search' || (href || '').indexOf('/search/') === 0 || (href || '').indexOf('/search?') === 0;
          if(!videoHref(href) && !isOurs) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          location.href = a.getAttribute('href');
        }, true);
        // FileBrowser's own search box only searches its file index, which
        // has no idea about our AI-generated segment labels. Rather than
        // leaving Quantum's UI, we show a dropdown of clip/segment matches
        // right under its own search box, styled with its own CSS variables
        // so it reads as a native part of the app instead of a bolted-on page.
        var clipsCache = null, clipsPromise = null;
        function getClips(){
          if(clipsCache) return Promise.resolve(clipsCache);
          if(!clipsPromise){
            clipsPromise = fetch('/api/clipsearch/clips', { credentials: 'include' })
              .then(function(r){ return r.ok ? r.json() : []; })
              .then(function(data){ clipsCache = data; return data; })
              .catch(function(){ return []; });
          }
          return clipsPromise;
        }
        function matchClips(clips, query){
          var q = query.toLowerCase();
          var out = [];
          clips.forEach(function(clip){
            if(clip.name.toLowerCase().indexOf(q) !== -1){ out.push({ clip: clip, segment: null }); return; }
            var seg = (clip.segments || []).find(function(s){
              return (s.label && s.label.toLowerCase().indexOf(q) !== -1) ||
                     (s.description && s.description.toLowerCase().indexOf(q) !== -1);
            });
            if(seg) out.push({ clip: clip, segment: seg });
          });
          return out.slice(0, 8);
        }
        function fmtTime(s){
          if(s == null || isNaN(s)) return '';
          var m = Math.floor(s / 60), sec = Math.floor(s % 60);
          return m + ':' + String(sec).padStart(2, '0');
        }
        var dropdownEl = null;
        function closeDropdown(){ if(dropdownEl){ dropdownEl.remove(); dropdownEl = null; } }
        function escapeHtml(str){
          return String(str).replace(/[&<>"']/g, function(c){
            return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c];
          });
        }
        // Quantum's own search lives inside a modal/panel (the bordered box
        // with the "X" and filter row in the screenshot). Floating our
        // dropdown on document.body with manual viewport math put it outside
        // that panel, overlapping Quantum's own "Search / Show" filter row
        // below it. Instead we find that panel and become part of it: same
        // width, flush against its bottom edge, same corner radius.
        function findPanel(inputEl){
          var inputRect = inputEl.getBoundingClientRect();
          var node = inputEl.parentElement;
          for(var i = 0; i < 8 && node && node !== document.body; i++){
            var r = node.getBoundingClientRect();
            if(r.height > inputRect.height * 2.5 && r.width >= inputRect.width * 0.9) return node;
            node = node.parentElement;
          }
          return inputEl.parentElement;
        }
        function openDropdown(inputEl, results, query){
          closeDropdown();
          var panel = findPanel(inputEl);
          var panelStyle = window.getComputedStyle(panel);
          if(panelStyle.position === 'static') panel.style.position = 'relative';

          dropdownEl = document.createElement('div');
          dropdownEl.style.cssText = 'position:absolute;z-index:9999;max-height:360px;overflow-y:auto;'
            + 'left:0;right:0;'
            + 'background:var(--surfacePrimary,#20292F);color:var(--textPrimary,#fff);'
            + 'border-top:1px solid var(--divider,rgba(255,255,255,.12));'
            + 'border-radius:0 0 8px 8px;'
            + 'box-shadow:0 8px 20px rgba(0,0,0,.3);font-size:13px;';
          var panelRect = panel.getBoundingClientRect();
          var inputRect = inputEl.getBoundingClientRect();
          dropdownEl.style.top = (inputRect.bottom - panelRect.top) + 'px';

          if(!results.length){
            dropdownEl.innerHTML = '<div style="padding:12px;color:var(--textSecondary,#999);">No clips match "' + escapeHtml(query) + '"</div>';
          } else {
            dropdownEl.innerHTML = results.map(function(r){
              var clip = r.clip, seg = r.segment;
              var href = seg ? (clip.fileUrl + '?t=' + seg.start) : clip.fileUrl;
              var subtitle = seg
                ? escapeHtml(seg.label) + ' &middot; ' + fmtTime(seg.start)
                : (clip.analyzed ? clip.segments.length + ' segments' : 'not analyzed');
              return '<a href="' + href + '" data-dropdown-link="1" style="display:block;padding:8px 12px;'
                + 'color:inherit;text-decoration:none;border-bottom:1px solid var(--divider,rgba(255,255,255,.08));">'
                + '<div style="font-weight:500;">' + escapeHtml(clip.name) + '</div>'
                + '<div style="color:var(--textSecondary,#999);font-size:11.5px;margin-top:2px;">' + subtitle + '</div>'
                + '</a>';
            }).join('')
            + '<a href="/search?q=' + encodeURIComponent(query) + '" data-dropdown-link="1" style="display:block;padding:8px 12px;'
            + 'color:var(--blue,#2196f3);text-decoration:none;font-size:12px;">See all results &rarr;</a>';
          }
          panel.appendChild(dropdownEl);
        }
        var debounceTimer = null;
        document.addEventListener('input', function(e){
          var el = e.target;
          if(!el || !el.tagName || el.tagName.toLowerCase() !== 'input') return;
          var placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
          if(placeholder.indexOf('search') === -1) return;
          clearTimeout(debounceTimer);
          var query = el.value.trim();
          if(!query){ closeDropdown(); return; }
          debounceTimer = setTimeout(function(){
            getClips().then(function(clips){
              openDropdown(el, matchClips(clips, query), query);
            });
          }, 200);
        }, true);
        document.addEventListener('keydown', function(e){
          if(e.key === 'Escape'){ closeDropdown(); return; }
          if(e.key !== 'Enter') return;
          var el = e.target;
          if(!el || !el.tagName || el.tagName.toLowerCase() !== 'input') return;
          var placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
          if(placeholder.indexOf('search') === -1) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          location.href = '/search?q=' + encodeURIComponent(el.value || '');
        }, true);
        document.addEventListener('mousedown', function(e){
          if(dropdownEl && dropdownEl.contains(e.target)) return;
          var el = e.target;
          var placeholder = (el.getAttribute && el.getAttribute('placeholder') || '').toLowerCase();
          if(placeholder.indexOf('search') !== -1) return;
          closeDropdown();
        });
      })();</script>`;
      html = html.includes('</body>') ? html.replace('</body>', `${redirectScript}</body>`) : html + redirectScript;
      return html;
    }),
  },
});
app.use('/', htmlProxy);

const port = config.get('port');
const server = app.listen(port, () => {
  console.log(`[server] One entry point for everything: http://localhost:${port}`);
  console.log(`[server] FileBrowser Quantum proxied from ${fbTarget} (source: "${config.get('fbSource')}")`);
  console.log(`[server] Clip search tool at http://localhost:${port}/search`);
});
server.on('upgrade', streamingProxy.upgrade);
startAutoUpdateChecks();
