const video = document.getElementById('video');
const timelineEl = document.getElementById('timeline');
const timelineRuler = document.getElementById('timelineRuler');
const legendEl = document.getElementById('legend');
const segmentPanelEl = document.getElementById('segmentPanel');
const segmentCountEl = document.getElementById('segmentCount');
const segmentSearchInput = document.getElementById('segmentSearchInput');
const clipTitle = document.getElementById('clipTitle');
const clipMeta = document.getElementById('clipMeta');
const analyzeBtn = document.getElementById('analyzeBtn');
const analyzeStatus = document.getElementById('analyzeStatus');
const activeCard = document.getElementById('activeCard');
const activeBadge = document.getElementById('activeBadge');
const activeDescription = document.getElementById('activeDescription');
const activeTime = document.getElementById('activeTime');

// getLanguage/setLanguage/segLabel/segDescription/t/tn/applyStaticI18n all
// come from i18n.js (shared with app.js, loaded first in watch.html).
function labelFieldForLanguage() {
  return getLanguage() === 'pt' ? 'labelPt' : 'label';
}

const languageSelect = document.getElementById('languageSelect');
languageSelect.value = getLanguage();
languageSelect.addEventListener('change', () => {
  setLanguage(languageSelect.value);
  applyStaticI18n(); // the whole page's static text, not just clip content
  activeIndex = -1;
  renderTimeline();
});

let currentSegments = [];
let clipName = '';
let activeIndex = -1;

// Same badge-color family FileBrowser itself uses (blue primary + a spread
// of hues), cycled per distinct label so the same kind of moment gets the
// same color across the timeline/legend/list.
const PALETTE = ['#2196f3', '#ff9800', '#4caf50', '#e91e63', '#9c27b0', '#00bcd4', '#ffc107', '#795548'];
const colorForLabel = (() => {
  const assigned = new Map();
  return (label) => {
    if (!assigned.has(label)) assigned.set(label, PALETTE[assigned.size % PALETTE.length]);
    return assigned.get(label);
  };
})();

function fmtTime(s) {
  if (s == null || isNaN(s)) return '--:--';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}
function fmtDuration(s) {
  return t('watch.minutes', { n: Math.round(s / 60) });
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
async function copyToClipboard(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    const original = btn.textContent;
    btn.textContent = t('watch.copied');
    setTimeout(() => { btn.textContent = original; }, 1200);
  } catch (e) { /* clipboard permission denied — silently ignore */ }
}

function renderTimeline() {
  timelineEl.innerHTML = '';
  timelineRuler.innerHTML = '';
  legendEl.innerHTML = '';

  const duration = video.duration || 1;

  if (!currentSegments.length) {
    segmentCountEl.textContent = '';
    segmentPanelEl.innerHTML = `<div style="color:var(--text-secondary);font-size:12.5px;">${escapeHtml(t('watch.notAnalyzedYet'))}</div>`;
    segmentSearchInput.classList.add('hidden');
    return;
  }

  segmentSearchInput.classList.remove('hidden');
  timelineEl.classList.toggle('dense', currentSegments.length > 150);

  for (let i = 0; i <= 10; i++) {
    const t = (duration * i) / 10;
    const span = document.createElement('span');
    span.style.left = `${i * 10}%`;
    span.textContent = fmtTime(t);
    timelineRuler.appendChild(span);
  }

  const seenLegend = new Set();

  // Markers/legend always reflect every segment — they're the structural map
  // of the whole recording, not something a search should hide. Only the
  // list below gets filtered (see renderSegmentPanel).
  currentSegments.forEach((seg, i) => {
    const widthPct = ((seg.end - seg.start) / duration) * 100;
    const label = segLabel(seg);
    const color = colorForLabel(label);

    const marker = document.createElement('div');
    marker.className = 'marker';
    marker.style.width = `${widthPct}%`;
    marker.style.background = color;
    marker.title = `${label} (${fmtTime(seg.start)} - ${fmtTime(seg.end)})`;
    marker.dataset.index = i;
    marker.addEventListener('click', () => seekTo(i));
    timelineEl.appendChild(marker);

    if (!seenLegend.has(label)) {
      seenLegend.add(label);
      const item = document.createElement('div');
      item.className = 'legend-item';
      item.innerHTML = `<span class="legend-swatch" style="background:${color}"></span><span>${escapeHtml(label)} ${fmtTime(seg.end - seg.start)}</span>`;
      legendEl.appendChild(item);
    }
  });

  renderSegmentPanel(segmentSearchInput.value.trim());
  if (activeIndex < 0) showActive(0);
}

function renderSegmentPanel(query) {
  const q = query.toLowerCase();
  const indices = currentSegments
    .map((seg, i) => ({ seg, i }))
    .filter(({ seg }) => {
      if (!q) return true;
      const label = segLabel(seg);
      const description = segDescription(seg);
      return (label && label.toLowerCase().includes(q)) || (description && description.toLowerCase().includes(q));
    });

  segmentCountEl.textContent = q
    ? t('watch.matchingClips', { matched: indices.length, total: currentSegments.length, query: query.trim() })
    : tn('watch.allClips', currentSegments.length);

  segmentPanelEl.innerHTML = '';
  if (!indices.length) {
    segmentPanelEl.innerHTML = `<div style="color:var(--text-secondary);font-size:12.5px;">${escapeHtml(t('watch.noMomentsMatch', { query: query.trim() }))}</div>`;
    return;
  }

  indices.forEach(({ seg, i }) => {
    const label = segLabel(seg);
    const description = segDescription(seg);
    const color = colorForLabel(label);
    const thumbTime = seg.start + Math.min(1, (seg.end - seg.start) / 2);
    const thumbUrl = `/api/clipsearch/thumbnail/${encodePath(clipName)}?t=${thumbTime.toFixed(1)}`;

    const row = document.createElement('div');
    row.className = 'segment-row';
    row.dataset.index = i;
    row.style.borderColor = color;
    row.innerHTML = `
      <div class="seg-left">
        <img class="seg-thumb" src="${thumbUrl}" loading="lazy" alt="" />
        <div class="seg-info">
          <input class="seg-label-input" style="color:${color}" value="${escapeHtml(label)}" />
          <div class="time">${fmtTime(seg.start)} &middot; ${escapeHtml(t('watch.durationLong', { time: fmtTime(seg.end - seg.start) }))}</div>
          <div class="description">${escapeHtml(description || label)}</div>
        </div>
      </div>
    `;
    row.querySelector('.seg-left').addEventListener('click', (e) => {
      if (e.target.tagName === 'INPUT') return;
      seekTo(i);
    });

    const labelInput = row.querySelector('.seg-label-input');
    labelInput.addEventListener('click', (e) => e.stopPropagation());
    labelInput.addEventListener('change', async (e) => {
      const newLabel = e.target.value;
      const field = labelFieldForLanguage();
      try {
        await api(`/api/clipsearch/clip/${encodePath(clipName)}/rename`, {
          method: 'POST',
          body: JSON.stringify({ index: i, label: newLabel, field }),
        });
        currentSegments[i][field] = newLabel;
        const marker = timelineEl.querySelector(`.marker[data-index="${i}"]`);
        if (marker) marker.title = `${newLabel} (${fmtTime(seg.start)} - ${fmtTime(seg.end)})`;
        if (activeIndex === i) activeBadge.textContent = newLabel;
      } catch (err) {
        labelInput.value = label;
        alert(t('watch.renameFailed', { message: err.message }));
      }
    });

    segmentPanelEl.appendChild(row);
  });

  highlightSegment(activeIndex);
}

segmentSearchInput.addEventListener('input', () => renderSegmentPanel(segmentSearchInput.value.trim()));

function showActive(index) {
  activeIndex = index;
  const seg = currentSegments[index];
  if (!seg) { activeCard.classList.add('hidden'); return; }
  const label = segLabel(seg);
  activeCard.classList.remove('hidden');
  activeBadge.textContent = label;
  const color = colorForLabel(label);
  activeBadge.style.color = color;
  activeCard.style.borderColor = color;
  activeDescription.textContent = segDescription(seg) || label;
  activeTime.textContent = t('watch.timeRange', { start: fmtTime(seg.start), end: fmtTime(seg.end), duration: fmtTime(seg.end - seg.start) });
  highlightSegment(index);
}

function seekTo(index) {
  const seg = currentSegments[index];
  video.currentTime = seg.start;
  video.play();
  showActive(index);
}

function highlightSegment(index) {
  document.querySelectorAll('.marker').forEach((m) => m.classList.toggle('active', Number(m.dataset.index) === index));
  document.querySelectorAll('.segment-row').forEach((r) => {
    const active = Number(r.dataset.index) === index;
    r.classList.toggle('active', active);
    if (active) r.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
}

video.addEventListener('loadedmetadata', renderTimeline);
video.addEventListener('timeupdate', () => {
  const idx = currentSegments.findIndex((s) => video.currentTime >= s.start && video.currentTime < s.end);
  if (idx >= 0 && idx !== activeIndex) showActive(idx);
});

document.getElementById('copyNameBtn').addEventListener('click', (e) => copyToClipboard(clipName, e.target));
document.getElementById('copyStartBtn').addEventListener('click', (e) => {
  const seg = currentSegments[activeIndex];
  if (seg) copyToClipboard(fmtTime(seg.start), e.target);
});
document.getElementById('copyFileTimeBtn').addEventListener('click', (e) => {
  const seg = currentSegments[activeIndex];
  if (seg) copyToClipboard(`${clipName} @ ${fmtTime(seg.start)}`, e.target);
});

const exportBtn = document.getElementById('exportBtn');
const exportStatus = document.getElementById('exportStatus');
exportBtn.addEventListener('click', async () => {
  const seg = currentSegments[activeIndex];
  if (!seg) return;
  exportBtn.disabled = true;
  exportStatus.textContent = t('watch.exporting');
  try {
    const result = await api(`/api/clipsearch/export/${encodePath(clipName)}`, {
      method: 'POST',
      body: JSON.stringify({ start: seg.start, end: seg.end, label: segLabel(seg) }),
    });
    const linkText = t('watch.exportedDownload', { name: result.fileName }).split(result.fileName);
    exportStatus.innerHTML = `${escapeHtml(linkText[0])}<a href="${result.downloadUrl}" style="color:var(--blue)">${escapeHtml(result.fileName)}</a>${escapeHtml(linkText[1] || '')}`;
  } catch (e) {
    exportStatus.textContent = t('watch.exportFailed', { message: e.message });
  } finally {
    exportBtn.disabled = false;
  }
});

// Analysis runs server-side through a shared queue (same one "Analyze All"
// and every other clip's "Analyze" button feed into) — this clip may sit
// queued behind others for a while before it actually starts. Holding one
// HTTP request open until it's all done would hit Cloudflare's ~100s tunnel
// timeout (524) long before the work finishes, so this polls /analyze/status
// instead of awaiting one long response. Completion doesn't carry the
// segments themselves (see server.js's `completed` entries), so once done
// this re-fetches them from /api/clipsearch/clip/*.
async function pollAnalysis() {
  while (true) {
    await new Promise((r) => setTimeout(r, 2000));
    let status;
    try {
      status = await api('/api/clipsearch/analyze/status');
    } catch (e) {
      analyzeStatus.textContent = t('watch.analyzeFailed', { message: e.message });
      analyzeBtn.disabled = false;
      return;
    }
    if (status.current && status.current.name === clipName) {
      const p = status.current.progress;
      analyzeStatus.textContent = p ? t('watch.labelingSegment', { current: p.current, total: p.total }) : t('watch.detectingScenesShort');
      continue;
    }
    if (status.queue.includes(clipName)) {
      const position = status.queue.indexOf(clipName) + 1;
      analyzeStatus.textContent = t('watch.queuedPosition', { position, total: status.queue.length });
      continue;
    }
    // Search from the end — if this clip was ever analyzed more than once,
    // the most recent attempt is what we care about.
    const result = [...status.completed].reverse().find((r) => r.name === clipName);
    if (!result) continue; // not started yet (still propagating to the queue)
    if (result.status === 'error') {
      analyzeStatus.textContent = t('watch.analyzeFailed', { message: result.error });
      analyzeBtn.disabled = false;
      return;
    }
    if (result.status === 'cancelled') {
      analyzeStatus.textContent = t('watch.cancelled');
      analyzeBtn.disabled = false;
      return;
    }
    // done — re-fetch to get the actual segments, which completion events don't carry
    try {
      const data = await api(`/api/clipsearch/clip/${encodePath(clipName)}`);
      currentSegments = data.segments || [];
    } catch (e) {
      analyzeStatus.textContent = t('watch.reloadFailed', { message: e.message });
      return;
    }
    activeIndex = -1;
    renderTimeline();
    analyzeStatus.textContent = tn('watch.done', currentSegments.length);
    analyzeBtn.classList.add('hidden');
    return;
  }
}

analyzeBtn.addEventListener('click', async () => {
  analyzeBtn.disabled = true;
  analyzeStatus.textContent = t('watch.queuedForAnalysis');
  try {
    await api(`/api/clipsearch/analyze/${encodePath(clipName)}`, { method: 'POST' });
    pollAnalysis();
  } catch (e) {
    analyzeStatus.textContent = t('watch.analyzeFailed', { message: e.message });
    analyzeBtn.disabled = false;
  }
});

document.addEventListener('keydown', (e) => {
  if (document.activeElement.tagName === 'INPUT') return;
  if (e.code === 'Space') { e.preventDefault(); video.paused ? video.play() : video.pause(); }
  if (e.code === 'ArrowRight') { e.preventDefault(); video.currentTime = Math.min(video.currentTime + 5, video.duration); }
  if (e.code === 'ArrowLeft') { e.preventDefault(); video.currentTime = Math.max(video.currentTime - 5, 0); }
  if (e.code === 'Escape') { location.href = '/'; }
});

async function init() {
  applyStaticI18n();
  const parts = decodeURIComponent(location.pathname).split('/').filter(Boolean);
  clipName = parts.slice(2).join('/');
  clipTitle.textContent = clipName;

  try {
    const data = await api(`/api/clipsearch/clip/${encodePath(clipName)}`);
    currentSegments = data.segments || [];
    video.src = data.videoUrl;
    if (!currentSegments.length) analyzeBtn.classList.remove('hidden');
    const jumpTo = parseFloat(new URLSearchParams(location.search).get('t'));
    video.addEventListener('loadedmetadata', () => {
      clipMeta.textContent = `${fmtDuration(video.duration)} · ${tn('card.analyzedCount', currentSegments.length)}`;
      if (!isNaN(jumpTo)) {
        video.currentTime = jumpTo;
        const idx = currentSegments.findIndex((s) => jumpTo >= s.start && jumpTo < s.end);
        if (idx >= 0) showActive(idx);
      }
    }, { once: true });
  } catch (e) {
    segmentPanelEl.innerHTML = `<div class="error">${escapeHtml(e.message)}</div>`;
  }

  // Analysis runs server-side regardless of whether this page is open — if
  // it was started here (or anywhere else) and is still running when this
  // page loads/reloads, pick up watching it instead of just showing the
  // "Analyze this clip" button again as if nothing were happening.
  try {
    const status = await api('/api/clipsearch/analyze/status');
    const isCurrent = status.current && status.current.name === clipName;
    const isQueued = status.queue.includes(clipName);
    if (isCurrent || isQueued) {
      analyzeBtn.classList.add('hidden');
      analyzeStatus.textContent = isCurrent ? t('watch.detectingScenes') : t('watch.queuedForAnalysis');
      pollAnalysis();
    }
  } catch (e) { /* no job running, or not reachable yet — nothing to resume */ }
}

init();
