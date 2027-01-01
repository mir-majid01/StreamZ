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
    let setCalls = 0;
    let removeCalls = 0;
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
      storageSet: async (k: string, v: string) => {
        setCalls += 1;
        await store.set(k, v);
      },
      storageRemove: async (k: string) => {
        removeCalls += 1;
        await store.remove(k);
      },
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
    expect(setCalls).toBe(1);
    expect(removeCalls).toBe(1);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('fcm-concurrent-token');
    expect(store.map.has(STATE_KEY)).toBe(false);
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

  test('does not clear newer token retry state when an older cache write resolves late (Task C)', async () => {
    const store = makeStore();
    let olderWriteCalls = 0;
    let removeCalls = 0;
    let markOlderCacheWriteStarted!: () => void;
    let resolveOlderCacheWrite!: () => void;
    const olderCacheWriteStarted = new Promise<void>((r) => {
      markOlderCacheWriteStarted = r;
    });

    const storageSet = async (k: string, v: string) => {
      // Simulate AsyncStorage yielding on the older registration's cache write
      if (k === CACHE_KEY && JSON.parse(v).token === 'fcm-old-t1') {
        olderWriteCalls += 1;
        markOlderCacheWriteStarted();
        await new Promise<void>((r) => {
          resolveOlderCacheWrite = r;
        });
        store.map.set(k, v);
        return;
      }
      store.map.set(k, v);
    };

    const storageRemove = async (k: string) => {
      removeCalls += 1;
      store.map.delete(k);
    };

    // 1. Older registration starts and succeeds HTTP 200, then yields inside storageSet(CACHE_KEY)
    const olderReq = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'fcm-old-t1',
      getIdToken: async () => 'tok-u1',
      deps: {
        platform: 'android',
        nowMs: () => 80_000,
        random: () => 0.5,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet,
        storageRemove,
        fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
      },
    });

    // 2. Wait until older registration is suspended inside its asynchronous cache write
    await olderCacheWriteStarted;
    expect(olderWriteCalls).toBe(1);

    // 3. Newer listener token starts, hits HTTP 502, and queues its retry-state write behind T1
    let markNewerFetched!: () => void;
    const newerFetched = new Promise<void>((r) => {
      markNewerFetched = r;
    });
    const newerReq = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'fcm-new-t2',
      getIdToken: async () => 'tok-u1',
      deps: {
        platform: 'android',
        nowMs: () => 80_500,
        random: () => 0.5,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet,
        storageRemove,
        fetchFn: (async () => {
          markNewerFetched();
          return new Response('boom', { status: 502 });
        }) as typeof fetch,
      },
    });
    await newerFetched;
    // Queue holds T2's retry-state write until T1's already-dispatched write finishes
    expect(store.map.has(STATE_KEY)).toBe(false);

    // 4–6. Older cache write resolves; older op returns stale-session (no remove), then T2 writes retry state
    resolveOlderCacheWrite();
    const [olderResult, newerResult] = await Promise.all([olderReq, newerReq]);
    expect(olderResult).toEqual({ registered: false, reason: 'stale-session' });
    expect(newerResult).toEqual({
      registered: false,
      reason: 'http-502',
      status: 502,
      errorKind: 'transient',
      retryInMs: 15_000,
    });
    const savedRetryBefore = store.map.get(STATE_KEY);
    expect(savedRetryBefore).toBeDefined();
    expect(JSON.parse(savedRetryBefore ?? '{}').token).toBe('fcm-new-t2');
    expect(removeCalls).toBe(0);

    // Newer token's backoff remains active and does not match the old token's cache
    const skippedRes = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'fcm-new-t2',
      getIdToken: async () => 'tok-u1',
      deps: {
        platform: 'android',
        nowMs: () => 85_000,
        random: () => 0.5,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet,
        storageRemove,
        fetchFn: (async () => {
          throw new Error('must not fetch during backoff');
        }) as typeof fetch,
      },
    });
    expect(skippedRes).toEqual({
      registered: false,
      reason: 'http-502',
      status: 502,
      errorKind: 'transient',
      retryInMs: 10_500,
      skippedByBackoff: true,
    });
  });

  test('normal successful registration still clears prior retry state after writing cache', async () => {
    const store = makeStore();
    let status = 502;
    let now = 90_000;

    const call = () =>
      registerPushTokenIfPermitted({
        uid: 'u1',
        workerUrl: WORKER_URL,
        appVersion: '2.3.30',
        overrideToken: 'fcm-recover-t1',
        getIdToken: async () => 'tok-u1',
        deps: {
          platform: 'android',
          nowMs: () => now,
          random: () => 0.5,
          getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
          storageGet: store.get,
          storageSet: store.set,
          storageRemove: store.remove,
          fetchFn: (async () => new Response('{}', { status })) as typeof fetch,
        },
      });

    expect((await call()).errorKind).toBe('transient');
    expect(store.map.has(STATE_KEY)).toBe(true);

    now += 15_000;
    status = 200;
    expect(await call()).toEqual({ registered: true, reason: 'registered' });
    expect(store.map.has(STATE_KEY)).toBe(false);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('fcm-recover-t1');
  });

  test('handles delayed listener permission check with reverse-order HTTP completion cleanly', async () => {
    const store = makeStore();
    let resolveInitialLookup!: (v: { type: string; data: string }) => void;
    let markInitialLookupCalled!: () => void;
    const initialLookupCalled = new Promise<void>((r) => {
      markInitialLookupCalled = r;
    });
    let resolveListenerPerms!: (v: { granted: boolean; status: string }) => void;
    let markListenerPermsCalled!: () => void;
    const listenerPermsCalled = new Promise<void>((r) => {
      markListenerPermsCalled = r;
    });
    let markInitialFetchEntered!: () => void;
    let resolveInitialFetch!: (r: Response) => void;
    const initialFetchEntered = new Promise<void>((r) => {
      markInitialFetchEntered = r;
    });
    let markListenerFetchEntered!: () => void;
    let resolveListenerFetch!: (r: Response) => void;
    const listenerFetchEntered = new Promise<void>((r) => {
      markListenerFetchEntered = r;
    });

    const commonDeps = {
      platform: 'android',
      nowMs: () => 120_000,
      random: () => 0.5,
      storageGet: store.get,
      storageSet: store.set,
      storageRemove: store.remove,
      fetchFn: (async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { token: string };
        if (body.token === 'fcm-init-t1') {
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

    // 1. Initial lookup starts and waits in getDevicePushTokenAsync()
    const initialReq = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'tok-u1',
      deps: {
        ...commonDeps,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        getDevicePushTokenAsync: () => {
          markInitialLookupCalled();
          return new Promise((r) => {
            resolveInitialLookup = r;
          });
        },
      },
    });
    await initialLookupCalled;

    // 2–3. Listener token arrives, stalls in permission check
    const listenerReq = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'fcm-listener-t2',
      getIdToken: async () => 'tok-u1',
      deps: {
        ...commonDeps,
        getPermissionsAsync: () => {
          markListenerPermsCalled();
          return new Promise((r) => {
            resolveListenerPerms = r;
          });
        },
      },
    });
    await listenerPermsCalled;

    // 4. Initial lookup resolves first and starts HTTP POST for T1
    resolveInitialLookup({ type: 'fcm', data: 'fcm-init-t1' });
    await initialFetchEntered;

    // 5. Listener permission check resolves and starts HTTP POST for T2 (supersedes T1)
    resolveListenerPerms({ granted: true, status: 'granted' });
    await listenerFetchEntered;

    // 6. Reverse-order HTTP responses: listener finishes first (200), initial finishes second (502)
    resolveListenerFetch(new Response('{}', { status: 200 }));
    expect(await listenerReq).toEqual({ registered: true, reason: 'registered' });
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('fcm-listener-t2');
    expect(store.map.has(STATE_KEY)).toBe(false);

    resolveInitialFetch(new Response('stale failure', { status: 502 }));
    expect(await initialReq).toEqual({ registered: false, reason: 'stale-session' });
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('fcm-listener-t2');
    expect(store.map.has(STATE_KEY)).toBe(false);

    // Confirm second scenario: reverse-order with listener 502 first and initial 200 second
    resetPushRegistrationStateForTest();
    const store2 = makeStore();
    let resInitTok2!: (v: { type: string; data: string }) => void;
    let markInitTok2!: () => void;
    const initTok2Ready = new Promise<void>((r) => {
      markInitTok2 = r;
    });
    let resListPerm2!: (v: { granted: boolean; status: string }) => void;
    let markListPerm2!: () => void;
    const listPerm2Ready = new Promise<void>((r) => {
      markListPerm2 = r;
    });
    let markInitFetch2!: () => void;
    let resInitFetch2!: (r: Response) => void;
    const initFetch2Ready = new Promise<void>((r) => {
      markInitFetch2 = r;
    });
    let markListFetch2!: () => void;
    let resListFetch2!: (r: Response) => void;
    const listFetch2Ready = new Promise<void>((r) => {
      markListFetch2 = r;
    });

    const deps2 = {
      platform: 'android',
      nowMs: () => 130_000,
      random: () => 0.5,
      storageGet: store2.get,
      storageSet: store2.set,
      storageRemove: store2.remove,
      fetchFn: (async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { token: string };
        if (body.token === 'fcm-init-t1') {
          markInitFetch2();
          return new Promise<Response>((r) => {
            resInitFetch2 = r;
          });
        }
        markListFetch2();
        return new Promise<Response>((r) => {
          resListFetch2 = r;
        });
      }) as typeof fetch,
    };

    const initReq2 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      getIdToken: async () => 'tok-u1',
      deps: {
        ...deps2,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        getDevicePushTokenAsync: () => {
          markInitTok2();
          return new Promise((r) => {
            resInitTok2 = r;
          });
        },
      },
    });
    await initTok2Ready;

    const listReq2 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'fcm-listener-t2',
      getIdToken: async () => 'tok-u1',
      deps: {
        ...deps2,
        getPermissionsAsync: () => {
          markListPerm2();
          return new Promise((r) => {
            resListPerm2 = r;
          });
        },
      },
    });
    await listPerm2Ready;

    resInitTok2({ type: 'fcm', data: 'fcm-init-t1' });
    await initFetch2Ready;
    resListPerm2({ granted: true, status: 'granted' });
    await listFetch2Ready;

    // Listener fails 502 first, initial returns 200 second -> stale 200 must NOT touch cache or retry state
    resListFetch2(new Response('transient', { status: 502 }));
    expect(await listReq2).toEqual({
      registered: false,
      reason: 'http-502',
      status: 502,
      errorKind: 'transient',
      retryInMs: 15_000,
    });
    const retrySnapshot = store2.map.get(STATE_KEY);
    expect(JSON.parse(retrySnapshot ?? '{}').token).toBe('fcm-listener-t2');

    resInitFetch2(new Response('{}', { status: 200 }));
    expect(await initReq2).toEqual({ registered: false, reason: 'stale-session' });
    expect(store2.map.has(CACHE_KEY)).toBe(false);
    expect(store2.map.get(STATE_KEY)).toBe(retrySnapshot);
  });

  test('Task D S1: serializes T1 delayed cache write before T2 success so T2 cache always wins', async () => {
    const store = makeStore();
    const events: string[] = [];
    const fetches: string[] = [];
    let markT1SetStarted!: () => void;
    let releaseT1Set!: () => void;
    const t1SetStarted = new Promise<void>((r) => {
      markT1SetStarted = r;
    });
    let markT2Fetched!: () => void;
    const t2Fetched = new Promise<void>((r) => {
      markT2Fetched = r;
    });

    const storageSet = async (k: string, v: string) => {
      const tok = JSON.parse(v).token as string;
      events.push(`set-start:${k}:${tok}`);
      if (k === CACHE_KEY && tok === 'T1') {
        markT1SetStarted();
        await new Promise<void>((r) => {
          releaseT1Set = r;
        });
      }
      store.map.set(k, v);
      events.push(`set-end:${k}:${tok}`);
    };
    const storageRemove = async (k: string) => {
      events.push(`remove:${k}`);
      store.map.delete(k);
    };
    const makeDeps = (now: number, onFetch?: () => void) => ({
      platform: 'android',
      nowMs: () => now,
      random: () => 0.5,
      getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
      storageGet: store.get,
      storageSet,
      storageRemove,
      fetchFn: (async (_u: string, init?: RequestInit) => {
        const tok = JSON.parse(String(init?.body ?? '{}')).token as string;
        fetches.push(tok);
        onFetch?.();
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });

    const p1 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T1',
      getIdToken: async () => 'id1',
      deps: makeDeps(1_000),
    });
    await t1SetStarted;

    const p2 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T2',
      getIdToken: async () => 'id1',
      deps: makeDeps(2_000, markT2Fetched),
    });
    await t2Fetched;

    // T2's write must not start until T1's already-dispatched write finishes
    expect(events).toEqual([`set-start:${CACHE_KEY}:T1`]);

    releaseT1Set();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ registered: false, reason: 'stale-session' });
    expect(r2).toEqual({ registered: true, reason: 'registered' });
    expect(events).toEqual([
      `set-start:${CACHE_KEY}:T1`,
      `set-end:${CACHE_KEY}:T1`,
      `set-start:${CACHE_KEY}:T2`,
      `set-end:${CACHE_KEY}:T2`,
      `remove:${STATE_KEY}`,
    ]);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('T2');
    expect(store.map.has(STATE_KEY)).toBe(false);

    // Subsequent T2 call hits cache cleanly (no redundant network request)
    const p2Again = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T2',
      getIdToken: async () => 'id1',
      deps: makeDeps(3_000),
    });
    expect(p2Again).toEqual({ registered: false, reason: 'cached' });
    expect(fetches).toEqual(['T1', 'T2']);
  });

  test('Task D S2: serializes T1 delayed retry-state write before T2 success and clear', async () => {
    const store = makeStore();
    const events: string[] = [];
    const fetches: string[] = [];
    let markT1SetStarted!: () => void;
    let releaseT1Set!: () => void;
    const t1SetStarted = new Promise<void>((r) => {
      markT1SetStarted = r;
    });
    let markT2Fetched!: () => void;
    const t2Fetched = new Promise<void>((r) => {
      markT2Fetched = r;
    });

    const storageSet = async (k: string, v: string) => {
      const tok = JSON.parse(v).token as string;
      events.push(`set-start:${k}:${tok}`);
      if (k === STATE_KEY && tok === 'T1') {
        markT1SetStarted();
        await new Promise<void>((r) => {
          releaseT1Set = r;
        });
      }
      store.map.set(k, v);
      events.push(`set-end:${k}:${tok}`);
    };
    const storageRemove = async (k: string) => {
      events.push(`remove:${k}`);
      store.map.delete(k);
    };
    const makeDeps = (now: number, status: number, onFetch?: () => void) => ({
      platform: 'android',
      nowMs: () => now,
      random: () => 0.5,
      getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
      storageGet: store.get,
      storageSet,
      storageRemove,
      fetchFn: (async (_u: string, init?: RequestInit) => {
        const tok = JSON.parse(String(init?.body ?? '{}')).token as string;
        fetches.push(tok);
        onFetch?.();
        return new Response('{}', { status });
      }) as typeof fetch,
    });

    const p1 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T1',
      getIdToken: async () => 'id1',
      deps: makeDeps(1_000, 502),
    });
    await t1SetStarted;

    const p2 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T2',
      getIdToken: async () => 'id1',
      deps: makeDeps(2_000, 200, markT2Fetched),
    });
    await t2Fetched;
    expect(events).toEqual([`set-start:${STATE_KEY}:T1`]);

    releaseT1Set();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ registered: false, reason: 'stale-session' });
    expect(r2).toEqual({ registered: true, reason: 'registered' });
    expect(events).toEqual([
      `set-start:${STATE_KEY}:T1`,
      `set-end:${STATE_KEY}:T1`,
      `set-start:${CACHE_KEY}:T2`,
      `set-end:${CACHE_KEY}:T2`,
      `remove:${STATE_KEY}`,
    ]);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('T2');
    expect(store.map.has(STATE_KEY)).toBe(false);

    // Reverting to T1 later is not blocked by any resurrected retry state
    const t1Later = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T1',
      getIdToken: async () => 'id1',
      deps: makeDeps(3_000, 200),
    });
    expect(t1Later).toEqual({ registered: true, reason: 'registered' });
    expect(fetches).toEqual(['T1', 'T2', 'T1']);
  });

  test('Task D S4: serializes account switch u1->u2 so delayed u1 cache write never clobbers u2 cache', async () => {
    const store = makeStore();
    const events: string[] = [];
    const authHeaders: string[] = [];
    let markU1SetStarted!: () => void;
    let releaseU1Set!: () => void;
    const u1SetStarted = new Promise<void>((r) => {
      markU1SetStarted = r;
    });
    let markU2Fetched!: () => void;
    const u2Fetched = new Promise<void>((r) => {
      markU2Fetched = r;
    });

    const storageSet = async (k: string, v: string) => {
      const uid = JSON.parse(v).uid as string;
      events.push(`set-start:${k}:${uid}`);
      if (k === CACHE_KEY && uid === 'u1') {
        markU1SetStarted();
        await new Promise<void>((r) => {
          releaseU1Set = r;
        });
      }
      store.map.set(k, v);
      events.push(`set-end:${k}:${uid}`);
    };
    const storageRemove = async (k: string) => {
      events.push(`remove:${k}`);
      store.map.delete(k);
    };
    const makeDeps = (now: number, onFetch?: () => void) => ({
      platform: 'android',
      nowMs: () => now,
      random: () => 0.5,
      getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
      storageGet: store.get,
      storageSet,
      storageRemove,
      fetchFn: (async (_u: string, init?: RequestInit) => {
        authHeaders.push((init?.headers as Record<string, string>)?.Authorization ?? '');
        onFetch?.();
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });

    const p1 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'SHARED',
      getIdToken: async () => 'id-u1',
      deps: makeDeps(1_000),
    });
    await u1SetStarted;

    const p2 = registerPushTokenIfPermitted({
      uid: 'u2',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'SHARED',
      getIdToken: async () => 'id-u2',
      deps: makeDeps(2_000, markU2Fetched),
    });
    await u2Fetched;
    expect(events).toEqual([`set-start:${CACHE_KEY}:u1`]);

    releaseU1Set();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ registered: false, reason: 'stale-session' });
    expect(r2).toEqual({ registered: true, reason: 'registered' });
    expect(events).toEqual([
      `set-start:${CACHE_KEY}:u1`,
      `set-end:${CACHE_KEY}:u1`,
      `set-start:${CACHE_KEY}:u2`,
      `set-end:${CACHE_KEY}:u2`,
      `remove:${STATE_KEY}`,
    ]);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').uid).toBe('u2');
    expect(store.map.has(STATE_KEY)).toBe(false);

    const u2Again = await registerPushTokenIfPermitted({
      uid: 'u2',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'SHARED',
      getIdToken: async () => 'id-u2',
      deps: makeDeps(3_000),
    });
    expect(u2Again).toEqual({ registered: false, reason: 'cached' });
    expect(authHeaders).toEqual(['Bearer id-u1', 'Bearer id-u2']);
  });

  test('Task D S5A: unregister waits for delayed T1 cache write then clears it so re-sign-in registers again', async () => {
    const store = makeStore();
    const events: string[] = [];
    const fetches: string[] = [];
    let markT1SetStarted!: () => void;
    let releaseT1Set!: () => void;
    const t1SetStarted = new Promise<void>((r) => {
      markT1SetStarted = r;
    });

    const storageSet = async (k: string, v: string) => {
      const tok = JSON.parse(v).token as string;
      events.push(`set-start:${k}:${tok}`);
      if (k === CACHE_KEY && tok === 'T1' && fetches.length === 1) {
        markT1SetStarted();
        await new Promise<void>((r) => {
          releaseT1Set = r;
        });
      }
      store.map.set(k, v);
      events.push(`set-end:${k}:${tok}`);
    };
    const storageRemove = async (k: string) => {
      events.push(`remove:${k}`);
      store.map.delete(k);
    };

    const p1 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T1',
      getIdToken: async () => 'id1',
      deps: {
        platform: 'android',
        nowMs: () => 1_000,
        random: () => 0.5,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet,
        storageRemove,
        fetchFn: (async () => {
          fetches.push('reg-1');
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      },
    });
    await t1SetStarted;

    // Unregister starts while T1's cache write is in flight; epoch bumps synchronously, cleanup queues behind T1
    const unregPromise = unregisterPushNotifications({
      workerUrl: WORKER_URL,
      getIdToken: async () => 'id1',
      storageGet: store.get,
      storageRemove,
      fetchFn: (async () => {
        fetches.push('unreg');
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(events).toEqual([`set-start:${CACHE_KEY}:T1`]);

    releaseT1Set();
    const [r1] = await Promise.all([p1, unregPromise]);
    expect(r1).toEqual({ registered: false, reason: 'stale-session' });
    // Phase 1 runs after T1's write, sees { uid: 'u1', token: 'T1' }, deletes CACHE_KEY, and unregisters remotely.
    expect(events).toEqual([
      `set-start:${CACHE_KEY}:T1`,
      `set-end:${CACHE_KEY}:T1`,
      `remove:${CACHE_KEY}`,
    ]);
    expect(store.map.has(CACHE_KEY)).toBe(false);
    expect(store.map.has(STATE_KEY)).toBe(false);

    // Subsequent registration for the same UID and token MUST NOT skip via a resurrected cache entry
    const u1Resign = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T1',
      getIdToken: async () => 'id1',
      deps: {
        platform: 'android',
        nowMs: () => 2_000,
        random: () => 0.5,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet,
        storageRemove,
        fetchFn: (async () => {
          fetches.push('reg-2');
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      },
    });
    expect(u1Resign).toEqual({ registered: true, reason: 'registered' });
    expect(fetches).toEqual(['reg-1', 'unreg', 'reg-2']);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('T1');
  });

  test('Task D S5B: unregister waits for delayed T1 retry-state write then clears it so re-sign-in is not backed off', async () => {
    const store = makeStore();
    const events: string[] = [];
    const fetches: string[] = [];
    let markT1SetStarted!: () => void;
    let releaseT1Set!: () => void;
    const t1SetStarted = new Promise<void>((r) => {
      markT1SetStarted = r;
    });

    const storageSet = async (k: string, v: string) => {
      const tok = JSON.parse(v).token as string;
      events.push(`set-start:${k}:${tok}`);
      if (k === STATE_KEY && tok === 'T1' && fetches.length === 1) {
        markT1SetStarted();
        await new Promise<void>((r) => {
          releaseT1Set = r;
        });
      }
      store.map.set(k, v);
      events.push(`set-end:${k}:${tok}`);
    };
    const storageRemove = async (k: string) => {
      events.push(`remove:${k}`);
      store.map.delete(k);
    };

    const p1 = registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T1',
      getIdToken: async () => 'id1',
      deps: {
        platform: 'android',
        nowMs: () => 1_000,
        random: () => 0.5,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet,
        storageRemove,
        fetchFn: (async () => {
          fetches.push('reg-1-502');
          return new Response('{}', { status: 502 });
        }) as typeof fetch,
      },
    });
    await t1SetStarted;

    const unregPromise = unregisterPushNotifications({
      workerUrl: WORKER_URL,
      getIdToken: async () => 'id1',
      storageGet: store.get,
      storageRemove,
      fetchFn: (async () => {
        fetches.push('unreg');
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(events).toEqual([`set-start:${STATE_KEY}:T1`]);

    releaseT1Set();
    const [r1] = await Promise.all([p1, unregPromise]);
    expect(r1).toEqual({ registered: false, reason: 'stale-session' });
    // Phase 1 removes only the existing owned STATE_KEY entry (CACHE_KEY was never written).
    expect(events).toEqual([
      `set-start:${STATE_KEY}:T1`,
      `set-end:${STATE_KEY}:T1`,
      `remove:${STATE_KEY}`,
    ]);
    expect(store.map.has(CACHE_KEY)).toBe(false);
    expect(store.map.has(STATE_KEY)).toBe(false);

    // Re-sign-in for the same UID and token proceeds immediately without stale backoff
    const u1Resign = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T1',
      getIdToken: async () => 'id1',
      deps: {
        platform: 'android',
        nowMs: () => 2_000,
        random: () => 0.5,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet,
        storageRemove,
        fetchFn: (async () => {
          fetches.push('reg-2-200');
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      },
    });
    expect(u1Resign).toEqual({ registered: true, reason: 'registered' });
    expect(fetches).toEqual(['reg-1-502', 'reg-2-200']);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('T1');
    expect(store.map.has(STATE_KEY)).toBe(false);
  });

  test('Task D queue recovery: rejected storage operations do not poison subsequent queued mutations', async () => {
    const store = makeStore();
    const fetches: string[] = [];
    let failFirstWrites = true;

    const storageSet = async (k: string, v: string) => {
      if (failFirstWrites) {
        throw new Error('storage write failed');
      }
      store.map.set(k, v);
    };
    const storageRemove = async (k: string) => {
      if (failFirstWrites) {
        throw new Error('storage remove failed');
      }
      store.map.delete(k);
    };

    const first = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T1',
      getIdToken: async () => 'id1',
      deps: {
        platform: 'android',
        nowMs: () => 1_000,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet,
        storageRemove,
        fetchFn: (async () => {
          fetches.push('T1');
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      },
    });
    expect(first).toEqual({ registered: true, reason: 'registered' });
    expect(store.map.has(CACHE_KEY)).toBe(false);

    // Queue recovers cleanly for the next mutation
    failFirstWrites = false;
    const second = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T2',
      getIdToken: async () => 'id1',
      deps: {
        platform: 'android',
        nowMs: () => 2_000,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet,
        storageRemove,
        fetchFn: (async () => {
          fetches.push('T2');
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      },
    });
    expect(second).toEqual({ registered: true, reason: 'registered' });
    expect(fetches).toEqual(['T1', 'T2']);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}').token).toBe('T2');
    expect(store.map.has(STATE_KEY)).toBe(false);
  });

  test('Task E A & A-cached: same-UID registration waits on pending unregister barrier and never returns cached', async () => {
    const store = makeStore();
    store.map.set(
      CACHE_KEY,
      JSON.stringify({
        uid: 'U',
        token: 'T',
        workerUrl: 'https://notify.workers.dev',
        topic: 'streamz-users',
        appVersion: '2.3.30',
        registeredAt: 1_000,
      }),
    );
    const fetches: string[] = [];
    let unregStarted!: () => void;
    let releaseUnreg!: () => void;
    const unregInFlight = new Promise<void>((r) => {
      unregStarted = r;
    });

    const unregP = unregisterPushNotifications({
      uid: 'U',
      workerUrl: WORKER_URL,
      getIdToken: async () => 'id-U',
      storageGet: store.get,
      storageRemove: store.remove,
      fetchFn: (async () => {
        fetches.push('unreg-POST');
        unregStarted();
        await new Promise<void>((r) => {
          releaseUnreg = r;
        });
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    await unregInFlight;

    // Cache is already cleared before remote POST completes
    expect(store.map.has(CACHE_KEY)).toBe(false);

    // Same-UID, same-token, same-version registration must WAIT for unregister barrier
    const regP = registerPushTokenIfPermitted({
      uid: 'U',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T',
      getIdToken: async () => 'id-U',
      deps: {
        platform: 'android',
        nowMs: () => 2_000,
        random: () => 0.5,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet: store.set,
        storageRemove: store.remove,
        fetchFn: (async () => {
          fetches.push('reg-new-200');
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      },
    });
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(fetches).toEqual(['unreg-POST']);

    releaseUnreg();
    const [, regRes] = await Promise.all([unregP, regP]);
    expect(regRes).toEqual({ registered: true, reason: 'registered' });
    expect(fetches).toEqual(['unreg-POST', 'reg-new-200']);
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}')).toMatchObject({
      uid: 'U',
      token: 'T',
      appVersion: '2.3.30',
    });

    // Subsequent call hits the newly persisted cache (no redundant POST)
    const cachedAgain = await registerPushTokenIfPermitted({
      uid: 'U',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T',
      getIdToken: async () => 'id-U',
      deps: {
        platform: 'android',
        nowMs: () => 3_000,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet: store.set,
        storageRemove: store.remove,
        fetchFn: (async () => {
          throw new Error('must not re-fetch');
        }) as typeof fetch,
      },
    });
    expect(cachedAgain).toEqual({ registered: false, reason: 'cached' });
  });

  test('Task E B1: failed new registration after pending unregister preserves its retry backoff', async () => {
    const store = makeStore();
    store.map.set(
      CACHE_KEY,
      JSON.stringify({
        uid: 'U',
        token: 'T',
        workerUrl: 'https://notify.workers.dev',
        topic: 'streamz-users',
        appVersion: '2.3.30',
        registeredAt: 1_000,
      }),
    );
    const fetches: string[] = [];
    let unregStarted!: () => void;
    let releaseUnreg!: () => void;
    const unregInFlight = new Promise<void>((r) => {
      unregStarted = r;
    });

    const unregP = unregisterPushNotifications({
      uid: 'U',
      workerUrl: WORKER_URL,
      getIdToken: async () => 'id-U',
      storageGet: store.get,
      storageRemove: store.remove,
      fetchFn: (async () => {
        fetches.push('unreg-POST');
        unregStarted();
        await new Promise<void>((r) => {
          releaseUnreg = r;
        });
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    await unregInFlight;

    const regFailP = registerPushTokenIfPermitted({
      uid: 'U',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T',
      getIdToken: async () => 'id-U',
      deps: {
        platform: 'android',
        nowMs: () => 2_000,
        random: () => 0.5,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet: store.set,
        storageRemove: store.remove,
        fetchFn: (async () => {
          fetches.push('reg-502');
          return new Response('{}', { status: 502 });
        }) as typeof fetch,
      },
    });
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(fetches).toEqual(['unreg-POST']);

    releaseUnreg();
    const [, failRes] = await Promise.all([unregP, regFailP]);
    expect(failRes).toEqual({
      registered: false,
      reason: 'http-502',
      status: 502,
      errorKind: 'transient',
      retryInMs: 15_000,
    });
    expect(JSON.parse(store.map.get(STATE_KEY) ?? '{}').uid).toBe('U');

    // Immediate retry must honor the persisted backoff (no network request)
    const skipped = await registerPushTokenIfPermitted({
      uid: 'U',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T',
      getIdToken: async () => 'id-U',
      deps: {
        platform: 'android',
        nowMs: () => 3_000,
        random: () => 0.5,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet: store.set,
        storageRemove: store.remove,
        fetchFn: (async () => {
          throw new Error('must honor backoff');
        }) as typeof fetch,
      },
    });
    expect(skipped).toEqual({
      registered: false,
      reason: 'http-502',
      status: 502,
      errorKind: 'transient',
      retryInMs: 14_000,
      skippedByBackoff: true,
    });
  });

  test('Task E B2 & ownership: delayed U1 unregister never unregisters or deletes U2 cache or retry state', async () => {
    // Part 1: U1 unregister suspended, U2 registers immediately (not blocked by U1), U1 cleanup finishes
    const store = makeStore();
    store.map.set(
      CACHE_KEY,
      JSON.stringify({
        uid: 'U1',
        token: 'T1',
        workerUrl: 'https://notify.workers.dev',
        topic: 'streamz-users',
        appVersion: '2.3.30',
        registeredAt: 1_000,
      }),
    );
    const fetches: string[] = [];
    let unregStarted!: () => void;
    let releaseUnreg!: () => void;
    const unregInFlight = new Promise<void>((r) => {
      unregStarted = r;
    });

    const unregU1 = unregisterPushNotifications({
      uid: 'U1',
      workerUrl: WORKER_URL,
      getIdToken: async () => 'id-U1',
      storageGet: store.get,
      storageRemove: store.remove,
      fetchFn: (async (_u: string, init?: RequestInit) => {
        fetches.push(`unreg:${JSON.parse(String(init?.body ?? '{}')).token}`);
        unregStarted();
        await new Promise<void>((r) => {
          releaseUnreg = r;
        });
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    await unregInFlight;

    // U2 proceeds without waiting on U1's barrier and persists U2 cache
    const regU2 = await registerPushTokenIfPermitted({
      uid: 'U2',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T2',
      getIdToken: async () => 'id-U2',
      deps: {
        platform: 'android',
        nowMs: () => 2_000,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet: store.set,
        storageRemove: store.remove,
        fetchFn: (async () => {
          fetches.push('reg-U2');
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      },
    });
    expect(regU2).toEqual({ registered: true, reason: 'registered' });
    releaseUnreg();
    await unregU1;
    expect(JSON.parse(store.map.get(CACHE_KEY) ?? '{}')).toMatchObject({ uid: 'U2', token: 'T2' });
    expect(fetches).toEqual(['unreg:T1', 'reg-U2']);

    // Part 2: Delayed U1 unregister starts AFTER U2 already persisted cache and retry state -> zero remote call, zero delete
    store.map.set(
      STATE_KEY,
      JSON.stringify({
        uid: 'U2',
        token: 'T2',
        workerUrl: 'https://notify.workers.dev',
        topic: 'streamz-users',
        appVersion: '2.3.30',
        consecutiveFailures: 1,
        lastFailureAt: 2_500,
        nextRetryAt: 17_500,
        lastReason: 'http-502',
        lastStatus: 502,
        terminal: false,
      }),
    );
    const cacheBefore = store.map.get(CACHE_KEY);
    const stateBefore = store.map.get(STATE_KEY);
    const delayedFetches: string[] = [];
    await unregisterPushNotifications({
      uid: 'U1',
      workerUrl: WORKER_URL,
      getIdToken: async () => 'id-U1',
      storageGet: store.get,
      storageRemove: store.remove,
      fetchFn: (async () => {
        delayedFetches.push('MUST_NOT_SEND');
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    expect(delayedFetches).toEqual([]);
    expect(store.map.get(CACHE_KEY)).toBe(cacheBefore);
    expect(store.map.get(STATE_KEY)).toBe(stateBefore);
  });

  test('Task E: overlapping unregisters, cold-start unattributed barrier, and remote/storage failure recovery', async () => {
    // 1. Overlapping unregisters for U: reg(U) must wait for BOTH unreg1 and unreg2
    const store = makeStore();
    store.map.set(
      CACHE_KEY,
      JSON.stringify({
        uid: 'U',
        token: 'T',
        workerUrl: 'https://notify.workers.dev',
        topic: 'streamz-users',
        appVersion: '2.3.30',
        registeredAt: 1_000,
      }),
    );
    let u1Started!: () => void;
    let releaseU1!: () => void;
    const u1InFlight = new Promise<void>((r) => {
      u1Started = r;
    });
    let u2Started!: () => void;
    let releaseU2!: () => void;
    const u2InFlight = new Promise<void>((r) => {
      u2Started = r;
    });
    const order: string[] = [];

    const unreg1 = unregisterPushNotifications({
      uid: 'U',
      workerUrl: WORKER_URL,
      getIdToken: async () => 'id-U',
      storageGet: store.get,
      storageRemove: store.remove,
      fetchFn: (async () => {
        order.push('u1-start');
        u1Started();
        await new Promise<void>((r) => {
          releaseU1 = r;
        });
        order.push('u1-end');
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    await u1InFlight;

    const unreg2 = unregisterPushNotifications({
      uid: 'U',
      workerUrl: WORKER_URL,
      getIdToken: async () => 'id-U',
      storageGet: async (k) =>
        k === CACHE_KEY
          ? JSON.stringify({ uid: 'U', token: 'T2', workerUrl: WORKER_URL, topic: 'streamz-users', appVersion: '2.3.30', registeredAt: 1_000 })
          : store.get(k),
      storageRemove: store.remove,
      fetchFn: (async () => {
        order.push('u2-start');
        u2Started();
        await new Promise<void>((r) => {
          releaseU2 = r;
        });
        order.push('u2-end');
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    await u2InFlight;

    const regAfterBoth = registerPushTokenIfPermitted({
      uid: 'U',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T3',
      getIdToken: async () => 'id-U',
      deps: {
        platform: 'android',
        nowMs: () => 2_000,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: store.get,
        storageSet: store.set,
        storageRemove: store.remove,
        fetchFn: (async () => {
          order.push('reg-U');
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      },
    });
    releaseU1();
    await unreg1;
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    // Must still wait on unreg2
    expect(order).not.toContain('reg-U');

    releaseU2();
    const [, regRes] = await Promise.all([unreg2, regAfterBoth]);
    expect(regRes).toEqual({ registered: true, reason: 'registered' });
    expect(order).toEqual(['u1-start', 'u2-start', 'u1-end', 'u2-end', 'reg-U']);

    // 2. Cold-start unattributed unregister (no opts.uid, no activeUid) blocks concurrent reg until cleanup completes
    resetPushRegistrationStateForTest();
    const coldStore = makeStore();
    coldStore.map.set(
      CACHE_KEY,
      JSON.stringify({
        uid: 'U-cold',
        token: 'T-cold',
        workerUrl: 'https://notify.workers.dev',
        topic: 'streamz-users',
        appVersion: '2.3.30',
        registeredAt: 1_000,
      }),
    );
    let coldGetStarted!: () => void;
    let releaseColdGet!: () => void;
    const coldGetInFlight = new Promise<void>((r) => {
      coldGetStarted = r;
    });
    const coldOrder: string[] = [];
    const coldUnreg = unregisterPushNotifications({
      workerUrl: WORKER_URL,
      getIdToken: async () => 'id-cold',
      storageGet: async (k) => {
        if (k === CACHE_KEY && !coldOrder.includes('cold-get')) {
          coldOrder.push('cold-get');
          coldGetStarted();
          await new Promise<void>((r) => {
            releaseColdGet = r;
          });
        }
        return coldStore.get(k);
      },
      storageRemove: coldStore.remove,
      fetchFn: (async () => {
        coldOrder.push('cold-unreg-POST');
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });
    await coldGetInFlight;
    const coldReg = registerPushTokenIfPermitted({
      uid: 'U-cold',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T-cold',
      getIdToken: async () => 'id-cold',
      deps: {
        platform: 'android',
        nowMs: () => 2_000,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: coldStore.get,
        storageSet: coldStore.set,
        storageRemove: coldStore.remove,
        fetchFn: (async () => {
          coldOrder.push('cold-reg-POST');
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      },
    });
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(coldOrder).toEqual(['cold-get']);
    releaseColdGet();
    const [, coldRegRes] = await Promise.all([coldUnreg, coldReg]);
    expect(coldRegRes).toEqual({ registered: true, reason: 'registered' });
    expect(coldOrder).toEqual(['cold-get', 'cold-unreg-POST', 'cold-reg-POST']);

    // 3. Remote failure & storage failure: local cleanup completes where possible, failure warned, barrier releases, queue stays healthy
    resetPushRegistrationStateForTest();
    const failStore = makeStore();
    failStore.map.set(
      CACHE_KEY,
      JSON.stringify({
        uid: 'U-fail',
        token: 'SECRET_TOKEN_SHOULD_NOT_LOG',
        workerUrl: 'https://notify.workers.dev',
        topic: 'streamz-users',
        appVersion: '2.3.30',
        registeredAt: 1_000,
      }),
    );
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await unregisterPushNotifications({
        uid: 'U-fail',
        workerUrl: WORKER_URL,
        getIdToken: async () => 'id-fail',
        storageGet: failStore.get,
        storageRemove: async () => {
          throw new Error('disk error SECRET_TOKEN_SHOULD_NOT_LOG');
        },
        fetchFn: (async () => {
          throw new Error('network down');
        }) as typeof fetch,
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const warnMsg = String(warnSpy.mock.calls[0][0]);
      expect(warnMsg).toMatch(/^\[push\] unregister storage cleanup failed count=\d+$/);
      expect(warnMsg).not.toContain('SECRET_TOKEN_SHOULD_NOT_LOG');
      expect(warnMsg).not.toContain('U-fail');
    } finally {
      warnSpy.mockRestore();
    }

    const afterFail = await registerPushTokenIfPermitted({
      uid: 'U-next',
      workerUrl: WORKER_URL,
      appVersion: '2.3.30',
      overrideToken: 'T-next',
      getIdToken: async () => 'id-next',
      deps: {
        platform: 'android',
        nowMs: () => 3_000,
        getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
        storageGet: failStore.get,
        storageSet: failStore.set,
        storageRemove: failStore.remove,
        fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
      },
    });
    expect(afterFail).toEqual({ registered: true, reason: 'registered' });
    expect(JSON.parse(failStore.map.get(CACHE_KEY) ?? '{}')).toMatchObject({
      uid: 'U-next',
      token: 'T-next',
    });
  });

  test('Task E.2: failed unregister cleanup marks UID dirty and blocks stale cache/backoff until clean save+remove', async () => {
    const seedCache = (store: MockStore, uid: string, token: string) =>
      store.map.set(
        CACHE_KEY,
        JSON.stringify({
          uid,
          token,
          workerUrl: 'https://notify.workers.dev',
          topic: 'streamz-users',
          appVersion: '2.3.30',
          registeredAt: 1_000,
        }),
      );
    const seedState = (store: MockStore, uid: string, token: string) =>
      store.map.set(
        STATE_KEY,
        JSON.stringify({
          uid,
          token,
          workerUrl: 'https://notify.workers.dev',
          topic: 'streamz-users',
          appVersion: '2.3.30',
          consecutiveFailures: 1,
          lastFailureAt: 1_000,
          nextRetryAt: 16_000,
          lastReason: 'http-502',
          lastStatus: 502,
          terminal: false,
        }),
      );

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      // 1. E.1 S1: Phase 1 and Phase 3 cache removal fail -> next registrations must NOT return 'cached'
      {
        const store = makeStore();
        seedCache(store, 'U1', 'T1');
        let regPosts = 0;
        let failSet = true;
        let failRemove = false;
        await unregisterPushNotifications({
          uid: 'U1',
          workerUrl: WORKER_URL,
          getIdToken: async () => 'id-U1',
          storageGet: store.get,
          storageRemove: async () => {
            throw new Error('remove failed');
          },
          fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
        });

        const deps = (now: number) => ({
          platform: 'android',
          nowMs: () => now,
          getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
          storageGet: store.get,
          storageSet: async (k: string, v: string) => {
            if (failSet) throw new Error('set failed');
            store.map.set(k, v);
          },
          storageRemove: async (k: string) => {
            if (failRemove) throw new Error('remove failed');
            store.map.delete(k);
          },
          fetchFn: (async () => {
            regPosts += 1;
            return new Response('{}', { status: 200 });
          }) as typeof fetch,
        });

        // Cache persistence failure retains dirty state across repeated calls
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U1',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T1',
            getIdToken: async () => 'id-U1',
            deps: deps(2_000),
          }),
        ).toEqual({ registered: true, reason: 'registered' });
        expect(regPosts).toBe(1);

        // Retry-state removal failure after successful cache persistence ALSO retains dirty state
        failSet = false;
        failRemove = true;
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U1',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T1',
            getIdToken: async () => 'id-U1',
            deps: deps(3_000),
          }),
        ).toEqual({ registered: true, reason: 'registered' });
        expect(regPosts).toBe(2);

        // Repeated call while still dirty MUST still hit network (never accept stale cache)
        failRemove = false;
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U1',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T1',
            getIdToken: async () => 'id-U1',
            deps: deps(4_000),
          }),
        ).toEqual({ registered: true, reason: 'registered' });
        expect(regPosts).toBe(3);

        // Now both cache write & retry-state removal succeeded -> dirty cleared, next call hits cache
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U1',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T1',
            getIdToken: async () => 'id-U1',
            deps: deps(5_000),
          }),
        ).toEqual({ registered: false, reason: 'cached' });
        expect(regPosts).toBe(3);
      }

      // 2. E.1 S2B: storageGet fails in Phase 1 & 3 (stale cache survives) -> must ignore stale cache
      {
        resetPushRegistrationStateForTest();
        const store = makeStore();
        seedCache(store, 'U1', 'T1');
        let regPosts = 0;
        await unregisterPushNotifications({
          uid: 'U1',
          workerUrl: WORKER_URL,
          getIdToken: async () => 'id-U1',
          storageGet: async () => {
            throw new Error('get failed');
          },
          storageRemove: store.remove,
          fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
        });
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U1',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T1',
            getIdToken: async () => 'id-U1',
            deps: {
              platform: 'android',
              nowMs: () => 2_000,
              getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
              storageGet: store.get,
              storageSet: store.set,
              storageRemove: store.remove,
              fetchFn: (async () => {
                regPosts += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            },
          }),
        ).toEqual({ registered: true, reason: 'registered' });
        expect(regPosts).toBe(1);
      }

      // 3. E.1 S5 & S5B: both cache+state removal fail, and state-only removal fails -> bypasses cache & backoff
      for (const withCache of [true, false]) {
        resetPushRegistrationStateForTest();
        const store = makeStore();
        if (withCache) seedCache(store, 'U1', 'T1');
        seedState(store, 'U1', 'T1');
        let regPosts = 0;
        await unregisterPushNotifications({
          uid: 'U1',
          workerUrl: WORKER_URL,
          getIdToken: async () => 'id-U1',
          storageGet: store.get,
          storageRemove: async () => {
            throw new Error('remove failed');
          },
          fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
        });
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U1',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T1',
            getIdToken: async () => 'id-U1',
            deps: {
              platform: 'android',
              nowMs: () => 2_000,
              getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
              storageGet: store.get,
              storageSet: store.set,
              storageRemove: store.remove,
              fetchFn: (async () => {
                regPosts += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            },
          }),
        ).toEqual({ registered: true, reason: 'registered' });
        expect(regPosts).toBe(1);
        expect(store.map.has(STATE_KEY)).toBe(false);
      }

      // 4. E.1 S6: U1 dirty state does NOT block or invalidate U2's own valid cache, and U2 does not clear U1 dirty
      {
        resetPushRegistrationStateForTest();
        const store = makeStore();
        seedCache(store, 'U1', 'T1');
        await unregisterPushNotifications({
          uid: 'U1',
          workerUrl: WORKER_URL,
          getIdToken: async () => 'id-U1',
          storageGet: store.get,
          storageRemove: async () => {
            throw new Error('remove failed');
          },
          fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
        });
        // Seed a valid cache for U2; U2 must still hit cache normally despite U1 being dirty
        seedCache(store, 'U2', 'T2');
        let u2Posts = 0;
        let u1Posts = 0;
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U2',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T2',
            getIdToken: async () => 'id-U2',
            deps: {
              platform: 'android',
              nowMs: () => 2_000,
              getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
              storageGet: store.get,
              storageSet: store.set,
              storageRemove: store.remove,
              fetchFn: (async () => {
                u2Posts += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            },
          }),
        ).toEqual({ registered: false, reason: 'cached' });
        expect(u2Posts).toBe(0);

        // Even after U2 performs a fresh registration, U1 remains dirty when U1's cache is still stale
        seedCache(store, 'U1', 'T1');
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U2',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T2',
            getIdToken: async () => 'id-U2',
            deps: {
              platform: 'android',
              nowMs: () => 2_500,
              getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
              storageGet: store.get,
              storageSet: store.set,
              storageRemove: store.remove,
              fetchFn: (async () => {
                u2Posts += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            },
          }),
        ).toEqual({ registered: true, reason: 'registered' });
        expect(u2Posts).toBe(1);

        seedCache(store, 'U1', 'T1');
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U1',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T1',
            getIdToken: async () => 'id-U1',
            deps: {
              platform: 'android',
              nowMs: () => 3_000,
              getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
              storageGet: store.get,
              storageSet: store.set,
              storageRemove: store.remove,
              fetchFn: (async () => {
                u1Posts += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            },
          }),
        ).toEqual({ registered: true, reason: 'registered' });
        expect(u1Posts).toBe(1);
      }

      // 5. Unattributed cold-start unregister failure sets unknown dirty without permanent global block
      {
        resetPushRegistrationStateForTest();
        const store = makeStore();
        seedCache(store, 'U1', 'T1');
        let posts = 0;
        await unregisterPushNotifications({
          workerUrl: WORKER_URL,
          getIdToken: async () => 'id-cold',
          storageGet: async () => {
            throw new Error('cold get failed');
          },
          storageRemove: store.remove,
          fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
        });
        const call = (now: number) =>
          registerPushTokenIfPermitted({
            uid: 'U1',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T1',
            getIdToken: async () => 'id-U1',
            deps: {
              platform: 'android',
              nowMs: () => now,
              getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
              storageGet: store.get,
              storageSet: store.set,
              storageRemove: store.remove,
              fetchFn: (async () => {
                posts += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            },
          });
        // First call bypasses stale cache and clears dirtyStorageUnknown on clean save+remove
        expect(await call(2_000)).toEqual({ registered: true, reason: 'registered' });
        expect(posts).toBe(1);
        // Second call resumes normal caching (no permanent global block)
        expect(await call(3_000)).toEqual({ registered: false, reason: 'cached' });
        expect(posts).toBe(1);
      }
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('Task E.2 hardening: stale registration during suspended storageRemove cannot clear dirty state', async () => {
    const seedCache = (store: MockStore, uid: string, token: string) =>
      store.map.set(
        CACHE_KEY,
        JSON.stringify({
          uid,
          token,
          workerUrl: 'https://notify.workers.dev',
          topic: 'streamz-users',
          appVersion: '2.3.30',
          registeredAt: 1_000,
        }),
      );

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      // 1. Per-UID dirty state survives when isStillCurrent turns false during storageRemove
      {
        const store = makeStore();
        seedCache(store, 'U1', 'T1');
        await unregisterPushNotifications({
          uid: 'U1',
          workerUrl: WORKER_URL,
          getIdToken: async () => 'id-U1',
          storageGet: store.get,
          storageRemove: async () => {
            throw new Error('remove failed');
          },
          fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
        });

        let reg1Current = true;
        let removeEntered!: () => void;
        let releaseRemove!: () => void;
        const removeInFlight = new Promise<void>((r) => {
          removeEntered = r;
        });
        let suspendFirstRemove = true;
        let regPosts = 0;

        const reg1P = registerPushTokenIfPermitted({
          uid: 'U1',
          workerUrl: WORKER_URL,
          appVersion: '2.3.30',
          overrideToken: 'T1',
          isStillCurrent: () => reg1Current,
          getIdToken: async () => 'id-U1',
          deps: {
            platform: 'android',
            nowMs: () => 2_000,
            getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
            storageGet: store.get,
            storageSet: store.set,
            storageRemove: async (k) => {
              if (k === STATE_KEY && suspendFirstRemove) {
                suspendFirstRemove = false;
                removeEntered();
                await new Promise<void>((r) => {
                  releaseRemove = r;
                });
              }
              await store.remove(k);
            },
            fetchFn: (async () => {
              regPosts += 1;
              return new Response('{}', { status: 200 });
            }) as typeof fetch,
          },
        });

        await removeInFlight;
        // Session goes stale while storageRemove(REGISTRATION_STATE_KEY) is suspended
        reg1Current = false;
        releaseRemove();

        expect(await reg1P).toEqual({ registered: false, reason: 'stale-session' });
        expect(regPosts).toBe(1);

        // Next registration must NOT trust the cache written by the stale op
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U1',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T1',
            getIdToken: async () => 'id-U1',
            deps: {
              platform: 'android',
              nowMs: () => 3_000,
              getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
              storageGet: store.get,
              storageSet: store.set,
              storageRemove: store.remove,
              fetchFn: (async () => {
                regPosts += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            },
          }),
        ).toEqual({ registered: true, reason: 'registered' });
        expect(regPosts).toBe(2);

        // After a current registration completes cleanly, caching resumes
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U1',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T1',
            getIdToken: async () => 'id-U1',
            deps: {
              platform: 'android',
              nowMs: () => 4_000,
              getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
              storageGet: store.get,
              storageSet: store.set,
              storageRemove: store.remove,
              fetchFn: (async () => {
                regPosts += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            },
          }),
        ).toEqual({ registered: false, reason: 'cached' });
        expect(regPosts).toBe(2);
      }

      // 2. Token rotation while T1 is suspended in storageRemove preserves U1 dirty state (T2 backoff bypassed)
      {
        resetPushRegistrationStateForTest();
        const store = makeStore();
        seedCache(store, 'U1', 'T1');
        await unregisterPushNotifications({
          uid: 'U1',
          workerUrl: WORKER_URL,
          getIdToken: async () => 'id-U1',
          storageGet: store.get,
          storageRemove: async () => {
            throw new Error('remove failed');
          },
          fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
        });

        let removeEntered!: () => void;
        let releaseRemove!: () => void;
        const removeInFlight = new Promise<void>((r) => {
          removeEntered = r;
        });
        let t1Posts = 0;
        let t2Posts = 0;
        let t2Fetched!: () => void;
        const t2FetchDone = new Promise<void>((r) => {
          t2Fetched = r;
        });

        const t1P = registerPushTokenIfPermitted({
          uid: 'U1',
          workerUrl: WORKER_URL,
          appVersion: '2.3.30',
          overrideToken: 'T1',
          getIdToken: async () => 'id-U1',
          deps: {
            platform: 'android',
            nowMs: () => 2_000,
            getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
            storageGet: store.get,
            storageSet: store.set,
            storageRemove: async (k) => {
              if (k === STATE_KEY) {
                removeEntered();
                await new Promise<void>((r) => {
                  releaseRemove = r;
                });
              }
              await store.remove(k);
            },
            fetchFn: (async () => {
              t1Posts += 1;
              return new Response('{}', { status: 200 });
            }) as typeof fetch,
          },
        });

        await removeInFlight;

        // T2 rotates token (making T1 stale) and fails HTTP 502 while T1 is suspended in storageRemove
        const t2P = registerPushTokenIfPermitted({
          uid: 'U1',
          workerUrl: WORKER_URL,
          appVersion: '2.3.30',
          overrideToken: 'T2',
          getIdToken: async () => 'id-U1',
          deps: {
            platform: 'android',
            nowMs: () => 2_500,
            random: () => 0.5,
            getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
            storageGet: store.get,
            storageSet: store.set,
            storageRemove: store.remove,
            fetchFn: (async () => {
              t2Posts += 1;
              t2Fetched();
              return new Response('{}', { status: 502 });
            }) as typeof fetch,
          },
        });
        await t2FetchDone;
        expect(t2Posts).toBe(1);

        releaseRemove();
        const [t1Res, t2Res] = await Promise.all([t1P, t2P]);
        expect(t1Res).toEqual({ registered: false, reason: 'stale-session' });
        expect(t2Res).toEqual({
          registered: false,
          reason: 'http-502',
          status: 502,
          errorKind: 'transient',
          retryInMs: 15_000,
        });
        expect(t1Posts).toBe(1);
        expect(store.map.has(STATE_KEY)).toBe(true);

        // Retry for T2 inside backoff window must bypass persisted retry state because U1 remained dirty
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U1',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T2',
            getIdToken: async () => 'id-U1',
            deps: {
              platform: 'android',
              nowMs: () => 3_000,
              getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
              storageGet: store.get,
              storageSet: store.set,
              storageRemove: store.remove,
              fetchFn: (async () => {
                t2Posts += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            },
          }),
        ).toEqual({ registered: true, reason: 'registered' });
        expect(t2Posts).toBe(2);
      }

      // 3. Unattributed dirtyStorageUnknown survives when unregister invalidates reg1 during storageRemove
      {
        resetPushRegistrationStateForTest();
        const store = makeStore();
        seedCache(store, 'U1', 'T1');
        await unregisterPushNotifications({
          workerUrl: WORKER_URL,
          getIdToken: async () => 'id-cold',
          storageGet: async () => {
            throw new Error('cold get failed');
          },
          storageRemove: store.remove,
          fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
        });

        let removeEntered!: () => void;
        let releaseRemove!: () => void;
        const removeInFlight = new Promise<void>((r) => {
          removeEntered = r;
        });
        let u1Posts = 0;

        const reg1P = registerPushTokenIfPermitted({
          uid: 'U1',
          workerUrl: WORKER_URL,
          appVersion: '2.3.30',
          overrideToken: 'T1',
          getIdToken: async () => 'id-U1',
          deps: {
            platform: 'android',
            nowMs: () => 2_000,
            getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
            storageGet: store.get,
            storageSet: store.set,
            storageRemove: async (k) => {
              if (k === STATE_KEY) {
                removeEntered();
                await new Promise<void>((r) => {
                  releaseRemove = r;
                });
              }
              await store.remove(k);
            },
            fetchFn: (async () => {
              u1Posts += 1;
              return new Response('{}', { status: 200 });
            }) as typeof fetch,
          },
        });

        await removeInFlight;
        // Start clean unregister for U1 while reg1 is suspended inside storageRemove
        const unregP = unregisterPushNotifications({
          uid: 'U1',
          workerUrl: WORKER_URL,
          getIdToken: async () => 'id-U1',
          storageGet: store.get,
          storageRemove: store.remove,
          fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
        });
        releaseRemove();
        const [reg1Res] = await Promise.all([reg1P, unregP]);
        expect(reg1Res).toEqual({ registered: false, reason: 'stale-session' });
        expect(u1Posts).toBe(1);

        // dirtyStorageUnknown must still be set so U2 bypasses persisted cache until a clean commit
        seedCache(store, 'U2', 'T2');
        let u2Posts = 0;
        expect(
          await registerPushTokenIfPermitted({
            uid: 'U2',
            workerUrl: WORKER_URL,
            appVersion: '2.3.30',
            overrideToken: 'T2',
            getIdToken: async () => 'id-U2',
            deps: {
              platform: 'android',
              nowMs: () => 3_000,
              getPermissionsAsync: async () => ({ granted: true, status: 'granted' }),
              storageGet: store.get,
              storageSet: store.set,
              storageRemove: store.remove,
              fetchFn: (async () => {
                u2Posts += 1;
                return new Response('{}', { status: 200 });
              }) as typeof fetch,
            },
          }),
        ).toEqual({ registered: true, reason: 'registered' });
        expect(u2Posts).toBe(1);
      }
    } finally {
      warnSpy.mockRestore();
    }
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
