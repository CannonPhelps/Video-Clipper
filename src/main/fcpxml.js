// Builds an FCPXML 1.9 timeline that both Premiere Pro and DaVinci Resolve
// can import directly as a real, editable multi-clip sequence against the
// original source files — no rendering/re-encoding on our side.
//
// Time values use "<frames>/<fps>s" (FCPXML's rational time format), which
// is only exact for a whole-number fps. Good enough for an MVP; footage shot
// at 29.97/23.976 etc. would need proper NTSC rational denominators instead.

const path = require('path');

function escapeXml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}

function toFcpTime(seconds, fps) {
  return `${Math.round(seconds * fps)}/${fps}s`;
}

function toFileUrl(absolutePath) {
  const normalized = absolutePath.replace(/\\/g, '/');
  const withSlash = normalized.startsWith('/') ? normalized : `/${normalized}`;
  return `file://${withSlash.split('/').map(encodeURIComponent).join('/')}`;
}

// items: [{ videoPath (absolute), start, end, label, sourceDuration }]
// sourceDuration is the full source file's duration in seconds (from
// ffprobe) — FCPXML assets declare their own total duration separately from
// how much of them the clip actually uses.
function buildFcpxml(items, { fps = 30, width = 1920, height = 1080, projectName = 'AI Timeline' } = {}) {
  const assetByPath = new Map();
  let nextAssetId = 2; // r1 is the format
  for (const item of items) {
    if (!assetByPath.has(item.videoPath)) {
      assetByPath.set(item.videoPath, `r${nextAssetId++}`);
    }
  }

  const assetsXml = [...assetByPath.entries()].map(([videoPath, id]) => {
    const item = items.find((it) => it.videoPath === videoPath);
    const duration = toFcpTime(item.sourceDuration || item.end, fps);
    return `    <asset id="${id}" name="${escapeXml(path.basename(videoPath))}" src="${toFileUrl(videoPath)}" start="0s" duration="${duration}" hasVideo="1" hasAudio="1" audioSources="1" audioChannels="2" format="r1"/>`;
  }).join('\n');

  let offsetSeconds = 0;
  const clipsXml = items.map((item) => {
    const assetId = assetByPath.get(item.videoPath);
    const clipDuration = Math.max(item.end - item.start, 0.01);
    const xml = `      <asset-clip ref="${assetId}" offset="${toFcpTime(offsetSeconds, fps)}" duration="${toFcpTime(clipDuration, fps)}" start="${toFcpTime(item.start, fps)}" name="${escapeXml(item.label || path.basename(item.videoPath))}"/>`;
    offsetSeconds += clipDuration;
    return xml;
  }).join('\n');

  const totalDuration = toFcpTime(offsetSeconds, fps);

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.9">
  <resources>
    <format id="r1" name="FFVideoFormat${height}p${fps}" frameDuration="1/${fps}s" width="${width}" height="${height}"/>
${assetsXml}
  </resources>
  <library>
    <event name="${escapeXml(projectName)}">
      <project name="${escapeXml(projectName)}">
        <sequence format="r1" duration="${totalDuration}" tcStart="0s" tcFormat="NDF">
          <spine>
${clipsXml}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
}

module.exports = { buildFcpxml };
