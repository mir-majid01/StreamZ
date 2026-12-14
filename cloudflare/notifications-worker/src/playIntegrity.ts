import {
  getFirestoreDoc,
  patchFirestoreDoc,
  patchFirestoreDocPrecondition,
} from './firestoreRest.js';
import {
  fromBase64Url,
  getGoogleAccessToken,
  getPlayIntegrityAccessToken,
  toBase64Url,
} from './googleAuth.js';
import { sha256Hex } from './vipAdmin.js';
import type { Env } from './types.js';

export const PLAY_INTEGRITY_CONFIG_DOC_PATH = 'notificationState/playIntegrityConfig';
export const PLAY_INTEGRITY_STATS_DOC_PATH = 'notificationState/playIntegrityStats';
export const DEFAULT_CLOUD_PROJECT_NUMBER = '283831382421';
export const DEFAULT_PACKAGE_NAME = 'stream.z';

const NONCE_TTL_MS = 5 * 60_000;
const MAX_RECENT_EVENTS = 15;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type PlayIntegrityMode = 'off' | 'monitor' | 'enforce';

export interface PlayIntegrityConfig {
  mode: PlayIntegrityMode;
  cloudProjectNumber: string;
  expectedPackageName: string;
  allowedCertSha256Hex: string;
  requireDeviceIntegrity: boolean;
  updatedAt: number | null;
  updatedBy: string | null;
}

export interface PlayIntegrityEvent {
  at: number;
  uid: string;
  purpose: string;
  mode: PlayIntegrityMode;
  ok: boolean;
  reason: string;
  deviceVerdict: string[];
  appVerdict: string;
}

export interface PlayIntegrityStats {
  totalChecked: number;
  passed: number;
  failed: number;
  missingToken: number;
  lastReason: string;
  lastUpdatedAt: number | null;
  recentEvents: PlayIntegrityEvent[];
}

export interface PlayIntegrityCheckResult {
  allowed: boolean;
  mode: PlayIntegrityMode;
  ok: boolean;
  reason: string;
  deviceVerdict: string[];
  appVerdict: string;
}

function getNonceSecret(env: Env): string {
  const s =
    env.FREE_KEY_SIGNING_SECRET?.trim() ||
    env.WORKER_ADMIN_SECRET?.trim() ||
    env.FIREBASE_PRIVATE_KEY?.trim() ||
    '';
  if (!s) throw new Error('Missing nonce signing secret');
  return s;
}

async function hmacHex(secret: string, input: string): Promise<string> {
  const keyBytes = await crypto.subtle.digest('SHA-256', encoder.encode(`${secret}:play-integrity-nonce-v1`));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(input));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function normalizeBase64UrlNoPad(raw: string): string {
  return raw.trim().replace(/\s+/g, '').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function normalizeHexFingerprint(raw: string): string {
  return raw.replace(/[:\s]/g, '').toLowerCase();
}

export function hexToBase64Url(hex: string): string {
  const clean = normalizeHexFingerprint(hex);
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new Error(`Invalid SHA-256 hex fingerprint: must be 64 hex chars`);
  }
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return toBase64Url(bytes);
}

export function parseAllowedCertDigests(rawList: string): string[] {
  if (!rawList.trim()) return [];
  const out: string[] = [];
  for (const part of rawList.split(/[,\n;]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    out.push(hexToBase64Url(trimmed));
  }
  return out;
}

export async function issuePlayIntegrityNonce(
  env: Env,
  params: { uid: string; purpose: string; nowMs?: number },
): Promise<string> {
  const now = params.nowMs ?? Date.now();
  const randBytes = new Uint8Array(12);
  crypto.getRandomValues(randBytes);
  const randHex = Array.from(randBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const payload = JSON.stringify({
    u: params.uid.slice(0, 64),
    p: params.purpose.slice(0, 24),
    e: now + NONCE_TTL_MS,
    r: randHex,
  });
  const sig = (await hmacHex(getNonceSecret(env), payload)).slice(0, 32);
  return toBase64Url(encoder.encode(`${payload}|${sig}`));
}

export async function verifyPlayIntegrityNonce(
  env: Env,
  nonce: string,
  expectedUid: string,
  nowMs = Date.now(),
): Promise<{ valid: boolean; reason: string; purpose: string }> {
  if (!nonce || !/^[A-Za-z0-9_-]{16,500}$/.test(nonce)) {
    return { valid: false, reason: 'MALFORMED_NONCE', purpose: '' };
  }
  try {
    const decoded = decoder.decode(fromBase64Url(nonce));
    const sep = decoded.lastIndexOf('|');
    if (sep <= 0) return { valid: false, reason: 'INVALID_NONCE_FORMAT', purpose: '' };
    const payload = decoded.slice(0, sep);
    const sig = decoded.slice(sep + 1);
    const expectedSig = (await hmacHex(getNonceSecret(env), payload)).slice(0, 32);
    if (sig.length !== expectedSig.length) {
      return { valid: false, reason: 'NONCE_BAD_SIG', purpose: '' };
    }
    let diff = 0;
    for (let i = 0; i < sig.length; i += 1) diff |= sig.charCodeAt(i) ^ expectedSig.charCodeAt(i);
    if (diff !== 0) return { valid: false, reason: 'NONCE_BAD_SIG', purpose: '' };

    const parsed = JSON.parse(payload) as { u?: unknown; p?: unknown; e?: unknown };
    if (parsed.u !== expectedUid.slice(0, 64)) {
      return { valid: false, reason: 'NONCE_UID_MISMATCH', purpose: '' };
    }
    if (typeof parsed.e !== 'number' || parsed.e < nowMs) {
      return { valid: false, reason: 'NONCE_EXPIRED', purpose: '' };
    }
    return { valid: true, reason: 'OK', purpose: typeof parsed.p === 'string' ? parsed.p : '' };
  } catch {
    return { valid: false, reason: 'INVALID_NONCE_FORMAT', purpose: '' };
  }
}

export async function readPlayIntegrityConfig(
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<PlayIntegrityConfig> {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const doc = await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    PLAY_INTEGRITY_CONFIG_DOC_PATH,
    fetchFn,
  );
  const rawMode = String(doc?.mode ?? 'monitor');
  const mode: PlayIntegrityMode =
    rawMode === 'off' || rawMode === 'enforce' || rawMode === 'monitor' ? rawMode : 'monitor';
  return {
    mode,
    cloudProjectNumber:
      typeof doc?.cloudProjectNumber === 'string' && /^\d+$/.test(doc.cloudProjectNumber.trim())
        ? doc.cloudProjectNumber.trim()
        : DEFAULT_CLOUD_PROJECT_NUMBER,
    expectedPackageName:
      typeof doc?.expectedPackageName === 'string' && doc.expectedPackageName.trim()
        ? doc.expectedPackageName.trim()
        : DEFAULT_PACKAGE_NAME,
    allowedCertSha256Hex:
      typeof doc?.allowedCertSha256Hex === 'string' ? doc.allowedCertSha256Hex.trim() : '',
    requireDeviceIntegrity: Boolean(doc?.requireDeviceIntegrity),
    updatedAt: typeof doc?.updatedAt === 'number' ? doc.updatedAt : null,
    updatedBy: typeof doc?.updatedBy === 'string' ? doc.updatedBy : null,
  };
}

export async function updatePlayIntegrityConfig(
  env: Env,
  params: {
    mode?: unknown;
    cloudProjectNumber?: unknown;
    expectedPackageName?: unknown;
    allowedCertSha256Hex?: unknown;
    requireDeviceIntegrity?: unknown;
    actor?: string | null;
  },
  fetchFn: typeof fetch = fetch,
): Promise<PlayIntegrityConfig> {
  const current = await readPlayIntegrityConfig(env, fetchFn);
  const rawMode = typeof params.mode === 'string' ? params.mode.trim() : current.mode;
  if (rawMode !== 'off' && rawMode !== 'monitor' && rawMode !== 'enforce') {
    throw new Error('mode must be off, monitor, or enforce');
  }
  const cloudProjectNumber =
    typeof params.cloudProjectNumber === 'string' && params.cloudProjectNumber.trim()
      ? params.cloudProjectNumber.trim()
      : current.cloudProjectNumber;
  if (!/^\d{6,20}$/.test(cloudProjectNumber)) {
    throw new Error('cloudProjectNumber must be a numeric Google Cloud project number');
  }
  const expectedPackageName =
    typeof params.expectedPackageName === 'string' && params.expectedPackageName.trim()
      ? params.expectedPackageName.trim()
      : current.expectedPackageName;
  if (!/^[a-zA-Z][a-zA-Z0-9_.]*$/.test(expectedPackageName) || expectedPackageName.length > 128) {
    throw new Error('expectedPackageName must be a valid Android package name');
  }
  const allowedCertSha256Hex =
    typeof params.allowedCertSha256Hex === 'string'
      ? params.allowedCertSha256Hex.trim()
      : current.allowedCertSha256Hex;
  if (allowedCertSha256Hex) {
    // Validates every fingerprint before persisting.
    parseAllowedCertDigests(allowedCertSha256Hex);
  }
  const next: PlayIntegrityConfig = {
    mode: rawMode,
    cloudProjectNumber,
    expectedPackageName,
    allowedCertSha256Hex,
    requireDeviceIntegrity:
      typeof params.requireDeviceIntegrity === 'boolean'
        ? params.requireDeviceIntegrity
        : current.requireDeviceIntegrity,
    updatedAt: Date.now(),
    updatedBy: params.actor?.trim() || 'admin',
  };
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    PLAY_INTEGRITY_CONFIG_DOC_PATH,
    next as unknown as Record<string, unknown>,
    fetchFn,
  );
  return next;
}

export async function readPlayIntegrityStats(
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<PlayIntegrityStats> {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const doc = await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    PLAY_INTEGRITY_STATS_DOC_PATH,
    fetchFn,
  );
  const eventsRaw = Array.isArray(doc?.recentEvents) ? doc.recentEvents : [];
  return {
    totalChecked: typeof doc?.totalChecked === 'number' ? doc.totalChecked : 0,
    passed: typeof doc?.passed === 'number' ? doc.passed : 0,
    failed: typeof doc?.failed === 'number' ? doc.failed : 0,
    missingToken: typeof doc?.missingToken === 'number' ? doc.missingToken : 0,
    lastReason: typeof doc?.lastReason === 'string' ? doc.lastReason : 'none',
    lastUpdatedAt: typeof doc?.lastUpdatedAt === 'number' ? doc.lastUpdatedAt : null,
    recentEvents: eventsRaw.slice(0, MAX_RECENT_EVENTS) as PlayIntegrityEvent[],
  };
}

async function recordPlayIntegrityEvent(
  env: Env,
  event: PlayIntegrityEvent,
  wasMissing: boolean,
  fetchFn: typeof fetch,
): Promise<void> {
  try {
    const prev = await readPlayIntegrityStats(env, fetchFn);
    const next: PlayIntegrityStats = {
      totalChecked: prev.totalChecked + 1,
      passed: prev.passed + (event.ok ? 1 : 0),
      failed: prev.failed + (event.ok ? 0 : 1),
      missingToken: prev.missingToken + (wasMissing ? 1 : 0),
      lastReason: event.reason,
      lastUpdatedAt: event.at,
      recentEvents: [event, ...prev.recentEvents].slice(0, MAX_RECENT_EVENTS),
    };
    const accessToken = await getGoogleAccessToken(env, fetchFn);
    await patchFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      PLAY_INTEGRITY_STATS_DOC_PATH,
      next as unknown as Record<string, unknown>,
      fetchFn,
    );
  } catch (err) {
    console.warn('[playIntegrity] Failed to record stats:', err);
  }
}

export async function verifyPlayIntegritySubmission(
  env: Env,
  params: {
    uid: string;
    purpose: string;
    nonce?: string | null;
    token?: string | null;
    clientError?: string | null;
    nowMs?: number;
  },
  fetchFn: typeof fetch = fetch,
): Promise<PlayIntegrityCheckResult> {
  const now = params.nowMs ?? Date.now();
  const config = await readPlayIntegrityConfig(env, fetchFn);
  if (config.mode === 'off') {
    return {
      allowed: true,
      mode: 'off',
      ok: true,
      reason: 'DISABLED',
      deviceVerdict: [],
      appVerdict: '',
    };
  }

  const finalize = async (
    ok: boolean,
    reason: string,
    wasMissing: boolean,
    deviceVerdict: string[] = [],
    appVerdict = '',
  ): Promise<PlayIntegrityCheckResult> => {
    await recordPlayIntegrityEvent(
      env,
      {
        at: now,
        uid: params.uid.slice(0, 64),
        purpose: params.purpose,
        mode: config.mode,
        ok,
        reason,
        deviceVerdict,
        appVerdict,
      },
      wasMissing,
      fetchFn,
    );
    return {
      allowed: config.mode === 'monitor' ? true : ok,
      mode: config.mode,
      ok,
      reason,
      deviceVerdict,
      appVerdict,
    };
  };

  const nonce = (params.nonce ?? '').trim();
  const token = (params.token ?? '').trim();
  if (!token) {
    const errTag = (params.clientError ?? '').trim().slice(0, 48);
    return finalize(false, errTag ? `MISSING_TOKEN:${errTag}` : 'MISSING_TOKEN', true);
  }

  const nonceCheck = await verifyPlayIntegrityNonce(env, nonce, params.uid, now);
  if (!nonceCheck.valid) {
    return finalize(false, nonceCheck.reason, false);
  }

  const fsToken = await getGoogleAccessToken(env, fetchFn);
  const nonceHash = await sha256Hex(nonce);
  const claimedNonce = await patchFirestoreDocPrecondition(
    env.FIREBASE_PROJECT_ID,
    fsToken,
    `integrityNonces/${nonceHash}`,
    { uid: params.uid, purpose: params.purpose, usedAt: now, expiresAt: now + NONCE_TTL_MS },
    { exists: false },
    fetchFn,
  );
  if (!claimedNonce) {
    return finalize(false, 'NONCE_REPLAYED', false);
  }

  let decodeRes: Response;
  try {
    const piToken = await getPlayIntegrityAccessToken(env, fetchFn);
    decodeRes = await fetchFn(
      `https://playintegrity.googleapis.com/v1/${encodeURIComponent(config.expectedPackageName)}:decodeIntegrityToken`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${piToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ integrityToken: token }),
      },
    );
  } catch {
    return finalize(false, 'DECODE_NETWORK_ERROR', false);
  }

  if (!decodeRes.ok) {
    return finalize(false, `DECODE_HTTP_${decodeRes.status}`, false);
  }

  const decoded = (await decodeRes.json().catch(() => null)) as {
    tokenPayloadExternal?: {
      requestDetails?: {
        requestPackageName?: string;
        nonce?: string;
        timestampMillis?: string | number;
      };
      appIntegrity?: {
        appRecognitionVerdict?: string;
        packageName?: string;
        certificateSha256Digest?: string[];
      };
      deviceIntegrity?: {
        deviceRecognitionVerdict?: string[];
      };
    };
  } | null;

  const ext = decoded?.tokenPayloadExternal;
  if (!ext) {
    return finalize(false, 'DECODE_EMPTY_PAYLOAD', false);
  }

  const reqPkg = String(ext.requestDetails?.requestPackageName ?? '');
  const reqNonce = String(ext.requestDetails?.nonce ?? '');
  const tsMs = Number(ext.requestDetails?.timestampMillis ?? 0);
  const appVerdict = String(ext.appIntegrity?.appRecognitionVerdict ?? 'UNKNOWN');
  const certDigests = Array.isArray(ext.appIntegrity?.certificateSha256Digest)
    ? ext.appIntegrity.certificateSha256Digest.map(String)
    : [];
  const deviceVerdict = Array.isArray(ext.deviceIntegrity?.deviceRecognitionVerdict)
    ? ext.deviceIntegrity.deviceRecognitionVerdict.map(String)
    : [];

  if (reqPkg !== config.expectedPackageName) {
    return finalize(false, 'PACKAGE_MISMATCH', false, deviceVerdict, appVerdict);
  }
  const normReqNonce = normalizeBase64UrlNoPad(reqNonce);
  const normExpectedNonce = normalizeBase64UrlNoPad(nonce);
  if (!timingSafeEqualStrings(normReqNonce, normExpectedNonce)) {
    const padFlag = reqNonce.endsWith('=') ? 1 : 0;
    const stdFlag = /[+/]/.test(reqNonce) ? 1 : 0;
    return finalize(
      false,
      `NONCE_MISMATCH:r${reqNonce.length}_n${nonce.length}_p${padFlag}_s${stdFlag}`,
      false,
      deviceVerdict,
      appVerdict,
    );
  }
  if (!Number.isFinite(tsMs) || Math.abs(now - tsMs) > NONCE_TTL_MS) {
    return finalize(false, 'TOKEN_STALE', false, deviceVerdict, appVerdict);
  }

  const allowedDigests = parseAllowedCertDigests(config.allowedCertSha256Hex).map(normalizeBase64UrlNoPad);
  const normalizedCertDigests = certDigests.map(normalizeBase64UrlNoPad);
  if (allowedDigests.length > 0 && !normalizedCertDigests.some((d) => allowedDigests.includes(d))) {
    return finalize(false, 'CERT_MISMATCH', false, deviceVerdict, appVerdict);
  }

  const hasStrongOrDevice =
    deviceVerdict.includes('MEETS_DEVICE_INTEGRITY') ||
    deviceVerdict.includes('MEETS_STRONG_INTEGRITY');
  const hasBasic = deviceVerdict.includes('MEETS_BASIC_INTEGRITY');
  const deviceOk = config.requireDeviceIntegrity ? hasStrongOrDevice : hasStrongOrDevice || hasBasic;

  if (!deviceOk) {
    return finalize(false, 'DEVICE_INTEGRITY_FAILED', false, deviceVerdict, appVerdict);
  }

  return finalize(true, 'OK', false, deviceVerdict, appVerdict);
}
