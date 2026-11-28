const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Packaged by pkg, __dirname is inside its read-only virtual snapshot —
// config/thumbnails must live next to the real exe on disk instead.
const baseDir = process.pkg ? path.dirname(process.execPath) : __dirname;
const dataDir = path.join(baseDir, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const configPath = path.join(dataDir, 'server-config.json');

const defaults = {
  port: 4800,
  clipsFolder: '',          // local filesystem path (for running scene-detect directly on disk)
  fbBaseUrl: 'http://localhost:8765',   // the real FileBrowser Quantum instance
  fbSource: 'footage',                  // the "sources[].name" in filebrowser-quantum/config.yaml
  openrouterApiKey: '',
  openrouterModel: 'google/gemini-2.5-flash',
  jwtSecret: '',
  // Comma-separated FileBrowser usernames confined to their own folder (named
  // after their username) — the only non-admins allowed to upload, and only
  // within that folder. Every other non-admin is an "editor": full read/
  // export/download access to everything, but no upload at all.
  restrictedUsernames: '',
};

function load() {
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(configPath, JSON.stringify(defaults, null, 2));
    return { ...defaults };
  }
  return { ...defaults, ...JSON.parse(fs.readFileSync(configPath, 'utf-8')) };
}

function save(config) {
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
}

let config = load();
if (!config.jwtSecret) {
  config.jwtSecret = crypto.randomBytes(32).toString('hex');
  save(config);
}

module.exports = {
  get: (key) => config[key],
  set: (key, value) => {
    config[key] = value;
    save(config);
  },
  all: () => ({ ...config }),
};
