// Mirrors source footage onto a fast local drive (an SSD) before ffmpeg/
// python touch it, so the many small seeks that analysis and thumbnail
// generation do (hundreds of them per long recording) land on the SSD
// instead of bouncing a spinning disk's heads around. The one-time copy
// itself is a single sequential read, so it costs no more than reading the
// file once already did — everything after that first read is fast.
//
// No-op (returns the original path untouched) when no cache folder is
// configured, so this is purely opt-in.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./serverConfig');

const inflight = new Map(); // cachedPath -> in-progress copy promise

function cacheDir() {
  const dir = config.get('cacheFolder');
  return dir && dir.trim() ? dir.trim() : null;
}

function maxBytes() {
  const gb = Number(config.get('cacheMaxGB')) || 100;
  return gb * 1024 * 1024 * 1024;
}

function keyFor(videoPath, stat) {
  return crypto.createHash('md5').update(`${videoPath}:${stat.size}:${stat.mtimeMs}`).digest('hex');
}

function evictIfNeeded(dir, justWrotePath) {
  let entries;
  try {
    entries = fs.readdirSync(dir)
      .filter((f) => !f.endsWith('.part'))
      .map((f) => {
        const p = path.join(dir, f);
        const st = fs.statSync(p);
        return { p, size: st.size, atime: st.atimeMs || st.mtimeMs };
      });
  } catch (e) {
    return;
  }
  let total = entries.reduce((sum, e) => sum + e.size, 0);
  const budget = maxBytes();
  if (total <= budget) return;

  // Oldest-accessed first, but never evict the file we just finished writing.
  entries.sort((a, b) => a.atime - b.atime);
  for (const e of entries) {
    if (total <= budget) break;
    if (e.p === justWrotePath) continue;
    try {
      fs.unlinkSync(e.p);
      total -= e.size;
    } catch (err) { /* already gone — fine */ }
  }
}

// Touch the file's atime so the LRU eviction above knows it was recently used.
function touch(p) {
  try {
    const now = new Date();
    fs.utimesSync(p, now, now);
  } catch (e) { /* non-fatal */ }
}

// Returns a path ffmpeg/python should read from: the original path if no
// cache is configured (or the source is already small/unreachable), or a
// local SSD copy — copying it there first if this is the first time it's
// needed. Safe to call concurrently for the same file.
async function getCachedPath(videoPath) {
  const dir = cacheDir();
  if (!dir) return videoPath;

  let stat;
  try {
    stat = fs.statSync(videoPath);
  } catch (e) {
    return videoPath; // source unreadable — let the caller's own fs check surface the error
  }

  const key = keyFor(videoPath, stat);
  const ext = path.extname(videoPath);
  const cachedPath = path.join(dir, `${key}${ext}`);

  if (fs.existsSync(cachedPath)) {
    const cStat = fs.statSync(cachedPath);
    if (cStat.size === stat.size) {
      touch(cachedPath);
      return cachedPath;
    }
  }

  if (inflight.has(cachedPath)) return inflight.get(cachedPath);

  const promise = (async () => {
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${cachedPath}.part`;
    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(videoPath);
      const ws = fs.createWriteStream(tmpPath);
      rs.on('error', reject);
      ws.on('error', reject);
      ws.on('finish', resolve);
      rs.pipe(ws);
    });
    fs.renameSync(tmpPath, cachedPath);
    evictIfNeeded(dir, cachedPath);
    return cachedPath;
  })();

  inflight.set(cachedPath, promise);
  try {
    return await promise;
  } finally {
    inflight.delete(cachedPath);
  }
}

// Non-blocking check: returns the cached path if a mirror already exists for
// this file (so playback can read it straight away), or null if it hasn't
// been cached yet — never triggers a copy itself, so a request for video
// bytes is never stuck waiting on a multi-GB mirror to finish.
function getCachedPathIfReady(videoPath) {
  const dir = cacheDir();
  if (!dir) return null;
  let stat;
  try {
    stat = fs.statSync(videoPath);
  } catch (e) {
    return null;
  }
  const key = keyFor(videoPath, stat);
  const ext = path.extname(videoPath);
  const cachedPath = path.join(dir, `${key}${ext}`);
  if (!fs.existsSync(cachedPath)) return null;
  const cStat = fs.statSync(cachedPath);
  if (cStat.size !== stat.size) return null;
  touch(cachedPath);
  return cachedPath;
}

module.exports = { getCachedPath, getCachedPathIfReady };
