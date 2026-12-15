#!/usr/bin/env node
/**
 * Deploys `cloudflare/notifications-worker` using Cloudflare's REST API directly
 * from compiled ESM modules (`dist/*.js`) — no `workerd` native binary required, so
 * it works cleanly on Android/Termux as well as desktop/CI.
 *
 * Required environment variables:
 *   CLOUDFLARE_API_TOKEN   (Workers Scripts Edit + Account Settings Read)
 * Optional:
 *   CLOUDFLARE_ACCOUNT_ID  (auto-detected via GET /accounts if omitted)
 *   FIREBASE_CLIENT_EMAIL  (updates Worker secret when set)
 *   FIREBASE_PRIVATE_KEY   (updates Worker secret when set)
 *   WORKER_ADMIN_SECRET    (updates Worker secret when set)
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
};
const flag = (name) => args.includes(`--${name}`);

const distDir = resolve(arg('dist') ?? 'cloudflare/notifications-worker/dist');
const configPath = resolve(arg('config') ?? 'cloudflare/notifications-worker/wrangler.jsonc');

const stripJsonComments = (raw) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const cfg = JSON.parse(stripJsonComments(readFileSync(configPath, 'utf8')));
const scriptName = cfg.name || 'streamz-notifications-worker';
const compatibilityDate = cfg.compatibility_date || '2025-12-01';
const vars = cfg.vars || {};
const crons = (cfg.triggers?.crons ?? []).map((cron) => ({ cron }));

const modules = readdirSync(distDir)
  .filter((name) => name.endsWith('.js'))
  .sort();

if (!modules.includes('index.js')) {
  console.error(`Missing index.js in ${distDir}. Compile TypeScript first.`);
  process.exit(1);
}

const metadata = {
  main_module: 'index.js',
  compatibility_date: compatibilityDate,
  keep_bindings: ['secret_text'],
  bindings: Object.entries(vars).map(([name, text]) => ({
    type: 'plain_text',
    name,
    text: String(text),
  })),
  ...(crons.length > 0 ? { schedules: crons } : {}),
};

console.log(`Worker   : ${scriptName}`);
console.log(`Modules  : ${modules.join(', ')}`);
console.log(`Crons    : ${crons.map((c) => c.cron).join(', ') || 'none'}`);

if (flag('dry-run')) {
  console.log('\nDry run payload metadata:\n' + JSON.stringify(metadata, null, 2));
  process.exit(0);
}

const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
if (!token) {
  console.error('CLOUDFLARE_API_TOKEN is required.');
  process.exit(1);
}

const cfFetch = async (path, init = {}) => {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.headers || {}),
    },
  });
  const json = await res.json();
  if (!res.ok || !json.success) {
    throw new Error(
      `Cloudflare ${path} failed (${res.status}): ${JSON.stringify(json.errors ?? json)}`,
    );
  }
  return json.result;
};

let accountId = arg('account-id') ?? process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
if (!accountId) {
  const accounts = await cfFetch('/accounts?per_page=10');
  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new Error('Could not discover Cloudflare account ID; pass CLOUDFLARE_ACCOUNT_ID.');
  }
  accountId = accounts[0].id;
  console.log(`Account  : ${accounts[0].name} (${accountId})`);
}

const form = new FormData();
form.append(
  'metadata',
  new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
  'metadata.json',
);
for (const fileName of modules) {
  const content = readFileSync(join(distDir, fileName), 'utf8');
  form.append(
    fileName,
    new Blob([content], { type: 'application/javascript+module' }),
    fileName,
  );
}

await cfFetch(`/accounts/${accountId}/workers/scripts/${scriptName}`, {
  method: 'PUT',
  body: form,
});
console.log('Uploaded Worker script & bindings.');

if (crons.length > 0) {
  await cfFetch(`/accounts/${accountId}/workers/scripts/${scriptName}/schedules`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(crons),
  });
  console.log('Configured Cron schedules.');
}

const secrets = {
  FIREBASE_CLIENT_EMAIL: process.env.FIREBASE_CLIENT_EMAIL?.trim(),
  FIREBASE_PRIVATE_KEY: process.env.FIREBASE_PRIVATE_KEY?.trim(),
  WORKER_ADMIN_SECRET: process.env.WORKER_ADMIN_SECRET?.trim(),
  YOUTUBE_API_KEY: process.env.YOUTUBE_API_KEY?.trim(),
  SPOTIFY_CLIENT_ID: process.env.SPOTIFY_CLIENT_ID?.trim(),
  SPOTIFY_CLIENT_SECRET: process.env.SPOTIFY_CLIENT_SECRET?.trim(),
};

for (const [name, text] of Object.entries(secrets)) {
  if (!text) continue;
  await cfFetch(`/accounts/${accountId}/workers/scripts/${scriptName}/secrets`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, text, type: 'secret_text' }),
  });
  console.log(`Updated secret: ${name}`);
}

await cfFetch(`/accounts/${accountId}/workers/scripts/${scriptName}/subdomain`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ enabled: true }),
});

const sub = await cfFetch(`/accounts/${accountId}/workers/subdomain`);
const url = `https://${scriptName}.${sub.subdomain}.workers.dev`;
console.log(`\nLive Worker URL: ${url}`);
