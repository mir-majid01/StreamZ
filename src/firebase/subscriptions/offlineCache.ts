import * as SecureStore from 'expo-secure-store';
import { randomUUID } from 'expo-crypto';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  checkRuntimeIntegritySync,
  getMonotonicUptimeMs,
} from '@/src/utils/apkIntegrity';

const SEAL_SECRET_KEY = 'streamz.offlineCacheSecret.v1';
const SEAL_PAYLOAD_KEY = 'streamz.offlineAccess.v1';

export interface SealedAccessRecord {
  uid: string;
  lastGoodAuthorizedAt: number;
  expiresAt: number;
  monotonicAt: number | null;
  certAnchor: string;
}

interface StoredEnvelope {
  payload: SealedAccessRecord;
  mac: string;
}

const getOrCreateCacheSecret = async (): Promise<string | null> => {
  try {
    const existing = await SecureStore.getItemAsync(SEAL_SECRET_KEY);
    if (existing && existing.length >= 16) return existing;
    const next = `${randomUUID()}-${randomUUID()}`;
    await SecureStore.setItemAsync(SEAL_SECRET_KEY, next);
    return next;
  } catch {
    return null;
  }
};

export const computeAccessRecordMac = (
  record: SealedAccessRecord,
  secret: string,
): string => {
  const message = [
    record.uid,
    String(record.lastGoodAuthorizedAt),
    String(record.expiresAt),
    record.monotonicAt == null ? 'none' : String(Math.floor(record.monotonicAt)),
    record.certAnchor,
    'streamz-offline-v1',
  ].join('|');
  return bytesToHex(hmac(sha256, utf8ToBytes(secret), utf8ToBytes(message)));
};

export const verifyAccessEnvelope = (
  envelope: unknown,
  secret: string,
  expectedUid: string,
  expectedCertAnchor: string,
): SealedAccessRecord | null => {
  if (!envelope || typeof envelope !== 'object') return null;
  const candidate = envelope as Partial<StoredEnvelope>;
  const p = candidate.payload;
  if (!p || typeof candidate.mac !== 'string') return null;
  if (p.uid !== expectedUid) return null;
  if (
    typeof p.lastGoodAuthorizedAt !== 'number' ||
    !Number.isFinite(p.lastGoodAuthorizedAt) ||
    typeof p.expiresAt !== 'number' ||
    !Number.isFinite(p.expiresAt)
  ) {
    return null;
  }
  if (expectedCertAnchor && p.certAnchor !== expectedCertAnchor) {
    return null;
  }
  const expectedMac = computeAccessRecordMac(p, secret);
  if (candidate.mac.length !== expectedMac.length) return null;
  let diff = 0;
  for (let i = 0; i < expectedMac.length; i += 1) {
    diff |= candidate.mac.charCodeAt(i) ^ expectedMac.charCodeAt(i);
  }
  if (diff !== 0) return null;
  return p;
};

/**
 * Advances offline `nowMs` monotonically within the same boot if the device
 * clock was rolled backwards since the cached authorization was written.
 */
export const effectiveOfflineNowMs = (
  deviceNowMs: number,
  record: SealedAccessRecord | null,
  currentMonotonicMs: number | null,
): number => {
  if (
    !record ||
    record.monotonicAt == null ||
    currentMonotonicMs == null ||
    currentMonotonicMs < record.monotonicAt
  ) {
    return deviceNowMs;
  }
  const monotonicWall =
    record.lastGoodAuthorizedAt + (currentMonotonicMs - record.monotonicAt);
  return Math.max(deviceNowMs, monotonicWall);
};

const safeCertAnchor = (): string =>
  typeof checkRuntimeIntegritySync === 'function'
    ? checkRuntimeIntegritySync()?.certAnchor ?? ''
    : '';

const safeMonotonicMs = (): number | null =>
  typeof getMonotonicUptimeMs === 'function' ? getMonotonicUptimeMs() : null;

export const saveSealedAccessCache = async (
  uid: string,
  lastGoodAuthorizedAt: number,
  expiresAt: number,
): Promise<void> => {
  const secret = await getOrCreateCacheSecret();
  if (!secret) return;
  const certAnchor = safeCertAnchor();
  const payload: SealedAccessRecord = {
    uid,
    lastGoodAuthorizedAt,
    expiresAt,
    monotonicAt: safeMonotonicMs(),
    certAnchor,
  };
  const mac = computeAccessRecordMac(payload, secret);
  try {
    await SecureStore.setItemAsync(
      SEAL_PAYLOAD_KEY,
      JSON.stringify({ payload, mac }),
    );
  } catch {
    // Keystore unavailable -> next launch revalidates online cleanly.
  }
};

export const loadSealedAccessCache = async (
  expectedUid: string,
): Promise<SealedAccessRecord | null> => {
  try {
    const [secret, raw] = await Promise.all([
      SecureStore.getItemAsync(SEAL_SECRET_KEY),
      SecureStore.getItemAsync(SEAL_PAYLOAD_KEY),
    ]);
    if (!secret || !raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    const certAnchor = safeCertAnchor();
    return verifyAccessEnvelope(parsed, secret, expectedUid, certAnchor);
  } catch {
    return null;
  }
};

export const clearSealedAccessCache = async (): Promise<void> => {
  try {
    await SecureStore.deleteItemAsync(SEAL_PAYLOAD_KEY);
  } catch {
    /* noop */
  }
};
