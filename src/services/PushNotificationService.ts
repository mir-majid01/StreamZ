import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export const ANNOUNCEMENT_CHANNEL_ID = 'streamz-announcements';
const REGISTRATION_CACHE_KEY = 'streamz.fcmRegistration.v1';
const REGISTRATION_STATE_KEY = 'streamz.fcmRegistrationState.v1';
const DEFAULT_TOPIC = 'streamz-users';
const REGISTRATION_TTL_MS = 7 * 24 * 3_600_000;
const REGISTER_TIMEOUT_MS = 10_000;
const INITIAL_BACKOFF_MS = 15_000;
const MAX_BACKOFF_MS = 6 * 3_600_000;

export type NotificationTarget =
  | { kind: 'update' }
  | { kind: 'detail'; tmdbId: number; mediaType: 'movie' | 'tv' }
  | { kind: 'stack'; screen: 'Downloads' | 'WatchHistory' | 'Search' | 'MyList' }
  | { kind: 'tab'; tab: 'Home' | 'Live' | 'Settings' };

export type RegistrationErrorKind = 'terminal' | 'transient';

export interface RegisterPushResult {
  registered: boolean;
  reason: string;
  status?: number;
  errorKind?: RegistrationErrorKind;
  retryInMs?: number;
  skippedByBackoff?: boolean;
}

interface CachedRegistration {
  uid: string;
  token: string;
  workerUrl: string;
  topic: string;
  appVersion: string;
  registeredAt: number;
}

interface PersistedRetryState {
  uid: string;
  token: string;
  workerUrl: string;
  topic: string;
  appVersion: string;
  consecutiveFailures: number;
  lastFailureAt: number;
  nextRetryAt: number;
  lastReason: string;
  lastStatus?: number;
  terminal: boolean;
}

interface RegistrationContext {
  uid: string;
  token: string;
  workerUrl: string;
  topic: string;
  appVersion: string;
}

export interface RegisterPushDeps {
  getPermissionsAsync?: () => Promise<{ granted?: boolean; status?: string }>;
  getDevicePushTokenAsync?: () => Promise<{ type?: string; data?: unknown }>;
  storageGet?: (key: string) => Promise<string | null>;
  storageSet?: (key: string, value: string) => Promise<void>;
  storageRemove?: (key: string) => Promise<void>;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
  random?: () => number;
  timeoutMs?: number;
  platform?: string;
}

export interface RegisterPushOptions {
  uid: string | null | undefined;
  workerUrl: string;
  getIdToken: (forceRefresh?: boolean) => Promise<string | null>;
  appVersion?: string;
  topic?: string;
  overrideToken?: string;
  isStillCurrent?: () => boolean;
  deps?: RegisterPushDeps;
}

let handlerConfigured = false;
let channelReady = false;
let sessionEpoch = 0;
let nextCallSeq = 0;
let activeUid: string | null = null;
const tokenSeqByUid = new Map<string, { token: string; seq: number }>();
const inFlightRegistrations = new Map<string, Promise<RegisterPushResult>>();
const unregisterBarriers = new Map<string, Promise<void>>();
let unknownUnregisterBarrier: Promise<void> | null = null;
const dirtyStorageUids = new Set<string>();
let dirtyStorageUnknown = false;
let storageMutationChain: Promise<void> = Promise.resolve();

const isStorageDirtyForUid = (uid: string): boolean =>
  dirtyStorageUnknown || dirtyStorageUids.has(uid);

/**
 * Serializes all mutations of REGISTRATION_CACHE_KEY and REGISTRATION_STATE_KEY
 * through one intra-runtime promise chain so an already-dispatched stale write
 * finishes strictly before any newer write or unregister cleanup begins.
 */
const enqueueStorageOp = <T>(op: () => Promise<T>): Promise<T> => {
  const next = storageMutationChain.then(op, op);
  // Keep the chain healthy even if an operation throws or rejects unexpectedly.
  storageMutationChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
};

const attachUnregisterBarrier = (barrierUid: string | null): (() => void) => {
  let releaseSelf!: () => void;
  const selfDone = new Promise<void>((resolve) => {
    releaseSelf = resolve;
  });
  if (barrierUid) {
    const prev = unregisterBarriers.get(barrierUid);
    const tail = prev ? prev.then(() => selfDone) : selfDone;
    unregisterBarriers.set(barrierUid, tail);
    return () => {
      releaseSelf();
      // Delete only if no newer overlapping unregister has chained onto this UID.
      void tail.finally(() => {
        if (unregisterBarriers.get(barrierUid) === tail) {
          unregisterBarriers.delete(barrierUid);
        }
      });
    };
  }
  const prev = unknownUnregisterBarrier;
  const tail = prev ? prev.then(() => selfDone) : selfDone;
  unknownUnregisterBarrier = tail;
  return () => {
    releaseSelf();
    void tail.finally(() => {
      if (unknownUnregisterBarrier === tail) {
        unknownUnregisterBarrier = null;
      }
    });
  };
};

const waitForPendingUnregister = async (uid: string): Promise<void> => {
  while (true) {
    const unknown = unknownUnregisterBarrier;
    const perUid = unregisterBarriers.get(uid);
    if (!unknown && !perUid) return;
    await Promise.all([unknown, perUid].filter(Boolean));
  }
};

/** Test helper to clear module-level concurrency and epoch state between cases. */
export const resetPushRegistrationStateForTest = (): void => {
  sessionEpoch += 1;
  activeUid = null;
  tokenSeqByUid.clear();
  inFlightRegistrations.clear();
  unregisterBarriers.clear();
  unknownUnregisterBarrier = null;
  dirtyStorageUids.clear();
  dirtyStorageUnknown = false;
};

const matchesContext = (
  entry: Partial<RegistrationContext> | null | undefined,
  ctx: RegistrationContext,
): boolean =>
  Boolean(
    entry &&
      entry.uid === ctx.uid &&
      entry.token === ctx.token &&
      entry.workerUrl === ctx.workerUrl &&
      entry.topic === ctx.topic &&
      entry.appVersion === ctx.appVersion,
  );

const isCachedRegistrationValid = (
  cached: Partial<CachedRegistration> | null | undefined,
  ctx: RegistrationContext,
  nowMs: number,
): boolean =>
  matchesContext(cached, ctx) &&
  typeof cached?.registeredAt === 'number' &&
  Number.isFinite(cached.registeredAt) &&
  nowMs >= cached.registeredAt &&
  nowMs - cached.registeredAt < REGISTRATION_TTL_MS;

const isRetryStateUsable = (
  state: Partial<PersistedRetryState> | null | undefined,
  ctx: RegistrationContext,
  nowMs: number,
): state is PersistedRetryState => {
  if (!state || !matchesContext(state, ctx) || typeof state.lastReason !== 'string') {
    return false;
  }
  if (state.terminal === true) {
    return true;
  }
  return (
    typeof state.consecutiveFailures === 'number' &&
    Number.isFinite(state.consecutiveFailures) &&
    state.consecutiveFailures > 0 &&
    typeof state.lastFailureAt === 'number' &&
    Number.isFinite(state.lastFailureAt) &&
    typeof state.nextRetryAt === 'number' &&
    Number.isFinite(state.nextRetryAt) &&
    // Invalidate persisted backoff when the system clock moves backward or jumps unreasonably.
    nowMs >= state.lastFailureAt &&
    state.nextRetryAt - nowMs <= MAX_BACKOFF_MS
  );
};

const parseRetryAfterMs = (res: Response): number | null => {
  const raw = res.headers?.get?.('retry-after')?.trim();
  if (!raw || !/^\d+$/.test(raw)) return null;
  const ms = Number(raw) * 1000;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_BACKOFF_MS) : null;
};

const computeBackoffDelayMs = (
  consecutiveFailures: number,
  randomFn: () => number,
  retryAfterMs: number | null,
): number => {
  const exp = Math.max(0, consecutiveFailures - 1);
  const base = Math.min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * Math.pow(4, exp));
  const clampedRandom = Math.min(1, Math.max(0, randomFn()));
  // ±20% jitter centered on base delay, bounded to [1s, MAX_BACKOFF_MS].
  const jittered = Math.min(
    MAX_BACKOFF_MS,
    Math.max(1_000, Math.round(base * (0.8 + clampedRandom * 0.4))),
  );
  return retryAfterMs !== null
    ? Math.min(MAX_BACKOFF_MS, Math.max(jittered, retryAfterMs))
    : jittered;
};

const fetchWithTimeout = async (
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> => {
  if (typeof AbortController === 'undefined') {
    return fetchFn(url, init);
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const err = new Error('Push request timed out');
      err.name = 'AbortError';
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      fetchFn(url, { ...init, signal: controller.signal }),
      timeoutPromise,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const isTerminalHttpStatus = (status: number): boolean => status === 400 || status === 403;

const readJsonSafely = async <T>(
  storageGet: (key: string) => Promise<string | null>,
  key: string,
): Promise<Partial<T> | null> => {
  try {
    const raw = await storageGet(key);
    return raw ? (JSON.parse(raw) as Partial<T>) : null;
  } catch {
    return null;
  }
};

export const configureForegroundPushHandler = (): void => {
  if (handlerConfigured || Platform.OS === 'web') return;
  handlerConfigured = true;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  } catch {
    /* non-native environments */
  }
};

export const ensureAnnouncementChannel = async (): Promise<void> => {
  if (channelReady || Platform.OS !== 'android') return;
  channelReady = true;
  try {
    await Notifications.setNotificationChannelAsync(ANNOUNCEMENT_CHANNEL_ID, {
      name: 'Updates & Announcements',
      description: 'New StreamZ app releases and catalog announcements',
      importance: Notifications.AndroidImportance.HIGH,
      lightColor: '#E50914',
      vibrationPattern: [0, 180, 120, 180],
    });
  } catch {
    channelReady = false;
  }
};

export const parseNotificationTarget = (
  raw: Record<string, unknown> | null | undefined,
): NotificationTarget | null => {
  if (!raw || typeof raw !== 'object') return null;

  const type = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
  const screen = typeof raw.screen === 'string' ? raw.screen.trim() : '';

  if (type === 'release' || screen === 'Update') {
    return { kind: 'update' };
  }

  if (screen === 'Detail') {
    const id = Number(raw.tmdbId);
    const mediaType = raw.mediaType === 'tv' ? 'tv' : raw.mediaType === 'movie' ? 'movie' : null;
    if (Number.isInteger(id) && id > 0 && mediaType) {
      return { kind: 'detail', tmdbId: id, mediaType };
    }
  }

  if (
    screen === 'Downloads' ||
    screen === 'WatchHistory' ||
    screen === 'Search' ||
    screen === 'MyList'
  ) {
    return { kind: 'stack', screen };
  }

  if (screen === 'Live' || screen === 'LiveTv') {
    return { kind: 'tab', tab: 'Live' };
  }
  if (screen === 'Settings') {
    return { kind: 'tab', tab: 'Settings' };
  }
  if (screen === 'Home') {
    return { kind: 'tab', tab: 'Home' };
  }

  return null;
};

export const registerPushTokenIfPermitted = async ({
  uid,
  workerUrl,
  getIdToken,
  appVersion,
  topic,
  overrideToken,
  isStillCurrent,
  deps = {},
}: RegisterPushOptions): Promise<RegisterPushResult> => {
  const cleanWorker = workerUrl.trim().replace(/\/+$/, '');
  const cleanTopic = topic?.trim() || DEFAULT_TOPIC;
  const cleanVersion = appVersion?.trim() ?? '';
  const platform = deps.platform ?? Platform.OS;

  if (!uid) return { registered: false, reason: 'signed-out', errorKind: 'terminal' };
  if (!cleanWorker) {
    return { registered: false, reason: 'worker-unconfigured', errorKind: 'terminal' };
  }
  if (platform === 'web') {
    return { registered: false, reason: 'unsupported-platform', errorKind: 'terminal' };
  }

  // Account switch invalidates any in-flight registration from the prior UID.
  if (activeUid !== null && activeUid !== uid) {
    sessionEpoch += 1;
    tokenSeqByUid.clear();
  }
  activeUid = uid;
  const startEpoch = sessionEpoch;
  // Capture monotonic call order synchronously before any async permission/token lookup
  // so a delayed initial lookup can never supersede a newer listener token.
  const callSeq = ++nextCallSeq;

  const getPermissionsAsync = deps.getPermissionsAsync ?? Notifications.getPermissionsAsync;
  const getDevicePushTokenAsync =
    deps.getDevicePushTokenAsync ?? Notifications.getDevicePushTokenAsync;
  const hasCustomStorage = Boolean(deps.storageGet || deps.storageSet);
  const storageGet = deps.storageGet ?? ((k) => AsyncStorage.getItem(k));
  const storageSet = deps.storageSet ?? ((k, v) => AsyncStorage.setItem(k, v));
  const storageRemove =
    deps.storageRemove ??
    (hasCustomStorage ? async () => undefined : (k) => AsyncStorage.removeItem(k));
  const fetchFn = deps.fetchFn ?? fetch;
  const nowFn = deps.nowMs ?? Date.now;
  const randomFn = deps.random ?? Math.random;
  const timeoutMs = deps.timeoutMs ?? REGISTER_TIMEOUT_MS;

  const perms = await getPermissionsAsync().catch(() => null);
  if (!perms || (!perms.granted && perms.status !== 'granted')) {
    return { registered: false, reason: 'permission-denied', errorKind: 'terminal' };
  }

  let token = overrideToken?.trim() ?? '';
  if (!token) {
    const pushToken = await getDevicePushTokenAsync().catch(() => null);
    if (!pushToken || typeof pushToken.data !== 'string' || !pushToken.data.trim()) {
      return { registered: false, reason: 'token-unavailable', errorKind: 'transient' };
    }
    token = pushToken.data.trim();
  }

  if (
    startEpoch !== sessionEpoch ||
    activeUid !== uid ||
    (isStillCurrent && !isStillCurrent())
  ) {
    return { registered: false, reason: 'stale-session' };
  }

  const prevTokenEntry = tokenSeqByUid.get(uid);
  // Stale async resolutions must never increment or supersede a newer token sequence.
  if (prevTokenEntry && prevTokenEntry.token !== token && prevTokenEntry.seq > callSeq) {
    return { registered: false, reason: 'stale-session' };
  }
  const tokenSeq =
    prevTokenEntry && prevTokenEntry.token === token
      ? prevTokenEntry.seq
      : callSeq;
  if (!prevTokenEntry || prevTokenEntry.token !== token) {
    tokenSeqByUid.set(uid, { token, seq: tokenSeq });
  }

  const stillCurrent = (): boolean => {
    if (startEpoch !== sessionEpoch || activeUid !== uid) return false;
    if (tokenSeqByUid.get(uid)?.seq !== tokenSeq) return false;
    return isStillCurrent ? isStillCurrent() : true;
  };

  const ctx: RegistrationContext = {
    uid,
    token,
    workerUrl: cleanWorker,
    topic: cleanTopic,
    appVersion: cleanVersion,
  };

  const flightKey = `${startEpoch}|${tokenSeq}|${uid}|${token}|${cleanWorker}|${cleanTopic}|${cleanVersion}`;
  const existingFlight = inFlightRegistrations.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const runRegistration = async (): Promise<RegisterPushResult> => {
    // Wait for any pending unregister barrier for this UID (or unattributed cold-start
    // unregister) before reading cache or dispatching registration.
    await waitForPendingUnregister(uid);
    if (!stillCurrent()) return { registered: false, reason: 'stale-session' };

    const nowMs = nowFn();
    // waitForPendingUnregister above already orders this read after any active unregister's
    // Phase 3 dirty-state update; reading synchronously avoids blocking T2's fetch behind T1's
    // suspended storageSet on the mutation queue.
    const bypassPersisted = isStorageDirtyForUid(uid);

    let priorRetry: PersistedRetryState | null = null;
    if (!bypassPersisted) {
      const cached = await readJsonSafely<CachedRegistration>(storageGet, REGISTRATION_CACHE_KEY);
      if (!stillCurrent()) return { registered: false, reason: 'stale-session' };
      if (isCachedRegistrationValid(cached, ctx, nowMs)) {
        return { registered: false, reason: 'cached' };
      }

      const rawRetry = await readJsonSafely<PersistedRetryState>(storageGet, REGISTRATION_STATE_KEY);
      if (!stillCurrent()) return { registered: false, reason: 'stale-session' };
      priorRetry = isRetryStateUsable(rawRetry, ctx, nowMs) ? rawRetry : null;
      if (priorRetry) {
        if (priorRetry.terminal) {
          return {
            registered: false,
            reason: priorRetry.lastReason,
            ...(priorRetry.lastStatus !== undefined ? { status: priorRetry.lastStatus } : {}),
            errorKind: 'terminal',
            skippedByBackoff: true,
          };
        }
        if (nowMs < priorRetry.nextRetryAt) {
          return {
            registered: false,
            reason: priorRetry.lastReason,
            ...(priorRetry.lastStatus !== undefined ? { status: priorRetry.lastStatus } : {}),
            errorKind: 'transient',
            retryInMs: priorRetry.nextRetryAt - nowMs,
            skippedByBackoff: true,
          };
        }
      }
    }

    const persistTerminalFailure = async (
      reason: string,
      status?: number,
    ): Promise<RegisterPushResult> => {
      if (!stillCurrent()) return { registered: false, reason: 'stale-session' };
      const state: PersistedRetryState = {
        ...ctx,
        consecutiveFailures: (priorRetry?.consecutiveFailures ?? 0) + 1,
        lastFailureAt: nowFn(),
        nextRetryAt: 0,
        lastReason: reason,
        ...(status !== undefined ? { lastStatus: status } : {}),
        terminal: true,
      };
      const persisted = await enqueueStorageOp(async () => {
        if (!stillCurrent()) return false;
        await storageSet(REGISTRATION_STATE_KEY, JSON.stringify(state)).catch(() => undefined);
        return stillCurrent();
      });
      if (!persisted) return { registered: false, reason: 'stale-session' };
      return {
        registered: false,
        reason,
        ...(status !== undefined ? { status } : {}),
        errorKind: 'terminal',
      };
    };

    const persistTransientFailure = async (
      reason: string,
      status?: number,
      retryAfterMs: number | null = null,
    ): Promise<RegisterPushResult> => {
      if (!stillCurrent()) return { registered: false, reason: 'stale-session' };
      const consecutiveFailures = (priorRetry?.consecutiveFailures ?? 0) + 1;
      const failureNow = nowFn();
      const retryInMs = computeBackoffDelayMs(consecutiveFailures, randomFn, retryAfterMs);
      const state: PersistedRetryState = {
        ...ctx,
        consecutiveFailures,
        lastFailureAt: failureNow,
        nextRetryAt: failureNow + retryInMs,
        lastReason: reason,
        ...(status !== undefined ? { lastStatus: status } : {}),
        terminal: false,
      };
      const persisted = await enqueueStorageOp(async () => {
        if (!stillCurrent()) return false;
        await storageSet(REGISTRATION_STATE_KEY, JSON.stringify(state)).catch(() => undefined);
        return stillCurrent();
      });
      if (!persisted) return { registered: false, reason: 'stale-session' };
      return {
        registered: false,
        reason,
        ...(status !== undefined ? { status } : {}),
        errorKind: 'transient',
        retryInMs,
      };
    };

    const sendRegisterRequest = async (idToken: string): Promise<Response> =>
      fetchWithTimeout(
        fetchFn,
        `${cleanWorker}/devices/register`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            token,
            topic: cleanTopic,
            platform,
            ...(cleanVersion ? { appVersion: cleanVersion } : {}),
          }),
        },
        timeoutMs,
      );

    let idToken = await getIdToken(false).catch(() => null);
    if (!stillCurrent()) return { registered: false, reason: 'stale-session' };
    if (!idToken) {
      return persistTransientFailure('no-id-token');
    }

    let res: Response;
    try {
      res = await sendRegisterRequest(idToken);
    } catch (err) {
      const reason = err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'network-error';
      return persistTransientFailure(reason);
    }
    if (!stillCurrent()) return { registered: false, reason: 'stale-session' };

    // Controlled one-time token refresh after HTTP 401; never loop.
    if (res.status === 401) {
      idToken = await getIdToken(true).catch(() => null);
      if (!stillCurrent()) return { registered: false, reason: 'stale-session' };
      if (!idToken) {
        return persistTransientFailure('http-401', 401);
      }
      try {
        res = await sendRegisterRequest(idToken);
      } catch (err) {
        const reason =
          err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'network-error';
        return persistTransientFailure(reason);
      }
      if (!stillCurrent()) return { registered: false, reason: 'stale-session' };
    }

    if (!res.ok) {
      const reason = `http-${res.status}`;
      if (isTerminalHttpStatus(res.status)) {
        return persistTerminalFailure(reason, res.status);
      }
      const retryAfterMs = res.status === 429 ? parseRetryAfterMs(res) : null;
      return persistTransientFailure(reason, res.status, retryAfterMs);
    }

    if (!stillCurrent()) return { registered: false, reason: 'stale-session' };
    const nextCache: CachedRegistration = {
      ...ctx,
      registeredAt: nowFn(),
    };
    const committed = await enqueueStorageOp(async () => {
      if (!stillCurrent()) return false;
      let cacheSaved = true;
      let stateRemoved = true;
      try {
        await storageSet(REGISTRATION_CACHE_KEY, JSON.stringify(nextCache));
      } catch {
        cacheSaved = false;
      }
      if (!stillCurrent()) return false;
      try {
        await storageRemove(REGISTRATION_STATE_KEY);
      } catch {
        stateRemoved = false;
      }
      // Clear dirty tracking only after BOTH cache persistence and retry-state removal succeed.
      if (stillCurrent() && cacheSaved && stateRemoved) {
        dirtyStorageUids.delete(uid);
        dirtyStorageUnknown = false;
      }
      return stillCurrent();
    });
    if (!committed) return { registered: false, reason: 'stale-session' };
    return { registered: true, reason: 'registered' };
  };

  const promise = runRegistration().finally(() => {
    inFlightRegistrations.delete(flightKey);
  });
  inFlightRegistrations.set(flightKey, promise);
  return promise;
};

export const unregisterPushNotifications = async (opts: {
  uid?: string | null;
  workerUrl: string;
  getIdToken: () => Promise<string | null>;
  fetchFn?: typeof fetch;
  storageGet?: (key: string) => Promise<string | null>;
  storageRemove?: (key: string) => Promise<void>;
  timeoutMs?: number;
}): Promise<void> => {
  // Capture the initiating identity before clearing activeUid; never infer from a later user.
  const explicitUid = typeof opts.uid === 'string' && opts.uid.trim() ? opts.uid.trim() : null;
  const initiatedUid = explicitUid ?? activeUid;
  const tearsDownActiveSession = !initiatedUid || activeUid === initiatedUid;
  if (tearsDownActiveSession) {
    // Invalidate any in-flight registration for this session immediately on sign-out.
    sessionEpoch += 1;
    activeUid = null;
    tokenSeqByUid.clear();
  }
  const releaseBarrier = attachUnregisterBarrier(initiatedUid);

  const cleanWorker = opts.workerUrl.trim().replace(/\/+$/, '');
  const fetchFn = opts.fetchFn ?? fetch;
  const storageGet = opts.storageGet ?? ((k) => AsyncStorage.getItem(k));
  const storageRemove = opts.storageRemove ?? ((k) => AsyncStorage.removeItem(k));
  const timeoutMs = opts.timeoutMs ?? REGISTER_TIMEOUT_MS;
  let storageFailureCount = 0;

  const readEntry = async (
    key: string,
  ): Promise<{
    exists: boolean;
    uid: string | null;
    token: string | null;
    parseError: boolean;
    ok: boolean;
  }> => {
    let raw: string | null;
    try {
      raw = await storageGet(key);
    } catch {
      storageFailureCount += 1;
      return { exists: false, uid: null, token: null, parseError: false, ok: false };
    }
    if (!raw) return { exists: false, uid: null, token: null, parseError: false, ok: true };
    try {
      const parsed = JSON.parse(raw) as Partial<CachedRegistration & PersistedRetryState>;
      const entryUid =
        typeof parsed?.uid === 'string' && parsed.uid.trim() ? parsed.uid.trim() : null;
      const entryToken =
        typeof parsed?.token === 'string' && parsed.token.trim() ? parsed.token.trim() : null;
      return { exists: true, uid: entryUid, token: entryToken, parseError: false, ok: true };
    } catch {
      return { exists: true, uid: null, token: null, parseError: true, ok: true };
    }
  };

  const removeIfOwned = async (
    key: string,
    entry: { exists: boolean; uid: string | null; parseError: boolean },
    ownerUid: string | null,
  ): Promise<boolean> => {
    if (!entry.exists) return true;
    // Never delete another account's entry; delete corrupt JSON unconditionally.
    const shouldDelete =
      entry.parseError ||
      (ownerUid !== null && entry.uid === ownerUid);
    if (!shouldDelete) return true;
    try {
      await storageRemove(key);
      return true;
    } catch {
      storageFailureCount += 1;
      return false;
    }
  };

  let effectiveUid: string | null = initiatedUid;
  let tokenToUnregister: string | null = null;

  try {
    // Phase 1: serialize read + local invalidation BEFORE remote unregister so a new
    // same-UID registration cannot read a stale cache entry while remote POST is pending.
    await enqueueStorageOp(async () => {
      const [cached, retryState] = await Promise.all([
        readEntry(REGISTRATION_CACHE_KEY),
        readEntry(REGISTRATION_STATE_KEY),
      ]);
      // Only infer from cached.uid on an unattributed cold-start call.
      if (effectiveUid === null && cached.uid) {
        effectiveUid = cached.uid;
      }
      // Strict ownership rule: never select a token belonging to another UID.
      tokenToUnregister =
        effectiveUid !== null && cached.uid === effectiveUid ? cached.token : null;
      await Promise.all([
        removeIfOwned(REGISTRATION_CACHE_KEY, cached, effectiveUid),
        removeIfOwned(REGISTRATION_STATE_KEY, retryState, effectiveUid),
      ]);
    });

    // Phase 2: remote unregister using the token captured in Phase 1 only.
    if (tokenToUnregister && cleanWorker) {
      const idToken = await opts.getIdToken().catch(() => null);
      if (idToken) {
        await fetchWithTimeout(
          fetchFn,
          `${cleanWorker}/devices/unregister`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${idToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ token: tokenToUnregister }),
          },
          timeoutMs,
        ).catch(() => undefined);
      }
    }
  } catch {
    // Best-effort cleanup on sign-out.
  } finally {
    // Phase 3: final UID-conditional cleanup before releasing the barrier. Never
    // re-select a token or touch another account's cache/retry state.
    await enqueueStorageOp(async () => {
      const [cached, retryState] = await Promise.all([
        readEntry(REGISTRATION_CACHE_KEY),
        readEntry(REGISTRATION_STATE_KEY),
      ]);
      const [cacheClean, stateClean] = await Promise.all([
        removeIfOwned(REGISTRATION_CACHE_KEY, cached, effectiveUid),
        removeIfOwned(REGISTRATION_STATE_KEY, retryState, effectiveUid),
      ]);
      const phase3Clean = cached.ok && retryState.ok && cacheClean && stateClean;
      // Record dirty state inside the mutation queue so later reads never trust stale entries
      // when cleanup failed to verify or remove them. (In-memory only; not durable across kills.)
      if (!phase3Clean) {
        if (effectiveUid !== null) {
          dirtyStorageUids.add(effectiveUid);
        } else {
          dirtyStorageUnknown = true;
        }
      } else if (effectiveUid !== null) {
        dirtyStorageUids.delete(effectiveUid);
      } else {
        dirtyStorageUnknown = false;
      }
    }).catch(() => {
      storageFailureCount += 1;
      if (effectiveUid !== null) {
        dirtyStorageUids.add(effectiveUid);
      } else {
        dirtyStorageUnknown = true;
      }
    });
    if (storageFailureCount > 0) {
      console.warn(`[push] unregister storage cleanup failed count=${storageFailureCount}`);
    }
    releaseBarrier();
  }
};
