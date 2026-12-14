import {
  createFirestoreDoc,
  getFirestoreDoc,
  getFirestoreDocWithMeta,
  patchFirestoreDoc,
  patchFirestoreDocPrecondition,
  runFirestoreCountQuery,
  runFirestoreQuery,
} from './firestoreRest.js';
import { getGoogleAccessToken } from './googleAuth.js';
import { generateCanonicalVipBody, sha256Hex } from './vipAdmin.js';
import type { Env } from './types.js';

export const FREE_KEY_CONFIG_DOC_PATH = 'notificationState/freeKeyConfig';
export const FREE_KEY_BATCH_ID = 'linksterr-free-24h';
export const FREE_KEY_BATCH_LABEL = 'Free 24h (Link$terr)';
export const FREE_KEY_ACTOR = 'linksterr-free';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const DEFAULT_DURATION_HOURS = 24;
const DEFAULT_COOLDOWN_HOURS = 20;
const DEFAULT_MIN_WAIT_SECONDS = 10;
const LAUNCH_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 30 * 60_000;
const COOKIE_SESSION_NAME = 'sz_fk_sess';
const COOKIE_LAST_KEY_NAME = 'sz_fk_last';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface FreeKeyConfig {
  enabled: boolean;
  shortenerUrl: string;
  apiEndpointTemplate: string;
  apiKey: string;
  durationHours: number;
  cooldownHours: number;
  minWaitSeconds: number;
  updatedAt: number | null;
  updatedBy: string | null;
}

export interface PublicFreeKeyConfig {
  enabled: boolean;
  shortenerUrl: string;
  apiEndpointTemplate: string;
  apiKeyConfigured: boolean;
  maskedApiKey: string;
  durationHours: number;
  cooldownHours: number;
  minWaitSeconds: number;
  updatedAt: number | null;
  updatedBy: string | null;
}

export interface FreeKeySessionDoc {
  sessionId: string;
  uid: string;
  email: string;
  installationId: string;
  ipHash: string;
  browserIpHash?: string | null;
  status: 'PENDING' | 'STARTED' | 'CLAIMED' | 'EXPIRED';
  mode: 'static' | 'api';
  createdAt: number;
  expiresAt: number;
  startedAt?: number | null;
  minClaimAt?: number | null;
  claimedAt?: number | null;
  keyHash?: string | null;
  redirectTarget?: string | null;
}

export interface FreeKeyOverview {
  destinationUrl: string;
  config: PublicFreeKeyConfig;
  metrics: {
    totalFreeKeys: number;
    unusedFreeKeys: number;
    activeFreeKeys: number;
    expiredOrRevokedFreeKeys: number;
    mintedLast24h: number;
    activatedLast24h: number;
    startedSessionsLast24h: number;
    claimedSessionsLast24h: number;
    conversionRatePct: number;
    activeFreeUsers: number;
    newFreeUsersLast24h: number;
  };
  recentKeys: Array<{
    keyId: string;
    status: string;
    uid: string | null;
    email: string | null;
    createdAt: number | null;
    activatedAt: number | null;
    expiresAt: number | null;
  }>;
  recentSessions: Array<{
    sessionId: string;
    uid: string;
    email: string;
    status: string;
    mode: string;
    createdAt: number | null;
    claimedAt: number | null;
  }>;
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****`;
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));

const toB64Url = (bytes: Uint8Array): string => {
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromB64Url = (input: string): Uint8Array => {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
};

function randomHex(byteLen = 16): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function getSecretMaterial(env: Env): string {
  const secret =
    env.FREE_KEY_SIGNING_SECRET?.trim() ||
    env.WORKER_ADMIN_SECRET?.trim() ||
    env.FIREBASE_PRIVATE_KEY?.trim() ||
    '';
  if (!secret) throw new Error('Missing signing secret material');
  return secret;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(`${secret}:free-key-hmac-v1`));
  return crypto.subtle.importKey('raw', hash, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function importAesKey(secret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(`${secret}:free-key-aes-v1`));
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function signTokenPayload(env: Env, payload: Record<string, unknown>): Promise<string> {
  const body = toB64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(getSecretMaterial(env));
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  return `${body}.${toB64Url(new Uint8Array(sig))}`;
}

export async function verifyTokenPayload<T extends Record<string, unknown>>(
  env: Env,
  token: string | null | undefined,
): Promise<T | null> {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  try {
    const key = await importHmacKey(getSecretMaterial(env));
    const sig = fromB64Url(parts[1]);
    const ok = await crypto.subtle.verify('HMAC', key, sig as BufferSource, encoder.encode(parts[0]));
    if (!ok) return null;
    const parsed = JSON.parse(decoder.decode(fromB64Url(parts[0]))) as T;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function encryptPayload(env: Env, payload: Record<string, unknown>): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const key = await importAesKey(getSecretMaterial(env));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(JSON.stringify(payload)),
  );
  return `${toB64Url(iv)}.${toB64Url(new Uint8Array(ct))}`;
}

async function decryptPayload<T extends Record<string, unknown>>(
  env: Env,
  token: string | null | undefined,
): Promise<T | null> {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  try {
    const iv = fromB64Url(parts[0]);
    const ct = fromB64Url(parts[1]);
    const key = await importAesKey(getSecretMaterial(env));
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, ct as BufferSource);
    const parsed = JSON.parse(decoder.decode(plain)) as T;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function parseCookies(request: Request): Record<string, string> {
  const raw = request.headers.get('cookie') ?? '';
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) out[name] = value;
  }
  return out;
}

function buildCookieHeader(
  name: string,
  value: string,
  maxAgeSec: number,
  secure: boolean,
): string {
  const parts = [
    `${name}=${value}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/free-key',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function isPrivateOrDisallowedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true;
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function validatePublicHttpsUrl(
  raw: string,
  options: { disallowOrigin?: string; allowPlaceholders?: boolean } = {},
): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > 2048) {
    throw new Error('URL must be 2048 characters or fewer');
  }
  const probe = options.allowPlaceholders
    ? trimmed.replace(/\{apiKey\}/g, 'placeholder').replace(/\{url\}/g, 'https%3A%2F%2Fexample.com')
    : trimmed;
  let parsed: URL;
  try {
    parsed = new URL(probe);
  } catch {
    throw new Error('URL must be a valid https:// address');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('URL must use https://');
  }
  if (isPrivateOrDisallowedHost(parsed.hostname)) {
    throw new Error('Private or local network URLs are not allowed');
  }
  if (options.disallowOrigin && parsed.origin === options.disallowOrigin) {
    throw new Error('Shortener URL cannot point back to this same Worker origin');
  }
  return trimmed;
}

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.floor(n);
  return rounded < min || rounded > max ? fallback : rounded;
};

export async function readFreeKeyConfig(
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<FreeKeyConfig> {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const doc = await getFirestoreDoc(env.FIREBASE_PROJECT_ID, accessToken, FREE_KEY_CONFIG_DOC_PATH, fetchFn);
  return {
    enabled: doc ? Boolean(doc.enabled) : true,
    shortenerUrl: typeof doc?.shortenerUrl === 'string' ? doc.shortenerUrl.trim() : '',
    apiEndpointTemplate:
      typeof doc?.apiEndpointTemplate === 'string' ? doc.apiEndpointTemplate.trim() : '',
    apiKey: typeof doc?.apiKey === 'string' ? doc.apiKey.trim() : '',
    durationHours: clampInt(doc?.durationHours, 1, 24, DEFAULT_DURATION_HOURS),
    cooldownHours: clampInt(doc?.cooldownHours, 0, 168, DEFAULT_COOLDOWN_HOURS),
    minWaitSeconds: clampInt(doc?.minWaitSeconds, 0, 300, DEFAULT_MIN_WAIT_SECONDS),
    updatedAt: typeof doc?.updatedAt === 'number' ? doc.updatedAt : null,
    updatedBy: typeof doc?.updatedBy === 'string' ? doc.updatedBy : null,
  };
}

export function toPublicFreeKeyConfig(cfg: FreeKeyConfig): PublicFreeKeyConfig {
  return {
    enabled: cfg.enabled,
    shortenerUrl: cfg.shortenerUrl,
    apiEndpointTemplate: cfg.apiEndpointTemplate,
    apiKeyConfigured: Boolean(cfg.apiKey),
    maskedApiKey: maskSecret(cfg.apiKey),
    durationHours: cfg.durationHours,
    cooldownHours: cfg.cooldownHours,
    minWaitSeconds: cfg.minWaitSeconds,
    updatedAt: cfg.updatedAt,
    updatedBy: cfg.updatedBy,
  };
}

export async function updateFreeKeyConfig(
  env: Env,
  params: {
    enabled?: unknown;
    shortenerUrl?: unknown;
    apiEndpointTemplate?: unknown;
    apiKey?: unknown;
    clearApiKey?: unknown;
    durationHours?: unknown;
    cooldownHours?: unknown;
    minWaitSeconds?: unknown;
    actor?: string | null;
    workerOrigin?: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<PublicFreeKeyConfig> {
  const current = await readFreeKeyConfig(env, fetchFn);
  const shortenerUrl =
    typeof params.shortenerUrl === 'string'
      ? validatePublicHttpsUrl(params.shortenerUrl, { disallowOrigin: params.workerOrigin })
      : current.shortenerUrl;

  const apiEndpointTemplate =
    typeof params.apiEndpointTemplate === 'string'
      ? validatePublicHttpsUrl(params.apiEndpointTemplate, {
          disallowOrigin: params.workerOrigin,
          allowPlaceholders: true,
        })
      : current.apiEndpointTemplate;

  if (apiEndpointTemplate && (!apiEndpointTemplate.includes('{url}') || !apiEndpointTemplate.includes('{apiKey}'))) {
    throw new Error('API endpoint template must include {apiKey} and {url} placeholders');
  }

  let apiKey = current.apiKey;
  if (params.clearApiKey === true) {
    apiKey = '';
  } else if (typeof params.apiKey === 'string' && params.apiKey.trim()) {
    apiKey = params.apiKey.trim().slice(0, 512);
  }

  const next: FreeKeyConfig = {
    enabled: typeof params.enabled === 'boolean' ? params.enabled : current.enabled,
    shortenerUrl,
    apiEndpointTemplate,
    apiKey,
    durationHours: clampInt(params.durationHours ?? current.durationHours, 1, 24, DEFAULT_DURATION_HOURS),
    cooldownHours: clampInt(params.cooldownHours ?? current.cooldownHours, 0, 168, DEFAULT_COOLDOWN_HOURS),
    minWaitSeconds: clampInt(params.minWaitSeconds ?? current.minWaitSeconds, 0, 300, DEFAULT_MIN_WAIT_SECONDS),
    updatedAt: Date.now(),
    updatedBy: params.actor?.trim() || 'admin',
  };

  const accessToken = await getGoogleAccessToken(env, fetchFn);
  await patchFirestoreDoc(env.FIREBASE_PROJECT_ID, accessToken, FREE_KEY_CONFIG_DOC_PATH, next as unknown as Record<string, unknown>, fetchFn);
  return toPublicFreeKeyConfig(next);
}

function getClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return xff || '';
}

async function hashIdentifier(prefix: string, raw: string): Promise<string> {
  return sha256Hex(`${prefix}:${raw}`);
}

export function formatWaitDuration(ms: number): string {
  const totalMin = Math.max(1, Math.ceil(ms / 60_000));
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${mins}m`;
}

async function checkUserAllowed(
  projectId: string,
  accessToken: string,
  uid: string,
  fetchFn: typeof fetch,
): Promise<{ allowed: boolean; reason?: string }> {
  const userDoc = await getFirestoreDoc(projectId, accessToken, `users/${uid}`, fetchFn);
  if (!userDoc) return { allowed: true };
  const status = String(userDoc.status ?? 'active');
  if (status === 'suspended' || status === 'disabled' || userDoc.banned === true) {
    return { allowed: false, reason: 'This account is suspended or disabled.' };
  }
  return { allowed: true };
}

async function loadCooldownState(
  projectId: string,
  accessToken: string,
  params: { uid: string; installationId: string; ipHash: string },
  cooldownHours: number,
  nowMs: number,
  fetchFn: typeof fetch,
): Promise<{
  blocked: boolean;
  retryAfterMs: number;
  nextAllowedAt: number | null;
  uidDocMeta: { data: Record<string, unknown>; updateTime: string | null } | null;
  instKey: string;
  ipKey: string;
}> {
  const instHash = await hashIdentifier('inst', params.installationId);
  const instKey = `inst_${instHash.slice(0, 32)}`;
  const ipKey = params.ipHash ? `ip_${params.ipHash.slice(0, 32)}` : '';

  const [uidDocMeta, instDoc, ipDoc] = await Promise.all([
    getFirestoreDocWithMeta(projectId, accessToken, `freeKeyCooldowns/uid_${params.uid}`, fetchFn),
    getFirestoreDoc(projectId, accessToken, `freeKeyCooldowns/${instKey}`, fetchFn),
    ipKey ? getFirestoreDoc(projectId, accessToken, `freeKeyCooldowns/${ipKey}`, fetchFn) : Promise.resolve(null),
  ]);

  if (cooldownHours <= 0) {
    return { blocked: false, retryAfterMs: 0, nextAllowedAt: null, uidDocMeta, instKey, ipKey };
  }

  let maxNextAllowed = 0;
  for (const d of [uidDocMeta?.data, instDoc, ipDoc]) {
    if (!d) continue;
    const nextAt = typeof d.nextAllowedAt === 'number' ? d.nextAllowedAt : 0;
    if (nextAt > nowMs && nextAt > maxNextAllowed) {
      maxNextAllowed = nextAt;
    }
  }
  if (maxNextAllowed > nowMs) {
    return {
      blocked: true,
      retryAfterMs: maxNextAllowed - nowMs,
      nextAllowedAt: maxNextAllowed,
      uidDocMeta,
      instKey,
      ipKey,
    };
  }
  return { blocked: false, retryAfterMs: 0, nextAllowedAt: null, uidDocMeta, instKey, ipKey };
}

export async function startFreeKeySession(
  request: Request,
  env: Env,
  caller: { uid: string; email: string | null },
  installationId: string,
  fetchFn: typeof fetch = fetch,
): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  const cleanInstall = installationId.trim();
  if (cleanInstall.length < 8 || cleanInstall.length > 128) {
    return { status: 400, body: { error: 'Valid installationId is required', code: 'INVALID_INSTALLATION' } };
  }

  const now = Date.now();
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const config = await readFreeKeyConfig(env, fetchFn);

  if (!config.enabled) {
    return {
      status: 503,
      body: { error: 'Free keys are temporarily paused by the admin.', code: 'FREE_KEY_DISABLED' },
    };
  }
  const hasApi = Boolean(config.apiKey && config.apiEndpointTemplate);
  if (!hasApi && !config.shortenerUrl) {
    return {
      status: 503,
      body: {
        error: 'Free key link is not configured yet. Ask the admin to set the Link$terr URL.',
        code: 'FREE_KEY_UNCONFIGURED',
      },
    };
  }

  const userGate = await checkUserAllowed(env.FIREBASE_PROJECT_ID, accessToken, caller.uid, fetchFn);
  if (!userGate.allowed) {
    return { status: 403, body: { error: userGate.reason, code: 'ACCOUNT_BLOCKED' } };
  }

  const clientIp = getClientIp(request);
  const ipHash = clientIp ? await hashIdentifier('ip', clientIp) : '';
  const cooldown = await loadCooldownState(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    { uid: caller.uid, installationId: cleanInstall, ipHash },
    config.cooldownHours,
    now,
    fetchFn,
  );
  if (cooldown.blocked) {
    return {
      status: 429,
      body: {
        error: `Free key cooldown active. Next 24h key available in ${formatWaitDuration(cooldown.retryAfterMs)}.`,
        code: 'COOLDOWN_ACTIVE',
        retryAfterMs: cooldown.retryAfterMs,
        nextAllowedAt: cooldown.nextAllowedAt,
      },
    };
  }

  const sessionId = randomHex(16);
  const mode: 'static' | 'api' = hasApi ? 'api' : 'static';
  const sessionDoc: FreeKeySessionDoc = {
    sessionId,
    uid: caller.uid,
    email: caller.email ?? '',
    installationId: cleanInstall,
    ipHash,
    status: 'PENDING',
    mode,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  };

  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `freeKeySessions/${sessionId}`,
    sessionDoc as unknown as Record<string, unknown>,
    fetchFn,
  );

  const launchToken = await signTokenPayload(env, {
    sid: sessionId,
    uid: caller.uid,
    exp: now + LAUNCH_TTL_MS,
  });
  const origin = new URL(request.url).origin;
  return {
    status: 200,
    body: {
      ok: true,
      launchUrl: `${origin}/free-key/go?s=${encodeURIComponent(launchToken)}`,
      mode,
      durationHours: config.durationHours,
      cooldownHours: config.cooldownHours,
    },
  };
}

export async function shortenWithLinksterrApi(
  config: FreeKeyConfig,
  destinationUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  if (!config.apiKey || !config.apiEndpointTemplate) return null;
  const endpoint = config.apiEndpointTemplate
    .replace(/\{apiKey\}/g, encodeURIComponent(config.apiKey))
    .replace(/\{url\}/g, encodeURIComponent(destinationUrl));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetchFn(endpoint, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'application/json, text/plain;q=0.9, */*;q=0.8' },
    });
    if (!res.ok) return null;
    const text = (await res.text()).trim();
    if (!text) return null;
    if (/^https:\/\//i.test(text) && !text.startsWith('{')) {
      return validatePublicHttpsUrl(text);
    }
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const nested = parsed.data && typeof parsed.data === 'object' ? (parsed.data as Record<string, unknown>) : null;
    const candidates = [
      parsed.shortenedUrl,
      parsed.short_url,
      parsed.shortUrl,
      parsed.url,
      parsed.link,
      nested?.shortenedUrl,
      nested?.short_url,
      nested?.shortUrl,
      nested?.url,
      nested?.link,
    ];
    for (const c of candidates) {
      if (typeof c === 'string' && /^https:\/\//i.test(c.trim())) {
        return validatePublicHttpsUrl(c.trim());
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function isPrefetchRequest(request: Request): boolean {
  if (request.method === 'HEAD') return true;
  const headerNames = ['sec-purpose', 'purpose', 'x-purpose', 'x-moz'];
  for (const name of headerNames) {
    const val = (request.headers.get(name) ?? '').toLowerCase();
    if (val.includes('prefetch') || val.includes('preview') || val.includes('prerender')) {
      return true;
    }
  }
  return false;
}

async function resolveLaunchToken(
  request: Request,
  explicitToken?: string | null,
): Promise<string | null> {
  if (explicitToken && explicitToken.trim()) return explicitToken.trim();
  const url = new URL(request.url);
  const queryToken = url.searchParams.get('s')?.trim();
  if (queryToken) return queryToken;
  if (request.method === 'POST') {
    const ct = (request.headers.get('content-type') ?? '').toLowerCase();
    try {
      if (ct.includes('application/x-www-form-urlencoded') || ct.includes('multipart/form-data')) {
        const raw = await request.text();
        const params = new URLSearchParams(raw);
        const token = params.get('s')?.trim();
        return token || null;
      }
      if (ct.includes('application/json')) {
        const body = (await request.json()) as { s?: unknown };
        return typeof body?.s === 'string' && body.s.trim() ? body.s.trim() : null;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function validateSavedOrConfigRedirect(
  saved: unknown,
  fallbackShortenerUrl: string,
  workerOrigin: string,
): string {
  if (typeof saved === 'string' && saved.trim()) {
    try {
      return validatePublicHttpsUrl(saved.trim(), { disallowOrigin: workerOrigin });
    } catch {
      /* fall through to config fallback */
    }
  }
  if (fallbackShortenerUrl.trim()) {
    try {
      return validatePublicHttpsUrl(fallbackShortenerUrl.trim(), { disallowOrigin: workerOrigin });
    } catch {
      return '';
    }
  }
  return '';
}

async function isSameBrowserOrIp(
  request: Request,
  env: Env,
  session: Record<string, unknown>,
  verifiedSid: string,
  launchExp: number,
  now: number,
): Promise<boolean> {
  const cookies = parseCookies(request);
  const cookieVerified = await verifyTokenPayload<{ sid?: string; exp?: number }>(
    env,
    cookies[COOKIE_SESSION_NAME],
  );
  if (
    cookieVerified?.sid === verifiedSid &&
    typeof cookieVerified.exp === 'number' &&
    cookieVerified.exp >= now
  ) {
    return true;
  }
  if (now <= launchExp) {
    const clientIp = getClientIp(request);
    if (clientIp) {
      const currentIpHash = await hashIdentifier('ip', clientIp);
      const savedBrowserIpHash = typeof session.browserIpHash === 'string' ? session.browserIpHash : '';
      const savedStartIpHash = typeof session.ipHash === 'string' ? session.ipHash : '';
      if (currentIpHash && (currentIpHash === savedBrowserIpHash || (!savedBrowserIpHash && currentIpHash === savedStartIpHash))) {
        return true;
      }
    }
  }
  return false;
}

export async function handleFreeKeyGoPage(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; html?: string }> {
  if (isPrefetchRequest(request)) {
    return { status: 204 };
  }
  const launch = await resolveLaunchToken(request);
  const verified = await verifyTokenPayload<{ sid?: string; uid?: string; exp?: number }>(env, launch);
  const now = Date.now();
  if (!launch || !verified?.sid || !verified.uid || typeof verified.exp !== 'number' || verified.exp < now) {
    return {
      status: 400,
      html: renderFreeKeyPage({
        title: 'Link Expired',
        heading: 'Launch link expired',
        message: 'Return to StreamZ and tap Get Free 24h Key again to open a fresh verification link.',
      }),
    };
  }

  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const [sessionMeta, config] = await Promise.all([
    getFirestoreDocWithMeta(env.FIREBASE_PROJECT_ID, accessToken, `freeKeySessions/${verified.sid}`, fetchFn),
    readFreeKeyConfig(env, fetchFn),
  ]);

  if (!sessionMeta) {
    return {
      status: 404,
      html: renderFreeKeyPage({
        title: 'Session Not Found',
        heading: 'Session not found',
        message: 'Return to StreamZ and tap Get Free 24h Key to start a new session.',
      }),
    };
  }

  const s = sessionMeta.data;
  if (typeof s.expiresAt !== 'number' || s.expiresAt < now || s.uid !== verified.uid) {
    return {
      status: 400,
      html: renderFreeKeyPage({
        title: 'Link Expired',
        heading: 'Launch link expired',
        message: 'Return to StreamZ and tap Get Free 24h Key again if you still need a key.',
      }),
    };
  }

  if (s.status === 'CLAIMED') {
    return {
      status: 409,
      html: renderFreeKeyPage({
        title: 'Already Claimed',
        heading: 'This key was already claimed',
        message: 'Check your previous browser tab or return to StreamZ if you already activated it.',
      }),
    };
  }

  if (s.status === 'STARTED') {
    const sameClient = await isSameBrowserOrIp(request, env, s, verified.sid, verified.exp, now);
    if (!sameClient) {
      return {
        status: 400,
        html: renderFreeKeyPage({
          title: 'Session Already Used',
          heading: 'This launch link was already used',
          message: 'Return to StreamZ and tap Get Free 24h Key again if you still need a key.',
        }),
      };
    }
    return {
      status: 200,
      html: renderFreeKeyGoInterstitialHtml({
        launchToken: launch,
        autoSubmit: false,
        heading: 'Resume verification',
        message: 'Tap Continue below to reopen your Link$terr verification page.',
        buttonLabel: 'Continue to Link$terr',
      }),
    };
  }

  if (s.status !== 'PENDING') {
    return {
      status: 400,
      html: renderFreeKeyPage({
        title: 'Session Already Used',
        heading: 'This launch link was already used',
        message: 'Return to StreamZ and tap Get Free 24h Key again if you still need a key.',
      }),
    };
  }

  if (!config.enabled) {
    return {
      status: 503,
      html: renderFreeKeyPage({
        title: 'Temporarily Paused',
        heading: 'Free keys are temporarily paused',
        message: 'Please check back later or contact support in StreamZ.',
      }),
    };
  }

  const clientIp = getClientIp(request);
  const browserIpHash = clientIp ? await hashIdentifier('ip', clientIp) : String(s.ipHash ?? '');
  const cooldown = await loadCooldownState(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    {
      uid: String(s.uid),
      installationId: String(s.installationId ?? ''),
      ipHash: browserIpHash || String(s.ipHash ?? ''),
    },
    config.cooldownHours,
    now,
    fetchFn,
  );
  if (cooldown.blocked) {
    return {
      status: 429,
      html: renderFreeKeyPage({
        title: 'Cooldown Active',
        heading: 'Free key cooldown active',
        message: `You already claimed a free key recently. Come back in ${formatWaitDuration(cooldown.retryAfterMs)}.`,
      }),
    };
  }

  return {
    status: 200,
    html: renderFreeKeyGoInterstitialHtml({
      launchToken: launch,
      autoSubmit: true,
      heading: 'Opening Link$terr…',
      message: 'Starting your 24-hour free key verification. Tap Continue below if it does not open automatically.',
      buttonLabel: 'Continue to Link$terr',
    }),
  };
}

export async function handleFreeKeyGo(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; location?: string; html?: string; cookies?: string[] }> {
  const url = new URL(request.url);
  const launch = await resolveLaunchToken(request);
  const verified = await verifyTokenPayload<{ sid?: string; uid?: string; exp?: number }>(env, launch);
  const now = Date.now();
  if (!verified?.sid || !verified.uid || typeof verified.exp !== 'number' || verified.exp < now) {
    return {
      status: 400,
      html: renderFreeKeyPage({
        title: 'Link Expired',
        heading: 'Launch link expired',
        message: 'Return to StreamZ and tap Get Free 24h Key again to open a fresh verification link.',
      }),
    };
  }

  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const [sessionMeta, config] = await Promise.all([
    getFirestoreDocWithMeta(env.FIREBASE_PROJECT_ID, accessToken, `freeKeySessions/${verified.sid}`, fetchFn),
    readFreeKeyConfig(env, fetchFn),
  ]);

  if (!sessionMeta) {
    return {
      status: 404,
      html: renderFreeKeyPage({
        title: 'Session Not Found',
        heading: 'Session not found',
        message: 'Return to StreamZ and tap Get Free 24h Key to start a new session.',
      }),
    };
  }

  const s = sessionMeta.data;
  if (typeof s.expiresAt !== 'number' || s.expiresAt < now || s.uid !== verified.uid) {
    return {
      status: 400,
      html: renderFreeKeyPage({
        title: 'Session Already Used',
        heading: 'This launch link was already used',
        message: 'Return to StreamZ and tap Get Free 24h Key again if you still need a key.',
      }),
    };
  }

  if (s.status === 'CLAIMED') {
    return {
      status: 409,
      html: renderFreeKeyPage({
        title: 'Already Claimed',
        heading: 'This key was already claimed',
        message: 'Check your previous browser tab or return to StreamZ if you already activated it.',
      }),
    };
  }

  const isHttps = url.protocol === 'https:';
  if (s.status === 'STARTED') {
    const sameClient = await isSameBrowserOrIp(request, env, s, verified.sid, verified.exp, now);
    if (!sameClient) {
      return {
        status: 400,
        html: renderFreeKeyPage({
          title: 'Session Already Used',
          heading: 'This launch link was already used',
          message: 'Return to StreamZ and tap Get Free 24h Key again if you still need a key.',
        }),
      };
    }
    const resumeTarget = validateSavedOrConfigRedirect(s.redirectTarget, config.shortenerUrl, url.origin);
    if (!resumeTarget) {
      return {
        status: 503,
        html: renderFreeKeyPage({
          title: 'Not Configured',
          heading: 'Free key shortener is not configured',
          message: 'The admin has not linked the Link$terr URL yet. Check back shortly.',
        }),
      };
    }
    const sessCookie = await signTokenPayload(env, {
      sid: verified.sid,
      uid: verified.uid,
      exp: Number(s.expiresAt),
    });
    return {
      status: 302,
      location: resumeTarget,
      cookies: [buildCookieHeader(COOKIE_SESSION_NAME, sessCookie, SESSION_TTL_MS / 1000, isHttps)],
    };
  }

  if (s.status !== 'PENDING') {
    return {
      status: 400,
      html: renderFreeKeyPage({
        title: 'Session Already Used',
        heading: 'This launch link was already used',
        message: 'Return to StreamZ and tap Get Free 24h Key again if you still need a key.',
      }),
    };
  }

  if (!config.enabled) {
    return {
      status: 503,
      html: renderFreeKeyPage({
        title: 'Temporarily Paused',
        heading: 'Free keys are temporarily paused',
        message: 'Please check back later or contact support in StreamZ.',
      }),
    };
  }

  const clientIp = getClientIp(request);
  const browserIpHash = clientIp ? await hashIdentifier('ip', clientIp) : String(s.ipHash ?? '');
  const cooldown = await loadCooldownState(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    {
      uid: String(s.uid),
      installationId: String(s.installationId ?? ''),
      ipHash: browserIpHash || String(s.ipHash ?? ''),
    },
    config.cooldownHours,
    now,
    fetchFn,
  );
  if (cooldown.blocked) {
    return {
      status: 429,
      html: renderFreeKeyPage({
        title: 'Cooldown Active',
        heading: 'Free key cooldown active',
        message: `You already claimed a free key recently. Come back in ${formatWaitDuration(cooldown.retryAfterMs)}.`,
      }),
    };
  }

  let redirectTarget = '';
  let effectiveMode: 'static' | 'api' = 'static';
  if (config.apiKey && config.apiEndpointTemplate) {
    const uniqueDest = `${url.origin}/free-key/claim?token=${encodeURIComponent(verified.sid)}`;
    const shortened = await shortenWithLinksterrApi(config, uniqueDest, fetchFn);
    if (shortened) {
      redirectTarget = shortened;
      effectiveMode = 'api';
    }
  }
  if (!redirectTarget && config.shortenerUrl) {
    redirectTarget = config.shortenerUrl;
    effectiveMode = 'static';
  }
  if (!redirectTarget) {
    return {
      status: 503,
      html: renderFreeKeyPage({
        title: 'Not Configured',
        heading: 'Free key shortener is not configured',
        message: 'The admin has not linked the Link$terr URL yet. Check back shortly.',
      }),
    };
  }

  const locked = await patchFirestoreDocPrecondition(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `freeKeySessions/${verified.sid}`,
    {
      status: 'STARTED',
      mode: effectiveMode,
      startedAt: now,
      minClaimAt: now + config.minWaitSeconds * 1000,
      browserIpHash,
      redirectTarget,
    },
    { updateTime: sessionMeta.updateTime },
    fetchFn,
  );
  if (!locked) {
    // Handle simultaneous duplicate navigation race from the same browser/IP cleanly.
    const latest = await getFirestoreDoc(env.FIREBASE_PROJECT_ID, accessToken, `freeKeySessions/${verified.sid}`, fetchFn);
    if (
      latest &&
      latest.status === 'STARTED' &&
      typeof latest.expiresAt === 'number' &&
      latest.expiresAt >= now &&
      latest.uid === verified.uid &&
      (await isSameBrowserOrIp(request, env, latest, verified.sid, verified.exp, now))
    ) {
      const resumeTarget = validateSavedOrConfigRedirect(latest.redirectTarget, config.shortenerUrl, url.origin);
      if (resumeTarget) {
        const sessCookie = await signTokenPayload(env, {
          sid: verified.sid,
          uid: verified.uid,
          exp: Number(latest.expiresAt),
        });
        return {
          status: 302,
          location: resumeTarget,
          cookies: [buildCookieHeader(COOKIE_SESSION_NAME, sessCookie, SESSION_TTL_MS / 1000, isHttps)],
        };
      }
    }
    return {
      status: 409,
      html: renderFreeKeyPage({
        title: 'Session Already Started',
        heading: 'Session already started',
        message: 'Please finish the verification tab you already opened, or start again from StreamZ.',
      }),
    };
  }

  const sessCookie = await signTokenPayload(env, {
    sid: verified.sid,
    uid: verified.uid,
    exp: Number(s.expiresAt),
  });
  return {
    status: 302,
    location: redirectTarget,
    cookies: [buildCookieHeader(COOKIE_SESSION_NAME, sessCookie, SESSION_TTL_MS / 1000, isHttps)],
  };
}

async function resolveSessionFromRequest(
  request: Request,
  env: Env,
  explicitToken?: string | null,
): Promise<{ sessionId: string; fromCookie: boolean } | null> {
  const cookies = parseCookies(request);
  const verified = await verifyTokenPayload<{ sid?: string; exp?: number }>(env, cookies[COOKIE_SESSION_NAME]);
  if (verified?.sid && typeof verified.exp === 'number' && verified.exp >= Date.now() && /^[0-9a-f]{32}$/.test(verified.sid)) {
    return { sessionId: verified.sid, fromCookie: true };
  }
  const url = new URL(request.url);
  const queryToken = (explicitToken ?? url.searchParams.get('token'))?.trim();
  if (queryToken && /^[0-9a-f]{32}$/.test(queryToken)) {
    return { sessionId: queryToken, fromCookie: false };
  }
  return null;
}

export async function handleFreeKeyClaimPage(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; html: string; cookies?: string[] }> {
  const resolved = await resolveSessionFromRequest(request, env);
  if (!resolved) {
    return {
      status: 403,
      html: renderFreeKeyPage({
        title: 'Verification Required',
        heading: 'Open from StreamZ first',
        message:
          'Direct bookmarks or shared links cannot mint a key. Open StreamZ, tap Get Free 24h Key, and complete the Link$terr step.',
      }),
    };
  }

  const { sessionId, fromCookie } = resolved;
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const session = await getFirestoreDoc(env.FIREBASE_PROJECT_ID, accessToken, `freeKeySessions/${sessionId}`, fetchFn);
  const now = Date.now();
  if (!session || (!fromCookie && session.mode !== 'api')) {
    return {
      status: 403,
      html: renderFreeKeyPage({
        title: 'Verification Required',
        heading: 'Open from StreamZ first',
        message: 'Return to StreamZ and tap Get Free 24h Key to generate a fresh verification link.',
      }),
    };
  }

  if (session.status === 'CLAIMED') {
    const cookies = parseCookies(request);
    const cached = await decryptPayload<{ sid?: string; key?: string; exp?: number; hours?: number }>(
      env,
      cookies[COOKIE_LAST_KEY_NAME],
    );
    if (cached?.sid === sessionId && typeof cached.key === 'string' && typeof cached.exp === 'number' && cached.exp >= now) {
      return {
        status: 200,
        html: renderFreeKeyPage({
          title: 'Your 24h StreamZ Key',
          heading: 'Your 24-Hour Free Key',
          message: 'Tap Open & Activate in StreamZ below, or copy the key and paste it manually.',
          key: cached.key,
          durationHours: cached.hours ?? DEFAULT_DURATION_HOURS,
        }),
      };
    }
    return {
      status: 409,
      html: renderFreeKeyPage({
        title: 'Already Claimed',
        heading: 'This key was already claimed',
        message: 'Each verification session issues one 24-hour key. Return to StreamZ if you already activated it.',
      }),
    };
  }

  if (session.status !== 'STARTED' || typeof session.expiresAt !== 'number' || session.expiresAt < now) {
    return {
      status: 400,
      html: renderFreeKeyPage({
        title: 'Session Expired',
        heading: 'Verification session expired',
        message: 'Please return to StreamZ and tap Get Free 24h Key again.',
      }),
    };
  }

  const cookiesOut: string[] = [];
  if (!fromCookie && session.mode === 'api') {
    const sessCookie = await signTokenPayload(env, {
      sid: sessionId,
      uid: String(session.uid ?? ''),
      exp: Number(session.expiresAt),
    });
    const isHttps = new URL(request.url).protocol === 'https:';
    cookiesOut.push(buildCookieHeader(COOKIE_SESSION_NAME, sessCookie, SESSION_TTL_MS / 1000, isHttps));
  }

  const minClaimAt = typeof session.minClaimAt === 'number' ? session.minClaimAt : now;
  const remainingWaitSec = Math.max(0, Math.ceil((minClaimAt - now) / 1000));
  return {
    status: 200,
    html: renderFreeKeyClaimAutoMintHtml({
      sessionId: session.mode === 'api' ? sessionId : '',
      remainingWaitSec,
    }),
    ...(cookiesOut.length > 0 ? { cookies: cookiesOut } : {}),
  };
}

export async function handleFreeKeyMint(
  request: Request,
  env: Env,
  explicitToken?: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; body: Record<string, unknown>; cookies?: string[] }> {
  const resolved = await resolveSessionFromRequest(request, env, explicitToken);
  if (!resolved) {
    return {
      status: 403,
      body: { error: 'Verification session missing or expired. Start from StreamZ first.', code: 'NO_SESSION' },
    };
  }
  const { sessionId, fromCookie } = resolved;

  const now = Date.now();
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const [sessionMeta, config] = await Promise.all([
    getFirestoreDocWithMeta(env.FIREBASE_PROJECT_ID, accessToken, `freeKeySessions/${sessionId}`, fetchFn),
    readFreeKeyConfig(env, fetchFn),
  ]);

  if (!sessionMeta || (!fromCookie && sessionMeta.data.mode !== 'api')) {
    return { status: 403, body: { error: 'Verification session missing or invalid.', code: 'NO_SESSION' } };
  }
  const s = sessionMeta.data;

  if (s.status === 'CLAIMED') {
    const cookies = parseCookies(request);
    const cached = await decryptPayload<{ sid?: string; key?: string; exp?: number; hours?: number }>(
      env,
      cookies[COOKIE_LAST_KEY_NAME],
    );
    if (cached?.sid === sessionId && typeof cached.key === 'string' && typeof cached.exp === 'number' && cached.exp >= now) {
      return {
        status: 200,
        body: {
          ok: true,
          key: cached.key,
          durationHours: cached.hours ?? config.durationHours,
          deepLink: `streamz://activate?key=${encodeURIComponent(cached.key)}`,
          alreadyClaimed: true,
        },
      };
    }
    return { status: 409, body: { error: 'This session was already claimed.', code: 'ALREADY_CLAIMED' } };
  }

  if (s.status !== 'STARTED' || typeof s.expiresAt !== 'number' || s.expiresAt < now) {
    return { status: 400, body: { error: 'Session expired. Start again from StreamZ.', code: 'SESSION_EXPIRED' } };
  }

  if (!config.enabled) {
    return { status: 503, body: { error: 'Free keys are temporarily paused.', code: 'FREE_KEY_DISABLED' } };
  }

  const minClaimAt = typeof s.minClaimAt === 'number' ? s.minClaimAt : now;
  if (now < minClaimAt) {
    return {
      status: 429,
      body: {
        error: 'Please wait a few seconds for verification to finish.',
        code: 'TOO_FAST',
        remainingWaitMs: minClaimAt - now,
      },
    };
  }

  const uid = String(s.uid ?? '');
  const email = String(s.email ?? '');
  const installationId = String(s.installationId ?? '');
  const clientIp = getClientIp(request);
  const ipHash = (clientIp ? await hashIdentifier('ip', clientIp) : '') || String(s.browserIpHash ?? s.ipHash ?? '');

  const userGate = await checkUserAllowed(env.FIREBASE_PROJECT_ID, accessToken, uid, fetchFn);
  if (!userGate.allowed) {
    return { status: 403, body: { error: userGate.reason, code: 'ACCOUNT_BLOCKED' } };
  }

  const cooldown = await loadCooldownState(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    { uid, installationId, ipHash },
    config.cooldownHours,
    now,
    fetchFn,
  );
  if (cooldown.blocked) {
    return {
      status: 429,
      body: {
        error: `Cooldown active. Next free key available in ${formatWaitDuration(cooldown.retryAfterMs)}.`,
        code: 'COOLDOWN_ACTIVE',
        retryAfterMs: cooldown.retryAfterMs,
      },
    };
  }

  const nextAllowedAt = config.cooldownHours > 0 ? now + config.cooldownHours * HOUR_MS : 0;
  const prevClaims = typeof cooldown.uidDocMeta?.data?.totalClaims === 'number' ? cooldown.uidDocMeta.data.totalClaims : 0;

  // Atomically lock the account cooldown FIRST so concurrent sessions from the same uid cannot double-mint.
  if (config.cooldownHours > 0) {
    const uidCooldownLocked = await patchFirestoreDocPrecondition(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      `freeKeyCooldowns/uid_${uid}`,
      {
        kind: 'uid',
        uid,
        lastClaimAt: now,
        nextAllowedAt,
        totalClaims: prevClaims + 1,
      },
      cooldown.uidDocMeta ? { updateTime: cooldown.uidDocMeta.updateTime } : { exists: false },
      fetchFn,
    );
    if (!uidCooldownLocked) {
      return {
        status: 429,
        body: { error: 'A key claim is already in progress for this account.', code: 'COOLDOWN_RACE' },
      };
    }
  }

  // Atomically mark this session CLAIMED BEFORE writing subscriptionKeys.
  const sessionClaimed = await patchFirestoreDocPrecondition(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `freeKeySessions/${sessionId}`,
    { status: 'CLAIMED', claimedAt: now },
    { updateTime: sessionMeta.updateTime },
    fetchFn,
  );
  if (!sessionClaimed) {
    return { status: 409, body: { error: 'This session was already claimed.', code: 'ALREADY_CLAIMED' } };
  }

  const plaintext = generateCanonicalVipBody();
  const keyHash = await sha256Hex(plaintext);
  const durationHours = clampInt(config.durationHours, 1, 24, DEFAULT_DURATION_HOURS);
  const durationMs = Math.min(DAY_MS, durationHours * HOUR_MS);

  // Strict admin-z-app + firestore.rules subscriptionKeys/{keyHash} schema.
  const createdKey = await patchFirestoreDocPrecondition(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `subscriptionKeys/${keyHash}`,
    {
      keyHash,
      status: 'UNUSED',
      durationDays: 1,
      durationMs,
      createdAt: now,
      createdBy: FREE_KEY_ACTOR,
      batchId: FREE_KEY_BATCH_ID,
      batchLabel: FREE_KEY_BATCH_LABEL,
    },
    { exists: false },
    fetchFn,
  );
  if (!createdKey) {
    throw new Error('Generated key collision; please retry');
  }

  const mode = String(s.mode ?? 'static');
  const writeTasks: Array<Promise<unknown>> = [
    createFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      `subscriptionKeys/${keyHash}/lifecycle`,
      {
        type: 'created',
        timestamp: now,
        actor: FREE_KEY_ACTOR,
        status: 'UNUSED',
        uid,
        detail: `Minted ${durationHours}h free key via Link$terr (${mode})`,
      },
      fetchFn,
    ),
    createFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      'adminAudit',
      {
        actor: FREE_KEY_ACTOR,
        action: 'generateKeys',
        targetType: 'key',
        targetId: keyHash,
        reason: `Free ${durationHours}h Link$terr claim (${mode})`,
        detail: `Requested by ${email || uid}`,
        before: {},
        after: { count: '1', durationMs: String(durationMs), status: 'UNUSED' },
        timestamp: now,
      },
      fetchFn,
    ),
    patchFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      `freeKeySessions/${sessionId}`,
      { keyHash, claimedAt: now },
      fetchFn,
    ),
  ];

  if (config.cooldownHours > 0) {
    writeTasks.push(
      patchFirestoreDoc(
        env.FIREBASE_PROJECT_ID,
        accessToken,
        `freeKeyCooldowns/${cooldown.instKey}`,
        { kind: 'inst', uid, lastClaimAt: now, nextAllowedAt, lastKeyHash: keyHash },
        fetchFn,
      ),
    );
    if (cooldown.ipKey) {
      writeTasks.push(
        patchFirestoreDoc(
          env.FIREBASE_PROJECT_ID,
          accessToken,
          `freeKeyCooldowns/${cooldown.ipKey}`,
          { kind: 'ip', uid, lastClaimAt: now, nextAllowedAt, lastKeyHash: keyHash },
          fetchFn,
        ),
      );
    }
  }

  await Promise.all(writeTasks);

  const encryptedDisplay = await encryptPayload(env, {
    sid: sessionId,
    key: plaintext,
    hours: durationHours,
    exp: now + SESSION_TTL_MS,
  });
  const isHttps = new URL(request.url).protocol === 'https:';

  return {
    status: 200,
    body: {
      ok: true,
      key: plaintext,
      durationHours,
      deepLink: `streamz://activate?key=${encodeURIComponent(plaintext)}`,
    },
    cookies: [buildCookieHeader(COOKIE_LAST_KEY_NAME, encryptedDisplay, SESSION_TTL_MS / 1000, isHttps)],
  };
}

export async function getFreeKeyAdminOverview(
  env: Env,
  workerOrigin: string,
  fetchFn: typeof fetch = fetch,
): Promise<FreeKeyOverview> {
  const now = Date.now();
  const cutoff24h = now - DAY_MS;
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const config = await readFreeKeyConfig(env, fetchFn);

  const [totalFreeKeysCount, freeKeyRows, sessionRows, userRows] = await Promise.all([
    runFirestoreCountQuery(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      {
        from: [{ collectionId: 'subscriptionKeys' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'batchId' },
            op: 'EQUAL',
            value: { stringValue: FREE_KEY_BATCH_ID },
          },
        },
      },
      fetchFn,
    ).catch(() => 0),
    runFirestoreQuery(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      {
        from: [{ collectionId: 'subscriptionKeys' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'batchId' },
            op: 'EQUAL',
            value: { stringValue: FREE_KEY_BATCH_ID },
          },
        },
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 100,
      },
      fetchFn,
    ),
    runFirestoreQuery(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      {
        from: [{ collectionId: 'freeKeySessions' }],
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 100,
      },
      fetchFn,
    ).catch(() => []),
    runFirestoreQuery(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      {
        from: [{ collectionId: 'users' }],
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 100,
      },
      fetchFn,
    ).catch(() => []),
  ]);

  const emailByUid = new Map<string, string>();
  const userById = new Map<string, Record<string, unknown>>();
  for (const row of userRows) {
    userById.set(row.id, row.data);
    if (typeof row.data.email === 'string' && row.data.email) {
      emailByUid.set(row.id, row.data.email);
    }
  }
  for (const row of sessionRows) {
    const uid = typeof row.data.uid === 'string' ? row.data.uid : '';
    const email = typeof row.data.email === 'string' ? row.data.email : '';
    if (uid && email && !emailByUid.has(uid)) {
      emailByUid.set(uid, email);
    }
  }

  let unusedFreeKeys = 0;
  let activeFreeKeys = 0;
  let expiredOrRevokedFreeKeys = 0;
  let mintedLast24h = 0;
  let activatedLast24h = 0;
  const freeKeyIds = new Set<string>();
  const activeFreeUids = new Set<string>();

  for (const row of freeKeyRows) {
    freeKeyIds.add(row.id);
    const status = String(row.data.status ?? 'UNUSED').toUpperCase();
    const createdAt = typeof row.data.createdAt === 'number' ? row.data.createdAt : null;
    const activatedAt = typeof row.data.activatedAt === 'number' ? row.data.activatedAt : null;
    const expiresAt = typeof row.data.expiresAt === 'number' ? row.data.expiresAt : null;
    const uid = typeof row.data.uid === 'string' ? row.data.uid : null;

    if (createdAt && createdAt >= cutoff24h) mintedLast24h += 1;
    if (activatedAt && activatedAt >= cutoff24h) activatedLast24h += 1;

    if (status === 'UNUSED') {
      unusedFreeKeys += 1;
    } else if (status === 'ACTIVE' && (expiresAt === null || expiresAt > now)) {
      activeFreeKeys += 1;
      if (uid) activeFreeUids.add(uid);
    } else {
      expiredOrRevokedFreeKeys += 1;
    }
  }

  let startedSessionsLast24h = 0;
  let claimedSessionsLast24h = 0;
  for (const row of sessionRows) {
    const status = String(row.data.status ?? '');
    const createdAt = typeof row.data.createdAt === 'number' ? row.data.createdAt : 0;
    if (createdAt >= cutoff24h) {
      if (status === 'STARTED' || status === 'CLAIMED') startedSessionsLast24h += 1;
      if (status === 'CLAIMED') claimedSessionsLast24h += 1;
    }
  }

  let newFreeUsersLast24h = 0;
  for (const row of userRows) {
    const subId = typeof row.data.subscriptionId === 'string' ? row.data.subscriptionId : '';
    const createdAt = typeof row.data.createdAt === 'number' ? row.data.createdAt : 0;
    if (freeKeyIds.has(subId) && createdAt >= cutoff24h) {
      newFreeUsersLast24h += 1;
    }
  }

  const conversionRatePct =
    startedSessionsLast24h > 0
      ? Math.round((claimedSessionsLast24h / startedSessionsLast24h) * 100)
      : 0;

  return {
    destinationUrl: `${workerOrigin}/free-key/claim`,
    config: toPublicFreeKeyConfig(config),
    metrics: {
      totalFreeKeys: Math.max(totalFreeKeysCount, freeKeyRows.length),
      unusedFreeKeys,
      activeFreeKeys,
      expiredOrRevokedFreeKeys,
      mintedLast24h,
      activatedLast24h,
      startedSessionsLast24h,
      claimedSessionsLast24h,
      conversionRatePct,
      activeFreeUsers: activeFreeUids.size,
      newFreeUsersLast24h,
    },
    recentKeys: freeKeyRows.slice(0, 20).map((row) => {
      const uid = typeof row.data.uid === 'string' ? row.data.uid : null;
      return {
        keyId: row.id,
        status: String(row.data.status ?? 'UNUSED'),
        uid,
        email: uid ? (emailByUid.get(uid) ?? null) : null,
        createdAt: typeof row.data.createdAt === 'number' ? row.data.createdAt : null,
        activatedAt: typeof row.data.activatedAt === 'number' ? row.data.activatedAt : null,
        expiresAt: typeof row.data.expiresAt === 'number' ? row.data.expiresAt : null,
      };
    }),
    recentSessions: sessionRows.slice(0, 15).map((row) => ({
      sessionId: row.id,
      uid: String(row.data.uid ?? ''),
      email: String(row.data.email ?? ''),
      status: String(row.data.status ?? ''),
      mode: String(row.data.mode ?? 'static'),
      createdAt: typeof row.data.createdAt === 'number' ? row.data.createdAt : null,
      claimedAt: typeof row.data.claimedAt === 'number' ? row.data.claimedAt : null,
    })),
  };
}

export async function revokeFreeSubscriptionKey(
  env: Env,
  keyId: string,
  actor: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ revoked: boolean; uid: string | null }> {
  const cleanId = keyId.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanId)) {
    throw new Error('keyId must be a 64-char SHA-256 key document id');
  }
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const existing = await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `subscriptionKeys/${cleanId}`,
    fetchFn,
  );
  if (!existing) return { revoked: false, uid: null };

  const prevStatus = String(existing.status ?? 'UNUSED');
  const uid = typeof existing.uid === 'string' ? existing.uid : null;
  const now = Date.now();

  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `subscriptionKeys/${cleanId}`,
    { status: 'REVOKED', expiresAt: null },
    fetchFn,
  );

  await Promise.all([
    createFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      `subscriptionKeys/${cleanId}/lifecycle`,
      {
        type: 'revoked',
        actor: actor || 'worker-admin',
        status: 'REVOKED',
        uid: uid ?? undefined,
        detail: 'Revoked from Worker Console',
        timestamp: now,
      },
      fetchFn,
    ),
    createFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      'adminAudit',
      {
        actor: actor || 'worker-admin',
        action: 'revokeKey',
        targetType: 'key',
        targetId: cleanId,
        reason: 'Revoked from Worker Console',
        before: { status: prevStatus },
        after: { status: 'REVOKED' },
        timestamp: now,
      },
      fetchFn,
    ),
  ]);

  return { revoked: true, uid };
}

export function renderFreeKeyPage(opts: {
  title: string;
  heading: string;
  message: string;
  key?: string;
  durationHours?: number;
}): string {
  const keyHtml = opts.key
    ? `
      <div class="key-box" id="keyText">${escapeHtml(opts.key)}</div>
      <div class="meta">Valid for ${escapeHtml(String(opts.durationHours ?? 24))} hours • Single account</div>
      <div class="actions">
        <a class="btn primary" href="streamz://activate?key=${encodeURIComponent(opts.key)}">Open &amp; Activate in StreamZ</a>
        <button class="btn secondary" id="copyBtn" type="button">Copy Key</button>
      </div>
      <div class="copied" id="copyOut"></div>
      <script>
        (function(){
          var btn = document.getElementById('copyBtn');
          var out = document.getElementById('copyOut');
          var val = document.getElementById('keyText').textContent;
          if (!btn) return;
          btn.onclick = function() {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(val).then(function(){
                out.textContent = 'Copied! Return to StreamZ and paste it.';
              }).catch(fallback);
            } else { fallback(); }
          };
          function fallback() {
            var ta = document.createElement('textarea');
            ta.value = val;
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); out.textContent = 'Copied! Return to StreamZ and paste it.'; }
            catch(e) { out.textContent = 'Select and copy the key manually above.'; }
            document.body.removeChild(ta);
          }
        })();
      </script>
    `
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(opts.title)} · StreamZ</title>
  <style>
    :root { color-scheme: dark; --bg: #050505; --card: #111114; --border: #24242b; --text: #f4f4f6; --muted: #9898a6; --accent: #e50914; --ok: #22c55e; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: radial-gradient(circle at top, rgba(229,9,20,0.16), transparent 55%), var(--bg); color: var(--text); }
    .card { width: 100%; max-width: 460px; background: var(--card); border: 1px solid var(--border); border-radius: 20px; padding: 26px 22px; display: grid; gap: 14px; text-align: center; }
    .brand { display: inline-flex; justify-self: center; align-items: center; gap: 8px; font-size: 12px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--muted); border: 1px solid var(--border); border-radius: 999px; padding: 5px 12px; }
    .dot { width: 8px; height: 8px; border-radius: 99px; background: var(--accent); }
    h1 { margin: 0; font-size: 22px; letter-spacing: -0.02em; }
    p { margin: 0; font-size: 14px; line-height: 1.5; color: var(--muted); }
    .key-box { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 19px; font-weight: 700; letter-spacing: 0.08em; padding: 14px 12px; border-radius: 14px; background: #08080a; border: 1px solid rgba(229,9,20,0.45); color: #fff; user-select: all; word-break: break-all; }
    .meta { font-size: 12px; color: var(--ok); font-weight: 600; }
    .actions { display: grid; gap: 10px; margin-top: 4px; }
    .btn { display: block; width: 100%; border: 0; border-radius: 12px; padding: 13px 16px; font: inherit; font-weight: 600; font-size: 14px; text-decoration: none; cursor: pointer; }
    .btn.primary { background: var(--accent); color: #fff; }
    .btn.secondary { background: #1c1c23; color: var(--text); border: 1px solid var(--border); }
    .copied { min-height: 18px; font-size: 13px; color: var(--ok); }
  </style>
</head>
<body>
  <main class="card">
    <span class="brand"><span class="dot"></span>StreamZ</span>
    <h1>${escapeHtml(opts.heading)}</h1>
    <p>${escapeHtml(opts.message)}</p>
    ${keyHtml}
  </main>
</body>
</html>`;
}

export function renderFreeKeyGoInterstitialHtml(opts: {
  launchToken: string;
  autoSubmit: boolean;
  heading: string;
  message: string;
  buttonLabel: string;
}): string {
  const autoScript = opts.autoSubmit
    ? `<script>
    (function(){
      var form = document.getElementById('goForm');
      var btn = document.getElementById('goBtn');
      if (!form) return;
      var key = 'sz_fk_go_' + ${JSON.stringify(opts.launchToken.slice(-16))};
      var submitted = false;
      function go() {
        if (submitted) return;
        submitted = true;
        if (btn) { btn.disabled = true; btn.textContent = 'Opening…'; }
        try { sessionStorage.setItem(key, '1'); } catch (e) {}
        form.submit();
      }
      var alreadyTried = false;
      try { alreadyTried = sessionStorage.getItem(key) === '1'; } catch (e) {}
      form.addEventListener('submit', function() {
        if (btn) { btn.disabled = true; btn.textContent = 'Opening…'; }
        try { sessionStorage.setItem(key, '1'); } catch (e) {}
      });
      window.addEventListener('pageshow', function(e) {
        if (e && e.persisted && btn) {
          submitted = false;
          btn.disabled = false;
          btn.textContent = ${JSON.stringify(opts.buttonLabel)};
        }
      });
      if (!alreadyTried) {
        setTimeout(go, 60);
      }
    })();
  </script>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(opts.heading)} · StreamZ</title>
  <style>
    :root { color-scheme: dark; --bg: #050505; --card: #111114; --border: #24242b; --text: #f4f4f6; --muted: #9898a6; --accent: #e50914; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: radial-gradient(circle at top, rgba(229,9,20,0.16), transparent 55%), var(--bg); color: var(--text); }
    .card { width: 100%; max-width: 460px; background: var(--card); border: 1px solid var(--border); border-radius: 20px; padding: 26px 22px; display: grid; gap: 14px; text-align: center; }
    .brand { display: inline-flex; justify-self: center; align-items: center; gap: 8px; font-size: 12px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--muted); border: 1px solid var(--border); border-radius: 999px; padding: 5px 12px; }
    .dot { width: 8px; height: 8px; border-radius: 99px; background: var(--accent); }
    h1 { margin: 0; font-size: 22px; letter-spacing: -0.02em; }
    p { margin: 0; font-size: 14px; line-height: 1.5; color: var(--muted); }
    .actions { display: grid; gap: 10px; margin-top: 4px; }
    .btn { display: block; width: 100%; border: 0; border-radius: 12px; padding: 13px 16px; font: inherit; font-weight: 600; font-size: 14px; text-decoration: none; cursor: pointer; }
    .btn.primary { background: var(--accent); color: #fff; }
    .btn:disabled { opacity: 0.65; cursor: wait; }
  </style>
</head>
<body>
  <main class="card">
    <span class="brand"><span class="dot"></span>StreamZ</span>
    <h1>${escapeHtml(opts.heading)}</h1>
    <p>${escapeHtml(opts.message)}</p>
    <form id="goForm" method="POST" action="/free-key/go" class="actions">
      <input type="hidden" name="s" value="${escapeHtml(opts.launchToken)}" />
      <button class="btn primary" id="goBtn" type="submit">${escapeHtml(opts.buttonLabel)}</button>
    </form>
  </main>
  ${autoScript}
</body>
</html>`;
}

export function renderFreeKeyClaimAutoMintHtml(opts: {
  sessionId: string;
  remainingWaitSec: number;
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Claiming Your 24h Key · StreamZ</title>
  <style>
    :root { color-scheme: dark; --bg: #050505; --card: #111114; --border: #24242b; --text: #f4f4f6; --muted: #9898a6; --accent: #e50914; --ok: #22c55e; --err: #f87171; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: radial-gradient(circle at top, rgba(229,9,20,0.16), transparent 55%), var(--bg); color: var(--text); }
    .card { width: 100%; max-width: 460px; background: var(--card); border: 1px solid var(--border); border-radius: 20px; padding: 26px 22px; display: grid; gap: 14px; text-align: center; }
    .brand { display: inline-flex; justify-self: center; align-items: center; gap: 8px; font-size: 12px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--muted); border: 1px solid var(--border); border-radius: 999px; padding: 5px 12px; }
    .dot { width: 8px; height: 8px; border-radius: 99px; background: var(--accent); }
    h1 { margin: 0; font-size: 22px; letter-spacing: -0.02em; }
    p { margin: 0; font-size: 14px; line-height: 1.5; color: var(--muted); }
    .key-box { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 19px; font-weight: 700; letter-spacing: 0.08em; padding: 14px 12px; border-radius: 14px; background: #08080a; border: 1px solid rgba(229,9,20,0.45); color: #fff; user-select: all; word-break: break-all; }
    .meta { font-size: 12px; color: var(--ok); font-weight: 600; }
    .err { font-size: 13px; color: var(--err); }
    .actions { display: grid; gap: 10px; margin-top: 4px; }
    .btn { display: block; width: 100%; border: 0; border-radius: 12px; padding: 13px 16px; font: inherit; font-weight: 600; font-size: 14px; text-decoration: none; cursor: pointer; }
    .btn.primary { background: var(--accent); color: #fff; }
    .btn.secondary { background: #1c1c23; color: var(--text); border: 1px solid var(--border); }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .hidden { display: none; }
    .copied { min-height: 18px; font-size: 13px; color: var(--ok); }
  </style>
</head>
<body>
  <main class="card">
    <span class="brand"><span class="dot"></span>StreamZ</span>
    <h1 id="heading">Preparing your 24h key…</h1>
    <p id="msg">Confirming your Link$terr verification.</p>
    <div id="resultWrap" class="hidden">
      <div class="key-box" id="keyText"></div>
      <div class="meta" id="keyMeta">Valid for 24 hours • Single account</div>
      <div class="actions">
        <a class="btn primary" id="openAppLink" href="#">Open &amp; Activate in StreamZ</a>
        <button class="btn secondary" id="copyBtn" type="button">Copy Key</button>
      </div>
      <div class="copied" id="copyOut"></div>
    </div>
    <div id="errBox" class="err hidden"></div>
    <form id="manualForm" method="POST" action="/free-key/mint" class="actions">
      <input type="hidden" name="token" value="${escapeHtml(opts.sessionId)}" />
      <button class="btn primary" id="mintBtn" type="submit">Generate My 24h Key</button>
    </form>
  </main>
  <script>
    (function(){
      var waitSec = ${Math.max(0, Math.floor(opts.remainingWaitSec))};
      var token = ${JSON.stringify(opts.sessionId)};
      var heading = document.getElementById('heading');
      var msg = document.getElementById('msg');
      var mintBtn = document.getElementById('mintBtn');
      var form = document.getElementById('manualForm');
      var resultWrap = document.getElementById('resultWrap');
      var keyText = document.getElementById('keyText');
      var keyMeta = document.getElementById('keyMeta');
      var openAppLink = document.getElementById('openAppLink');
      var errBox = document.getElementById('errBox');
      var copyBtn = document.getElementById('copyBtn');
      var copyOut = document.getElementById('copyOut');

      function showKey(data) {
        form.classList.add('hidden');
        errBox.classList.add('hidden');
        heading.textContent = 'Your 24-Hour Free Key';
        msg.textContent = 'Tap Open & Activate in StreamZ below, or copy and paste it into the app.';
        keyText.textContent = data.key;
        keyMeta.textContent = 'Valid for ' + (data.durationHours || 24) + ' hours • Single account';
        openAppLink.href =
          typeof data.deepLink === 'string' && data.deepLink.indexOf('streamz://activate?key=') === 0
            ? data.deepLink
            : '#';
        resultWrap.classList.remove('hidden');
      }

      async function requestMint() {
        errBox.classList.add('hidden');
        mintBtn.disabled = true;
        mintBtn.textContent = 'Generating key…';
        try {
          var res = await fetch('/free-key/mint', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: token })
          });
          var data = await res.json();
          if (!res.ok) {
            if (res.status === 429 && data.remainingWaitMs) {
              waitSec = Math.max(1, Math.ceil(data.remainingWaitMs / 1000));
              tickWait();
              return;
            }
            throw new Error(data.error || 'Could not generate key.');
          }
          showKey(data);
        } catch (err) {
          mintBtn.disabled = false;
          mintBtn.textContent = 'Try Again';
          heading.textContent = 'Could not generate key';
          errBox.textContent = err.message || 'Verification error.';
          errBox.classList.remove('hidden');
        }
      }

      function tickWait() {
        if (waitSec <= 0) {
          requestMint();
          return;
        }
        mintBtn.disabled = true;
        mintBtn.textContent = 'Verifying (' + waitSec + 's)…';
        msg.textContent = 'Finishing verification check (' + waitSec + 's remaining)…';
        waitSec -= 1;
        setTimeout(tickWait, 1000);
      }

      form.addEventListener('submit', function(e) {
        e.preventDefault();
        if (waitSec <= 0) requestMint();
      });

      copyBtn.onclick = function() {
        var val = keyText.textContent;
        function fallback() {
          var ta = document.createElement('textarea');
          ta.value = val;
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand('copy'); copyOut.textContent = 'Copied! Return to StreamZ and paste it.'; }
          catch(e) { copyOut.textContent = 'Select and copy the key manually above.'; }
          document.body.removeChild(ta);
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(val).then(function() {
            copyOut.textContent = 'Copied! Return to StreamZ and paste it.';
          }).catch(fallback);
        } else {
          fallback();
        }
      };

      tickWait();
    })();
  </script>
</body>
</html>`;
}
