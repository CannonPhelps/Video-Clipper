const dashboardView = document.getElementById('view-dashboard');
const playerView = document.getElementById('view-player');
const clipListEl = document.getElementById('clipList');
const folderBar = document.getElementById('folderBar');
const folderLabel = document.getElementById('folderLabel');
const emptyState = document.getElementById('emptyState');
const noClipsState = document.getElementById('noClipsState');

const video = document.getElementById('video');
const timelineEl = document.getElementById('timeline');
const timelineRuler = document.getElementById('timelineRuler');
const segmentPanelEl = document.getElementById('segmentPanel');
const segmentCountEl = document.getElementById('segmentCount');
const playerTitle = document.getElementById('playerTitle');
const progressBar = document.getElementById('progressBar');
const progressText = document.getElementById('progressText');
const progressFill = document.getElementById('progressFill');
const analyzeBtn = document.getElementById('analyzeBtn');
const analyzeBtnText = document.getElementById('analyzeBtnText');
const stopAnalyzeBtn = document.getElementById('stopAnalyzeBtn');
const autoHideMenusCheckbox = document.getElementById('autoHideMenusCheckbox');
const timelineWrap = document.getElementById('timelineWrap');
const selectionOverlay = document.getElementById('selectionOverlay');
const selectionHandleStart = document.getElementById('selectionHandleStart');
const selectionHandleEnd = document.getElementById('selectionHandleEnd');
const selectionCard = document.getElementById('selectionCard');
const selectionTimeEl = document.getElementById('selectionTime');
const selectionLabelInput = document.getElementById('selectionLabelInput');
const exportSelectionBtn = document.getElementById('exportSelectionBtn');
const clearSelectionBtn = document.getElementById('clearSelectionBtn');

let currentClip = null;
let currentSegments = [];
let playheadEl = null;
let queueRunning = false;
let queueStopRequested = false;
let queueCurrentVideoPath = null;
let pendingSeek = null;

// ---------- Toasts ----------

function toast(message, type = 'success') {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="dot"></span><span>${message}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 200);
  }, 3800);
}

// ---------- Formatting ----------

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

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- Dashboard ----------

async function refreshFolderLabel() {
  const settings = await window.api.getSettings();
  if (settings.clipsFolder) {
    folderBar.classList.remove('hidden');
    folderLabel.textContent = settings.clipsFolder;
  } else {
    folderBar.classList.add('hidden');
  }
  return settings.clipsFolder;
}

let dashboardClips = [];
let searchQuery = '';

function matchClip(clip, query) {
  if (!query) return { matched: true, segments: [] };
  const q = query.toLowerCase();
  const segments = (clip.segments || []).filter(
    (s) =>
      (s.label && s.label.toLowerCase().includes(q)) ||
      (s.description && s.description.toLowerCase().includes(q)) ||
      (s.labelPt && s.labelPt.toLowerCase().includes(q)) ||
      (s.descriptionPt && s.descriptionPt.toLowerCase().includes(q))
  );
  if (clip.name.toLowerCase().includes(q) || segments.length) return { matched: true, segments };
  return { matched: false, segments: [] };
}

async function loadDashboard() {
  const folder = await refreshFolderLabel();
  emptyState.classList.add('hidden');
  noClipsState.classList.add('hidden');
  document.getElementById('analyzeAllBtn').classList.add('hidden');

  if (!folder) {
    clipListEl.innerHTML = '';
    emptyState.classList.remove('hidden');
    return;
  }

  const clips = await window.api.listClips();
  dashboardClips = clips;
  if (clips.length === 0) {
    clipListEl.innerHTML = '';
    noClipsState.classList.remove('hidden');
    return;
  }

  const unanalyzedCount = clips.filter((c) => !c.analyzed).length;
  if (unanalyzedCount > 0 && !queueRunning) {
    document.getElementById('analyzeAllBtn').classList.remove('hidden');
    document.getElementById('analyzeAllLabel').textContent = `Analyze All (${unanalyzedCount})`;
  }

  renderClipList();
}

function renderClipList() {
  clipListEl.innerHTML = '';

  const results = dashboardClips
    .map((clip) => ({ clip, ...matchClip(clip, searchQuery) }))
    .filter((r) => r.matched);

  if (searchQuery && results.length === 0) {
    clipListEl.innerHTML = `<div class="no-results">No clips or moments match "${escapeHtml(searchQuery)}"</div>`;
    return;
  }

  if (!searchQuery) {
    clipListEl.classList.remove('search-results');
    results.forEach(({ clip }, i) => renderClipCard(clip, null, i));
    return;
  }

  // While searching, flatten every matching moment into its own row (one
  // thumbnail each, taken at that moment's own timestamp) instead of
  // nesting matched segments as text inside a single clip card — a clip
  // with several matching moments shows up once per moment.
  clipListEl.classList.add('search-results');
  let i = 0;
  results.forEach(({ clip, segments }) => {
    if (segments.length) {
      segments.forEach((segment) => renderClipCard(clip, segment, i++, searchQuery));
    } else {
      renderClipCard(clip, null, i++, searchQuery);
    }
  });
}

function renderClipCard(clip, segment, i, query) {
  const card = document.createElement('div');
  card.className = 'clip-card';
  card.style.animationDelay = `${Math.min(i * 30, 300)}ms`;

  // When a moment matched only in its description (not its label), show
  // that description too — otherwise the match looks unexplained.
  const q = (query || '').toLowerCase();
  const labelMatched = segment && segment.label && segment.label.toLowerCase().includes(q);
  const showDescription = segment && segment.description && (!labelMatched || !q);

  card.innerHTML = `
    <div class="thumb-wrap">
      <div class="thumb-placeholder">
        <svg viewBox="0 0 24 24" width="28" height="28" fill="none"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" stroke="currentColor" stroke-width="1.5"/></svg>
      </div>
      <div class="play-overlay">
        <svg viewBox="0 0 24 24" width="40" height="40" fill="#fff"><circle cx="12" cy="12" r="11" fill="rgba(0,0,0,0.45)"/><path d="M10 8.5 16 12l-6 3.5v-7Z"/></svg>
      </div>
      <div class="duration-badge">${fmtTime(segment ? segment.end - segment.start : clip.duration)}</div>
    </div>
    <div class="card-body">
      <div class="name">${escapeHtml(segment ? segment.label : clip.name)}</div>
      <div class="meta">
        <span>${segment ? `${escapeHtml(clip.name)} &middot; ${fmtTime(segment.start)}` : fmtSize(clip.size)}</span>
        ${segment ? '' : `<span class="badge ${clip.analyzed ? 'analyzed' : 'unanalyzed'}">${clip.analyzed ? `${clip.segmentCount} clips` : 'Not analyzed'}</span>`}
      </div>
      ${showDescription ? `<div class="match-description">${escapeHtml(segment.description)}</div>` : ''}
    </div>
  `;
  card.addEventListener('click', () => openPlayer(clip, segment));
  clipListEl.appendChild(card);

  const thumbAt = segment ? segment.start + Math.min(1, (segment.end - segment.start) / 2) : undefined;
  window.api.getThumbnail(clip.path, thumbAt).then((url) => {
    const img = document.createElement('img');
    img.src = url;
    img.loading = 'lazy';
    const wrap = card.querySelector('.thumb-wrap');
    const placeholder = wrap.querySelector('.thumb-placeholder');
    img.onload = () => placeholder.replaceWith(img);
  }).catch(() => {});
}

document.getElementById('searchInput').addEventListener('input', (e) => {
  searchQuery = e.target.value.trim();
  if (!dashboardView.classList.contains('hidden')) renderClipList();
});

// ---------- Player ----------

async function openPlayer(clip, jumpToSegment) {
  currentClip = clip;
  selection = null;
  dashboardView.classList.add('hidden');
  playerView.classList.remove('hidden');
  playerTitle.textContent = clip.name;
  video.src = `file://${clip.path.replace(/\\/g, '/')}`;
  currentSegments = await window.api.getSegments(clip.path);
  analyzeBtnText.textContent = currentSegments.length ? 'Re-analyze Clip' : 'Analyze Clip';
  renderTimeline();
  if (autoHideMenusCheckbox.checked) autoHideMatchingMenus();
  pendingSeek = jumpToSegment ? jumpToSegment.start : null;
}

function paletteClass(i) {
  return `marker-palette-${i % 5}`;
}

function renderTimeline() {
  timelineEl.innerHTML = '';
  timelineRuler.innerHTML = '';
  segmentPanelEl.innerHTML = '';
  const visibleCount = currentSegments.filter((s) => !s.isMenu).length;
  segmentCountEl.textContent = visibleCount
    ? `${visibleCount} segment${visibleCount === 1 ? '' : 's'}`
    : '';

  const duration = video.duration || currentClip.duration || 1;

  if (!visibleCount) {
    segmentPanelEl.innerHTML = `<div style="color:var(--text-faint);font-size:12.5px;padding:20px 4px;text-align:center;">No segments yet. Click "Analyze Clip" to detect and label scenes.</div>`;
  }

  // Ruler ticks every ~10% of duration
  for (let i = 0; i <= 10; i++) {
    const t = (duration * i) / 10;
    const span = document.createElement('span');
    span.style.left = `${i * 10}%`;
    span.textContent = fmtTime(t);
    timelineRuler.appendChild(span);
  }

  currentSegments.forEach((seg, i) => {
    // Hidden (menu) segments get no marker at all — the timeline just shows
    // plain background for that stretch, as if nothing were ever detected
    // there. Still reachable to unhide via the hidden-menu panel below.
    if (seg.isMenu) return;

    const leftPct = (seg.start / duration) * 100;
    const widthPct = ((seg.end - seg.start) / duration) * 100;

    const marker = document.createElement('div');
    marker.style.left = `${leftPct}%`;
    marker.style.width = `${widthPct}%`;
    marker.dataset.index = i;

    marker.className = `marker ${paletteClass(i)}`;
    marker.title = `${seg.label} (${fmtTime(seg.start)} - ${fmtTime(seg.end)})`;
    marker.textContent = seg.label;
    marker.addEventListener('click', () => {
      video.currentTime = seg.start;
      video.play();
      highlightSegment(i);
    });
    timelineEl.appendChild(marker);

    const row = document.createElement('div');
    row.className = 'segment-row';
    row.dataset.index = i;
    row.innerHTML = `
      <div class="segment-row-top">
        <span class="segment-swatch ${paletteClass(i)}" style="background:currentColor"></span>
        <input value="${escapeHtml(seg.label)}" />
      </div>
      <div class="time">${fmtTime(seg.start)} &rarr; ${fmtTime(seg.end)}</div>
      ${seg.description ? `<p class="description">${escapeHtml(seg.description)}</p>` : ''}
      ${seg.labelPt ? `<p class="label-pt">${escapeHtml(seg.labelPt)}</p>` : ''}
      ${seg.descriptionPt ? `<p class="description description-pt">${escapeHtml(seg.descriptionPt)}</p>` : ''}
      <div class="segment-row-actions">
        <button class="btn-ghost btn-sm playBtn">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M8 5.5 18 12 8 18.5v-13Z"/></svg>
          Play
        </button>
        <button class="btn-primary btn-sm exportBtn">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 17v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Export
        </button>
        <button class="btn-ghost btn-sm hideBtn" title="Hide this segment (e.g. a game menu) from the list and skip it during playback">
          Hide
        </button>
      </div>
    `;
    row.querySelector('.segment-swatch').style.color =
      ['#5a74c8', '#9a5fc8', '#c85f82', '#5fa8c8', '#a8c85f'][i % 5];

    row.querySelector('.playBtn').addEventListener('click', () => {
      video.currentTime = seg.start;
      video.play();
      highlightSegment(i);
    });

    const input = row.querySelector('input');
    input.addEventListener('change', async (e) => {
      await window.api.renameSegment(currentClip.path, i, e.target.value);
      currentSegments[i].label = e.target.value;
      marker.textContent = e.target.value;
      marker.title = `${e.target.value} (${fmtTime(seg.start)} - ${fmtTime(seg.end)})`;
      toast('Clip renamed');
    });

    const exportBtn = row.querySelector('.exportBtn');
    exportBtn.addEventListener('click', async () => {
      exportBtn.disabled = true;
      const originalHtml = exportBtn.innerHTML;
      exportBtn.innerHTML = '<div class="spinner"></div> Exporting';
      try {
        const outPath = await window.api.exportClip(currentClip.path, seg.start, seg.end, input.value);
        exportBtn.innerHTML = originalHtml;
        exportBtn.disabled = false;
        toast(`Exported "${input.value}"`, 'success');
        window.api.revealExport(outPath);
      } catch (err) {
        exportBtn.innerHTML = originalHtml;
        exportBtn.disabled = false;
        toast(`Export failed: ${err.message}`, 'error');
      }
    });

    row.querySelector('.hideBtn').addEventListener('click', async () => {
      currentSegments = await window.api.setMenu(currentClip.path, 'toggle', { index: i });
      renderTimeline();
    });

    segmentPanelEl.appendChild(row);
  });

  if (!playheadEl) {
    playheadEl = document.createElement('div');
    playheadEl.className = 'playhead';
  }
  timelineEl.appendChild(playheadEl);
  renderHiddenMenuList();
}

function highlightSegment(index) {
  document.querySelectorAll('.marker').forEach((m) => m.classList.toggle('active', Number(m.dataset.index) === index));
  document.querySelectorAll('.segment-row').forEach((r) => {
    const active = Number(r.dataset.index) === index;
    r.classList.toggle('active', active);
    if (active) r.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
}

// "Auto-hide menus" checkbox, top right of the player. When on, any
// already-labeled segment whose name matches "menu" (e.g. an AI-detected
// "In-game menu") gets hidden automatically — no manual clicking, no
// re-analysis needed. Preference persists locally; re-applied whenever
// segments load or change (including after a fresh analysis run).
const AUTO_HIDE_MENUS_KEY = 'vc_autoHideMenus';
try { autoHideMenusCheckbox.checked = localStorage.getItem(AUTO_HIDE_MENUS_KEY) === '1'; } catch (e) { /* storage blocked */ }
autoHideMenusCheckbox.addEventListener('change', () => {
  try { localStorage.setItem(AUTO_HIDE_MENUS_KEY, autoHideMenusCheckbox.checked ? '1' : '0'); } catch (e) { /* storage blocked */ }
  if (autoHideMenusCheckbox.checked) autoHideMatchingMenus();
});

const MENU_NAME_PATTERN = /menu/i;
function findMenuLikeIndices() {
  return currentSegments
    .map((seg, i) => ({ seg, i }))
    .filter(({ seg }) => !seg.isMenu && (MENU_NAME_PATTERN.test(seg.label || '') || MENU_NAME_PATTERN.test(seg.labelPt || '')))
    .map(({ i }) => i);
}

async function autoHideMatchingMenus() {
  const indices = findMenuLikeIndices();
  if (!indices.length) return;
  currentSegments = await window.api.setMenu(currentClip.path, 'bulkHide', { indices });
  renderTimeline();
}

// ---------- Hidden (menu) segments ----------
// Segments flagged isMenu never show in the segment list and get
// auto-skipped during playback (see the timeupdate listener below) — the
// video file itself is untouched. This collapsible panel is the only place
// they're still visible, so there's a way back (unhide) for anything
// marked by mistake.
const hiddenMenuPanel = document.getElementById('hiddenMenuPanel');
const hiddenMenuToggle = document.getElementById('hiddenMenuToggle');
const hiddenMenuList = document.getElementById('hiddenMenuList');
let hiddenMenuListOpen = false;

function renderHiddenMenuList() {
  const hidden = currentSegments
    .map((seg, i) => ({ seg, i }))
    .filter(({ seg }) => seg.isMenu);

  if (!hidden.length) {
    hiddenMenuPanel.classList.add('hidden');
    return;
  }
  hiddenMenuPanel.classList.remove('hidden');
  hiddenMenuToggle.textContent = `${hiddenMenuListOpen ? '▾' : '▸'} ${hidden.length} hidden menu segment${hidden.length === 1 ? '' : 's'}`;
  hiddenMenuList.classList.toggle('hidden', !hiddenMenuListOpen);

  hiddenMenuList.innerHTML = '';
  hidden.forEach(({ seg, i }) => {
    const row = document.createElement('div');
    row.className = 'hidden-menu-row';
    row.innerHTML = `
      <span>${fmtTime(seg.start)} &ndash; ${fmtTime(seg.end)} (${fmtTime(seg.end - seg.start)})</span>
      <button class="btn-ghost btn-sm">Unhide</button>
    `;
    row.querySelector('button').addEventListener('click', () => unhideMenuSegment(i));
    hiddenMenuList.appendChild(row);
  });
}

hiddenMenuToggle.addEventListener('click', () => {
  hiddenMenuListOpen = !hiddenMenuListOpen;
  renderHiddenMenuList();
});

async function unhideMenuSegment(index) {
  const seg = currentSegments[index];
  if (!seg) return;
  const action = seg.source === 'manual-menu' ? 'remove' : 'toggle';
  currentSegments = await window.api.setMenu(currentClip.path, action, { index });
  renderTimeline();
}

// ---------- Custom range selection (drag on the timeline) ----------
// Lets you clip any arbitrary start/end, not just AI-detected segments —
// dragging on the timeline bar draws a selection, whose edges can then be
// dragged independently to fine-tune, and exports through the same
// window.api.exportClip IPC call the per-segment "Export" button uses.
let selection = null; // { start, end } in seconds, or null

function timeFromClientX(clientX) {
  const rect = timelineEl.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  return frac * (video.duration || currentClip?.duration || 1);
}

function renderSelection() {
  if (!selection) {
    selectionOverlay.classList.add('hidden');
    selectionCard.classList.add('hidden');
    return;
  }
  const duration = video.duration || currentClip?.duration || 1;
  const leftPct = (selection.start / duration) * 100;
  const widthPct = ((selection.end - selection.start) / duration) * 100;
  selectionOverlay.style.left = `${leftPct}%`;
  selectionOverlay.style.width = `${widthPct}%`;
  selectionOverlay.classList.remove('hidden');

  selectionCard.classList.remove('hidden');
  selectionTimeEl.textContent = `${fmtTime(selection.start)} → ${fmtTime(selection.end)} · ${fmtTime(selection.end - selection.start)} long`;
}

function setSelection(start, end) {
  const duration = video.duration || currentClip?.duration || 1;
  const s = Math.max(0, Math.min(start, end));
  const e = Math.min(duration, Math.max(start, end));
  if (e - s < 0.1) { selection = null; } else { selection = { start: s, end: e }; }
  renderSelection();
}

function clearSelection() { selection = null; renderSelection(); }

timelineEl.addEventListener('mousedown', (e) => {
  if (e.target.closest('.selection-handle')) return;
  const startX = e.clientX;
  const anchorTime = timeFromClientX(startX);
  let dragging = false;

  const onMove = (ev) => {
    if (!dragging && Math.abs(ev.clientX - startX) < 4) return;
    dragging = true;
    setSelection(anchorTime, timeFromClientX(ev.clientX));
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
  };
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
});

function startHandleDrag(which) {
  return (e) => {
    e.stopPropagation();
    e.preventDefault();
    const onMove = (ev) => {
      if (!selection) return;
      const newTime = timeFromClientX(ev.clientX);
      if (which === 'start') setSelection(newTime, selection.end);
      else setSelection(selection.start, newTime);
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };
}
selectionHandleStart.addEventListener('mousedown', startHandleDrag('start'));
selectionHandleEnd.addEventListener('mousedown', startHandleDrag('end'));

clearSelectionBtn.addEventListener('click', clearSelection);

exportSelectionBtn.addEventListener('click', async () => {
  if (!selection) return;
  exportSelectionBtn.disabled = true;
  const originalHtml = exportSelectionBtn.innerHTML;
  exportSelectionBtn.innerHTML = '<div class="spinner"></div> Exporting';
  try {
    const label = selectionLabelInput.value || 'clip';
    const outPath = await window.api.exportClip(currentClip.path, selection.start, selection.end, label);
    toast(`Exported "${label}"`, 'success');
    window.api.revealExport(outPath);
  } catch (err) {
    toast(`Export failed: ${err.message}`, 'error');
  } finally {
    exportSelectionBtn.innerHTML = originalHtml;
    exportSelectionBtn.disabled = false;
  }
});

const markMenuBtn = document.getElementById('markMenuBtn');
markMenuBtn.addEventListener('click', async () => {
  if (!selection) return;
  markMenuBtn.disabled = true;
  try {
    currentSegments = await window.api.setMenu(currentClip.path, 'add', { start: selection.start, end: selection.end });
    clearSelection();
    renderTimeline();
  } catch (err) {
    toast(`Couldn't mark: ${err.message}`, 'error');
  } finally {
    markMenuBtn.disabled = false;
  }
});

video.addEventListener('loadedmetadata', () => {
  renderTimeline();
  renderSelection();
  if (pendingSeek != null) {
    video.currentTime = pendingSeek;
    const idx = currentSegments.findIndex((s) => s.start <= pendingSeek && pendingSeek < s.end);
    if (idx >= 0) highlightSegment(idx);
    pendingSeek = null;
  }
});
video.addEventListener('timeupdate', () => {
  // Hidden (menu) ranges are skipped on the fly — the source file is never
  // touched, this just jumps the playhead past them as they're reached.
  const menuHit = currentSegments.find((s) => s.isMenu && video.currentTime >= s.start && video.currentTime < s.end);
  if (menuHit) { video.currentTime = menuHit.end; return; }

  const duration = video.duration || currentClip?.duration || 1;
  if (playheadEl) playheadEl.style.left = `${(video.currentTime / duration) * 100}%`;
  const idx = currentSegments.findIndex((s) => !s.isMenu && video.currentTime >= s.start && video.currentTime < s.end);
  if (idx >= 0) highlightSegment(idx);
});

document.getElementById('backBtn').addEventListener('click', () => {
  video.pause();
  playerView.classList.add('hidden');
  dashboardView.classList.remove('hidden');
  loadDashboard();
});

// ---------- Analysis ----------

let analysisCancelled = false;

analyzeBtn.addEventListener('click', async () => {
  analysisCancelled = false;
  analyzeBtn.disabled = true;
  stopAnalyzeBtn.disabled = false;
  progressBar.classList.remove('hidden');
  progressFill.style.width = '0%';
  progressFill.classList.remove('indeterminate');
  progressText.textContent = 'Starting analysis...';

  try {
    currentSegments = await window.api.analyzeClip(currentClip.path);
    renderTimeline();
    if (autoHideMenusCheckbox.checked) autoHideMatchingMenus();
    analyzeBtnText.textContent = 'Re-analyze Clip';
    if (analysisCancelled) {
      toast(`Stopped — kept ${currentSegments.length} labeled segments`, 'error');
    } else {
      toast(`Analysis complete — ${currentSegments.length} segments found`, 'success');
    }
  } catch (err) {
    toast(`Analysis failed: ${err.message}`, 'error');
  } finally {
    analyzeBtn.disabled = false;
    progressBar.classList.add('hidden');
  }
});

stopAnalyzeBtn.addEventListener('click', async () => {
  stopAnalyzeBtn.disabled = true;
  analysisCancelled = true;
  progressText.textContent = 'Stopping...';
  await window.api.stopAnalysis(currentClip.path);
});

window.api.onAnalyzeProgress((data) => {
  progressText.textContent = data.message || '';
  if (data.phase === 'cancelled') {
    progressFill.classList.remove('indeterminate');
    return;
  }
  if (typeof data.pct === 'number') {
    progressFill.classList.remove('indeterminate');
    progressFill.style.width = `${data.pct}%`;
  } else if (data.phase === 'labeling' && data.current && data.total) {
    progressFill.classList.remove('indeterminate');
    progressFill.style.width = `${(data.current / data.total) * 100}%`;
  } else {
    progressFill.classList.add('indeterminate');
  }
});

// ---------- Folder / settings ----------

document.getElementById('chooseFolderBtn').addEventListener('click', async () => {
  const folder = await window.api.chooseFolder();
  if (folder) loadDashboard();
});
document.getElementById('emptyChooseFolderBtn').addEventListener('click', async () => {
  const folder = await window.api.chooseFolder();
  if (folder) loadDashboard();
});

const settingsModal = document.getElementById('settingsModal');
document.getElementById('settingsBtn').addEventListener('click', async () => {
  const settings = await window.api.getSettings();
  document.getElementById('apiKeyInput').value = settings.openrouterApiKey || '';
  document.getElementById('modelInput').value = settings.model || 'google/gemini-3.5-flash-lite';
  settingsModal.classList.remove('hidden');
});
document.getElementById('closeSettingsBtn').addEventListener('click', () => settingsModal.classList.add('hidden'));

const translateExistingBtn = document.getElementById('translateExistingBtn');
const translateStatus = document.getElementById('translateStatus');
window.api.onTranslateProgress((data) => {
  translateStatus.textContent = data.message || '';
  if (data.done) {
    translateExistingBtn.disabled = false;
    translateStatus.textContent = `Done. Updated ${data.updated} clip(s), ${data.failed} failed.`;
    loadDashboard();
  }
});
translateExistingBtn.addEventListener('click', async () => {
  translateExistingBtn.disabled = true;
  translateStatus.textContent = 'Starting...';
  try {
    await window.api.translateExisting();
  } catch (e) {
    translateExistingBtn.disabled = false;
    translateStatus.textContent = `Failed: ${e.message}`;
  }
});
settingsModal.addEventListener('click', (e) => { if (e.target === settingsModal) settingsModal.classList.add('hidden'); });
document.getElementById('saveSettingsBtn').addEventListener('click', async () => {
  await window.api.setSettings({
    openrouterApiKey: document.getElementById('apiKeyInput').value,
    model: document.getElementById('modelInput').value,
  });
  settingsModal.classList.add('hidden');
  toast('Settings saved');
});

// ---------- Analyze All queue ----------

const queueBanner = document.getElementById('queueBanner');
const queueText = document.getElementById('queueText');
const queueFill = document.getElementById('queueFill');
const analyzeAllBtn = document.getElementById('analyzeAllBtn');
const stopQueueBtn = document.getElementById('stopQueueBtn');

analyzeAllBtn.addEventListener('click', async () => {
  const todo = dashboardClips.filter((c) => !c.analyzed);
  if (!todo.length) return;

  queueRunning = true;
  queueStopRequested = false;
  analyzeAllBtn.classList.add('hidden');
  queueBanner.classList.remove('hidden');
  stopQueueBtn.disabled = false;

  let done = 0;
  for (const clip of todo) {
    if (queueStopRequested) break;
    queueCurrentVideoPath = clip.path;
    queueText.textContent = `Analyzing ${done + 1} of ${todo.length}: ${clip.name}`;
    queueFill.classList.add('indeterminate');
    try {
      await window.api.analyzeClip(clip.path);
      done++;
    } catch (err) {
      toast(`Failed on ${clip.name}: ${err.message}`, 'error');
    }
  }

  queueCurrentVideoPath = null;
  queueRunning = false;
  queueBanner.classList.add('hidden');
  if (queueStopRequested) {
    toast(`Queue stopped — analyzed ${done} of ${todo.length} clips`, 'error');
  } else {
    toast(`Analyze All complete — ${done} clip${done === 1 ? '' : 's'} analyzed`, 'success');
  }
  loadDashboard();
});

stopQueueBtn.addEventListener('click', async () => {
  stopQueueBtn.disabled = true;
  queueStopRequested = true;
  queueText.textContent = 'Stopping after current clip...';
  if (queueCurrentVideoPath) await window.api.stopAnalysis(queueCurrentVideoPath);
});

window.api.onAnalyzeProgress((data) => {
  if (!queueRunning || data.videoPath !== queueCurrentVideoPath) return;
  if (typeof data.pct === 'number') {
    queueFill.classList.remove('indeterminate');
    queueFill.style.width = `${data.pct}%`;
  } else if (data.phase === 'labeling' && data.current && data.total) {
    queueFill.classList.remove('indeterminate');
    queueFill.style.width = `${(data.current / data.total) * 100}%`;
  } else {
    queueFill.classList.add('indeterminate');
  }
});

// ---------- Keyboard shortcuts in player ----------

document.addEventListener('keydown', (e) => {
  if (playerView.classList.contains('hidden')) return;
  if (document.activeElement.tagName === 'INPUT') return;
  if (e.code === 'Space') { e.preventDefault(); video.paused ? video.play() : video.pause(); }
  if (e.code === 'ArrowRight') { e.preventDefault(); video.currentTime = Math.min(video.currentTime + 5, video.duration); }
  if (e.code === 'ArrowLeft') { e.preventDefault(); video.currentTime = Math.max(video.currentTime - 5, 0); }
  if (e.code === 'Escape') { document.getElementById('backBtn').click(); }
});

loadDashboard();
