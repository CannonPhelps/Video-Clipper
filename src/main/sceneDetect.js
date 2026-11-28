const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Packaged by pkg, __dirname resolves into its read-only virtual snapshot —
// the external `python` process can't read from there, so extract the
// script to real disk once and spawn against that copy instead.
function resolveScriptPath() {
  const snapshotPath = path.join(__dirname, '..', 'python', 'detect_scenes.py');
  if (!process.pkg) return snapshotPath;
  const extractedPath = path.join(os.tmpdir(), 'gta-clip-dashboard', 'detect_scenes.py');
  fs.mkdirSync(path.dirname(extractedPath), { recursive: true });
  fs.copyFileSync(snapshotPath, extractedPath);
  return extractedPath;
}

function detectScenes(videoPath, onProgress, onProcess) {
  return new Promise((resolve, reject) => {
    const scriptPath = resolveScriptPath();
    console.log(`[sceneDetect] spawning: python ${scriptPath} "${videoPath}"`);
    const proc = spawn('python', [scriptPath, videoPath], { windowsHide: true });
    if (onProcess) onProcess(proc);
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      process.stderr.write(`[sceneDetect:py] ${d}`);
      const match = d.toString().match(/PROGRESS (\d+)\/(\d+) \(([\d.]+)%\)/);
      if (match && onProgress) {
        onProgress({ frame: Number(match[1]), totalFrames: Number(match[2]), pct: Number(match[3]) });
      }
    });
    proc.on('close', (code) => {
      console.log(`[sceneDetect] python exited with code ${code}`);
      if (code !== 0) {
        reject(new Error(`detect_scenes.py failed: ${stderr.slice(-2000)}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch (e) {
        reject(new Error(`Failed to parse scene detection output: ${stdout.slice(0, 500)}`));
      }
    });
    proc.on('error', reject);
  });
}

module.exports = { detectScenes };
