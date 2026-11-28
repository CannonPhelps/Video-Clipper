const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('close', (code) => {
      if (code === 0) resolve(stderr);
      else reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-2000)}`));
    });
    proc.on('error', reject);
  });
}

async function probeDuration(videoPath) {
  const args = ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath];
  const out = await new Promise((resolve, reject) => {
    const proc = spawn('ffprobe', args, { windowsHide: true });
    let stdout = '';
    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.on('close', (code) => code === 0 ? resolve(stdout.trim()) : reject(new Error('ffprobe failed')));
    proc.on('error', reject);
  });
  return parseFloat(out);
}

// Extract a handful of sample frames (jpg) from within [start, end] for AI labeling.
async function extractSampleFrames(videoPath, start, end, outDir, count = 3) {
  fs.mkdirSync(outDir, { recursive: true });
  const duration = Math.max(end - start, 0.1);
  const framePaths = [];
  for (let i = 0; i < count; i++) {
    const t = start + (duration * (i + 1)) / (count + 1);
    const outPath = path.join(outDir, `frame_${i}.jpg`);
    await run('ffmpeg', ['-y', '-ss', String(t), '-i', videoPath, '-frames:v', '1', '-q:v', '2', outPath]);
    framePaths.push(outPath);
  }
  return framePaths;
}

// Grab a single thumbnail frame, resized, at a given timestamp.
async function extractThumbnail(videoPath, atSeconds, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await run('ffmpeg', [
    '-y',
    '-ss', String(atSeconds),
    '-i', videoPath,
    '-frames:v', '1',
    '-vf', 'scale=480:-1',
    '-q:v', '4',
    outPath,
  ]);
}

// Fast cut export: stream copy, no re-encode, so it's near-instant.
async function exportClip(videoPath, start, end, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const duration = Math.max(end - start, 0.1);
  // -ss before -i for fast seek; -c copy avoids re-encoding.
  await run('ffmpeg', [
    '-y',
    '-ss', String(start),
    '-i', videoPath,
    '-t', String(duration),
    '-c', 'copy',
    '-avoid_negative_ts', 'make_zero',
    outPath,
  ]);
}

module.exports = { probeDuration, extractSampleFrames, extractThumbnail, exportClip };
