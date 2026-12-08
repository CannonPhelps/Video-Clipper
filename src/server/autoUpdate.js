// Self-update: on startup and on an interval, check the GitHub repo's latest
// release for a newer version than this build. If found, download the new
// server.exe, and hand off to a detached helper script that waits for this
// process to exit, swaps the exe, and relaunches it — so publishing a new
// GitHub release is enough to update the friend's machine, no manual steps
// or remote session required.
const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const { spawn } = require('child_process');

const REPO = 'CannonPhelps/Video-Clipper'; // owner/repo — edit if the repo is renamed/moved
const CURRENT_VERSION = require('../../package.json').version;
const CHECK_INTERVAL_MS = 60 * 60 * 1000; // hourly
// Must match the Scheduled Task name installer.js registers for server.exe.
const TASK_NAME = 'VideoClipper-Server';

function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'video-clipper-updater' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        httpsGetJson(res.headers.location).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`GET ${url} -> ${res.statusCode}`));
        return;
      }
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    }).on('error', reject);
  });
}

function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'video-clipper-updater' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        downloadFile(res.headers.location, destPath).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`GET ${url} -> ${res.statusCode}`));
        return;
      }
      const file = fs.createWriteStream(destPath);
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
      file.on('error', reject);
    }).on('error', reject);
  });
}

// Simple "x.y.z" comparison — good enough for our own release tags.
function isNewer(latest, current) {
  const a = latest.replace(/^v/, '').split('.').map(Number);
  const b = current.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

async function checkForUpdate(force = false) {
  if (!process.pkg) return { updated: false, reason: 'not-packaged' }; // only the packaged exe updates itself; dev runs via `npm run server`
  try {
    const release = await httpsGetJson(`https://api.github.com/repos/${REPO}/releases/latest`);
    const latestVersion = release.tag_name;
    if (!latestVersion) return { updated: false, reason: 'no-release' };
    if (!force && !isNewer(latestVersion, CURRENT_VERSION)) {
      return { updated: false, reason: 'up-to-date', latestVersion, currentVersion: CURRENT_VERSION };
    }

    const asset = (release.assets || []).find((a) => a.name === 'server.exe');
    if (!asset) {
      console.log(`[autoUpdate] release ${latestVersion} has no server.exe asset, skipping`);
      return { updated: false, reason: 'no-asset', latestVersion };
    }

    console.log(`[autoUpdate] updating ${CURRENT_VERSION} -> ${latestVersion}`);
    const exePath = process.execPath;
    const newExePath = exePath + '.new';
    await downloadFile(asset.browser_download_url, newExePath);

    // Explicitly stop + restart the Scheduled Task (rather than just
    // exiting and relying on its RestartOnFailure trigger) so the swap is
    // deterministic: /end guarantees the exe is unlocked before the move,
    // and /run relaunches it the same way Task Scheduler always does
    // (through the hidden-launcher.vbs wrapper installer.js set up), instead
    // of a raw `start` here duplicating that launch path.
    const helperPath = path.join(os.tmpdir(), 'video-clipper-update.bat');
    const helperScript = [
      '@echo off',
      `schtasks /end /tn "${TASK_NAME}" >nul 2>&1`,
      'timeout /t 2 /nobreak >nul',
      `move /y "${newExePath}" "${exePath}"`,
      `schtasks /run /tn "${TASK_NAME}"`,
      'del "%~f0"',
      '',
    ].join('\r\n');
    fs.writeFileSync(helperPath, helperScript);

    spawn('cmd.exe', ['/c', helperPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();

    console.log('[autoUpdate] handing off to updater, exiting');
    process.exit(0);
    return { updated: true, latestVersion }; // unreachable, but documents intent
  } catch (err) {
    console.log(`[autoUpdate] check failed: ${err.message}`);
    return { updated: false, reason: 'error', error: err.message };
  }
}

function startAutoUpdateChecks() {
  checkForUpdate();
  setInterval(checkForUpdate, CHECK_INTERVAL_MS);
}

module.exports = { startAutoUpdateChecks, checkForUpdate, isNewer };
