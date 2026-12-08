// Triggers the remote server's force-update endpoint: downloads the latest
// GitHub release's server.exe and restarts the VideoClipper-Server task,
// even if the running version already matches.
// Usage: UPDATE_HOST=http://1.2.3.4:4800 UPDATE_KEY=<scriptApiKey> npm run force-update
const host = process.env.UPDATE_HOST || 'http://localhost:4800';
const key = process.env.UPDATE_KEY;

if (!key) {
  console.error('Missing UPDATE_KEY. Usage: UPDATE_HOST=<url> UPDATE_KEY=<scriptApiKey> npm run force-update');
  process.exit(1);
}

fetch(`${host}/api/update/force`, {
  method: 'POST',
  headers: { 'x-api-key': key },
})
  .then(async (res) => {
    const body = await res.json().catch(() => ({}));
    console.log(res.status, body);
  })
  .catch((err) => {
    console.error('Request failed:', err.message);
    process.exit(1);
  });
