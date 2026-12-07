let allClips = [];

function fmtTime(s) {
  if (s == null || isNaN(s)) return '--:--';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}
function fmtSize(bytes) {
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / (1024 ** 2)).toFixed(0)} MB`;
}
// A nested clip name ("Cannon/clip.mp4") must keep its literal "/" as a
// path separator — encodeURIComponent on the whole string would escape it
// to %2F and break routing, so each segment is encoded on its own.
function encodePath(name) {
  return name.split('/').map(encodeURIComponent).join('/');
}
function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, credentials: 'include', headers: { 'Content-Type': 'application/json', ...opts.headers } });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Request failed (${res.status})`);
  }
  return res.json();
}

// getLanguage/setLanguage/segLabel/segDescription/t/applyStaticI18n all come
// from i18n.js (shared with watch.js, loaded first in index.html).

const languageSelect = document.getElementById('languageSelect');
languageSelect.value = getLanguage();
languageSelect.addEventListener('change', () => {
  setLanguage(languageSelect.value);
  applyStaticI18n(); // the whole page's static text, not just clip content
  renderClips();
});

async function init() {
  applyStaticI18n();
  document.getElementById('fbLink').href = '/files/';
  document.getElementById('fbLink').classList.remove('hidden');
  try {
    const whoami = await api('/api/clipsearch/me');
    document.getElementById('whoamiText').textContent = `${whoami.username}${whoami.admin ? t('admin.suffix') : ''}`;
    document.getElementById('mainView').classList.remove('hidden');
    document.getElementById('uploadBtn').classList.toggle('hidden', !whoami.canUpload);
    if (whoami.admin) {
      document.getElementById('analyzeAllBtn').classList.remove('hidden');
      document.getElementById('settingsBtn').classList.remove('hidden');
    }
    // FileBrowser's own top search box can't see our AI-generated segment
    // labels, so it redirects here with ?q=... instead of searching itself.
    const q = new URLSearchParams(location.search).get('q');
    if (q) document.getElementById('searchInput').value = q;
    document.getElementById('clipGrid').innerHTML = skeletonCards(6);
    await loadClips();
    pollAnalyzeStatus(); // picks up anything already running/queued, and keeps polling from here on
  } catch (e) {
    document.getElementById('fbLoginLink').href = '/login';
    document.getElementById('loggedOutView').classList.remove('hidden');
  }
}

function skeletonCards(n) {
  return Array.from({ length: n }, () => `
    <div class="clip-card skeleton-card">
      <div class="thumb-wrap skel-thumb"></div>
      <div class="card-body">
        <div class="skel skel-title"></div>
        <div class="skel skel-meta"></div>
      </div>
    </div>
  `).join('');
}

async function loadClips() {
  try {
    allClips = await api('/api/clipsearch/clips');
    renderClips();
  } catch (e) {
    document.getElementById('clipGrid').innerHTML = `<div class="error">${escapeHtml(e.message)}</div>`;
  }
}

function matchClip(clip, query) {
  if (!query) return { matched: true, segments: [] };
  const q = query.toLowerCase();
  const nameMatches = clip.name.toLowerCase().includes(q);
  const segments = (clip.segments || []).filter((s) => {
    const label = segLabel(s);
    const description = segDescription(s);
    return (label && label.toLowerCase().includes(q)) || (description && description.toLowerCase().includes(q));
  });
  return { matched: nameMatches || segments.length > 0, segments };
}

// One shared queue, one poller. Clicking "Analyze" on a single clip and
// clicking "Analyze All" both just add work to the same server-side queue
// (see /api/clipsearch/analyze/*) instead of two systems that block each
// other — so queuing more while something's already running just extends
// the line instead of being rejected. This page only polls for status to
// render it; the queue itself runs entirely server-side and keeps going
// whether or not anyone has the browser open.
let analyzeState = { current: null, queue: [], completed: [] };
let lastCompletedCount = 0;
let analyzePollTimer = null;

const analyzeAllBtn = document.getElementById('analyzeAllBtn');
const analyzeAllStopBtn = document.getElementById('analyzeAllStopBtn');
const analyzeAllStatusEl = document.getElementById('analyzeAllStatus');
const analyzeAllText = document.getElementById('analyzeAllText');
const analyzeAllBar = document.getElementById('analyzeAllBar');

function renderAnalyzeStatus() {
  const { current, queue } = analyzeState;
  const active = current || queue.length > 0;
  analyzeAllStopBtn.classList.toggle('hidden', !active);
  if (!active) {
    analyzeAllStatusEl.classList.add('hidden');
    return;
  }
  analyzeAllStatusEl.classList.remove('hidden');
  if (current) {
    const within = current.progress ? ' ' + t('analyzeAll.segmentProgress', { current: current.progress.current, total: current.progress.total }) : '';
    const more = queue.length ? ' ' + t('analyzeAll.moreQueued', { n: queue.length }) : '';
    analyzeAllText.textContent = t('analyzeAll.analyzing', { name: current.name }) + within + more;
    analyzeAllBar.style.width = current.progress ? `${Math.round((current.progress.current / current.progress.total) * 100)}%` : '0%';
  } else {
    analyzeAllText.textContent = tn('analyzeAll.queuedCount', queue.length);
    analyzeAllBar.style.width = '0%';
  }
}

// A snapshot of just the bits that change what a card actually shows (the
// Analyze/Analyzing/Queued control and its progress). Compared against the
// previous poll so an idle dashboard — nothing analyzing, nothing queued —
// never rebuilds the grid; without this, every single poll tick re-rendered
// every card's innerHTML (<img> included), which looked like every
// thumbnail was constantly reloading even when nothing was happening.
function analyzeDisplaySnapshot(state) {
  return JSON.stringify({ current: state.current, queue: state.queue });
}
let lastAnalyzeSnapshot = null;

async function pollAnalyzeStatus() {
  clearTimeout(analyzePollTimer);
  try {
    analyzeState = await api('/api/clipsearch/analyze/status');
  } catch (e) {
    analyzePollTimer = setTimeout(pollAnalyzeStatus, 2000);
    return; // transient — next scheduled poll will retry
  }
  if (analyzeState.completed.length > lastCompletedCount) {
    lastCompletedCount = analyzeState.completed.length;
    await loadClips(); // something just finished — refresh to show its new segment count
  } else {
    const snapshot = analyzeDisplaySnapshot(analyzeState);
    if (snapshot !== lastAnalyzeSnapshot) {
      lastAnalyzeSnapshot = snapshot;
      renderClips(); // current/queue actually changed — reflect it on whichever cards are showing
    }
  }
  renderAnalyzeStatus();
  analyzePollTimer = setTimeout(pollAnalyzeStatus, 2000);
}

async function analyzeClip(name) {
  try {
    await api(`/api/clipsearch/analyze/${encodePath(name)}`, { method: 'POST' });
  } catch (e) {
    alert(t('analyze.queueFailed', { message: e.message }));
    return;
  }
  pollAnalyzeStatus(); // refresh right away instead of waiting for the next scheduled tick
}

function analyzeControlFor(clip) {
  const isCurrent = analyzeState.current && analyzeState.current.name === clip.name;
  const isQueued = analyzeState.queue.includes(clip.name);
  if (isCurrent) {
    const p = analyzeState.current.progress;
    const within = p ? ` ${p.current}/${p.total}` : '';
    return { html: `<span class="badge badge-active"><span class="pulse-dot"></span>${escapeHtml(t('card.analyzing'))}${within}</span>`, stateClass: 'is-active' };
  }
  if (isQueued) {
    return { html: `<span class="badge badge-queued">${escapeHtml(t('card.queued'))}</span>`, stateClass: 'is-active' };
  }
  if (!clip.analyzed) {
    return { html: `<button class="btn-ghost btn-sm analyzeBtn" data-name="${escapeHtml(clip.name)}">${escapeHtml(t('card.analyze'))}</button>`, stateClass: 'is-pending' };
  }
  return { html: '', stateClass: 'is-analyzed' };
}

function renderBrowseCard(clip, i) {
  const { html: analyzeControl, stateClass } = analyzeControlFor(clip);
  const thumbTime = clip.analyzed && clip.segments.length ? clip.segments[0].start + 0.5 : 1;
  const thumbUrl = `/api/clipsearch/thumbnail/${encodePath(clip.name)}?t=${Math.max(0, thumbTime).toFixed(1)}`;
  const statusBadge = clip.analyzed
    ? `<span class="badge analyzed">${escapeHtml(tn('card.analyzedCount', clip.segments.length))}</span>`
    : `<span class="badge unanalyzed">${escapeHtml(t('card.notAnalyzed'))}</span>`;

  return `
    <div class="clip-card ${stateClass}" style="animation-delay:${Math.min(i * 30, 300)}ms" data-name="${escapeHtml(clip.name)}">
      <div class="thumb-wrap">
        <img src="${thumbUrl}" alt="" loading="lazy" />
        <div class="play-overlay">
          <svg viewBox="0 0 24 24" width="40" height="40" fill="#fff"><circle cx="12" cy="12" r="11" fill="rgba(0,0,0,0.45)"/><path d="M10 8.5 16 12l-6 3.5v-7Z"/></svg>
        </div>
        ${clip.duration ? `<div class="duration-badge">${fmtTime(clip.duration)}</div>` : ''}
      </div>
      <div class="card-body">
        <div class="name">${escapeHtml(clip.name)}</div>
        <div class="meta">
          <span>${fmtSize(clip.size)}</span>
          ${statusBadge}
        </div>
        ${analyzeControl ? `<div class="card-actions">${analyzeControl}</div>` : ''}
      </div>
    </div>
  `;
}

// Each matching moment gets its own full-width row with its own thumbnail
// (taken at that moment's own timestamp) instead of nesting every match as
// text inside one card — a clip with several matching moments shows up once
// per moment, flat in the list.
function renderSearchResultRow(clip, segment, i, query) {
  const { html: analyzeControl, stateClass } = analyzeControlFor(clip);
  const thumbTime = segment ? segment.start + Math.min(1, (segment.end - segment.start) / 2) : (clip.analyzed && clip.segments.length ? clip.segments[0].start + 0.5 : 1);
  const thumbUrl = `/api/clipsearch/thumbnail/${encodePath(clip.name)}?t=${Math.max(0, thumbTime).toFixed(1)}`;
  const statusBadge = clip.analyzed
    ? `<span class="badge analyzed">${escapeHtml(tn('card.analyzedCount', clip.segments.length))}</span>`
    : `<span class="badge unanalyzed">${escapeHtml(t('card.notAnalyzed'))}</span>`;

  // When a moment matched only in its description (not its label), show
  // that description snippet too — otherwise the match looks unexplained.
  const description = segment ? segDescription(segment) : '';
  const q = (query || '').toLowerCase();
  const labelMatched = segment && segLabel(segment).toLowerCase().includes(q);
  const showDescription = segment && description && (!labelMatched || !q);

  return `
    <div class="clip-card search-result ${stateClass}" style="animation-delay:${Math.min(i * 30, 300)}ms" data-name="${escapeHtml(clip.name)}" data-start="${segment ? segment.start : ''}">
      <div class="thumb-wrap">
        <img src="${thumbUrl}" alt="" loading="eager" fetchpriority="high" />
        <div class="play-overlay">
          <svg viewBox="0 0 24 24" width="40" height="40" fill="#fff"><circle cx="12" cy="12" r="11" fill="rgba(0,0,0,0.45)"/><path d="M10 8.5 16 12l-6 3.5v-7Z"/></svg>
        </div>
        ${segment ? `<div class="duration-badge">${fmtTime(segment.start)}</div>` : clip.duration ? `<div class="duration-badge">${fmtTime(clip.duration)}</div>` : ''}
      </div>
      <div class="card-body">
        <div class="name">${segment ? escapeHtml(segLabel(segment)) : escapeHtml(clip.name)}</div>
        <div class="meta">
          <span>${segment ? `${escapeHtml(clip.name)} &middot; ${fmtTime(segment.start)}` : fmtSize(clip.size)}</span>
          ${segment ? '' : statusBadge}
        </div>
        ${showDescription ? `<div class="match-description">${escapeHtml(description)}</div>` : ''}
        ${analyzeControl ? `<div class="card-actions">${analyzeControl}</div>` : ''}
      </div>
    </div>
  `;
}

function renderClips() {
  const query = document.getElementById('searchInput').value.trim();
  const clipGridEl = document.getElementById('clipGrid');
  const noClipsState = document.getElementById('noClipsState');

  if (!allClips.length) {
    clipGridEl.innerHTML = '';
    noClipsState.classList.remove('hidden');
    return;
  }
  noClipsState.classList.add('hidden');

  const results = allClips.map((clip) => ({ clip, ...matchClip(clip, query) })).filter((r) => r.matched);

  if (query && !results.length) {
    clipGridEl.innerHTML = `<div class="no-results">${escapeHtml(t('card.noResults', { query }))}</div>`;
    return;
  }

  clipGridEl.classList.toggle('search-results', !!query);

  if (query) {
    let i = 0;
    const rows = [];
    results.forEach(({ clip, segments }) => {
      if (segments.length) {
        segments.forEach((seg) => rows.push(renderSearchResultRow(clip, seg, i++, query)));
      } else {
        rows.push(renderSearchResultRow(clip, null, i++, query));
      }
    });
    clipGridEl.innerHTML = rows.join('');
  } else {
    clipGridEl.innerHTML = results.map(({ clip }, i) => renderBrowseCard(clip, i)).join('');
  }

  clipGridEl.querySelectorAll('.clip-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.analyzeBtn')) return;
      const clip = allClips.find((c) => c.name === card.dataset.name);
      if (!clip) return;
      const start = card.dataset.start;
      location.href = start ? `${clip.fileUrl}?t=${start}` : clip.fileUrl;
    });
  });
  clipGridEl.querySelectorAll('.analyzeBtn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      analyzeClip(btn.dataset.name);
    });
  });
}

document.getElementById('searchInput').addEventListener('input', renderClips);

async function runAnalyzeAll() {
  try {
    const result = await api('/api/clipsearch/analyze-all', { method: 'POST' });
    if (result.total === 0) {
      alert(result.message || t('analyzeAll.alreadyDone'));
      return;
    }
    if (result.added === 0) {
      alert(t('analyzeAll.alreadyQueued'));
      return;
    }
  } catch (e) {
    alert(t('analyzeAll.startFailed', { message: e.message }));
    return;
  }
  pollAnalyzeStatus();
}

analyzeAllBtn.addEventListener('click', runAnalyzeAll);
analyzeAllStopBtn.addEventListener('click', async () => {
  analyzeAllStopBtn.disabled = true;
  try {
    await api('/api/clipsearch/analyze/stop', { method: 'POST' });
  } catch (e) { /* ignore — the next poll reflects whatever actually happened */ }
  analyzeAllStopBtn.disabled = false;
  pollAnalyzeStatus();
});

// ---------- Settings modal ----------

const settingsModal = document.getElementById('settingsModal');
const settingsBtn = document.getElementById('settingsBtn');
settingsBtn.addEventListener('click', async () => {
  try {
    const settings = await api('/api/clipsearch/settings');
    document.getElementById('clipsFolderInput').value = settings.clipsFolder || '';
    document.getElementById('cacheFolderInput').value = settings.cacheFolder || '';
    document.getElementById('cacheMaxGBInput').value = settings.cacheMaxGB || 100;
    document.getElementById('apiKeyInput').value = settings.openrouterApiKey || '';
    document.getElementById('modelInput').value = settings.openrouterModel || 'google/gemini-3.5-flash-lite';
    document.getElementById('restrictedUsernamesInput').value = settings.restrictedUsernames || '';
  } catch (e) { /* fields stay blank — save still works */ }
  document.getElementById('translateExistingStatus').textContent = '';
  document.getElementById('mergeSimilarStatus').textContent = '';
  settingsModal.classList.remove('hidden');
});
document.getElementById('closeSettingsBtn').addEventListener('click', () => settingsModal.classList.add('hidden'));
settingsModal.addEventListener('click', (e) => { if (e.target === settingsModal) settingsModal.classList.add('hidden'); });
document.getElementById('saveSettingsBtn').addEventListener('click', async () => {
  try {
    await api('/api/clipsearch/settings', {
      method: 'POST',
      body: JSON.stringify({
        clipsFolder: document.getElementById('clipsFolderInput').value,
        cacheFolder: document.getElementById('cacheFolderInput').value,
        cacheMaxGB: document.getElementById('cacheMaxGBInput').value,
        openrouterApiKey: document.getElementById('apiKeyInput').value,
        openrouterModel: document.getElementById('modelInput').value,
        restrictedUsernames: document.getElementById('restrictedUsernamesInput').value,
      }),
    });
    settingsModal.classList.add('hidden');
  } catch (e) {
    alert(`Couldn't save settings: ${e.message}`);
  }
});

// These two bulk jobs loop over every clip and can take minutes on a large
// library — holding one HTTP request open that long risks a Cloudflare 524
// (its ~100s tunnel timeout) well before the work finishes. So the POST just
// starts the job and returns immediately; this polls a status endpoint for
// progress instead, same pattern as the analyze queue.
async function pollBulkJob(kind, statusEl, button, { inProgress, done }) {
  while (true) {
    await new Promise((r) => setTimeout(r, 1500));
    let job;
    try {
      job = await api(`/api/clipsearch/${kind}/status`);
    } catch (e) {
      statusEl.textContent = `Failed: ${e.message}`;
      button.disabled = false;
      return;
    }
    if (job.running) {
      statusEl.textContent = inProgress(job);
      continue;
    }
    statusEl.textContent = done(job);
    await loadClips();
    button.disabled = false;
    return;
  }
}

const translateExistingBtn = document.getElementById('translateExistingBtn');
const translateExistingStatus = document.getElementById('translateExistingStatus');
translateExistingBtn.addEventListener('click', async () => {
  translateExistingBtn.disabled = true;
  translateExistingStatus.textContent = 'Translating existing clips to Portuguese...';
  try {
    await api('/api/clipsearch/translate-existing', { method: 'POST' });
  } catch (e) {
    translateExistingStatus.textContent = `Failed: ${e.message}`;
    translateExistingBtn.disabled = false;
    return;
  }
  pollBulkJob('translate-existing', translateExistingStatus, translateExistingBtn, {
    inProgress: (job) => `Translating existing clips to Portuguese... (${job.processed}/${job.total})`,
    done: (job) => `Done. Updated ${job.updated}, skipped ${job.skipped}, failed ${job.failed}.`,
  });
});

const mergeSimilarBtn = document.getElementById('mergeSimilarBtn');
const mergeSimilarStatus = document.getElementById('mergeSimilarStatus');
mergeSimilarBtn.addEventListener('click', async () => {
  mergeSimilarBtn.disabled = true;
  mergeSimilarStatus.textContent = 'Merging similar adjacent clips...';
  try {
    await api('/api/clipsearch/merge-similar', { method: 'POST' });
  } catch (e) {
    mergeSimilarStatus.textContent = `Failed: ${e.message}`;
    mergeSimilarBtn.disabled = false;
    return;
  }
  pollBulkJob('merge-similar', mergeSimilarStatus, mergeSimilarBtn, {
    inProgress: (job) => `Merging similar adjacent clips... (${job.processed}/${job.total})`,
    done: (job) => `Done. Updated ${job.updated} clip(s), removed ${job.segmentsRemoved} redundant segment(s), skipped ${job.skipped}, failed ${job.failed}.`,
  });
});

// ---------- Upload ----------
// Goes straight at FileBrowser Quantum's own resources API — our server
// already reverse-proxies /api/* to it untouched (see server.js's
// streamingProxy), and the browser already carries FileBrowser's session
// cookie, so this needs no server-side code of its own. Large video files
// upload in chunks (FileBrowser's own frontend uses 10MB chunks, so this
// matches that) since a single giant request is more likely to hit a proxy
// or timeout limit somewhere along the way.
const UPLOAD_CHUNK_SIZE = 10 * 1024 * 1024;

async function describeUploadError(res) {
  try {
    const body = await res.json();
    return body.message || `Upload failed (${res.status})`;
  } catch (e) {
    return `Upload failed (${res.status})`;
  }
}

async function uploadFile(file, source, destDir, onProgress) {
  const qs = `path=${encodeURIComponent('/' + destDir + file.name)}&source=${encodeURIComponent(source)}`;
  const total = file.size;

  if (total <= UPLOAD_CHUNK_SIZE) {
    const res = await fetch(`/api/resources?${qs}`, { method: 'POST', credentials: 'include', body: file });
    if (!res.ok) throw new Error(await describeUploadError(res));
    if (onProgress) onProgress(1);
    return;
  }

  let offset = 0;
  while (offset < total) {
    const end = Math.min(offset + UPLOAD_CHUNK_SIZE, total);
    const res = await fetch(`/api/resources?${qs}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-File-Chunk-Offset': String(offset), 'X-File-Total-Size': String(total) },
      body: file.slice(offset, end),
    });
    if (!res.ok) throw new Error(await describeUploadError(res));
    offset = end;
    if (onProgress) onProgress(offset / total);
  }
}

// The file picker's accept=".mp4,.mov" only steers what the OS dialog shows
// by default — it doesn't stop someone from switching to "All Files" and
// picking anything else, so the actual restriction has to be enforced here.
const ALLOWED_UPLOAD_EXTS = new Set(['.mp4', '.mov']);
function hasAllowedUploadExt(name) {
  const dot = name.lastIndexOf('.');
  return dot !== -1 && ALLOWED_UPLOAD_EXTS.has(name.slice(dot).toLowerCase());
}

const uploadBtn = document.getElementById('uploadBtn');
const uploadInput = document.getElementById('uploadInput');
const uploadStatusEl = document.getElementById('uploadStatus');
const uploadText = document.getElementById('uploadText');
const uploadBar = document.getElementById('uploadBar');

uploadBtn.addEventListener('click', () => uploadInput.click());
uploadInput.addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = ''; // lets picking the exact same file again later re-trigger change
  if (!files.length) return;

  const allowed = files.filter((f) => hasAllowedUploadExt(f.name));
  const rejected = files.filter((f) => !hasAllowedUploadExt(f.name));
  if (rejected.length) {
    alert(t('upload.onlyVideoTypes', { names: rejected.map((f) => f.name).join(', ') }));
  }
  if (allowed.length) await uploadFiles(allowed);
});

async function uploadFiles(files) {
  uploadBtn.disabled = true;
  uploadStatusEl.classList.remove('hidden');

  let source, destDir;
  try {
    const [settings, whoami] = await Promise.all([
      api('/api/clipsearch/settings'),
      api('/api/clipsearch/me'),
    ]);
    source = settings.fbSource;
    // Only admins and "restricted" users (confined to their own folder, see
    // server.js's userRootFor) can reach this — editors never see the Upload
    // button at all. A restricted user's upload has to land inside their own
    // folder or the server-side gate rejects it right after hitting "Upload".
    destDir = whoami.admin ? '' : `${whoami.username}/`;
  } catch (e) {
    uploadText.textContent = t('upload.startFailed', { message: e.message });
    uploadBtn.disabled = false;
    return;
  }

  let failed = 0;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    uploadText.textContent = t('upload.progress', { current: i + 1, total: files.length, name: file.name });
    uploadBar.style.width = '0%';
    try {
      await uploadFile(file, source, destDir, (frac) => { uploadBar.style.width = `${Math.round(frac * 100)}%`; });
    } catch (err) {
      failed++;
      uploadText.textContent = t('upload.itemFailed', { name: file.name, message: err.message });
      await new Promise((r) => setTimeout(r, 2500)); // let the error stay on screen briefly before moving on
    }
  }

  uploadText.textContent = failed ? t('upload.doneWithFailures', { failed, total: files.length }) : t('upload.complete');
  await loadClips();
  setTimeout(() => uploadStatusEl.classList.add('hidden'), 2000);
  uploadBtn.disabled = false;
}

// The sidebar link (added to FileBrowser's own nav) passes ?autorun=analyzeAll
// so clicking it starts the job immediately instead of just opening this page.
if (new URLSearchParams(location.search).get('autorun') === 'analyzeAll') {
  init().then(() => {
    if (!document.getElementById('analyzeAllBtn').classList.contains('hidden')) runAnalyzeAll();
  });
} else {
  init();
}
