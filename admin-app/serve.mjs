#!/usr/bin/env node
/**
 * Zero-dependency local server for the StreamZ Admin SPA.
 *
 * Serves ./ on http://127.0.0.1:8787 and forwards the Worker admin API paths to
 * WORKER_ORIGIN, so the browser only makes same-origin requests. The Worker keeps
 * its no-CORS admin policy intact.
 *
 * Usage:
 *   WORKER_ORIGIN="https://your-worker.workers.dev" node admin-app/serve.mjs
 *   node admin-app/serve.mjs 8787 https://your-worker.workers.dev
 */
import http from 'node:http';
import https from 'node:https';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || process.argv[2] || 8787);
const rawOrigin = process.env.WORKER_ORIGIN || process.argv[3] || '';
const host = process.env.HOST || '127.0.0.1';

const API_PATHS = new Set([
  '/health',
  '/admin/status',
  '/broadcast',
  '/cron/run',
  '/ai/config',
]);
const API_PREFIXES = [
  '/maintenance/admin',
  '/release-policy/admin',
  '/free-key/admin/',
  '/vip/',
  '/integrity/admin/',
  '/telegram/',
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

let workerOrigin = null;
if (rawOrigin) {
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('must be http(s)');
    }
    workerOrigin = parsed;
  } catch (err) {
    console.error(`Invalid WORKER_ORIGIN "${rawOrigin}": ${err.message}`);
    process.exit(1);
  }
}

const isApiPath = (pathname) =>
  API_PATHS.has(pathname) || API_PREFIXES.some((prefix) => pathname.startsWith(prefix));

const sendJson = (res, status, body) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
};

const proxyToWorker = (req, res, pathname, search) => {
  if (!workerOrigin) {
    sendJson(res, 502, {
      error: 'No WORKER_ORIGIN configured. Restart with: WORKER_ORIGIN="https://<worker-host>" node admin-app/serve.mjs',
    });
    return;
  }
  const transport = workerOrigin.protocol === 'https:' ? https : http;
  const headers = { ...req.headers, host: workerOrigin.host };
  delete headers.origin;
  const upstreamReq = transport.request(
    {
      protocol: workerOrigin.protocol,
      hostname: workerOrigin.hostname,
      port: workerOrigin.port || undefined,
      method: req.method,
      path: pathname + search,
      headers,
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  upstreamReq.on('error', (err) => {
    if (res.headersSent) {
      res.destroy();
    } else {
      sendJson(res, 502, { error: 'Worker proxy error: ' + err.message });
    }
  });
  req.pipe(upstreamReq);
};

const serveStatic = async (req, res, pathname) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  const relative = decoded === '/' ? '/index.html' : decoded;
  const filePath = path.join(ROOT, relative);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('not a file');
    const body = await readFile(filePath);
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (isApiPath(url.pathname)) {
    proxyToWorker(req, res, url.pathname, url.search);
    return;
  }
  void serveStatic(req, res, url.pathname);
});

server.listen(port, host, () => {
  const actualPort = server.address().port;
  console.log(`StreamZ Admin: http://${host}:${actualPort}`);
  console.log(
    workerOrigin
      ? `Proxying Worker admin API paths to ${workerOrigin.origin}`
      : 'No WORKER_ORIGIN set — static files only (API calls need WORKER_ORIGIN)',
  );
});
