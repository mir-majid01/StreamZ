/**
 * Batch N3 behavioral tests for PushNotificationHandler (DEF-26 / NOTIF-02).
 *
 * Mounts the real `PushNotificationHandler` via `react-test-renderer` with
 * fake timers and controlled service mocks to verify sanitized diagnostics,
 * N2 backoff-aware retry scheduling, AppState transitions, sign-out/account
 * switching, stale completion isolation, and unmount cleanup.
 */

import * as React from 'react';
import { AppState, type AppStateStatus } from 'react-native';

const mockRegisterPushTokenIfPermitted = jest.fn();
const mockConfigureForegroundPushHandler = jest.fn();
const mockEnsureAnnouncementChannel = jest.fn(async () => undefined);
const mockGetLastNotificationResponseAsync = jest.fn(async () => null);
const mockTokenRemove = jest.fn();
const mockResponseRemove = jest.fn();
let mockTokenListener: ((tok: { data?: unknown }) => void) | null = null;
let mockSession: { user: { uid: string } | null; decision: string } = {
  user: { uid: 'uid-user-1' },
  decision: 'ready',
};
let mockCurrentUser: { uid: string; getIdToken: jest.Mock } | null = {
  uid: 'uid-user-1',
  getIdToken: jest.fn(async () => 'FAKE_FIREBASE_ID_TOKEN_SECRET'),
};

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
}));

jest.mock('@react-native-firebase/auth', () => ({
  getAuth: () => ({ currentUser: mockCurrentUser }),
}));

jest.mock('expo-notifications', () => ({
  getLastNotificationResponseAsync: () => mockGetLastNotificationResponseAsync(),
  addNotificationResponseReceivedListener: () => ({ remove: mockResponseRemove }),
  addPushTokenListener: (cb: (tok: { data?: unknown }) => void) => {
    mockTokenListener = cb;
    return { remove: mockTokenRemove };
  },
}));

jest.mock('@/src/config/env', () => ({
  NOTIFICATIONS_CONFIG: {
    enabled: true,
    workerUrl: 'https://notify.workers.dev',
  },
}));

jest.mock('@/src/firebase/auth/SessionProvider', () => ({
  useSession: () => mockSession,
}));

jest.mock('@/src/services/PushNotificationService', () => ({
  configureForegroundPushHandler: () => mockConfigureForegroundPushHandler(),
  ensureAnnouncementChannel: () => mockEnsureAnnouncementChannel(),
  parseNotificationTarget: jest.fn(() => null),
  registerPushTokenIfPermitted: (...args: unknown[]) =>
    mockRegisterPushTokenIfPermitted(...args),
}));

jest.mock('@/src/services/TMDBService', () => ({
  TMDBService: { getTVShowDetails: jest.fn(), getMovieDetails: jest.fn() },
}));

jest.mock('@/src/utils/appVersion', () => ({
  getAppVersion: () => '2.3.30',
}));

jest.mock('@/src/utils/updateCheckBus', () => ({
  requestForcedUpdateCheck: jest.fn(),
}));

import TestRenderer, { act } from 'react-test-renderer';
import { PushNotificationHandler } from '@/src/components/PushNotificationHandler';

const flushMicrotasks = async (rounds = 8) => {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  });
};

describe('PushNotificationHandler (N3)', () => {
  let appStateListener: ((state: AppStateStatus) => void) | null = null;
  const mockAppStateRemove = jest.fn();
  let appStateSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  let infoSpy: jest.SpyInstance;
  let currentStateDescriptor: PropertyDescriptor | undefined;

  const setAppState = (state: AppStateStatus) => {
    Object.defineProperty(AppState, 'currentState', {
      configurable: true,
      value: state,
    });
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2027-01-01T09:00:00.000Z'));
    jest.clearAllMocks();
    mockTokenListener = null;
    appStateListener = null;
    mockSession = { user: { uid: 'uid-user-1' }, decision: 'ready' };
    mockCurrentUser = {
      uid: 'uid-user-1',
      getIdToken: jest.fn(async () => 'FAKE_FIREBASE_ID_TOKEN_SECRET'),
    };
    currentStateDescriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    setAppState('active');
    appStateSpy = jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_event, cb) => {
        appStateListener = cb;
        return { remove: mockAppStateRemove } as ReturnType<typeof AppState.addEventListener>;
      });
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    appStateSpy.mockRestore();
    warnSpy.mockRestore();
    infoSpy.mockRestore();
    if (currentStateDescriptor) {
      Object.defineProperty(AppState, 'currentState', currentStateDescriptor);
    }
    jest.useRealTimers();
  });

  const mount = (routeName = 'Main') => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(React.createElement(PushNotificationHandler, { routeName }));
    });
    return renderer;
  };

  test('schedules one retry for transient failure, respects backoff on AppState resume, and cancels on success', async () => {
    mockRegisterPushTokenIfPermitted
      .mockResolvedValueOnce({
        registered: false,
        reason: 'http-502',
        status: 502,
        errorKind: 'transient',
        retryInMs: 15_000,
      })
      .mockResolvedValueOnce({ registered: true, reason: 'registered' });

    const renderer = mount();
    await flushMicrotasks();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toBe(
      '[push] registration failed category=transient reason=http-502 status=502 retryInMs=15000',
    );

    // Background -> foreground after 5s must NOT trigger an immediate retry
    act(() => {
      appStateListener?.('background');
      jest.advanceTimersByTime(5_000);
      appStateListener?.('active');
    });
    await flushMicrotasks();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(1);

    // Remaining 10s elapses -> fires scheduled retry once and succeeds
    act(() => {
      jest.advanceTimersByTime(9_999);
    });
    await flushMicrotasks();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(1);

    act(() => {
      jest.advanceTimersByTime(1);
    });
    await flushMicrotasks();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(2);

    // No further retries scheduled after success
    act(() => {
      jest.advanceTimersByTime(60_000);
    });
    await flushMicrotasks();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(2);

    act(() => renderer.unmount());
  });

  test('does not repeatedly log permission-denied and does not schedule retries for terminal errors', async () => {
    // Expected permission-denied logs info at most once and schedules no retry
    mockRegisterPushTokenIfPermitted.mockResolvedValue({
      registered: false,
      reason: 'permission-denied',
      errorKind: 'terminal',
    });

    const renderer = mount();
    await flushMicrotasks();
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(0);

    // Resume checks again (user may have enabled permission), but does not spam logs
    act(() => {
      appStateListener?.('background');
      appStateListener?.('active');
    });
    await flushMicrotasks();
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(0);

    // Terminal HTTP 403 logs once and never schedules timer retries
    mockRegisterPushTokenIfPermitted.mockResolvedValue({
      registered: false,
      reason: 'http-403',
      status: 403,
      errorKind: 'terminal',
    });
    act(() => {
      appStateListener?.('background');
      appStateListener?.('active');
    });
    await flushMicrotasks();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(3);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain('category=terminal reason=http-403 status=403');

    // Advancing time schedules zero automatic retries
    act(() => {
      jest.advanceTimersByTime(3_600_000);
    });
    await flushMicrotasks();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(3);

    // Another resume with same terminal failure does not spam warn logs
    act(() => {
      appStateListener?.('background');
      appStateListener?.('active');
    });
    await flushMicrotasks();
    expect(warnSpy).toHaveBeenCalledTimes(1);

    act(() => renderer.unmount());
  });

  test('cancels pending retry on sign-out and ignores stale completion across account switches', async () => {
    let resolveU1!: (res: unknown) => void;
    mockRegisterPushTokenIfPermitted.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveU1 = resolve;
        }),
    );

    const renderer = mount();
    await flushMicrotasks();
    const u1Options = mockRegisterPushTokenIfPermitted.mock.calls[0][0] as {
      isStillCurrent: () => boolean;
      getIdToken: (forceRefresh?: boolean) => Promise<string | null>;
    };
    expect(u1Options.isStillCurrent()).toBe(true);

    // Switch account to uid-user-2 while uid-user-1 is still in-flight
    mockRegisterPushTokenIfPermitted.mockResolvedValueOnce({
      registered: false,
      reason: 'http-503',
      status: 503,
      errorKind: 'transient',
      retryInMs: 15_000,
    });
    mockSession = { user: { uid: 'uid-user-2' }, decision: 'ready' };
    mockCurrentUser = {
      uid: 'uid-user-2',
      getIdToken: jest.fn(async () => 'FAKE_UID2_TOKEN'),
    };
    act(() => {
      renderer.update(React.createElement(PushNotificationHandler, { routeName: 'Main' }));
    });
    await flushMicrotasks();

    // Old account's guard is invalidated and cannot return uid-user-2's ID token
    expect(u1Options.isStillCurrent()).toBe(false);
    expect(await u1Options.getIdToken(false)).toBeNull();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(2);
    expect(mockRegisterPushTokenIfPermitted.mock.calls[1][0].uid).toBe('uid-user-2');

    // Late transient failure from uid-user-1 must be ignored (no extra log/retry)
    const warnsBeforeStale = warnSpy.mock.calls.length;
    await act(async () => {
      resolveU1({
        registered: false,
        reason: 'http-502',
        status: 502,
        errorKind: 'transient',
        retryInMs: 1_000,
      });
    });
    await flushMicrotasks();
    expect(warnSpy).toHaveBeenCalledTimes(warnsBeforeStale);

    // Sign out cancels pending uid-user-2 retry timer
    mockSession = { user: null, decision: 'signedOut' };
    mockCurrentUser = null;
    act(() => {
      renderer.update(React.createElement(PushNotificationHandler, { routeName: 'Main' }));
    });
    await flushMicrotasks();
    act(() => {
      jest.advanceTimersByTime(60_000);
    });
    await flushMicrotasks();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(2);

    act(() => renderer.unmount());
  });

  test('cleans up timers and AppState/token listeners on unmount and never logs tokens or secrets', async () => {
    const fcmSecret = 'fcm:SECRET_DEVICE_TOKEN_1234567890';
    mockRegisterPushTokenIfPermitted.mockImplementationOnce(async () => {
      throw new Error(`boom ${fcmSecret} Bearer FAKE_FIREBASE_ID_TOKEN_SECRET`);
    });

    const renderer = mount();
    await flushMicrotasks();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const unexpectedLog = String(warnSpy.mock.calls[0][0]);
    expect(unexpectedLog).toBe('[push] registration failed category=unexpected name=Error');
    expect(unexpectedLog).not.toContain(fcmSecret);
    expect(unexpectedLog).not.toContain('FAKE_FIREBASE_ID_TOKEN_SECRET');

    // Rotated token failing transiently preserves token for retry and omits it from logs
    mockRegisterPushTokenIfPermitted.mockResolvedValueOnce({
      registered: false,
      reason: `http-502-${fcmSecret}`,
      status: 502,
      errorKind: 'transient',
      retryInMs: 20_000,
    });
    act(() => {
      mockTokenListener?.({ data: fcmSecret });
    });
    await flushMicrotasks();
    const rotLog = String(warnSpy.mock.calls[1][0]);
    expect(rotLog).not.toContain('SECRET_DEVICE_TOKEN');
    expect(mockRegisterPushTokenIfPermitted.mock.calls[1][0].overrideToken).toBe(fcmSecret);

    // Unmount cancels timer and removes listeners
    act(() => renderer.unmount());
    expect(mockAppStateRemove).toHaveBeenCalledTimes(1);
    expect(mockTokenRemove).toHaveBeenCalledTimes(1);
    expect(mockResponseRemove).toHaveBeenCalledTimes(1);

    // Advancing past scheduled retry delay does not call register again
    act(() => {
      jest.advanceTimersByTime(60_000);
    });
    await flushMicrotasks();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(2);
  });

  test('triggers immediate retry after resuming from background once backoff deadline has elapsed', async () => {
    mockRegisterPushTokenIfPermitted
      .mockResolvedValueOnce({
        registered: false,
        reason: 'network-error',
        errorKind: 'transient',
        retryInMs: 15_000,
      })
      .mockResolvedValueOnce({ registered: true, reason: 'registered' });

    const renderer = mount();
    await flushMicrotasks();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(1);

    act(() => {
      appStateListener?.('background');
      jest.advanceTimersByTime(20_000);
    });
    await flushMicrotasks();
    // No timer fired while backgrounded
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(1);

    act(() => {
      appStateListener?.('active');
    });
    await flushMicrotasks();
    expect(mockRegisterPushTokenIfPermitted).toHaveBeenCalledTimes(2);

    act(() => renderer.unmount());
  });
});
