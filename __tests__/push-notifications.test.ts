jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 4 },
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(),
  getPermissionsAsync: jest.fn(),
  getDevicePushTokenAsync: jest.fn(),
}));

import {
  parseNotificationTarget,
  registerPushTokenIfPermitted,
  resetPushRegistrationStateForTest,
  unregisterPushNotifications,
} from '@/src/services/PushNotificationService';
import { onForcedUpdateCheck, requestForcedUpdateCheck } from '@/src/utils/updateCheckBus';

const CACHE_KEY = 'streamz.fcmRegistration.v1';
const STATE_KEY = 'streamz.fcmRegistrationState.v1';
const DAY_MS = 24 * 3_600_000;
const HOUR_MS = 3_600_000;
const WORKER_URL = 'https://notify.workers.dev/';

interface MockStore {
  map: Map<string, string>;
  get: (k: string) => Promise<string | null>;
  set: (k: string, v: string) => Promise<void>;
  remove: (k: string) => Promise<void>;
}

const makeStore = (): MockStore => {
  const map = new Map<string, string>();
  return {
    map,
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => {
      map.set(k, v);
    },
    remove: async (k) => {
      map.delete(k);
    },
  };
};

describe('PushNotificationService', () => {
  beforeEach(() => {
    resetPushRegistrationStateForTest();
  });

  test('parseNotificationTarget parses release, detail, stack, and tab targets', () => {
    expect(parseNotificationTarget({ type: 'release', version: '2.3.14' })).toEqual({
      kind: 'update',
    });
    expect(parseNotificationTarget({ screen: 'Update' })).toEqual({ kind: 'update' });
    expect(
      parseNotificationTarget({ screen: 'Detail', tmdbId: '550', mediaType: 'movie' }),
    ).toEqual({ kind: 'detail', tmdbId: 550, mediaType: 'movie' });
    expect(
      parseNotificationTarget({ screen: 'Detail', tmdbId: '0', mediaType: 'tv' }),
    ).toBeNull();
    expect(parseNotificationTarget({ screen: 'Downloads' })).toEqual({
      kind: 'stack',
      screen: 'Downloads',
    });
    expect(parseNotificationTarget({ screen: 'LiveTv' })).toEqual({
      kind: 'tab',
      tab: 'Live',
    });
    expect(parseNotificationTarget({ screen: 'Home' })).toEqual({
      kind: 'tab',
      tab: 'Home',
    });
    expect(parseNotificationTarget(undefined)).toBeNull();
  });

  test('respects permission gate, valid 7-day cache, TTL expiry, version/topic changes, legacy entries, and backward clock skew', async () => {
    const store = makeStore();
    let now = 1_000_000;
    let fetchCalls = 0;
    let lastHeaders: Record<string, string> | undefined;
    let lastBody: Record<string, unknown> | undefined;
    let granted = false;

    const deps = () => ({
      platform: 'android',
      nowMs: () => now,
      getPermissionsAsync: async () => ({ granted, status: granted ? 'granted' : 'denied' }),
      getDevicePushTokenAsync: async () => ({ type: 'fcm', data: 'fcm-token-abc123' }),
      storageGet: store.get,
      storageSet: store.set,
      storageRemove: store.remove,
      fetchFn: (async (_url: string, init?: RequestInit) => {
        fetchCalls += 1;
        lastHeaders = init?.headers as Record<string, string>;
        lastBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });

    // Denied permission does not call fetch and does not persist terminal block
    const denied = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'id-tok-1',
      deps: deps(),
    });
    expect(denied).toEqual({
      registered: false,
      reason: 'permission-denied',
      errorKind: 'terminal',
    });
    expect(fetchCalls).toBe(0);
    expect(store.map.has(STATE_KEY)).toBe(false);

    // Granting permission allows immediate registration
    granted = true;
    const first = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'id-tok-1',
      deps: deps(),
    });
    expect(first).toEqual({ registered: true, reason: 'registered' });
    expect(fetchCalls).toBe(1);
    expect(lastHeaders?.Authorization).toBe('Bearer id-tok-1');
    expect(lastBody).toEqual({
      token: 'fcm-token-abc123',
      topic: 'streamz-users',
      platform: 'android',
      appVersion: '2.3.30',
    });

    // Valid within 7 days -> skips redundant call
    now += 6 * DAY_MS;
    const cached = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'id-tok-1',
      deps: deps(),
    });
    expect(cached).toEqual({ registered: false, reason: 'cached' });
    expect(fetchCalls).toBe(1);

    // Expired at 7 days -> re-registers
    now = 1_000_000 + 7 * DAY_MS;
    const expired = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'id-tok-1',
      deps: deps(),
    });
    expect(expired).toEqual({ registered: true, reason: 'registered' });
    expect(fetchCalls).toBe(2);

    // App version change invalidates cache
    const upgraded = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.31',
      getIdToken: async () => 'id-tok-1',
      deps: deps(),
    });
    expect(upgraded).toEqual({ registered: true, reason: 'registered' });
    expect(fetchCalls).toBe(3);

    // Topic change invalidates cache
    const topicChanged = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.31',
      topic: 'keys-stock',
      getIdToken: async () => 'id-tok-1',
      deps: deps(),
    });
    expect(topicChanged).toEqual({ registered: true, reason: 'registered' });
    expect(fetchCalls).toBe(4);
    expect(lastBody?.topic).toBe('keys-stock');

    // Backward system-clock movement invalidates cache
    now -= 10_000;
    const clockSkew = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.31',
      topic: 'keys-stock',
      getIdToken: async () => 'id-tok-1',
      deps: deps(),
    });
    expect(clockSkew).toEqual({ registered: true, reason: 'registered' });
    expect(fetchCalls).toBe(5);

    // Token rotation bypasses cache
    const rotated = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.31',
      topic: 'keys-stock',
      overrideToken: 'fcm-token-rotated',
      getIdToken: async () => 'id-tok-1',
      deps: deps(),
    });
    expect(rotated).toEqual({ registered: true, reason: 'registered' });
    expect(fetchCalls).toBe(6);

    // Legacy cache entry missing topic/appVersion is invalidated once
    store.map.set(
      CACHE_KEY,
      JSON.stringify({
        uid: 'u1',
        token: 'fcm-token-rotated',
        workerUrl: 'https://notify.workers.dev',
        registeredAt: now,
      }),
    );
    const legacy = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.31',
      topic: 'streamz-users',
      overrideToken: 'fcm-token-rotated',
      getIdToken: async () => 'id-tok-1',
      deps: deps(),
    });
    expect(legacy).toEqual({ registered: true, reason: 'registered' });
    expect(fetchCalls).toBe(7);
  });

  test('deduplicates concurrent in-flight registrations into a single HTTP request', async () => {
    const store = makeStore();
    let fetchCalls = 0;
    let resolveFetch!: (res: Response) => void;
    let markFetchEntered!: () => void;
    const fetchEntered = new Promise<void>((resolve) => {
      markFetchEntered = resolve;
    });

    const makeDeps = () => ({
      platform: 'android',
      nowMs: () => 50_000,
      getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
      getDevicePushTokenAsync: async () => ({ type: 'fcm', data: 'fcm-concurrent-token' }),
      storageGet: store.get,
      storageSet: store.set,
      storageRemove: store.remove,
      fetchFn: (async () => {
        fetchCalls += 1;
        markFetchEntered();
        return new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        });
      }) as typeof fetch,
    });

    const p1 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'tok-1',
      deps: makeDeps(),
    });
    const p2 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'tok-1',
      deps: makeDeps(),
    });
    const p3 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'tok-1',
      deps: makeDeps(),
    });

    await fetchEntered;
    expect(fetchCalls).toBe(1);

    resolveFetch(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const results = await Promise.all([p1, p2, p3]);
    expect(results).toEqual([
      { registered: true, reason: 'registered' },
      { registered: true, reason: 'registered' },
      { registered: true, reason: 'registered' },
    ]);
    expect(fetchCalls).toBe(1);
  });

  test('aborts hung requests after timeout and records transient backoff', async () => {
    const store = makeStore();
    let observedSignal: AbortSignal | undefined;

    const result = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'tok-1',
      deps: {
        platform: 'android',
        nowMs: () => 10_000,
        random: () => 0.5,
        timeoutMs: 30,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        getDevicePushTokenAsync: async () => ({ type: 'fcm', data: 'fcm-timeout-token' }),
        storageGet: store.get,
        storageSet: store.set,
        storageRemove: store.remove,
        fetchFn: (async (_url: string, init?: RequestInit) => {
          observedSignal = init?.signal ?? undefined;
          return new Promise<Response>(() => {});
        }) as typeof fetch,
      },
    });

    expect(observedSignal?.aborted).toBe(true);
    expect(result).toEqual({
      registered: false,
      reason: 'timeout',
      errorKind: 'transient',
      retryInMs: 15_000,
    });
    expect(store.map.has(CACHE_KEY)).toBe(false);
    expect(store.map.has(STATE_KEY)).toBe(true);
  });

  test('performs exactly one forced ID-token refresh after HTTP 401 and never loops', async () => {
    const store = makeStore();
    const forceFlags: Array<boolean | undefined> = [];
    let statuses = [401, 200];
    let fetchCalls = 0;

    const run = (depsNow: number) =>
      registerPushTokenIfPermitted({
        uid: 'u1',
        workerUrl: WORKER_URL,
        appVersion: '2.3.30',
        getIdToken: async (forceRefresh) => {
          forceFlags.push(forceRefresh);
          return forceRefresh ? 'fresh-token' : 'stale-token';
        },
        deps: {
          platform: 'android',
          nowMs: () => depsNow,
          random: () => 0.5,
          getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
          getDevicePushTokenAsync: async () => ({ type: 'fcm', data: 'fcm-401-token' }),
          storageGet: store.get,
          storageSet: store.set,
          storageRemove: store.remove,
          fetchFn: (async (_url: string, init?: RequestInit) => {
            const status = statuses[fetchCalls] ?? 500;
            fetchCalls += 1;
            const auth = (init?.headers as Record<string, string>)?.Authorization;
            if (fetchCalls === 1) expect(auth).toBe('Bearer stale-token');
            if (fetchCalls === 2) expect(auth).toBe('Bearer fresh-token');
            return new Response(JSON.stringify({}), { status });
          }) as typeof fetch,
        },
      });

    // Case 1: 401 -> refresh -> 200 succeeds
    const ok = await run(100_000);
    expect(ok).toEqual({ registered: true, reason: 'registered' });
    expect(forceFlags).toEqual([false, true]);
    expect(fetchCalls).toBe(2);
    expect(store.map.has(STATE_KEY)).toBe(false);

    // Case 2: double 401 stops after one refresh and persists transient backoff
    store.map.clear();
    forceFlags.length = 0;
    fetchCalls = 0;
    statuses = [401, 401, 200];
    const fail = await run(200_000);
    expect(fail).toEqual({
      registered: false,
      reason: 'http-401',
      status: 401,
      errorKind: 'transient',
      retryInMs: 15_000,
    });
    expect(forceFlags).toEqual([false, true]);
    expect(fetchCalls).toBe(2);
    expect(store.map.has(CACHE_KEY)).toBe(false);
    expect(store.map.has(STATE_KEY)).toBe(true);
  });

  test('persists exponential backoff with bounded jitter, 6h cap, Retry-After, clock-skew recovery, and reset on success', async () => {
    const store = makeStore();
    let now = 500_000;
    let rand = 0;
    let fetchCalls = 0;
    let nextResponse: () => Response | Promise<Response> = () =>
      new Response('err', { status: 502 });

    const attempt = () =>
      registerPushTokenIfPermitted({
        uid: 'u1',
        workerUrl: WORKER_URL,
        appVersion: '2.3.30',
        getIdToken: async () => 'tok-1',
        deps: {
          platform: 'android',
          nowMs: () => now,
          random: () => rand,
          getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
          getDevicePushTokenAsync: async () => ({ type: 'fcm', data: 'fcm-backoff-token' }),
          storageGet: store.get,
          storageSet: store.set,
          storageRemove: store.remove,
          fetchFn: (async () => {
            fetchCalls += 1;
            return nextResponse();
          }) as typeof fetch,
        },
      });

    // Attempt 1 with rand=0 => 15s * 0.8 = 12_000ms
    const f1 = await attempt();
    expect(f1).toEqual({
      registered: false,
      reason: 'http-502',
      status: 502,
      errorKind: 'transient',
      retryInMs: 12_000,
    });
    expect(fetchCalls).toBe(1);

    // Simulated AppState resume / restart before nextRetryAt skips network call
    resetPushRegistrationStateForTest();
    now += 5_000;
    const skipped = await attempt();
    expect(skipped).toEqual({
      registered: false,
      reason: 'http-502',
      status: 502,
      errorKind: 'transient',
      retryInMs: 7_000,
      skippedByBackoff: true,
    });
    expect(fetchCalls).toBe(1);

    // Advance past backoff; attempt 2 with rand=1 => 60s * 1.2 = 72_000ms
    now += 7_000;
    rand = 1;
    const f2 = await attempt();
    expect(f2.retryInMs).toBe(72_000);
    expect(fetchCalls).toBe(2);

    // Advance past backoff repeatedly to verify 6h maximum cap
    rand = 0.5;
    let lastRetry = 0;
    for (let i = 0; i < 6; i += 1) {
      now += lastRetry + 72_000;
      const res = await attempt();
      lastRetry = res.retryInMs ?? 0;
      expect(lastRetry).toBeLessThanOrEqual(6 * HOUR_MS);
    }
    expect(lastRetry).toBe(6 * HOUR_MS);

    // Backward clock skew invalidates persisted retry state immediately
    now -= 100_000;
    nextResponse = () =>
      new Response('slow down', { status: 429, headers: { 'retry-after': '999999' } });
    const rateLimited = await attempt();
    expect(rateLimited.reason).toBe('http-429');
    expect(rateLimited.retryInMs).toBe(6 * HOUR_MS);

    // Clear clock forward past 6h; success resets retry state back to baseline
    now += 6 * HOUR_MS;
    nextResponse = () => new Response(JSON.stringify({ ok: true }), { status: 200 });
    const recovered = await attempt();
    expect(recovered).toEqual({ registered: true, reason: 'registered' });
    expect(store.map.has(STATE_KEY)).toBe(false);

    // After cache expiry, a fresh failure starts back at attempt 1 (~15s * 0.8 = 12s)
    now += 7 * DAY_MS;
    rand = 0;
    nextResponse = () => {
      throw new Error('offline');
    };
    const resetFail = await attempt();
    expect(resetFail).toEqual({
      registered: false,
      reason: 'network-error',
      errorKind: 'transient',
      retryInMs: 12_000,
    });
  });

  test('classifies HTTP 400/403 as terminal until state changes, while transient errors remain retryable', async () => {
    const store = makeStore();
    let now = 1_000;
    let status = 403;
    let fetchCalls = 0;

    const call = (appVersion = '2.3.30', token = 'fcm-term-token') =>
      registerPushTokenIfPermitted({
        uid: 'u1',
        workerUrl: WORKER_URL,
        appVersion,
        overrideToken: token,
        getIdToken: async () => 'tok-1',
        deps: {
          platform: 'android',
          nowMs: () => now,
          random: () => 0.5,
          getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
          storageGet: store.get,
          storageSet: store.set,
          storageRemove: store.remove,
          fetchFn: (async () => {
            fetchCalls += 1;
            return new Response('denied', { status });
          }) as typeof fetch,
        },
      });

    const first403 = await call();
    expect(first403).toEqual({
      registered: false,
      reason: 'http-403',
      status: 403,
      errorKind: 'terminal',
    });
    expect(fetchCalls).toBe(1);

    // Even days later, same context skips retries without network call
    now += 10 * DAY_MS;
    const stillBlocked = await call();
    expect(stillBlocked).toEqual({
      registered: false,
      reason: 'http-403',
      status: 403,
      errorKind: 'terminal',
      skippedByBackoff: true,
    });
    expect(fetchCalls).toBe(1);

    // Changing app version clears terminal block and tries again (400 also terminal)
    status = 400;
    const retried400 = await call('2.3.31');
    expect(retried400).toEqual({
      registered: false,
      reason: 'http-400',
      status: 400,
      errorKind: 'terminal',
    });
    expect(fetchCalls).toBe(2);

    // Token rotation bypasses terminal block
    status = 200;
    const okAfterRotate = await call('2.3.31', 'fcm-term-token-new');
    expect(okAfterRotate).toEqual({ registered: true, reason: 'registered' });
    expect(fetchCalls).toBe(3);
  });

  test('drops stale in-flight completions after sign-out, account switch, token rotation, or caller guard', async () => {
    const deferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };

    // 1. Sign-out mid-flight prevents cache/state write
    const signOutStore = makeStore();
    const signOutEntered = deferred();
    let resolveSignOutFetch!: (r: Response) => void;
    const inFlightSignOut = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'tok-u1',
      deps: {
        platform: 'android',
        nowMs: () => 1_000,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        getDevicePushTokenAsync: async () => ({ type: 'fcm', data: 'fcm-signout-token' }),
        storageGet: signOutStore.get,
        storageSet: signOutStore.set,
        storageRemove: signOutStore.remove,
        fetchFn: (async () => {
          signOutEntered.resolve();
          return new Promise<Response>((resolve) => {
            resolveSignOutFetch = resolve;
          });
        }) as typeof fetch,
      },
    });
    await signOutEntered.promise;
    await unregisterPushNotifications({
      workerUrl: WORKER_URL,
      getIdToken: async () => 'tok-u1',
      storageGet: signOutStore.get,
      storageRemove: signOutStore.remove,
      fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
    });
    resolveSignOutFetch(new Response('{}', { status: 200 }));
    expect(await inFlightSignOut).toEqual({ registered: false, reason: 'stale-session' });
    expect(signOutStore.map.has(CACHE_KEY)).toBe(false);

    // 2. Account switch mid-flight prevents u1 from overwriting u2 cache
    resetPushRegistrationStateForTest();
    const switchStore = makeStore();
    const switchEntered = [deferred(), deferred()];
    const resolvers: Array<(r: Response) => void> = [];
    const makeSwitchCall = (uid: string, token: string) =>
      registerPushTokenIfPermitted({
        uid,
        workerUrl: WORKER_URL,
        appVersion: '2.3.30',
        overrideToken: token,
        getIdToken: async () => `tok-${uid}`,
        deps: {
          platform: 'android',
          nowMs: () => 2_000,
          getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
          storageGet: switchStore.get,
          storageSet: switchStore.set,
          storageRemove: switchStore.remove,
          fetchFn: (async () => {
            const idx = resolvers.length;
            return new Promise<Response>((resolve) => {
              resolvers.push(resolve);
              switchEntered[idx]?.resolve();
            });
          }) as typeof fetch,
        },
      });
    const u1Req = makeSwitchCall('u1', 'fcm-shared-device');
    await switchEntered[0].promise;
    const u2Req = makeSwitchCall('u2', 'fcm-shared-device');
    await switchEntered[1].promise;
    expect(resolvers.length).toBe(2);
    resolvers[1](new Response('{}', { status: 200 }));
    expect(await u2Req).toEqual({ registered: true, reason: 'registered' });
    resolvers[0](new Response('{}', { status: 200 }));
    expect(await u1Req).toEqual({ registered: false, reason: 'stale-session' });
    expect(JSON.parse(switchStore.map.get(CACHE_KEY) ?? '{}').uid).toBe('u2');

    // 3. Token rotation mid-flight prevents old token from overwriting new token cache
    resetPushRegistrationStateForTest();
    const rotateStore = makeStore();
    const rotEntered = [deferred(), deferred()];
    const rotResolvers: Array<(r: Response) => void> = [];
    const makeRotCall = (token: string) =>
      registerPushTokenIfPermitted({
        uid: 'u1',
        workerUrl: WORKER_URL,
        appVersion: '2.3.30',
        overrideToken: token,
        getIdToken: async () => 'tok-u1',
        deps: {
          platform: 'android',
          nowMs: () => 3_000,
          getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
          storageGet: rotateStore.get,
          storageSet: rotateStore.set,
          storageRemove: rotateStore.remove,
          fetchFn: (async () => {
            const idx = rotResolvers.length;
            return new Promise<Response>((resolve) => {
              rotResolvers.push(resolve);
              rotEntered[idx]?.resolve();
            });
          }) as typeof fetch,
        },
      });
    const oldTokReq = makeRotCall('fcm-old');
    await rotEntered[0].promise;
    const newTokReq = makeRotCall('fcm-new');
    await rotEntered[1].promise;
    rotResolvers[1](new Response('{}', { status: 200 }));
    expect(await newTokReq).toEqual({ registered: true, reason: 'registered' });
    rotResolvers[0](new Response('{}', { status: 200 }));
    expect(await oldTokReq).toEqual({ registered: false, reason: 'stale-session' });
    expect(JSON.parse(rotateStore.map.get(CACHE_KEY) ?? '{}').token).toBe('fcm-new');

    // 4. Caller-supplied isStillCurrent guard cancels stale cache write
    resetPushRegistrationStateForTest();
    const guardStore = makeStore();
    const guardEntered = deferred();
    let current = true;
    let resolveGuard!: (r: Response) => void;
    const guardReq = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      isStillCurrent: () => current,
      getIdToken: async () => 'tok-u1',
      deps: {
        platform: 'android',
        nowMs: () => 4_000,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        getDevicePushTokenAsync: async () => ({ type: 'fcm', data: 'fcm-guard-token' }),
        storageGet: guardStore.get,
        storageSet: guardStore.set,
        storageRemove: guardStore.remove,
        fetchFn: (async () => {
          guardEntered.resolve();
          return new Promise<Response>((resolve) => {
            resolveGuard = resolve;
          });
        }) as typeof fetch,
      },
    });
    await guardEntered.promise;
    current = false;
    resolveGuard(new Response('{}', { status: 200 }));
    expect(await guardReq).toEqual({ registered: false, reason: 'stale-session' });
    expect(guardStore.map.has(CACHE_KEY)).toBe(false);
  });

  test('resolves initial token lookup before listener token cleanly (listener token wins)', async () => {
    const store = makeStore();
    const sentTokens: string[] = [];
    let resolveInitialLookup!: (v: { type: string; data: string }) => void;
    let markInitialFetchEntered!: () => void;
    let resolveInitialFetch!: (r: Response) => void;
    let markListenerFetchEntered!: () => void;
    let resolveListenerFetch!: (r: Response) => void;

    let markInitialLookupCalled!: () => void;
    const initialLookupCalled = new Promise<void>((r) => {
      markInitialLookupCalled = r;
    });
    const initialFetchEntered = new Promise<void>((r) => {
      markInitialFetchEntered = r;
    });
    const listenerFetchEntered = new Promise<void>((r) => {
      markListenerFetchEntered = r;
    });

    const commonDeps = {
      platform: 'android',
      nowMs: () => 50_000,
      getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
      storageGet: store.get,
      storageSet: store.set,
      storageRemove: store.remove,
      fetchFn: (async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { token: string };
        sentTokens.push(body.token);
        if (body.token === 'fcm-initial-t1') {
          markInitialFetchEntered();
          return new Promise<Response>((r) => {
            resolveInitialFetch = r;
          });
        }
        markListenerFetchEntered();
        return new Promise<Response>((r) => {
          resolveListenerFetch = r;
        });
      }) as typeof fetch,
    };

    const initialReq = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'tok-u1',
      deps: {
        ...commonDeps,
        getDevicePushTokenAsync: () => {
          markInitialLookupCalled();
          return new Promise<{ type: string; data: string }>((resolve) => {
            resolveInitialLookup = resolve;
          });
        },
      },
    });
    await initialLookupCalled;

    // Order 1: initial lookup resolves before listener token arrives
    resolveInitialLookup({ type: 'fcm', data: 'fcm-initial-t1' });
    await initialFetchEntered;

    const listenerReq = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'fcm-listener-t2',
      getIdToken: async () => 'tok-u1',
      deps: commonDeps,
    });
    await listenerFetchEntered;

    resolveListenerFetch(new Response('{}', { status: 200 }));
    expect(await listenerReq).toEqual({ registered: true, reason: 'registered' });

    resolveInitialFetch(new Response('{}', { status: 200 }));
    expect(await initialReq).toEqual({ registered: false, reason: 'stale-session' });

    expect(sentTokens).toEqual(['fcm-initial-t1', 'fcm-listener-t2']);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('fcm-listener-t2');
  });

  test('drops delayed initial token lookup when listener token arrived first (no overwrite or invalidation)', async () => {
    const store = makeStore();
    const sentTokens: string[] = [];
    let resolveInitialLookup!: (v: { type: string; data: string }) => void;
    let markListenerFetchEntered!: () => void;
    let resolveListenerFetch!: (r: Response) => void;
    const listenerFetchEntered = new Promise<void>((r) => {
      markListenerFetchEntered = r;
    });
    let markInitialLookupCalled!: () => void;
    const initialLookupCalled = new Promise<void>((r) => {
      markInitialLookupCalled = r;
    });

    const commonDeps = {
      platform: 'android',
      nowMs: () => 60_000,
      getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
      storageGet: store.get,
      storageSet: store.set,
      storageRemove: store.remove,
      fetchFn: (async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { token: string };
        sentTokens.push(body.token);
        if (body.token === 'fcm-listener-t2') {
          markListenerFetchEntered();
          return new Promise<Response>((r) => {
            resolveListenerFetch = r;
          });
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    };

    // Start initial lookup first, stalling inside getDevicePushTokenAsync()
    const initialReq = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'tok-u1',
      deps: {
        ...commonDeps,
        getDevicePushTokenAsync: () => {
          markInitialLookupCalled();
          return new Promise<{ type: string; data: string }>((resolve) => {
            resolveInitialLookup = resolve;
          });
        },
      },
    });
    await initialLookupCalled;

    // Listener token arrives first and enters fetch
    const listenerReq = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'fcm-listener-t2',
      getIdToken: async () => 'tok-u1',
      deps: commonDeps,
    });
    await listenerFetchEntered;

    // Delayed initial lookup resolves late with stale token while listener is in-flight
    resolveInitialLookup({ type: 'fcm', data: 'fcm-stale-t1' });
    expect(await initialReq).toEqual({ registered: false, reason: 'stale-session' });

    // Listener registration must NOT have been invalidated or overwritten
    resolveListenerFetch(new Response('{}', { status: 200 }));
    expect(await listenerReq).toEqual({ registered: true, reason: 'registered' });
    expect(sentTokens).toEqual(['fcm-listener-t2']);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('fcm-listener-t2');
  });

  test('drops delayed initial token lookup after slow permission check when listener token already completed', async () => {
    const store = makeStore();
    const sentTokens: string[] = [];
    let resolveInitialPerms!: (v: { granted: boolean; status: string }) => void;
    let markInitialPermsCalled!: () => void;
    const initialPermsCalled = new Promise<void>((r) => {
      markInitialPermsCalled = r;
    });

    const baseDeps = {
      platform: 'android',
      nowMs: () => 70_000,
      storageGet: store.get,
      storageSet: store.set,
      storageRemove: store.remove,
      fetchFn: (async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { token: string };
        sentTokens.push(body.token);
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    };

    const initialReq = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'tok-u1',
      deps: {
        ...baseDeps,
        getPermissionsAsync: () => {
          markInitialPermsCalled();
          return new Promise((resolve) => {
            resolveInitialPerms = resolve;
          });
        },
        getDevicePushTokenAsync: async () => ({ type: 'fcm', data: 'fcm-stale-t1' }),
      },
    });
    await initialPermsCalled;

    // Listener token arrives and COMPLETES before initial permission check returns
    const listenerReq = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'fcm-listener-t2',
      getIdToken: async () => 'tok-u1',
      deps: {
        ...baseDeps,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
      },
    });
    expect(await listenerReq).toEqual({ registered: true, reason: 'registered' });

    // Initial lookup now unblocks with stale token -> must be dropped cleanly
    resolveInitialPerms({ granted: true, status: 'granted' });
    expect(await initialReq).toEqual({ registered: false, reason: 'stale-session' });
    expect(sentTokens).toEqual(['fcm-listener-t2']);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('fcm-listener-t2');
  });

  test('updateCheckBus notifies subscribers and unsubscribes cleanly', () => {
    let count = 0;
    const off = onForcedUpdateCheck(() => {
      count += 1;
    });
    requestForcedUpdateCheck();
    expect(count).toBe(1);
    off();
    requestForcedUpdateCheck();
    expect(count).toBe(1);
  });
});
