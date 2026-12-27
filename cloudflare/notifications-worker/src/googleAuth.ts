import type { Env } from './types.js';
import {
  clearRateLimit,
  peekRateLimit,
  recordRateLimit,
} from './rateLimit.js';

// Failure-only admin-auth throttle: credential guessing/probing dampener.
// Only requests that actually present a credential count, so the app's
// unauthenticated GET /ai/config can never poison a shared-IP bucket and
// lock the console out. Per-isolate (see rateLimit.ts).
const ADMIN_AUTH_FAILURE_LIMIT = 10;
const adminAuthFailureBuckets = new Map<string, number[]>();

export function resetAdminAuthThrottleForTest(): void {
  adminAuthFailureBuckets.clear();
}

/**
 * Clears the memoized service-account token caches. Tests that count OAuth mints call
 * this first: module-level state persists across tests in one process, so an earlier
 * test's still-valid token would otherwise mean a later route makes zero mints.
 */
export function resetGoogleTokenCachesForTest(): void {
  cachedServiceToken = null;
  cachedPlayIntegrityToken = null;
  cachedIdentityToken = null;
}


const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com';
const SCOPES = [
  'https://www.googleapis.com/auth/datastore',
  'https://www.googleapis.com/auth/firebase.messaging',
].join(' ');

interface TokenCache {
  cacheKey: string;
  accessToken: string;
  expiresAtMs: number;
}

interface JwkCache {
  keys: JsonWebKeyWithKid[];
  expiresAtMs: number;
}

interface JsonWebKeyWithKid extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

export interface VerifiedFirebaseToken {
  uid: string;
  email: string | null;
  role: string | null;
}

const PLAY_INTEGRITY_SCOPE = 'https://www.googleapis.com/auth/playintegrity';
const IDENTITY_TOOLKIT_SCOPE = 'https://www.googleapis.com/auth/identitytoolkit';

let cachedServiceToken: TokenCache | null = null;
let cachedPlayIntegrityToken: TokenCache | null = null;
let cachedIdentityToken: TokenCache | null = null;
let cachedJwks: JwkCache | null = null;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const toBase64Url = (input: ArrayBuffer | Uint8Array | string): string => {
  const bytes =
    typeof input === 'string'
      ? encoder.encode(input)
      : input instanceof Uint8Array
        ? input
        : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const fromBase64Url = (b64url: string): Uint8Array => {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/').padEnd(
    Math.ceil(b64url.length / 4) * 4,
    '=',
  );
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
};

const pemToPkcs8Buffer = (pem: string): ArrayBuffer => {
  const clean = pem
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
};

async function mintServiceAccountToken(
  env: Env,
  scope: string,
  fetchFn: typeof fetch,
  cached: TokenCache | null,
): Promise<TokenCache> {
  if (!env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY) {
    throw new Error('Missing FIREBASE_CLIENT_EMAIL or FIREBASE_PRIVATE_KEY secret.');
  }
  const nowMs = Date.now();
  const cacheKey = `${env.FIREBASE_PROJECT_ID}:${env.FIREBASE_CLIENT_EMAIL}:${scope}`;
  if (cached && cached.cacheKey === cacheKey && cached.expiresAtMs - 60_000 > nowMs) {
    return cached;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const header = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = toBase64Url(
    JSON.stringify({
      iss: env.FIREBASE_CLIENT_EMAIL,
      scope,
      aud: OAUTH_TOKEN_URL,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const unsigned = `${header}.${claim}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8Buffer(env.FIREBASE_PRIVATE_KEY),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, encoder.encode(unsigned));
  const assertion = `${unsigned}.${toBase64Url(sig)}`;

  const res = await fetchFn(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!res.ok) {
    throw new Error(`OAuth token exchange failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('OAuth response did not contain access_token');
  }

  const expiresInMs = Math.max(60, Number(data.expires_in ?? 3600)) * 1000;
  return {
    cacheKey,
    accessToken: data.access_token,
    expiresAtMs: nowMs + expiresInMs,
  };
}

export async function getGoogleAccessToken(
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  cachedServiceToken = await mintServiceAccountToken(env, SCOPES, fetchFn, cachedServiceToken);
  return cachedServiceToken.accessToken;
}

export async function getPlayIntegrityAccessToken(
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  cachedPlayIntegrityToken = await mintServiceAccountToken(
    env,
    PLAY_INTEGRITY_SCOPE,
    fetchFn,
    cachedPlayIntegrityToken,
  );
  return cachedPlayIntegrityToken.accessToken;
}

export async function getIdentityToolkitAccessToken(
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  cachedIdentityToken = await mintServiceAccountToken(
    env,
    IDENTITY_TOOLKIT_SCOPE,
    fetchFn,
    cachedIdentityToken,
  );
  return cachedIdentityToken.accessToken;
}

async function getFirebaseJwks(fetchFn: typeof fetch = fetch): Promise<JsonWebKeyWithKid[]> {
  const nowMs = Date.now();
  if (cachedJwks && cachedJwks.expiresAtMs > nowMs) {
    return cachedJwks.keys;
  }
  const res = await fetchFn(FIREBASE_JWKS_URL);
  if (!res.ok) {
    throw new Error(`Failed to load Firebase JWKs (${res.status})`);
  }
  const cacheControl = res.headers.get('cache-control') ?? '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlMs = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) * 1000 : 300_000;
  const body = (await res.json()) as { keys?: JsonWebKeyWithKid[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  if (keys.length === 0) throw new Error('Firebase JWKs endpoint returned no keys');
  cachedJwks = { keys, expiresAtMs: nowMs + ttlMs };
  return keys;
}

export async function verifyFirebaseIdToken(
  token: string,
  projectId: string,
  fetchFn: typeof fetch = fetch,
): Promise<VerifiedFirebaseToken | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const headerJson = JSON.parse(decoder.decode(fromBase64Url(parts[0]))) as {
      alg?: string;
      kid?: string;
    };
    if (headerJson.alg !== 'RS256' || !headerJson.kid) return null;

    const payloadJson = JSON.parse(decoder.decode(fromBase64Url(parts[1]))) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      auth_time?: number;
      email?: string;
      role?: string;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    if (payloadJson.aud !== projectId) return null;
    if (payloadJson.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (typeof payloadJson.sub !== 'string' || !payloadJson.sub.trim()) return null;
    if (typeof payloadJson.exp !== 'number' || payloadJson.exp <= nowSec) return null;
    if (typeof payloadJson.iat !== 'number' || payloadJson.iat > nowSec + 300) return null;

    const jwks = await getFirebaseJwks(fetchFn);
    const matching = jwks.find((k) => k.kid === headerJson.kid);
    if (!matching) return null;

    const key = await crypto.subtle.importKey(
      'jwk',
      matching,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const sigBytes = fromBase64Url(parts[2]);
    const dataBytes = encoder.encode(`${parts[0]}.${parts[1]}`);
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      sigBytes as BufferSource,
      dataBytes,
    );
    if (!valid) return null;

    return {
      uid: payloadJson.sub,
      email: typeof payloadJson.email === 'string' ? payloadJson.email : null,
      role: typeof payloadJson.role === 'string' ? payloadJson.role : null,
    };
  } catch {
    return null;
  }
}

export async function timingSafeEqualSecret(
  candidate: string | null | undefined,
  expected: string | null | undefined,
): Promise<boolean> {
  if (!candidate || !expected) return false;
  const [aHash, bHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(candidate)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: BufferSource, b: BufferSource) => boolean;
  };
  if (typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(aHash, bHash);
  }
  const aBytes = new Uint8Array(aHash);
  const bBytes = new Uint8Array(bHash);
  let diff = 0;
  for (let i = 0; i < aBytes.length; i += 1) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

export function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (!auth) return null;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export async function authorizeAdminRequest(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
  options: { requireAdminRole?: boolean } = {},
): Promise<{
  authorized: boolean;
  actor: string | null;
  role: string | null;
  throttled?: boolean;
  retryAfterSec?: number;
}> {
  const headerSecret = request.headers.get('x-admin-secret');
  const bearer = extractBearerToken(request);
  const credentialPresented = Boolean(headerSecret || bearer);
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';

  if (credentialPresented) {
    const peek = peekRateLimit(
      adminAuthFailureBuckets,
      ip,
      ADMIN_AUTH_FAILURE_LIMIT,
    );
    if (!peek.allowed) {
      return {
        authorized: false,
        actor: null,
        role: null,
        throttled: true,
        retryAfterSec: peek.retryAfterSec,
      };
    }
  }

  const fail = () => {
    if (credentialPresented) recordRateLimit(adminAuthFailureBuckets, ip);
    return { authorized: false, actor: null, role: null };
  };
  const succeed = (actor: string, role: string | null) => {
    clearRateLimit(adminAuthFailureBuckets, ip);
    return { authorized: true, actor, role };
  };

  if (
    (await timingSafeEqualSecret(headerSecret, env.WORKER_ADMIN_SECRET)) ||
    (await timingSafeEqualSecret(bearer, env.WORKER_ADMIN_SECRET))
  ) {
    return succeed('worker-secret', 'admin');
  }

  if (bearer) {
    const verified = await verifyFirebaseIdToken(bearer, env.FIREBASE_PROJECT_ID, fetchFn);
    if (verified) {
      const allowed = options.requireAdminRole
        ? verified.role === 'admin'
        : verified.role === 'admin' || verified.role === 'manager';
      if (allowed) {
        return succeed(verified.email ?? verified.uid, verified.role);
      }
    }
  }

  return fail();
}
