const fs = require('fs');
const path = require('path');

function sidecarPath(videoPath) {
  const dir = path.dirname(videoPath);
  const base = path.basename(videoPath, path.extname(videoPath));
  return path.join(dir, `${base}.segments.json`);
}

function loadSegments(videoPath) {
  const p = sidecarPath(videoPath);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch (e) {
    return null;
  }
}

function saveSegments(videoPath, segments) {
  const p = sidecarPath(videoPath);
  fs.writeFileSync(p, JSON.stringify(segments, null, 2));
}

module.exports = { loadSegments, saveSegments, sidecarPath };
