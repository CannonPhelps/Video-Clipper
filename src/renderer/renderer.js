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
  if (!query) return { matched: true, segment: null };
  const q = query.toLowerCase();
  if (clip.name.toLowerCase().includes(q)) return { matched: true, segment: null };
  const segments = clip.segments || [];
  const segment = segments.find(
    (s) =>
      (s.label && s.label.toLowerCase().includes(q)) ||
      (s.description && s.description.toLowerCase().includes(q)) ||
      (s.labelPt && s.labelPt.toLowerCase().includes(q)) ||
      (s.descriptionPt && s.descriptionPt.toLowerCase().includes(q))
  );
  if (segment) return { matched: true, segment };
  return { matched: false, segment: null };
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

  results.forEach(({ clip, segment }, i) => {
    const card = document.createElement('div');
    card.className = 'clip-card';
    card.style.animationDelay = `${Math.min(i * 30, 300)}ms`;
    card.innerHTML = `
      <div class="thumb-wrap">
        <div class="thumb-placeholder">
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" stroke="currentColor" stroke-width="1.5"/></svg>
        </div>
        <div class="play-overlay">
          <svg viewBox="0 0 24 24" width="40" height="40" fill="#fff"><circle cx="12" cy="12" r="11" fill="rgba(0,0,0,0.45)"/><path d="M10 8.5 16 12l-6 3.5v-7Z"/></svg>
        </div>
        <div class="duration-badge">${fmtTime(clip.duration)}</div>
      </div>
      <div class="card-body">
        <div class="name">${escapeHtml(clip.name)}</div>
        <div class="meta">
          <span>${fmtSize(clip.size)}</span>
          <span class="badge ${clip.analyzed ? 'analyzed' : 'unanalyzed'}">${clip.analyzed ? `${clip.segmentCount} clips` : 'Not analyzed'}</span>
        </div>
        ${segment ? `
        <div class="match-snippet">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="1.8"/><path d="M20 20l-3.5-3.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          <span>${escapeHtml(segment.label)} (${fmtTime(segment.start)})</span>
        </div>` : ''}
      </div>
    `;
    card.addEventListener('click', () => openPlayer(clip, segment));
    clipListEl.appendChild(card);

    window.api.getThumbnail(clip.path).then((url) => {
      const img = document.createElement('img');
      img.src = url;
      img.loading = 'lazy';
      const wrap = card.querySelector('.thumb-wrap');
      const placeholder = wrap.querySelector('.thumb-placeholder');
      img.onload = () => placeholder.replaceWith(img);
    }).catch(() => {});
  });
}

document.getElementById('searchInput').addEventListener('input', (e) => {
  searchQuery = e.target.value.trim();
  if (!dashboardView.classList.contains('hidden')) renderClipList();
});

// ---------- Player ----------

async function openPlayer(clip, jumpToSegment) {
  currentClip = clip;
  dashboardView.classList.add('hidden');
  playerView.classList.remove('hidden');
  playerTitle.textContent = clip.name;
  video.src = `file://${clip.path.replace(/\\/g, '/')}`;
  currentSegments = await window.api.getSegments(clip.path);
  analyzeBtnText.textContent = currentSegments.length ? 'Re-analyze Clip' : 'Analyze Clip';
  renderTimeline();
  pendingSeek = jumpToSegment ? jumpToSegment.start : null;
}

function paletteClass(i) {
  return `marker-palette-${i % 5}`;
}

function renderTimeline() {
  timelineEl.innerHTML = '';
  timelineRuler.innerHTML = '';
  segmentPanelEl.innerHTML = '';
  segmentCountEl.textContent = currentSegments.length
    ? `${currentSegments.length} segment${currentSegments.length === 1 ? '' : 's'}`
    : '';

  const duration = video.duration || currentClip.duration || 1;

  if (!currentSegments.length) {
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
    const leftPct = (seg.start / duration) * 100;
    const widthPct = ((seg.end - seg.start) / duration) * 100;

    const marker = document.createElement('div');
    marker.className = `marker ${paletteClass(i)}`;
    marker.style.left = `${leftPct}%`;
    marker.style.width = `${widthPct}%`;
    marker.title = `${seg.label} (${fmtTime(seg.start)} - ${fmtTime(seg.end)})`;
    marker.textContent = seg.label;
    marker.dataset.index = i;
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

    segmentPanelEl.appendChild(row);
  });

  if (!playheadEl) {
    playheadEl = document.createElement('div');
    playheadEl.className = 'playhead';
  }
  timelineEl.appendChild(playheadEl);
}

function highlightSegment(index) {
  document.querySelectorAll('.marker').forEach((m) => m.classList.toggle('active', Number(m.dataset.index) === index));
  document.querySelectorAll('.segment-row').forEach((r) => {
    const active = Number(r.dataset.index) === index;
    r.classList.toggle('active', active);
    if (active) r.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
}

video.addEventListener('loadedmetadata', () => {
  renderTimeline();
  if (pendingSeek != null) {
    video.currentTime = pendingSeek;
    const idx = currentSegments.findIndex((s) => s.start <= pendingSeek && pendingSeek < s.end);
    if (idx >= 0) highlightSegment(idx);
    pendingSeek = null;
  }
});
video.addEventListener('timeupdate', () => {
  const duration = video.duration || currentClip?.duration || 1;
  if (playheadEl) playheadEl.style.left = `${(video.currentTime / duration) * 100}%`;
  const idx = currentSegments.findIndex((s) => video.currentTime >= s.start && video.currentTime < s.end);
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
  document.getElementById('modelInput').value = settings.model || 'google/gemini-2.5-flash';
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
