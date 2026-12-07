(function () {
  const transcriptInput = document.getElementById('transcriptInput');
  const matchBtn = document.getElementById('matchBtn');
  const matchStatus = document.getElementById('matchStatus');
  const resultsSection = document.getElementById('resultsSection');
  const beatList = document.getElementById('beatList');
  const exportBtn = document.getElementById('exportBtn');
  const exportStatus = document.getElementById('exportStatus');
  const fpsInput = document.getElementById('fpsInput');

  // The beats returned from /timeline/match, in order. Each with a `match`
  // (or null) and a `removed` flag the user can toggle before export.
  let beats = [];

  function fmtTime(s) {
    if (s == null || isNaN(s)) return '';
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${String(sec).padStart(2, '0')}`;
  }

  function renderBeats() {
    beatList.innerHTML = beats.map((b, i) => {
      if (b.removed) return '';
      const inner = b.match
        ? `<div class="tl-beat-match">${escapeHtml(b.match.name)} &middot; "${escapeHtml(b.match.label)}" &middot; ${fmtTime(b.match.start)}&ndash;${fmtTime(b.match.end)}</div>`
        : `<div class="tl-beat-nomatch">No matching clip found.</div>`;
      return `<div class="tl-beat" data-idx="${i}">
        <button class="btn-ghost btn-sm tl-beat-remove" data-remove="${i}">Remove</button>
        <div class="tl-beat-text">${escapeHtml(b.text)}</div>
        ${inner}
      </div>`;
    }).join('');
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  beatList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove]');
    if (!btn) return;
    beats[Number(btn.dataset.remove)].removed = true;
    renderBeats();
  });

  matchBtn.addEventListener('click', async () => {
    const transcript = transcriptInput.value;
    if (!transcript.trim()) {
      matchStatus.textContent = 'Paste a transcript first.';
      return;
    }
    matchBtn.disabled = true;
    matchStatus.textContent = 'Matching beats against your clip library...';
    resultsSection.classList.add('hidden');
    try {
      const res = await fetch('/api/clipsearch/timeline/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ transcript }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      beats = data.beats.map((b) => ({ ...b, removed: false }));
      const matched = beats.filter((b) => b.match).length;
      matchStatus.textContent = `Matched ${matched} of ${beats.length} beats.`;
      renderBeats();
      resultsSection.classList.remove('hidden');
    } catch (e) {
      matchStatus.textContent = `Error: ${e.message}`;
    } finally {
      matchBtn.disabled = false;
    }
  });

  exportBtn.addEventListener('click', async () => {
    const items = beats
      .filter((b) => !b.removed && b.match)
      .map((b) => ({ name: b.match.name, start: b.match.start, end: b.match.end, label: b.match.label }));
    if (!items.length) {
      exportStatus.textContent = 'No matched beats to export.';
      return;
    }
    exportBtn.disabled = true;
    exportStatus.textContent = 'Building FCPXML...';
    try {
      const fps = Number(fpsInput.value) || 30;
      const res = await fetch('/api/clipsearch/timeline/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ items, fps }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'ai-timeline.fcpxml';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      exportStatus.textContent = 'Downloaded ai-timeline.fcpxml — import it into Premiere Pro or DaVinci Resolve.';
    } catch (e) {
      exportStatus.textContent = `Error: ${e.message}`;
    } finally {
      exportBtn.disabled = false;
    }
  });
})();
