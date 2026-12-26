import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(ROOT, '..');
const read = (file) => readFileSync(file, 'utf8');
const html = read(path.join(ROOT, 'index.html'));
const appJs = read(path.join(ROOT, 'app.js'));
const workerIndex = read(
  path.join(REPO, 'cloudflare/notifications-worker/src/index.ts'),
);

test('scripts parse cleanly', () => {
  for (const file of ['app.js', 'serve.mjs']) {
    const res = spawnSync(process.execPath, ['--check', path.join(ROOT, file)], {
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `${file} syntax error: ${res.stderr}`);
  }
});

test('every $("id") used by app.js exists in index.html and ids are unique', () => {
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  const idSet = new Set(ids);
  assert.equal(idSet.size, ids.length, 'duplicate element ids in index.html');

  const used = new Set([...appJs.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]));
  assert.ok(used.size > 80, 'expected the app to reference its controls');
  const missing = [...used].filter((id) => !idSet.has(id));
  assert.deepEqual(missing, [], 'app.js references missing element ids');
});

test('app avoids unsafe DOM APIs and loads no remote assets', () => {
  const unsafe = /innerHTML|outerHTML|document\.write|\beval\s*\(|new Function\b/;
  assert.doesNotMatch(appJs, unsafe);
  assert.doesNotMatch(html, unsafe);
  assert.doesNotMatch(html, /(?:src|href)="https?:\/\//i);
  assert.match(html, /<script src="\.\/app\.js" defer><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\.\/styles\.css" \/>/);
});

test('every Worker endpoint called by app.js exists in the Worker source', () => {
  const called = new Set([...appJs.matchAll(/api\('([^']+)'/g)].map((m) => m[1]));
  called.add('/health');
  assert.ok(called.size >= 25, 'expected broad Worker API coverage');
  const missing = [...called].filter((endpoint) => !workerIndex.includes(`'${endpoint}'`));
  assert.deepEqual(missing, [], 'app.js calls endpoints absent from the Worker');
  for (const endpoint of ['/maintenance/admin', '/broadcast', '/cron/run', '/ai/config']) {
    assert.ok(called.has(endpoint), `missing ${endpoint} call`);
  }
});

const waitForLine = (stream, pattern, timeoutMs = 5000) =>
  new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timed out waiting for child output'));
    }, timeoutMs);
    const onData = (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const match = pattern.exec(line);
        if (match) {
          cleanup();
          resolve({ line, match });
        }
      }
    };
    const onExit = (code) => {
      cleanup();
      reject(new Error(`child exited early with code ${code}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      stream.off('data', onData);
      stream.off('end', onData);
    };
    stream.on('data', onData);
  });

test('serve.mjs serves the SPA and proxies only Worker admin API paths', async () => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ url: req.url, secret: req.headers['x-admin-secret'], method: req.method });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, proxied: true }));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;

  const child = spawn(process.execPath, [path.join(ROOT, 'serve.mjs'), '0'], {
    env: {
      ...process.env,
      PORT: '0',
      HOST: '127.0.0.1',
      WORKER_ORIGIN: `http://127.0.0.1:${upstreamPort}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const { match } = await waitForLine(
      child.stdout,
      /^StreamZ Admin: (http:\/\/127\.0\.0\.1:\d+)$/,
    );
    const base = match[1];

    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    assert.match(await home.text(), /StreamZ Admin/);

    const script = await fetch(base + '/app.js');
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /javascript/);

    const proxied = await fetch(base + '/admin/status', {
      headers: { 'X-Admin-Secret': 'test-secret' },
    });
    assert.equal(proxied.status, 200);
    assert.deepEqual(await proxied.json(), { ok: true, proxied: true });
    assert.deepEqual(seen.at(-1), {
      url: '/admin/status',
      secret: 'test-secret',
      method: 'GET',
    });

    const notProxied = await fetch(base + '/not-a-worker-path');
    assert.equal(notProxied.status, 404);
    assert.equal(seen.length, 1, 'unknown path must not reach the Worker');
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('serve.mjs reports a clear 502 when WORKER_ORIGIN is not configured', async () => {
  const env = { ...process.env, PORT: '0', HOST: '127.0.0.1' };
  delete env.WORKER_ORIGIN;
  const child = spawn(process.execPath, [path.join(ROOT, 'serve.mjs'), '0'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const { match } = await waitForLine(
      child.stdout,
      /^StreamZ Admin: (http:\/\/127\.0\.0\.1:\d+)$/,
    );
    const res = await fetch(match[1] + '/admin/status');
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.match(body.error, /WORKER_ORIGIN/);
  } finally {
    child.kill('SIGTERM');
  }
});
