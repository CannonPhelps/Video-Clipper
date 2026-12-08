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
  cacheFolder: '',          // optional fast local drive (SSD) to mirror footage onto before ffmpeg/python touch it
  cacheMaxGB: 100,          // size budget for cacheFolder — oldest cached files are evicted past this
  fbBaseUrl: 'http://localhost:8765',   // the real FileBrowser Quantum instance
  fbSource: 'footage',                  // the "sources[].name" in filebrowser-quantum/config.yaml
  openrouterApiKey: '',
  openrouterModel: 'google/gemini-3.5-flash-lite',
  jwtSecret: '',
  // Bearer key for the headless /timeline/auto endpoint — lets an external
  // script (a Premiere ExtendScript panel, a DaVinci Resolve Python script)
  // call the API directly without holding a FileBrowser login session.
  scriptApiKey: '',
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
if (!config.scriptApiKey) {
  config.scriptApiKey = crypto.randomBytes(24).toString('hex');
  save(config);
}

module.exports = {
  // SCRIPT_API_KEY env var overrides the stored/auto-generated scriptApiKey —
  // lets you set a known key via the Scheduled Task's environment instead of
  // having to go read the random one out of server-config.json.
  get: (key) => (key === 'scriptApiKey' && process.env.SCRIPT_API_KEY) || config[key],
  set: (key, value) => {
    config[key] = value;
    save(config);
  },
  all: () => ({ ...config }),
};
