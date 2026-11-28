const config = require('./serverConfig');

// encodeURIComponent on a whole relative path would also escape the "/"
// separators (as %2F), breaking URL routing — encode each segment on its
// own instead, so the literal "/" stays a real path separator.
function encodePath(relativePath) {
  return relativePath.split('/').map(encodeURIComponent).join('/');
}

async function listFolder(token, relativePath) {
  const url = `${config.get('fbBaseUrl')}/api/resources?path=${encodeURIComponent(relativePath || '/')}&source=${encodeURIComponent(config.get('fbSource'))}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`FileBrowser listing failed for "${relativePath}" (${res.status})`);
  return res.json();
}

// FileBrowser's directory listing is one level at a time (files/folders as
// separate arrays, see backend's iteminfo.FileInfo) — this walks every
// subfolder so clips organized into folders aren't invisible to search.
// Subfolders (one per restricted-upload user, plus any manual organizing)
// are fetched in parallel, not one `await` at a time — sequential was fine
// with zero/one subfolder but noticeably slowed down listing once per-user
// upload folders started piling up.
async function listAllFiles(token, relativePath = '') {
  const data = await listFolder(token, relativePath);
  const files = (data.files || []).map((f) => ({
    ...f,
    name: relativePath ? `${relativePath}/${f.name}` : f.name,
  }));
  const childResults = await Promise.all(
    (data.folders || []).map((folder) => {
      const childPath = relativePath ? `${relativePath}/${folder.name}` : folder.name;
      return listAllFiles(token, childPath);
    })
  );
  for (const childFiles of childResults) files.push(...childFiles);
  return files;
}

async function listRoot(token) {
  return listAllFiles(token, '');
}

async function tryReadFile(token, name) {
  try {
    return await readFile(token, name);
  } catch (e) {
    return null;
  }
}

async function readFile(token, name) {
  const url = `${config.get('fbBaseUrl')}/api/resources/download?source=${encodeURIComponent(config.get('fbSource'))}&file=${encodeURIComponent('/' + name)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`FileBrowser download failed for ${name} (${res.status})`);
  return res.text();
}

// Relative, not prefixed with fbBaseUrl — fbBaseUrl is where THIS server
// reaches FileBrowser Quantum internally (always localhost), not where the
// browser is. A relative path resolves against whatever host/tunnel domain
// the browser actually used, which our own server already proxies through.
function fileUrl(name) {
  return `/files/${encodeURIComponent(config.get('fbSource'))}/${encodePath(name)}`;
}

function downloadUrl(name) {
  return `/api/resources/download?source=${encodeURIComponent(config.get('fbSource'))}&file=${encodeURIComponent('/' + name)}`;
}

module.exports = { listRoot, readFile, tryReadFile, fileUrl, downloadUrl, encodePath };
