// F-265-T03: the stand-in app of docs/decisions/app-contract.md. No real project and no owner data: it answers its
// health, counts a use, and ends on SIGTERM. STANDIN_PORT=0 takes a free port and prints it (tests).
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const { id, version } = JSON.parse(readFileSync(new URL('app.json', import.meta.url), 'utf8'));
const PAGE = `<!doctype html><title>Stand-in</title><h1>Stand-in</h1><script>
const ping = () => document.visibilityState === 'visible' && fetch('/used', { method: 'POST' });
ping();
setInterval(ping, 60_000);
</script>`;
let lastUse = new Date().toISOString();

const server = createServer((req, res) => {
  const { port } = server.address();
  res.setHeader('Cache-Control', 'no-store');
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host ?? '')) {
    res.writeHead(421).end();
  } else if (req.method === 'GET' && req.url === '/app/health') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ app: id, version, lastUse, busy: false }));
  } else if (req.method === 'POST' && req.url === '/used') {
    // The page's ping. Only this app's own page or a tool makes a use, never another site or another port.
    if ((req.headers['sec-fetch-site'] ?? 'same-origin') === 'same-origin') lastUse = new Date().toISOString();
    res.writeHead(204).end();
  } else if (req.method === 'GET' && req.url === '/') {
    // No frame: a hidden one on another site would ping as this page does.
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(PAGE);
  } else res.writeHead(404).end();
});
server.listen(Number(process.env.STANDIN_PORT ?? 4390), '127.0.0.1', () => console.log(server.address().port));
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
});
