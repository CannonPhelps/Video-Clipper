// Auth that piggybacks on FileBrowser Quantum's own login instead of a
// separate account system. Both services run on localhost, and FileBrowser's
// session cookie is set for Domain=localhost (not scoped to its port), so the
// browser sends it to us automatically on every request. We validate it by
// asking FileBrowser itself; FileBrowser remains the single source of truth
// for who's logged in and what they're allowed to touch.
const config = require('./serverConfig');

const COOKIE_NAME = 'filebrowser_quantum_jwt';

function extractToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) return authHeader.slice(7);
  if (req.cookies && req.cookies[COOKIE_NAME]) return req.cookies[COOKIE_NAME];
  return null;
}

async function requireFbAuth(req, res, next) {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ error: 'Not logged in to FileBrowser' });

  try {
    const me = await fetch(`${config.get('fbBaseUrl')}/api/users?username=self`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!me.ok) return res.status(401).json({ error: 'FileBrowser session is invalid or expired' });
    const user = await me.json();
    req.fbToken = token;
    req.fbUsername = user.username;
    req.fbIsAdmin = !!(user.permissions && user.permissions.admin);
    next();
  } catch (e) {
    return res.status(502).json({ error: `Could not reach FileBrowser at ${config.get('fbBaseUrl')}: ${e.message}` });
  }
}

// For endpoints meant to be called by an external script (a Premiere
// ExtendScript panel, a DaVinci Resolve Python script) rather than a browser
// with a FileBrowser login — a single shared secret instead of a session
// cookie. Grants full (admin-equivalent) access: these endpoints are opt-in
// automation, not a multi-user surface.
function requireScriptApiKey(req, res, next) {
  const expected = config.get('scriptApiKey');
  const provided = req.headers['x-api-key'] ||
    (req.headers.authorization && req.headers.authorization.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null);
  if (!expected || !provided || provided !== expected) {
    return res.status(401).json({ error: 'Missing or invalid x-api-key.' });
  }
  req.fbUsername = 'script';
  req.fbIsAdmin = true;
  next();
}

module.exports = { requireFbAuth, requireScriptApiKey, COOKIE_NAME };
