// Standalone installer for "Video Clipper" + FileBrowser Quantum, built with
// pkg into one installer.exe. Run by double-clicking on the target machine —
// no Node/npm required there, since this IS a compiled Node binary and the
// clip-search server it installs is also a precompiled exe (see
// package.json's build:server-exe). FileBrowser Quantum itself was already a
// standalone binary, bundled here as-is.
//
// What it does, in order:
//   1. Ask where the footage/clips folder is.
//   2. Copy filebrowser.exe + server.exe into an install directory.
//   3. Write both their config files pointing at that folder.
//   4. Warn (non-fatally) if ffmpeg/python aren't on PATH — needed for scene
//      detection, but the file manager + clip playback work without them.
//   5. Register two Scheduled Tasks ("at log on", restart on failure) so
//      both processes start automatically and this is truly "set and
//      forget" — no terminal, no npm, no manual restarts, ever again.
//   6. Start both now and open the browser.
const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');
const { execSync, spawn } = require('child_process');

const ASSETS_DIR = path.join(__dirname, 'assets');
const DEFAULT_INSTALL_DIR = 'C:\\VideoClipper';
// Written into every install dir on success. Its presence is how later runs
// (a reinstall/upgrade here, or the uninstaller) can tell "this folder is a
// Video Clipper install" from "this is Documents, or some other real folder
// the user happened to type" — see the safety check in main() and the
// matching one in uninstaller.js.
const MARKER_FILE = '.videoclipper-install.json';

// A single shared interface for the whole run — creating a fresh one per
// question can silently drop already-buffered stdin data between questions.
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function ask(question, defaultValue) {
  const suffix = defaultValue ? ` [${defaultValue}]` : '';
  return new Promise((resolve) => {
    try {
      rl.question(`${question}${suffix}: `, (answer) => {
        resolve(answer.trim() || defaultValue || '');
      });
    } catch (e) {
      // stdin already closed (e.g. piped input ran out) — nothing to wait for.
      resolve(defaultValue || '');
    }
  });
}

// A reasonable, memorable-ish default so pressing Enter still gives a real,
// known password — never relies on FileBrowser's own random-password-printed
// -to-a-hidden-console behavior, which is how the admin password got lost
// before.
function generateDefaultPassword() {
  const words = ['Clipper', 'Footage', 'Reel', 'Montage', 'Takeone'];
  const word = words[Math.floor(Math.random() * words.length)];
  const digits = Math.floor(1000 + Math.random() * 9000);
  return `${word}${digits}!`;
}

function checkOnPath(cmd) {
  try {
    execSync(`where ${cmd}`, { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

async function main() {
  console.log('=== Video Clipper + FileBrowser Quantum installer ===\n');

  const installDir = await ask('Install to', DEFAULT_INSTALL_DIR);

  // Refuse to touch a folder that's clearly something else (Documents,
  // Desktop, a project folder, ...) — only an empty folder, or one this
  // installer already created before (has the marker), is safe to write
  // into. This is what stops a typo/misclick here from later making the
  // uninstaller's "delete this folder" prompt catastrophic.
  if (fs.existsSync(installDir)) {
    const existing = fs.readdirSync(installDir);
    const isOurs = existing.includes(MARKER_FILE);
    if (existing.length > 0 && !isOurs) {
      console.error(
        `\n"${installDir}" already has ${existing.length} file(s)/folder(s) in it and doesn't look like a previous ` +
        `Video Clipper install. Refusing to install there — pick an empty folder (or the exact folder a previous ` +
        `install used) so this can never be confused with somewhere like Documents or Desktop.`
      );
      process.exit(1);
    }
  }

  const clipsFolder = await ask('Full path to your clips/footage folder (required)');
  if (!clipsFolder || !fs.existsSync(clipsFolder)) {
    console.error(`\nThat folder doesn't exist: "${clipsFolder}". Re-run and give a real path.`);
    process.exit(1);
  }
  const openrouterApiKey = await ask('OpenRouter API key for AI scene labeling (optional, press Enter to skip)', '');
  const adminPassword = await ask('FileBrowser admin password', generateDefaultPassword());

  console.log(`\nInstalling to ${installDir} ...`);
  fs.mkdirSync(installDir, { recursive: true });
  fs.mkdirSync(path.join(installDir, 'data'), { recursive: true });
  fs.writeFileSync(
    path.join(installDir, MARKER_FILE),
    JSON.stringify({ installedAt: new Date().toISOString() }, null, 2)
  );

  // ---- FileBrowser Quantum ----
  const fbDir = path.join(installDir, 'filebrowser-quantum');
  fs.mkdirSync(fbDir, { recursive: true });
  fs.copyFileSync(path.join(ASSETS_DIR, 'filebrowser.exe'), path.join(fbDir, 'filebrowser.exe'));
  // adminPassword set explicitly here (not left to FileBrowser's own
  // generate-a-random-one-and-print-it-once behavior) — that print goes to
  // this process's stdout, which we run with stdio:'ignore' below, so it was
  // silently lost. Setting it ourselves means we always know it and can show
  // it to the person installing.
  // userDefaults.preview.video:false — Quantum generates its own video
  // thumbnails by shelling out to ffmpeg per file, and on Windows each call
  // briefly flashes its own console window (a folder full of clips means a
  // burst of these). We already generate our own thumbnails for the
  // clip-search page, so there's no reason to pay that cost twice.
  const fbConfig = `http:\n  port: 8765\n  baseURL: "/"\nserver:\n  sources:\n    - path: "${clipsFolder.replace(/\\/g, '\\\\')}"\n      name: "footage"\nauth:\n  methods:\n    password:\n      enabled: true\n      minLength: 5\n      signup: false\n      adminPassword: "${adminPassword.replace(/"/g, '\\"')}"\nuserDefaults:\n  preview:\n    video: false\n`;
  fs.writeFileSync(path.join(fbDir, 'config.yaml'), fbConfig);

  // ---- Our clip-search server ----
  fs.copyFileSync(path.join(ASSETS_DIR, 'server.exe'), path.join(installDir, 'server.exe'));
  const crypto = require('crypto');
  const serverConfig = {
    port: 4800,
    clipsFolder,
    fbBaseUrl: 'http://localhost:8765',
    fbSource: 'footage',
    openrouterApiKey,
    openrouterModel: 'google/gemini-2.5-flash',
    jwtSecret: crypto.randomBytes(32).toString('hex'),
  };
  fs.writeFileSync(path.join(installDir, 'data', 'server-config.json'), JSON.stringify(serverConfig, null, 2));

  // ---- Prerequisite checks (non-fatal — the file manager still works without these) ----
  const missing = [];
  if (!checkOnPath('ffmpeg')) missing.push('ffmpeg (https://www.gyan.dev/ffmpeg/builds/ — add its bin folder to PATH)');
  if (!checkOnPath('python')) missing.push('python (https://python.org — check "Add to PATH" during install)');
  if (missing.length) {
    console.log('\n⚠ Scene detection + AI labeling need these on PATH (install later, then just reboot):');
    missing.forEach((m) => console.log(`  - ${m}`));
  }

  // ---- Auto-start on login, restart on crash ----
  console.log('\nRegistering auto-start tasks...');
  const taskDefs = [
    { name: 'VideoClipper-FileBrowser', exe: path.join(fbDir, 'filebrowser.exe'), cwd: fbDir },
    { name: 'VideoClipper-Server', exe: path.join(installDir, 'server.exe'), cwd: installDir },
  ];

  // Task Scheduler's Exec action has no "hide the window" setting of its own
  // — a console-subsystem exe run directly by a task still pops a visible
  // console in the interactive session, closeable (and thus killable) by
  // accident. Routing through wscript.exe + a one-line VBScript (Run with
  // windowStyle 0) is the standard trick to launch it with no window at all.
  const launcherPath = path.join(installDir, 'hidden-launcher.vbs');
  fs.writeFileSync(
    launcherPath,
    'Set shell = CreateObject("WScript.Shell")\r\n' +
    'shell.CurrentDirectory = WScript.Arguments(1)\r\n' +
    'shell.Run Chr(34) & WScript.Arguments(0) & Chr(34), 0, False\r\n'
  );

  const username = `${os.userInfo().domain || os.hostname()}\\${os.userInfo().username}`;
  for (const t of taskDefs) {
    try {
      execSync(`schtasks /delete /tn "${t.name}" /f`, { stdio: 'ignore' });
    } catch (e) { /* didn't exist yet — fine */ }
    const xmlPath = path.join(os.tmpdir(), `${t.name}.xml`);
    // schtasks' plain /create flags can't express restart-on-failure — only
    // the XML task definition format supports <RestartOnFailure>.
    const xml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${username}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${username}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>wscript.exe</Command>
      <Arguments>"${launcherPath}" "${t.exe}" "${t.cwd}"</Arguments>
      <WorkingDirectory>${t.cwd}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>`;
    fs.writeFileSync(xmlPath, '﻿' + xml, 'utf16le');
    execSync(`schtasks /create /tn "${t.name}" /xml "${xmlPath}" /f`, { stdio: 'inherit' });
    fs.unlinkSync(xmlPath);
  }

  // ---- Start now ----
  console.log('\nStarting FileBrowser Quantum + clip server...');
  spawn(taskDefs[0].exe, [], { cwd: taskDefs[0].cwd, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  await new Promise((r) => setTimeout(r, 1500));
  spawn(taskDefs[1].exe, [], { cwd: taskDefs[1].cwd, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  await new Promise((r) => setTimeout(r, 1500));

  try {
    execSync('start http://localhost:4800', { shell: true });
  } catch (e) { /* non-fatal — user can open it manually */ }

  console.log(`\nDone. Everything is installed in ${installDir} and will start automatically at login.`);
  console.log('Open http://localhost:4800 any time — log into FileBrowser there first if asked.');
  console.log(`\nFileBrowser login — username: admin   password: ${adminPassword}`);
  console.log('(write this down now — it is not shown anywhere else after this window closes)');
  console.log('\nPress Enter to close this window.');
  await ask('').catch(() => {});
  rl.close();
}

main().catch((e) => {
  console.error('\nInstaller failed:', e.message);
  console.log('\nPress Enter to close this window.');
  try {
    rl.question('', () => { rl.close(); process.exit(1); });
  } catch (e2) {
    process.exit(1);
  }
});
