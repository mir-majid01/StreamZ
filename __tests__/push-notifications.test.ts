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
} from '@/src/services/PushNotificationService';
import { onForcedUpdateCheck, requestForcedUpdateCheck } from '@/src/utils/updateCheckBus';

describe('PushNotificationService', () => {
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

  test('registerPushTokenIfPermitted respects permission gate and 7-day registration cache', async () => {
    const store = new Map<string, string>();
    let fetchCalls = 0;
    let lastHeaders: Record<string, string> | undefined;
    let lastBody: Record<string, unknown> | undefined;

    const mockDeps = (now: number, granted = true) => ({
      platform: 'android',
      nowMs: () => now,
      getPermissionsAsync: async () => ({ granted, status: granted ? 'granted' : 'denied' }),
      getDevicePushTokenAsync: async () => ({ type: 'fcm', data: 'fcm-token-abc123' }),
      storageGet: async (k: string) => store.get(k) ?? null,
      storageSet: async (k: string, v: string) => {
        store.set(k, v);
      },
      fetchFn: (async (_url: string, init?: RequestInit) => {
        fetchCalls += 1;
        lastHeaders = init?.headers as Record<string, string>;
        lastBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });

    const denied = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: 'https://notify.workers.dev/',
      getIdToken: async () => 'id-tok-1',
      deps: mockDeps(1000, false),
    });
    expect(denied).toEqual({ registered: false, reason: 'permission-denied' });
    expect(fetchCalls).toBe(0);

    const first = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: 'https://notify.workers.dev/',
      appVersion: '2.3.13',
      getIdToken: async () => 'id-tok-1',
      deps: mockDeps(1000, true),
    });
    expect(first).toEqual({ registered: true, reason: 'registered' });
    expect(fetchCalls).toBe(1);
    expect(lastHeaders?.Authorization).toBe('Bearer id-tok-1');
    expect(lastBody).toEqual({
      token: 'fcm-token-abc123',
      topic: 'streamz-users',
      platform: 'android',
      appVersion: '2.3.13',
    });

    // Cached within 7 days -> skips redundant network call
    const cached = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: 'https://notify.workers.dev/',
      getIdToken: async () => 'id-tok-1',
      deps: mockDeps(1000 + 24 * 3600_000, true),
    });
    expect(cached).toEqual({ registered: false, reason: 'cached' });
    expect(fetchCalls).toBe(1);

    // Token rotation bypasses cache
    const rotated = await registerPushTokenIfPermitted({
      uid: 'u1',
      workerUrl: 'https://notify.workers.dev/',
      overrideToken: 'fcm-token-rotated',
      getIdToken: async () => 'id-tok-1',
      deps: mockDeps(1000 + 24 * 3600_000, true),
    });
    expect(rotated).toEqual({ registered: true, reason: 'registered' });
    expect(fetchCalls).toBe(2);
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
