import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { doc, getDoc, getFirestore, runTransaction } from '@react-native-firebase/firestore';
import { DAY_MS } from '@/src/firebase/models';
import { currentUserUid, ensureFirebase } from '@/src/firebase/init';
import { getInstallationId } from '@/src/firebase/installation/installationId';
import { sha256Hex } from '@/src/firebase/subscriptions/digests';
import {
  isRulesRefusalError,
  isTransportFailureText,
} from '@/src/firebase/subscriptions/keyOutcome';
import { resolveTrustedNowMs, trustedNowSyncMs, fetchNetworkTimeMs } from '@/src/firebase/subscriptions/trustedClock';
import { getMonotonicUptimeMs } from '@/src/utils/apkIntegrity';
import { vipKeyDocId } from './vipKeyFormat';

const VIP_CACHE_KEY = 'streamz.vipSession.v1';
const VIP_KEY_STORAGE_KEY = 'streamz.vipKey.v1';
const VIP_REQUIRE_KEY_EACH_TIME_KEY = 'streamz.vipRequireKeyEachTime.v1';
const VIP_OFFLINE_GRACE_MS = 24 * 3_600_000;

export async function getVipRequireKeyEachTime(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(VIP_REQUIRE_KEY_EACH_TIME_KEY);
    return raw === '1';
  } catch {
    return false;
  }
}

export async function setVipRequireKeyEachTime(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(VIP_REQUIRE_KEY_EACH_TIME_KEY, enabled ? '1' : '0').catch(
    () => undefined,
  );
}

export async function getStoredVipKey(): Promise<string | null> {
  try {
    const raw = await SecureStore.getItemAsync(VIP_KEY_STORAGE_KEY);
    return raw ?? null;
  } catch {
    return null;
  }
}

async function saveVipKey(rawKey: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(VIP_KEY_STORAGE_KEY, rawKey);
  } catch {
    // Do not downgrade to plaintext on failure.
  }
}

export type VipActivateCode =
  | 'ACTIVATED'
  | 'ALREADY_OWNED'
  | 'NOT_FOUND'
  | 'EXPIRED'
  | 'REVOKED'
  | 'ALREADY_BOUND'
  | 'UNAUTHENTICATED'
  | 'ACTIVATION_REFUSED';

export interface VipActivateResult {
  code: VipActivateCode;
  expiresAt: number | null;
}

export interface VipAccessVerdict {
  active: boolean;
  status: 'active' | 'none' | 'expired' | 'revoked' | 'offlineCached';
  expiresAt: number | null;
}

export interface VipCatalogConfig {
  enabled: boolean;
  playlistUrl: string;
  title: string;
  telegramChannels: string[];
  teraboxLinks: string[];
  /** Why the lists may be empty: doc read ok / doc absent / Firebase off. */
  docState?: 'ok' | 'doc-missing' | 'firebase-off';
  /** Raw list lengths before readableList filtering, for diagnostics. */
  telegramRawCount?: number;
  teraboxRawCount?: number;
}

interface CachedVipRecord {
  uid: string;
  installationId: string;
  vipKeyId: string;
  expiresAt: number | null;
  validatedAt: number;
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};

const num = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

const maybeNum = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

async function saveCachedVip(record: CachedVipRecord): Promise<void> {
  try {
    await SecureStore.setItemAsync(VIP_CACHE_KEY, JSON.stringify(record));
    // Ensure no legacy plaintext copy remains in AsyncStorage.
    await AsyncStorage.removeItem(VIP_CACHE_KEY).catch(() => undefined);
  } catch {
    // Do not downgrade to plaintext AsyncStorage on failure.
  }
}

export async function clearCachedVipSession(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(VIP_CACHE_KEY).catch(() => undefined),
    SecureStore.deleteItemAsync(VIP_KEY_STORAGE_KEY).catch(() => undefined),
    AsyncStorage.removeItem(VIP_CACHE_KEY).catch(() => undefined),
  ]);
}

async function loadCachedVip(uid: string, installationId: string): Promise<CachedVipRecord | null> {
  try {
    const raw = await SecureStore.getItemAsync(VIP_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedVipRecord>;
    if (
      parsed.uid !== uid ||
      parsed.installationId !== installationId ||
      typeof parsed.vipKeyId !== 'string' ||
      typeof parsed.validatedAt !== 'number'
    ) {
      return null;
    }
    return parsed as CachedVipRecord;
  } catch {
    return null;
  }
}

export async function activateVipKey(rawKey: string): Promise<VipActivateResult> {
  if (!ensureFirebase()) throw new Error('Firebase unavailable');
  const uid = currentUserUid();
  if (!uid) return { code: 'UNAUTHENTICATED', expiresAt: null };

  const keyId = await vipKeyDocId(rawKey, sha256Hex);
  if (!keyId) return { code: 'NOT_FOUND', expiresAt: null };

  const installationId = await getInstallationId();
  const netNow = await fetchNetworkTimeMs(1200);
  const trustedActivationNow = resolveTrustedNowMs(
    Date.now(),
    netNow,
    null,
    getMonotonicUptimeMs(),
  );
  const db = getFirestore();

  try {
    const result = await runTransaction<VipActivateResult>(db, async (tx) => {
      const keyRef = doc(db, 'vipKeys', keyId);
      const userRef = doc(db, 'users', uid);
      const [keySnap, userSnap] = await Promise.all([tx.get(keyRef), tx.get(userRef)]);
      if (!keySnap.exists() || !userSnap.exists()) {
        return { code: 'NOT_FOUND', expiresAt: null };
      }

      const user = asRecord(userSnap.data());
      if (String(user.status ?? 'active') !== 'active') {
        return { code: 'ACTIVATION_REFUSED', expiresAt: null };
      }

      const key = asRecord(keySnap.data());
      const now = trustedActivationNow;
      const status = String(key.status ?? 'UNUSED').toUpperCase();
      const keyExpiry = maybeNum(key.expiresAt);
      const durationDays = Math.max(1, Math.floor(num(key.durationDays, 30)));
      const durationMs = maybeNum(key.durationMs) ?? durationDays * DAY_MS;

      if (status === 'REVOKED') return { code: 'REVOKED', expiresAt: null };
      if (status === 'EXPIRED' || (keyExpiry !== null && keyExpiry <= now)) {
        return { code: 'EXPIRED', expiresAt: keyExpiry };
      }
      if (status === 'ACTIVE') {
        if (key.uid === uid && key.installationId === installationId) {
          return { code: 'ALREADY_OWNED', expiresAt: keyExpiry };
        }
        return { code: 'ALREADY_BOUND', expiresAt: null };
      }

      const expiresAt = now + durationMs;
      tx.set(
        keyRef,
        {
          status: 'ACTIVE',
          uid,
          installationId,
          activatedAt: now,
          expiresAt,
          lastValidatedAt: now,
        },
        { merge: true },
      );
      tx.update(userRef, {
        vipKeyId: keyId,
        vipExpiresAt: expiresAt,
      });
      return { code: 'ACTIVATED', expiresAt };
    });

    if (result.code === 'ACTIVATED' || result.code === 'ALREADY_OWNED') {
      await saveCachedVip({
        uid,
        installationId,
        vipKeyId: keyId,
        expiresAt: result.expiresAt,
        validatedAt: Date.now(),
      });
      await saveVipKey(rawKey);
    }
    return result;
  } catch (e) {
    if (isRulesRefusalError(e)) return { code: 'ACTIVATION_REFUSED', expiresAt: null };
    if (isTransportFailureText(e)) throw new Error('Network unavailable while verifying VIP key.');
    throw e;
  }
}

export async function validateVipAccess(): Promise<VipAccessVerdict> {
  if (!ensureFirebase()) return { active: false, status: 'none', expiresAt: null };
  const uid = currentUserUid();
  if (!uid) return { active: false, status: 'none', expiresAt: null };

  const installationId = await getInstallationId();
  const db = getFirestore();

  try {
    const [userSnap, netNow] = await Promise.all([
      getDoc(doc(db, 'users', uid)),
      fetchNetworkTimeMs(1200),
    ]);
    const nowMs = resolveTrustedNowMs(Date.now(), netNow, null, getMonotonicUptimeMs());
    if (!userSnap.exists()) {
      await clearCachedVipSession();
      return { active: false, status: 'none', expiresAt: null };
    }

    const user = asRecord(userSnap.data());
    if (String(user.status ?? 'active') !== 'active') {
      await clearCachedVipSession();
      return { active: false, status: 'revoked', expiresAt: null };
    }

    const vipKeyId = typeof user.vipKeyId === 'string' ? user.vipKeyId : null;
    if (!vipKeyId) {
      await clearCachedVipSession();
      return { active: false, status: 'none', expiresAt: null };
    }

    const keySnap = await getDoc(doc(db, 'vipKeys', vipKeyId));
    if (!keySnap.exists()) {
      await clearCachedVipSession();
      return { active: false, status: 'revoked', expiresAt: null };
    }

    const key = asRecord(keySnap.data());
    const status = String(key.status ?? '').toUpperCase();
    const keyExpiry = maybeNum(key.expiresAt);
    const userExpiry = maybeNum(user.vipExpiresAt);
    const effectiveExpiry =
      keyExpiry !== null && userExpiry !== null
        ? Math.min(keyExpiry, userExpiry)
        : keyExpiry ?? userExpiry;

    if (
      status === 'REVOKED' ||
      key.uid !== uid ||
      (typeof key.installationId === 'string' &&
        key.installationId.length > 0 &&
        key.installationId !== installationId)
    ) {
      await clearCachedVipSession();
      return { active: false, status: 'revoked', expiresAt: null };
    }
    if (status === 'EXPIRED' || (effectiveExpiry !== null && effectiveExpiry <= nowMs)) {
      await clearCachedVipSession();
      return { active: false, status: 'expired', expiresAt: effectiveExpiry };
    }
    if (status !== 'ACTIVE') {
      await clearCachedVipSession();
      return { active: false, status: 'none', expiresAt: null };
    }

    await saveCachedVip({
      uid,
      installationId,
      vipKeyId,
      expiresAt: effectiveExpiry,
      validatedAt: nowMs,
    });
    return { active: true, status: 'active', expiresAt: effectiveExpiry };
  } catch (e) {
    if (!isTransportFailureText(e)) {
      return { active: false, status: 'none', expiresAt: null };
    }
    const cached = await loadCachedVip(uid, installationId);
    const nowSync = trustedNowSyncMs();
    if (cached) {
      const age = nowSync - cached.validatedAt;
      if (
        age >= 0 &&
        age <= VIP_OFFLINE_GRACE_MS &&
        (cached.expiresAt === null || cached.expiresAt > nowSync)
      ) {
        return { active: true, status: 'offlineCached', expiresAt: cached.expiresAt };
      }
    }
    return { active: false, status: 'none', expiresAt: null };
  }
}

const readableList = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const value = entry.trim();
    if (value && !out.includes(value)) out.push(value);
  }
  return out.slice(0, 50);
};

export async function fetchVipCatalogConfig(): Promise<VipCatalogConfig> {
  if (!ensureFirebase()) {
    return {
      enabled: false,
      playlistUrl: '',
      title: 'VIP Streams',
      telegramChannels: [],
      teraboxLinks: [],
      docState: 'firebase-off',
      telegramRawCount: 0,
      teraboxRawCount: 0,
    };
  }
  const db = getFirestore();
  // Bound the config read so a hanging Firestore getDoc cannot stall the
  // Telegram/Terabox extras or the custom-playlist load indefinitely.
  // Callers treat a throw as "config unavailable" (extras fall back to
  // local/default sources; the streams tab shows a load error).
  let timer: ReturnType<typeof setTimeout> | undefined;
  const snap = await Promise.race([
    getDoc(doc(db, 'vipConfig', 'catalog')),
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('VIP catalog config timed out')),
        8_000,
      );
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
  if (!snap.exists()) {
    return {
      enabled: false,
      playlistUrl: '',
      title: 'VIP Streams',
      telegramChannels: [],
      teraboxLinks: [],
      docState: 'doc-missing',
      telegramRawCount: 0,
      teraboxRawCount: 0,
    };
  }
  const data = asRecord(snap.data());
  const url = typeof data.playlistUrl === 'string' ? data.playlistUrl.trim() : '';
  return {
    enabled: Boolean(data.enabled) && /^https:\/\//i.test(url),
    playlistUrl: url,
    title: typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'VIP Streams',
    telegramChannels: readableList(data.telegramChannels),
    teraboxLinks: readableList(data.teraboxLinks),
    docState: 'ok',
    telegramRawCount: Array.isArray(data.telegramChannels) ? data.telegramChannels.length : 0,
    teraboxRawCount: Array.isArray(data.teraboxLinks) ? data.teraboxLinks.length : 0,
  };
}
