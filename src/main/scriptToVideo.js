// Proof of concept: upload a script (plain text, one beat per line) and get
// back a video assembled from existing clip-library segments whose AI labels
// best match each beat, in order.
//
// This is deliberately a standalone CLI, not wired into the server/UI yet —
// it exists to prove the matching + assembly idea works before investing in
// an API endpoint, job queue, and template-video handling.
//
// Usage:
//   node src/main/scriptToVideo.js <scriptFile.txt> <outputFile.mp4>
//
// Requires serverConfig's clipsFolder + openrouterApiKey/openrouterModel to
// already be set (same config the main app uses).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const config = require('../server/serverConfig');
const { loadSegments } = require('./segmentsStore');
const { exportClip } = require('./ffmpeg');
const { matchBeatsToSegments: matchIndices } = require('./openrouter');

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.mov', '.avi', '.ts', '.flv', '.webm']);

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-2000)}`))));
    proc.on('error', reject);
  });
}

// Walk the clips folder, loading every sidecar's segments into one flat,
// searchable pool. Each entry keeps the absolute video path alongside the
// segment's own fields so a match can be exported directly.
function collectSegmentPool(root) {
  const pool = [];
  function walk(dir) {
    for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, name.name);
      if (name.isDirectory()) {
        walk(full);
      } else if (VIDEO_EXTS.has(path.extname(name.name).toLowerCase())) {
        const segments = loadSegments(full);
        if (!Array.isArray(segments)) continue;
        for (const seg of segments) {
          pool.push({ videoPath: full, start: seg.start, end: seg.end, label: seg.label || '', description: seg.description || '' });
        }
      }
    }
  }
  walk(root);
  return pool;
}

async function matchBeatsToSegments(apiKey, model, beats, pool) {
  const indices = await matchIndices(apiKey, model, beats, pool);
  return indices.map((idx) => (idx === null ? null : pool[idx]));
}

async function concatClips(clipPaths, outputFile) {
  const listFile = path.join(os.tmpdir(), `script-video-${Date.now()}.txt`);
  fs.writeFileSync(listFile, clipPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
  try {
    // Re-encode (not stream copy) since matched clips may come from different
    // source files with differing codecs/resolutions — safe default for a POC.
    await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c:v', 'libx264', '-c:a', 'aac', outputFile]);
  } finally {
    fs.unlinkSync(listFile);
  }
}

async function main() {
  const [scriptFile, outputFile] = process.argv.slice(2);
  if (!scriptFile || !outputFile) {
    console.error('Usage: node scriptToVideo.js <scriptFile.txt> <outputFile.mp4>');
    process.exit(1);
  }

  const clipsFolder = config.get('clipsFolder');
  const apiKey = config.get('openrouterApiKey');
  const model = config.get('openrouterModel');
  if (!clipsFolder) throw new Error('clipsFolder is not configured');
  if (!apiKey) throw new Error('openrouterApiKey is not configured');

  const beats = fs.readFileSync(scriptFile, 'utf-8').split('\n').map((l) => l.trim()).filter(Boolean);
  console.log(`Loaded ${beats.length} script beats.`);

  console.log(`Scanning ${clipsFolder} for labeled segments...`);
  const pool = collectSegmentPool(clipsFolder);
  console.log(`Found ${pool.length} labeled segments across the clip library.`);
  if (!pool.length) throw new Error('No labeled segments found — run clip analysis first.');

  console.log('Matching beats to clips via OpenRouter...');
  const matches = await matchBeatsToSegments(apiKey, model, beats, pool);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'script-video-'));
  const exportedPaths = [];
  for (let i = 0; i < beats.length; i++) {
    const m = matches[i];
    if (!m) {
      console.log(`[${i}] "${beats[i]}" -> no match, skipping`);
      continue;
    }
    console.log(`[${i}] "${beats[i]}" -> "${m.label}" (${path.basename(m.videoPath)} @ ${m.start}-${m.end}s)`);
    const clipPath = path.join(tmpDir, `beat_${i}.mp4`);
    await exportClip(m.videoPath, m.start, m.end, clipPath);
    exportedPaths.push(clipPath);
  }

  if (!exportedPaths.length) throw new Error('No beats were matched to any clip — nothing to assemble.');

  console.log(`Concatenating ${exportedPaths.length} clips into ${outputFile}...`);
  await concatClips(exportedPaths, outputFile);

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('Done:', outputFile);
}

main().catch((err) => {
  console.error('Failed:', err.message);
  process.exit(1);
});
