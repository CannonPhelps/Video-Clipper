const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const config = require('./config');
const ffmpegLib = require('./ffmpeg');
const { detectScenes } = require('./sceneDetect');
const { labelSegment, translateSegments } = require('./openrouter');
const { loadSegments, saveSegments } = require('./segmentsStore');
const { mergeSimilarSegments } = require('./mergeSegments');

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.mov', '.avi', '.ts', '.flv', '.webm']);
const DEBUG = process.env.DEBUG_CLIPPER === '1';

const thumbsDir = path.join(app.getPath('userData'), 'thumbnails');
fs.mkdirSync(thumbsDir, { recursive: true });

let mainWindow;

function createWindow() {
  Menu.setApplicationMenu(null);
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#0c0c0e',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (DEBUG) {
    mainWindow.webContents.openDevTools({ mode: 'bottom' });
    mainWindow.webContents.on('console-message', (_evt, level, message) => {
      console.log(`[renderer] ${message}`);
    });
  }
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---- Settings ----

ipcMain.handle('settings:get', () => ({
  openrouterApiKey: config.get('openrouterApiKey'),
  model: config.get('model'),
  clipsFolder: config.get('clipsFolder'),
}));

ipcMain.handle('settings:set', (_evt, settings) => {
  if (settings.openrouterApiKey !== undefined) config.set('openrouterApiKey', settings.openrouterApiKey);
  if (settings.model !== undefined) config.set('model', settings.model);
  if (settings.clipsFolder !== undefined) config.set('clipsFolder', settings.clipsFolder);
  return true;
});

ipcMain.handle('settings:chooseFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
  if (result.canceled || result.filePaths.length === 0) return null;
  config.set('clipsFolder', result.filePaths[0]);
  return result.filePaths[0];
});

// ---- Dashboard: list clips ----

ipcMain.handle('clips:list', async () => {
  const folder = config.get('clipsFolder');
  if (!folder || !fs.existsSync(folder)) return [];

  const files = fs.readdirSync(folder).filter((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase()));

  const clips = await Promise.all(
    files.map(async (f) => {
      const fullPath = path.join(folder, f);
      const stat = fs.statSync(fullPath);
      const segments = loadSegments(fullPath);
      let duration = null;
      try {
        duration = await ffmpegLib.probeDuration(fullPath);
      } catch (e) {
        duration = null;
      }
      return {
        name: f,
        path: fullPath,
        size: stat.size,
        mtime: stat.mtimeMs,
        duration,
        analyzed: !!segments,
        segmentCount: segments ? segments.length : 0,
        segments: segments || [],
      };
    })
  );

  return clips.sort((a, b) => b.mtime - a.mtime);
});

ipcMain.handle('clips:getThumbnail', async (_evt, videoPath, atTime) => {
  const stat = fs.statSync(videoPath);
  const keySuffix = atTime != null ? `:${atTime.toFixed(1)}` : '';
  const key = crypto.createHash('md5').update(`${videoPath}:${stat.mtimeMs}${keySuffix}`).digest('hex');
  const thumbPath = path.join(thumbsDir, `${key}.jpg`);

  if (!fs.existsSync(thumbPath)) {
    let at = atTime;
    if (at == null) {
      let duration = 10;
      try {
        duration = await ffmpegLib.probeDuration(videoPath);
      } catch (e) { /* fall back to default */ }
      at = Math.min(Math.max(duration * 0.1, 1), duration - 0.5 > 0 ? duration - 0.5 : 0.5);
    }
    await ffmpegLib.extractThumbnail(videoPath, at, thumbPath);
  }

  return `file://${thumbPath.replace(/\\/g, '/')}`;
});

ipcMain.handle('clips:getSegments', (_evt, videoPath) => {
  return loadSegments(videoPath) || [];
});

ipcMain.handle('clips:renameSegment', (_evt, { videoPath, index, label }) => {
  const segments = loadSegments(videoPath) || [];
  if (segments[index]) {
    segments[index].label = label;
    saveSegments(videoPath, segments);
  }
  return segments;
});

// Marks a stretch of the recording (e.g. a game menu) as hidden without
// touching the actual video file — see server.js's '/clip/*/menu' for the
// shared semantics of each action (this is the Electron-local equivalent).
ipcMain.handle('clips:setMenu', (_evt, { videoPath, action, start, end, index, indices }) => {
  const segments = loadSegments(videoPath) || [];

  if (action === 'add') {
    segments.push({ start, end, label: 'Menu', labelPt: 'Menu', isMenu: true, source: 'manual-menu' });
    segments.sort((a, b) => a.start - b.start);
  } else if (action === 'toggle') {
    if (segments[index]) segments[index].isMenu = !segments[index].isMenu;
  } else if (action === 'remove') {
    if (segments[index]) segments.splice(index, 1);
  } else if (action === 'bulkHide') {
    // "Auto-hide menus" checkbox — idempotent (not a toggle), so flipping
    // it on/off repeatedly can't un-hide something hidden by hand.
    (indices || []).forEach((idx) => { if (segments[idx]) segments[idx].isMenu = true; });
  }

  saveSegments(videoPath, segments);
  return segments;
});

ipcMain.handle('clips:translateExisting', async (evt) => {
  const send = (payload) => evt.sender.send('translate:progress', payload);

  const folder = config.get('clipsFolder');
  const apiKey = config.get('openrouterApiKey');
  const model = config.get('model');
  if (!folder || !fs.existsSync(folder)) return { updated: 0, failed: 0 };
  if (!apiKey) throw new Error('No OpenRouter API key set.');

  const files = fs.readdirSync(folder).filter((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase()));

  let updated = 0;
  let failed = 0;
  let processed = 0;

  for (const f of files) {
    const fullPath = path.join(folder, f);
    const segments = loadSegments(fullPath);
    processed++;
    if (!segments || segments.length === 0) continue;

    const needsTranslation = segments.some((s) => s.label && !s.labelPt);
    if (!needsTranslation) continue;

    send({ message: `Translating ${f}...`, current: processed, total: files.length });

    try {
      await translateSegments(apiKey, model, segments, (partial) => saveSegments(fullPath, partial));
      updated++;
      console.log(`[translate] updated ${f}`);
    } catch (e) {
      failed++;
      console.error(`[translate] failed for ${f}:`, e);
    }
  }

  send({ message: 'Done.', current: files.length, total: files.length, done: true, updated, failed });
  return { updated, failed };
});

// ---- Analysis: scene detect + AI label, with progress events + cancellation ----

let activeAnalysis = null; // { videoPath, cancelled, proc }

ipcMain.handle('clips:analyze', async (evt, videoPath) => {
  const send = (payload) => evt.sender.send('analyze:progress', { videoPath, ...payload });

  const state = { videoPath, cancelled: false, proc: null };
  activeAnalysis = state;

  console.log(`[analyze] starting: ${videoPath}`);
  send({ phase: 'detecting', message: 'Detecting scene cuts...' });

  const detectStart = Date.now();
  let rawSegments;
  try {
    rawSegments = await detectScenes(
      videoPath,
      (progress) => {
        send({
          phase: 'detecting',
          message: `Detecting scene cuts... ${progress.pct.toFixed(0)}%`,
          pct: progress.pct,
        });
      },
      (proc) => { state.proc = proc; }
    );
  } catch (e) {
    if (state.cancelled) {
      console.log('[analyze] cancelled during scene detection');
      send({ phase: 'cancelled', message: 'Analysis stopped.' });
      activeAnalysis = null;
      return loadSegments(videoPath) || [];
    }
    console.error('[analyze] scene detection failed:', e);
    activeAnalysis = null;
    throw e;
  }
  state.proc = null;
  console.log(`[analyze] scene detection done in ${((Date.now() - detectStart) / 1000).toFixed(1)}s, found ${rawSegments.length} segments`);

  const apiKey = config.get('openrouterApiKey');
  const model = config.get('model');
  const tmpBase = path.join(os.tmpdir(), 'gta-clip-dashboard', path.basename(videoPath, path.extname(videoPath)));

  const segments = [];
  for (let i = 0; i < rawSegments.length; i++) {
    if (state.cancelled) {
      console.log(`[analyze] cancelled after ${i}/${rawSegments.length} segments labeled`);
      break;
    }

    const seg = rawSegments[i];
    send({
      phase: 'labeling',
      message: `Labeling segment ${i + 1} of ${rawSegments.length}...`,
      current: i + 1,
      total: rawSegments.length,
    });

    let label = `Clip ${i + 1}`;
    let description = '';
    let labelPt = '';
    let descriptionPt = '';

    if (apiKey) {
      try {
        const frameDir = path.join(tmpBase, `seg_${i}`);
        const frames = await ffmpegLib.extractSampleFrames(videoPath, seg.start, seg.end, frameDir, 3);
        const result = await labelSegment(apiKey, model, frames);
        label = result.label;
        description = result.description;
        labelPt = result.labelPt;
        descriptionPt = result.descriptionPt;
        fs.rmSync(frameDir, { recursive: true, force: true });
        console.log(`[analyze] segment ${i + 1}/${rawSegments.length} labeled: "${label}"`);
      } catch (e) {
        label = `Clip ${i + 1} (labeling failed)`;
        description = String(e.message || e);
        console.error(`[analyze] segment ${i + 1} labeling failed:`, e);
      }
    } else {
      console.warn('[analyze] no OpenRouter API key set, skipping AI labeling');
    }

    segments.push({ start: seg.start, end: seg.end, label, description, labelPt, descriptionPt });
  }

  const merged = mergeSimilarSegments(segments);
  saveSegments(videoPath, merged);
  const cancelled = state.cancelled;
  activeAnalysis = null;
  console.log(`[analyze] ${cancelled ? 'stopped early, ' : 'done, '}saved ${merged.length} segments (${segments.length} before merging similar adjacent ones)`);
  send(cancelled
    ? { phase: 'cancelled', message: `Stopped — kept ${merged.length} labeled segments.` }
    : { phase: 'done', message: 'Analysis complete.' });
  return merged;
});

ipcMain.handle('clips:stopAnalysis', (_evt, videoPath) => {
  if (!activeAnalysis || activeAnalysis.videoPath !== videoPath) return false;
  activeAnalysis.cancelled = true;
  if (activeAnalysis.proc) {
    console.log('[analyze] killing scene detection process');
    activeAnalysis.proc.kill();
  }
  return true;
});

// ---- Export ----

ipcMain.handle('clips:export', async (_evt, { videoPath, start, end, label }) => {
  const exportsDir = path.join(path.dirname(videoPath), 'exports');
  const safeName = String(label || 'clip').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 100);
  const outPath = path.join(exportsDir, `${safeName}.mp4`);
  await ffmpegLib.exportClip(videoPath, start, end, outPath);
  return outPath;
});

ipcMain.handle('clips:revealExport', (_evt, exportPath) => {
  shell.showItemInFolder(exportPath);
});
