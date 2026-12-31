// A small fake desktop engine with the same access rule as the real one
// (work/nod/src/server/access.ts, registerLocalAccess with desktop: true):
// Host must be 127.0.0.1:<port>, the key must be in x-nod-desktop-token
// (Authorization: Bearer is refused with 401), and Origin, when present,
// must be http://127.0.0.1:<port>.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';

function sameKey(expected, actual) {
  if (typeof actual !== 'string') return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function startFakeDesktopEngine({ key, apps = [] } = {}) {
  if (typeof key !== 'string' || key.length === 0) throw new Error('A fake engine key is required.');
  const requests = [];
  let appsList = apps;
  let nextId = 1;
  let mcpRequest = null;
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    const requestPath = url.split('?')[0];
    requests.push({ method: req.method, url, headers: { ...req.headers } });
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://127.0.0.1:${port}`) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'This origin is not permitted.' }));
      return;
    }
    if (req.headers.host !== `127.0.0.1:${port}`) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'This host is not permitted.' }));
      return;
    }
    if (requestPath === '/api' || requestPath.startsWith('/api/') || requestPath === '/mcp') {
      if (!sameKey(key, req.headers['x-nod-desktop-token'])) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Open My Agent in the desktop app.' }));
        return;
      }
    }
    if (req.method === 'GET' && requestPath === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'GET' && requestPath === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          host: req.headers.host,
          tokenHeader: req.headers['x-nod-desktop-token'] === key,
          authorization: req.headers.authorization ?? null,
        }),
      );
      return;
    }
    if (req.method === 'GET' && requestPath === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write('data: one\n\n');
      const timer = setTimeout(() => {
        res.write('data: two\n\n');
        res.end();
      }, 30);
      timer.unref?.();
      req.on('close', () => clearTimeout(timer));
      return;
    }
    if (req.method === 'GET' && requestPath === '/api/apps') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(appsList));
      return;
    }
    if (req.method === 'POST' && requestPath === '/api/apps/mcp') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        try {
          mcpRequest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          mcpRequest = null;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: `conn-${nextId++}` }));
      });
      return;
    }
    if (req.method === 'POST' && /^\/api\/apps\/discovery\/[^/]+\/complete$/.test(requestPath)) {
      req.resume();
      req.on('end', () => {
        appsList = [...appsList, { status: 'connected', accessPaths: { endpoint: [] } }];
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    req.resume();
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found.' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    address: `http://127.0.0.1:${port}`,
    key,
    requests,
    mcpRequest() {
      return mcpRequest;
    },
    info() {
      return { address: `http://127.0.0.1:${port}`, key };
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
    },
  };
}
