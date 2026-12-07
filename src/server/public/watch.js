const video = document.getElementById('video');
const timelineEl = document.getElementById('timeline');
const timelineRuler = document.getElementById('timelineRuler');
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
const timelineWrap = document.getElementById('timelineWrap');
const selectionOverlay = document.getElementById('selectionOverlay');
const selectionHandleStart = document.getElementById('selectionHandleStart');
const selectionHandleEnd = document.getElementById('selectionHandleEnd');
const selectionLabelInput = document.getElementById('selectionLabelInput');
const autoHideMenusCheckbox = document.getElementById('autoHideMenusCheckbox');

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

  const duration = video.duration || 1;

  for (let i = 0; i <= 10; i++) {
    const tt = (duration * i) / 10;
    const span = document.createElement('span');
    span.style.left = `${i * 10}%`;
    span.textContent = fmtTime(tt);
    timelineRuler.appendChild(span);
  }

  if (!currentSegments.length) {
    segmentCountEl.textContent = '';
    segmentPanelEl.innerHTML = `<div style="color:var(--text-secondary);font-size:12.5px;">${escapeHtml(t('watch.notAnalyzedYet'))}</div>`;
    segmentSearchInput.classList.add('hidden');
    return;
  }

  segmentSearchInput.classList.remove('hidden');
  timelineEl.classList.toggle('dense', currentSegments.length > 150);

  // Markers always reflect every segment — they're the structural map of
  // the whole recording, not something a search should hide. Only the list
  // below gets filtered (see renderSegmentPanel).
  currentSegments.forEach((seg, i) => {
    // Hidden (menu) segments get no marker at all — not even a dim one —
    // which also shrinks the timeline's total width (it's a flex row of
    // fixed-% children, not absolutely positioned), so the rest of the
    // recording compacts together instead of leaving a visible gap.
    if (seg.isMenu) return;

    const widthPct = ((seg.end - seg.start) / duration) * 100;
    const label = segLabel(seg);

    const marker = document.createElement('div');
    marker.style.width = `${widthPct}%`;
    marker.dataset.index = i;
    const color = colorForLabel(label);
    marker.className = 'marker';
    marker.style.background = color;
    marker.title = `${label} (${fmtTime(seg.start)} - ${fmtTime(seg.end)})`;
    marker.addEventListener('click', () => seekTo(i));
    timelineEl.appendChild(marker);
  });

  renderSegmentPanel(segmentSearchInput.value.trim());
  if (activeIndex < 0) showActive(0);
}

function renderSegmentPanel(query) {
  const q = query.toLowerCase();
  const visibleTotal = currentSegments.filter((seg) => !seg.isMenu).length;
  const indices = currentSegments
    .map((seg, i) => ({ seg, i }))
    .filter(({ seg }) => {
      if (seg.isMenu) return false;
      if (!q) return true;
      const label = segLabel(seg);
      const description = segDescription(seg);
      return (label && label.toLowerCase().includes(q)) || (description && description.toLowerCase().includes(q));
    });

  segmentCountEl.textContent = q
    ? t('watch.matchingClips', { matched: indices.length, total: visibleTotal, query: query.trim() })
    : tn('watch.allClips', visibleTotal);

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
      <button class="btn-ghost btn-sm hide-seg-btn" title="${escapeHtml(t('watch.markMenu'))}">${escapeHtml(t('watch.hide'))}</button>
    `;
    row.querySelector('.seg-left').addEventListener('click', (e) => {
      if (e.target.tagName === 'INPUT') return;
      seekTo(i);
    });
    row.querySelector('.hide-seg-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      hideSegment(i);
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

// ---------- Hidden (menu) segments ----------
// Segments flagged isMenu never show in the legend/list/active-card and get
// auto-skipped during playback (see the timeupdate listener below) — the
// video file itself is untouched. This collapsible panel is the only place
// they're still visible, so there's a way back (unhide) for anything
// marked by mistake.
// "Auto-hide menus" checkbox, top right. When on, any already-labeled
// segment whose name matches "menu" (e.g. an AI-detected "In-game menu")
// gets hidden automatically — no manual clicking, no re-analysis needed.
// Preference persists per-browser; re-applied whenever segments load or
// change (including after a fresh analysis run).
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
  try {
    const result = await api(`/api/clipsearch/clip/${encodePath(clipName)}/menu`, {
      method: 'POST',
      body: JSON.stringify({ action: 'bulkHide', indices }),
    });
    currentSegments = result.segments;
    activeIndex = -1;
    renderTimeline();
  } catch (e) { /* non-fatal — user can still hide manually */ }
}

// Hides an already AI-detected segment (e.g. one labeled "In-game menu") in
// place — toggles isMenu on it directly, no need to re-drag a selection or
// re-analyze the clip.
async function hideSegment(index) {
  try {
    const result = await api(`/api/clipsearch/clip/${encodePath(clipName)}/menu`, {
      method: 'POST',
      body: JSON.stringify({ action: 'toggle', index }),
    });
    currentSegments = result.segments;
    activeIndex = -1;
    renderTimeline();
  } catch (e) {
    alert(t('watch.menuMarkFailed', { message: e.message }));
  }
}

function showActive(index) {
  activeIndex = index;
  const seg = currentSegments[index];
  if (!seg || seg.isMenu) { activeCard.classList.add('hidden'); return; }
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

video.addEventListener('loadedmetadata', () => { renderTimeline(); renderSelection(); });

// While a custom range is selected, playback is confined to it — like
// previewing a trim in a real editor rather than it just being a marker
// drawn on the timeline. Pressing play jumps into the range if the playhead
// is currently outside it, and reaching the end pauses instead of running
// into the rest of the recording.
video.addEventListener('play', () => {
  if (!selection) return;
  if (video.currentTime < selection.start || video.currentTime >= selection.end) {
    video.currentTime = selection.start;
  }
});

video.addEventListener('timeupdate', () => {
  if (selection && video.currentTime >= selection.end) {
    video.currentTime = selection.end;
    video.pause();
    return;
  }

  // Hidden (menu) ranges are skipped on the fly — the source file is never
  // touched, this just jumps the playhead past them as they're reached.
  const menuHit = currentSegments.find((s) => s.isMenu && video.currentTime >= s.start && video.currentTime < s.end);
  if (menuHit) { video.currentTime = menuHit.end; return; }

  const idx = currentSegments.findIndex((s) => !s.isMenu && video.currentTime >= s.start && video.currentTime < s.end);
  if (idx >= 0 && idx !== activeIndex) showActive(idx);
});

// ---------- Custom player controls (replaces the browser's native <video controls>) ----------
const playPauseBtn = document.getElementById('playPauseBtn');
const iconPlay = playPauseBtn.querySelector('.icon-play');
const iconPause = playPauseBtn.querySelector('.icon-pause');
const curTimeEl = document.getElementById('curTimeEl');
const durTimeEl = document.getElementById('durTimeEl');
const timelinePlayhead = document.getElementById('timelinePlayhead');
const muteBtn = document.getElementById('muteBtn');
const iconVolOn = muteBtn.querySelector('.icon-vol-on');
const iconVolOff = muteBtn.querySelector('.icon-vol-off');
const volumeSlider = document.getElementById('volumeSlider');
const fullscreenBtn = document.getElementById('fullscreenBtn');

playPauseBtn.addEventListener('click', () => { video.paused ? video.play() : video.pause(); });

function skip(deltaSeconds) {
  video.currentTime = Math.min(Math.max(video.currentTime + deltaSeconds, 0), video.duration || Infinity);
}
document.getElementById('skipBack10Btn').addEventListener('click', () => skip(-10));
document.getElementById('skipBack1Btn').addEventListener('click', () => skip(-1));
document.getElementById('skipFwd1Btn').addEventListener('click', () => skip(1));
document.getElementById('skipFwd10Btn').addEventListener('click', () => skip(10));
video.addEventListener('play', () => { iconPlay.classList.add('hidden'); iconPause.classList.remove('hidden'); });
video.addEventListener('pause', () => { iconPlay.classList.remove('hidden'); iconPause.classList.add('hidden'); });

video.addEventListener('loadedmetadata', () => { durTimeEl.textContent = fmtTime(video.duration); });
video.addEventListener('timeupdate', () => {
  curTimeEl.textContent = fmtTime(video.currentTime);
  // The timeline itself is the only scrubber now — move its playhead line
  // instead of a separate progress bar in the control row.
  const pct = video.duration ? (video.currentTime / video.duration) * 100 : 0;
  timelinePlayhead.style.left = `${pct}%`;
});

function syncMuteIcon() {
  const isMuted = video.muted || video.volume === 0;
  iconVolOn.classList.toggle('hidden', isMuted);
  iconVolOff.classList.toggle('hidden', !isMuted);
}
muteBtn.addEventListener('click', () => { video.muted = !video.muted; syncMuteIcon(); });
volumeSlider.addEventListener('input', () => {
  video.volume = parseFloat(volumeSlider.value);
  video.muted = video.volume === 0;
  syncMuteIcon();
});

// Controls now live in the timeline panel, not attached to the video itself
// (see below), so fullscreen targets the video element directly — the
// browser's own minimal fullscreen UI takes over, same as any <video>.
fullscreenBtn.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else video.requestFullscreen();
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

// ---------- Custom range selection (drag on the timeline) ----------
// Lets you clip any arbitrary start/end, not just AI-detected segments —
// dragging on the timeline bar draws a selection, whose edges can then be
// dragged independently to fine-tune, and exports through the same
// /api/clipsearch/export endpoint the per-segment "Export this clip" uses.
let selection = null; // { start, end } in seconds, or null

// Coalesces scrub-preview seeks to at most one per animation frame — mouse-
// move fires far more often than that, and setting video.currentTime is a
// real seek each time (expensive, especially off an HDD-backed file), so
// without this a fast drag queues up far more seeks than the player can
// actually keep up with.
let scrubRaf = null;
let pendingScrubTime = null;
function scheduleScrub(t) {
  pendingScrubTime = t;
  if (scrubRaf) return;
  scrubRaf = requestAnimationFrame(() => {
    video.currentTime = pendingScrubTime;
    scrubRaf = null;
  });
}

function timeFromClientX(clientX) {
  const rect = timelineEl.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  return frac * (video.duration || 1);
}

// Parses "SS", "MM:SS" or "H:MM:SS" (fractional seconds allowed on the last
// part) into seconds — what the range-builder's typed start/end fields take.
function parseTimeToSeconds(str) {
  if (!str) return NaN;
  const parts = str.trim().split(':');
  if (!parts.length || parts.some((p) => p.trim() === '' || isNaN(Number(p)))) return NaN;
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}

// Holds a start or end the user has set in the range builder before the
// other one is also set — kept separate from `selection` so setting just
// one bound never invents a guess for the other (no more auto-picking an
// end 5s after a typed/"current time" start).
let draftStart = null;
let draftEnd = null;

function renderSelection() {
  if (!selection) {
    selectionOverlay.classList.add('hidden');
    rangeBuilderSummary.textContent = '';
    // Don't blank a field the user is actively typing into, and keep
    // showing whichever bound has already been set on its own.
    if (document.activeElement !== rangeStartInput) rangeStartInput.value = draftStart != null ? fmtTime(draftStart) : '';
    if (document.activeElement !== rangeEndInput) rangeEndInput.value = draftEnd != null ? fmtTime(draftEnd) : '';
    return;
  }
  draftStart = selection.start;
  draftEnd = selection.end;
  const duration = video.duration || 1;
  const leftPct = (selection.start / duration) * 100;
  const widthPct = ((selection.end - selection.start) / duration) * 100;
  selectionOverlay.style.left = `${leftPct}%`;
  selectionOverlay.style.width = `${widthPct}%`;
  selectionOverlay.classList.remove('hidden');

  const summary = t('watch.selectionTimeRange', {
    start: fmtTime(selection.start),
    end: fmtTime(selection.end),
    duration: fmtTime(selection.end - selection.start),
  });
  rangeBuilderSummary.textContent = summary;
  if (document.activeElement !== rangeStartInput) rangeStartInput.value = fmtTime(selection.start);
  if (document.activeElement !== rangeEndInput) rangeEndInput.value = fmtTime(selection.end);
}

function setSelection(start, end) {
  const duration = video.duration || 1;
  const s = Math.max(0, Math.min(start, end));
  const e = Math.min(duration, Math.max(start, end));
  if (e - s < 0.1) { selection = null; } else { selection = { start: s, end: e }; }
  renderSelection();
  // The player follows whatever is currently selected — so drawing, typing,
  // or dragging a range always previews from its start rather than leaving
  // the playhead wherever it happened to be.
  if (selection) video.currentTime = selection.start;
}

// The timeline is both the scrubber and the range-selector: a plain click
// seeks the playhead there (like clicking any editor's timeline); dragging
// past a small threshold instead draws/adjusts a custom selection.
timelineEl.addEventListener('mousedown', (e) => {
  if (e.target.closest('.selection-handle')) return; // handled separately below
  const startX = e.clientX;
  const anchorTime = timeFromClientX(startX);
  let dragging = false;

  const onMove = (ev) => {
    if (!dragging && Math.abs(ev.clientX - startX) < 4) return;
    dragging = true;
    const t = timeFromClientX(ev.clientX);
    setSelection(anchorTime, t);
    // setSelection snaps the player to the selection's start; override that
    // here so the main viewer instead shows the frame right under the
    // cursor as you drag — the live scrub preview.
    scheduleScrub(t);
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    // A plain click directly on a marker is handled by the marker's own
    // click handler (seekTo, which also starts playback and highlights the
    // segment) — skip the generic pixel-based seek so it isn't immediately
    // overridden by that, which was causing a redundant double-seek.
    if (!dragging && !e.target.closest('.marker')) video.currentTime = anchorTime;
  };
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
});

// ---------- Hover scrub-preview ----------
// A small frame + timecode that follows the cursor above the timeline,
// fetched from the same thumbnail cache the segment list uses. Rounded to
// the nearest second so moving the mouse doesn't spam the thumbnail
// endpoint with a brand-new timestamp on every pixel.
const hoverPreview = document.getElementById('hoverPreview');
const hoverPreviewImg = document.getElementById('hoverPreviewImg');
const hoverPreviewTime = document.getElementById('hoverPreviewTime');
let hoverPreviewSec = null;
let timelinePointerDown = false;
timelineEl.addEventListener('mousedown', () => { timelinePointerDown = true; });
document.addEventListener('mouseup', () => { timelinePointerDown = false; });

timelineWrap.addEventListener('mousemove', (e) => {
  if (timelinePointerDown || !video.duration) { hoverPreview.classList.add('hidden'); return; }
  const rect = timelineEl.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  const t = frac * video.duration;
  hoverPreview.classList.remove('hidden');
  hoverPreview.style.left = `${frac * 100}%`;
  hoverPreviewTime.textContent = fmtTime(t);
  const sec = Math.floor(t);
  if (sec !== hoverPreviewSec) {
    hoverPreviewSec = sec;
    hoverPreviewImg.src = `/api/clipsearch/thumbnail/${encodePath(clipName)}?t=${sec}`;
  }
});
timelineWrap.addEventListener('mouseleave', () => { hoverPreview.classList.add('hidden'); hoverPreviewSec = null; });

function startHandleDrag(which) {
  return (e) => {
    e.stopPropagation();
    e.preventDefault();
    const onMove = (ev) => {
      if (!selection) return;
      const newTime = timeFromClientX(ev.clientX);
      if (which === 'start') setSelection(newTime, selection.end);
      else setSelection(selection.start, newTime);
      // Live scrub preview — show the frame at whichever edge is being
      // dragged, not wherever setSelection's "follow the start" jump left it.
      scheduleScrub(newTime);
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

function copyRangeLink(btn) {
  if (!selection) return;
  const url = new URL(location.href);
  url.searchParams.set('start', selection.start.toFixed(2));
  url.searchParams.set('end', selection.end.toFixed(2));
  url.searchParams.delete('t');
  copyToClipboard(url.toString(), btn);
}

// ---------- Range builder side panel ----------
// Lets the start/end be set three ways: type a timestamp directly, or
// scrub the video to a spot and click "Use current time" to save it — then
// export to a file or copy a shareable URL, same as the timeline-drag
// selection (they're the same underlying `selection` state).
const rangeStartInput = document.getElementById('rangeStartInput');
const rangeEndInput = document.getElementById('rangeEndInput');
const rangeBuilderSummary = document.getElementById('rangeBuilderSummary');
const rangeBuilderStatus = document.getElementById('rangeBuilderStatus');

// Sets just one bound — if the other bound isn't set yet, this is as far as
// it goes (no invented end/start); the range only becomes a real,
// exportable selection once both have been set explicitly.
function setDraftStart(value) {
  draftStart = value;
  if (draftEnd != null) setSelection(draftStart, draftEnd);
  else { selection = null; renderSelection(); }
}
function setDraftEnd(value) {
  draftEnd = value;
  if (draftStart != null) setSelection(draftStart, draftEnd);
  else { selection = null; renderSelection(); }
}

function applyTypedStart() {
  const parsed = parseTimeToSeconds(rangeStartInput.value);
  if (isNaN(parsed)) { renderSelection(); return; } // bad input — snap back to last valid value
  setDraftStart(parsed);
}
function applyTypedEnd() {
  const parsed = parseTimeToSeconds(rangeEndInput.value);
  if (isNaN(parsed)) { renderSelection(); return; }
  setDraftEnd(parsed);
}
rangeStartInput.addEventListener('change', applyTypedStart);
rangeEndInput.addEventListener('change', applyTypedEnd);
rangeStartInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyTypedStart(); rangeStartInput.blur(); } });
rangeEndInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyTypedEnd(); rangeEndInput.blur(); } });

document.getElementById('rangeStartNowBtn').addEventListener('click', () => setDraftStart(video.currentTime));
document.getElementById('rangeEndNowBtn').addEventListener('click', () => setDraftEnd(video.currentTime));
document.getElementById('rangeClearBtn').addEventListener('click', () => { selection = null; draftStart = null; draftEnd = null; renderSelection(); });
document.getElementById('rangeExportFileBtn').addEventListener('click', (e) => exportSelection(e.target, rangeBuilderStatus));
document.getElementById('rangeExportUrlBtn').addEventListener('click', (e) => copyRangeLink(e.target));

// Shared by the selection card's "Export selection" button and the top
// banner's "Download selected clip from URL" button (shown when this page
// was opened via a shared "?start=&end=" range link) — both cut the exact
// same selection on demand, just reporting status into different elements.
async function exportSelection(button, statusEl, autoDownload = false) {
  if (!selection) return;
  button.disabled = true;
  statusEl.textContent = t('watch.exporting');
  try {
    const result = await api(`/api/clipsearch/export/${encodePath(clipName)}`, {
      method: 'POST',
      body: JSON.stringify({ start: selection.start, end: selection.end, label: selectionLabelInput.value || 'clip' }),
    });
    const linkText = t('watch.exportedDownload', { name: result.fileName }).split(result.fileName);
    statusEl.innerHTML = `${escapeHtml(linkText[0])}<a href="${result.downloadUrl}" style="color:var(--blue)">${escapeHtml(result.fileName)}</a>${escapeHtml(linkText[1] || '')}`;
    if (autoDownload) {
      // Programmatic click on a real <a download> — the browser treats this
      // as a file download rather than a navigation, so the page stays put
      // and the save-file prompt/download just starts on its own.
      const a = document.createElement('a');
      a.href = result.downloadUrl;
      a.download = result.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
  } catch (e) {
    statusEl.textContent = t('watch.exportFailed', { message: e.message });
  } finally {
    button.disabled = false;
  }
}

const linkClipBanner = document.getElementById('linkClipBanner');
const downloadLinkClipBtn = document.getElementById('downloadLinkClipBtn');
const linkClipStatus = document.getElementById('linkClipStatus');
downloadLinkClipBtn.addEventListener('click', () => exportSelection(downloadLinkClipBtn, linkClipStatus));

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
    if (autoHideMenusCheckbox.checked) autoHideMatchingMenus();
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

  // Points at whatever FileBrowser source is actually configured, rather
  // than assuming the default "footage" name.
  try {
    const settings = await api('/api/clipsearch/settings');
    if (settings.fbSource) {
      document.getElementById('fbFolderLink').href = `/files/${encodeURIComponent(settings.fbSource)}/`;
    }
  } catch (e) { /* keep the default href — non-fatal */ }

  try {
    const data = await api(`/api/clipsearch/clip/${encodePath(clipName)}`);
    currentSegments = data.segments || [];
    video.src = data.videoUrl;
    if (!currentSegments.length) analyzeBtn.classList.remove('hidden');
    if (autoHideMenusCheckbox.checked) autoHideMatchingMenus();
    const params = new URLSearchParams(location.search);
    const jumpTo = parseFloat(params.get('t'));
    // A shared "?start=&end=" link restores the exact custom range someone
    // drew and sent, so whoever opens it sees the same selection pre-drawn
    // and can hit Export/Download immediately — no need to re-cut and
    // re-share a file every time the same range is wanted.
    const rangeStart = parseFloat(params.get('start'));
    const rangeEnd = parseFloat(params.get('end'));
    video.addEventListener('loadedmetadata', () => {
      clipMeta.textContent = `${fmtDuration(video.duration)} · ${tn('card.analyzedCount', currentSegments.length)}`;
      if (!isNaN(rangeStart) && !isNaN(rangeEnd) && rangeEnd > rangeStart) {
        setSelection(rangeStart, rangeEnd);
        video.currentTime = rangeStart;
        linkClipBanner.classList.remove('hidden');
      } else if (!isNaN(jumpTo)) {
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
