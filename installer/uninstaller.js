// Standalone uninstaller for "Video Clipper" + FileBrowser Quantum. Reverses
// everything installer.js does: stops the two Scheduled Tasks, kills the
// running processes, deletes the tasks, and (on confirmation) removes the
// install directory. Never touches the user's actual clips/footage folder —
// that path lives outside the install dir entirely.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execSync, execFileSync } = require('child_process');

const DEFAULT_INSTALL_DIR = 'C:\\VideoClipper';
const TASK_NAMES = ['VideoClipper-FileBrowser', 'VideoClipper-Server'];
// installer.js writes this on every successful install. Its presence is the
// only thing that makes deleting a user-typed folder safe — without it, a
// typo'd path (Documents, Desktop, ...) confirmed with "yes" would wipe
// something real instead of this app.
const MARKER_FILE = '.videoclipper-install.json';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
function ask(question, defaultValue) {
  const suffix = defaultValue ? ` [${defaultValue}]` : '';
  return new Promise((resolve) => {
    try {
      rl.question(`${question}${suffix}: `, (answer) => resolve(answer.trim() || defaultValue || ''));
    } catch (e) {
      resolve(defaultValue || '');
    }
  });
}

function tryRun(cmd, opts) {
  try {
    execSync(cmd, { stdio: 'ignore', ...opts });
    return true;
  } catch (e) {
    return false;
  }
}

// Kill by matching the full image path rather than a bare process name —
// "server.exe" or "filebrowser.exe" alone could collide with something
// unrelated to this install. Embedding a backslash-heavy Windows path
// straight into a PowerShell -Command string is fragile (quoting rules
// differ between WQL, PowerShell, and whatever re-escapes it on the way
// there) — instead only the bare process name (no backslashes at all)
// crosses that boundary, and the real path comparison happens here in Node.
function killByPath(exePath) {
  const baseName = path.basename(exePath, '.exe');
  try {
    const out = execFileSync('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      `Get-Process -Name '${baseName.replace(/'/g, "''")}' -ErrorAction SilentlyContinue | Select-Object Id,Path | ConvertTo-Json -Compress`,
    ], { encoding: 'utf8' }).trim();
    if (!out) return 0;
    let candidates = JSON.parse(out);
    if (!Array.isArray(candidates)) candidates = [candidates];
    const target = path.resolve(exePath).toLowerCase();
    const matches = candidates.filter((c) => c.Path && path.resolve(c.Path).toLowerCase() === target);
    for (const c of matches) {
      try { process.kill(c.Id, 'SIGKILL'); } catch (e) { /* already gone */ }
    }
    return matches.length;
  } catch (e) {
    return 0;
  }
}

async function main() {
  console.log('=== Video Clipper + FileBrowser Quantum uninstaller ===\n');
  const installDir = await ask('Install directory to remove', DEFAULT_INSTALL_DIR);

  console.log('\nStopping Scheduled Tasks...');
  for (const name of TASK_NAMES) {
    tryRun(`schtasks /end /tn "${name}"`);
    if (tryRun(`schtasks /delete /tn "${name}" /f`)) {
      console.log(`  removed task: ${name}`);
    } else {
      console.log(`  (task not found: ${name} — already removed?)`);
    }
  }

  console.log('\nStopping running processes...');
  const killed = killByPath(path.join(installDir, 'server.exe'))
    + killByPath(path.join(installDir, 'filebrowser-quantum', 'filebrowser.exe'));
  console.log(killed ? `  stopped ${killed} process(es)` : '  (nothing was running)');

  if (!fs.existsSync(installDir)) {
    console.log(`\n${installDir} doesn't exist — nothing left to delete.`);
  } else if (!fs.existsSync(path.join(installDir, MARKER_FILE))) {
    console.log(
      `\n"${installDir}" doesn't look like a Video Clipper install (missing ${MARKER_FILE}) — ` +
      `refusing to delete it. If this really is the right folder but the marker is missing for some ` +
      `reason, remove it by hand instead of through this tool.`
    );
  } else {
    const confirm = await ask(
      `\nDelete ${installDir} entirely? This removes the server, FileBrowser Quantum, and its account/db — NOT your actual clips folder. (yes/no)`,
      'no'
    );
    if (confirm.toLowerCase() === 'yes' || confirm.toLowerCase() === 'y') {
      await new Promise((r) => setTimeout(r, 1000)); // let killed processes release file handles
      try {
        fs.rmSync(installDir, { recursive: true, force: true });
        console.log(`Deleted ${installDir}.`);
      } catch (e) {
        console.log(`Couldn't fully delete ${installDir}: ${e.message}`);
        console.log('(A file may still be locked — delete it by hand after a reboot if so.)');
      }
    } else {
      console.log(`Left ${installDir} in place — only the auto-start tasks and running processes were removed.`);
    }
  }

  console.log('\nDone. Press Enter to close this window.');
  await ask('').catch(() => {});
  rl.close();
}

main().catch((e) => {
  console.error('\nUninstaller failed:', e.message);
  console.log('\nPress Enter to close this window.');
  try {
    rl.question('', () => { rl.close(); process.exit(1); });
  } catch (e2) {
    process.exit(1);
  }
});
