import { useCallback, useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { getAuth } from '@react-native-firebase/auth';
import * as Notifications from 'expo-notifications';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { NOTIFICATIONS_CONFIG } from '@/src/config/env';
import { useSession } from '@/src/firebase/auth/SessionProvider';
import type { RootStackParamList } from '@/src/navigation/types';
import type { MediaItem } from '@/src/types';
import {
  configureForegroundPushHandler,
  ensureAnnouncementChannel,
  parseNotificationTarget,
  registerPushTokenIfPermitted,
  type NotificationTarget,
} from '@/src/services/PushNotificationService';
import { TMDBService } from '@/src/services/TMDBService';
import { getAppVersion } from '@/src/utils/appVersion';
import { requestForcedUpdateCheck } from '@/src/utils/updateCheckBus';

interface Props {
  routeName: string | undefined;
}

type RegistrationTrigger = 'mount' | 'resume' | 'token' | 'timer';

const KNOWN_REASON_RE =
  /^(?:registered|cached|stale-session|signed-out|worker-unconfigured|unsupported-platform|permission-denied|token-unavailable|no-id-token|timeout|network-error|http-\d{3})$/;

const sanitizeReason = (value: string | undefined): string =>
  value && KNOWN_REASON_RE.test(value) ? value : 'unknown';

const sanitizeErrorName = (err: unknown): string => {
  if (!(err instanceof Error)) return 'Error';
  return /^(?:Error|TypeError|RangeError|AbortError|SyntaxError|ReferenceError)$/.test(err.name)
    ? err.name
    : 'Error';
};

/**
 * Registers the device FCM token with the StreamZ notifications worker once
 * signed in, and handles notification taps only after the session gate grants
 * entry so pushes can never bypass login or subscription checks.
 */
export const PushNotificationHandler = ({ routeName }: Props) => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { user, decision } = useSession();
  const pendingRef = useRef<NotificationTarget | null>(null);
  const handledIdRef = useRef<string | null>(null);
  const activeRef = useRef(true);
  const sessionGenRef = useRef(0);
  const currentUidRef = useRef<string | undefined>(user?.uid);
  currentUidRef.current = user?.uid;
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextRetryAtRef = useRef<number | null>(null);
  const pendingTokenRef = useRef<string | undefined>(undefined);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState ?? 'active');
  const loggedPermissionDeniedRef = useRef(false);
  const loggedTerminalKeyRef = useRef<string | null>(null);
  // Read the live route through a ref so `executeTarget` — and therefore the
  // notification-response subscription below — keeps one identity across every
  // navigation. Depending on `routeName` tore down and re-registered the native
  // listener (and re-queried the last response) on each Main <-> Search step.
  const routeNameRef = useRef(routeName);
  routeNameRef.current = routeName;

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const resetSessionRetryState = useCallback(() => {
    clearRetryTimer();
    nextRetryAtRef.current = null;
    pendingTokenRef.current = undefined;
    loggedPermissionDeniedRef.current = false;
    loggedTerminalKeyRef.current = null;
  }, [clearRetryTimer]);

  const registerNowRef = useRef<
    (overrideToken?: string, trigger?: RegistrationTrigger) => void
  >(() => undefined);

  const scheduleRetry = useCallback(
    (delayMs: number, attemptGen: number, attemptUid: string) => {
      if (
        !activeRef.current ||
        sessionGenRef.current !== attemptGen ||
        currentUidRef.current !== attemptUid
      ) {
        return;
      }
      const safeDelay = Math.max(0, Math.round(delayMs));
      nextRetryAtRef.current = Date.now() + safeDelay;
      if (appStateRef.current === 'background' || appStateRef.current === 'inactive') {
        clearRetryTimer();
        return;
      }
      clearRetryTimer();
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        if (
          !activeRef.current ||
          sessionGenRef.current !== attemptGen ||
          currentUidRef.current !== attemptUid
        ) {
          return;
        }
        if (appStateRef.current === 'background' || appStateRef.current === 'inactive') {
          return;
        }
        registerNowRef.current(undefined, 'timer');
      }, safeDelay);
    },
    [clearRetryTimer],
  );

  const registerNow = useCallback(
    (overrideToken?: string, trigger: RegistrationTrigger = 'mount') => {
      const attemptUid = user?.uid;
      if (!NOTIFICATIONS_CONFIG.enabled || !attemptUid) return;

      const trimmedOverride = overrideToken?.trim();
      if (trimmedOverride && trimmedOverride !== pendingTokenRef.current) {
        pendingTokenRef.current = trimmedOverride;
        loggedTerminalKeyRef.current = null;
        nextRetryAtRef.current = null;
        clearRetryTimer();
      }

      // On foreground resume, honor the active N2 backoff deadline instead of
      // re-firing immediately on every AppState transition.
      if (trigger === 'resume' && !trimmedOverride && nextRetryAtRef.current !== null) {
        const remaining = nextRetryAtRef.current - Date.now();
        if (remaining > 0) {
          if (retryTimerRef.current === null) {
            scheduleRetry(remaining, sessionGenRef.current, attemptUid);
          }
          return;
        }
      }

      const attemptGen = sessionGenRef.current;
      const effectiveToken = trimmedOverride || pendingTokenRef.current;
      const isStillCurrent = () =>
        activeRef.current &&
        sessionGenRef.current === attemptGen &&
        currentUidRef.current === attemptUid;

      void registerPushTokenIfPermitted({
        uid: attemptUid,
        workerUrl: NOTIFICATIONS_CONFIG.workerUrl,
        appVersion: getAppVersion(),
        overrideToken: effectiveToken,
        isStillCurrent,
        getIdToken: async (forceRefresh) => {
          const current = getAuth().currentUser;
          if (!current || current.uid !== attemptUid) return null;
          return (await current.getIdToken(Boolean(forceRefresh))) ?? null;
        },
      })
        .then((result) => {
          if (!isStillCurrent()) return;
          if (result.registered || result.reason === 'cached') {
            resetSessionRetryState();
            return;
          }
          if (result.reason === 'stale-session') {
            return;
          }
          if (result.reason === 'permission-denied') {
            clearRetryTimer();
            nextRetryAtRef.current = null;
            if (!loggedPermissionDeniedRef.current) {
              loggedPermissionDeniedRef.current = true;
              console.info(
                '[push] registration skipped category=terminal reason=permission-denied',
              );
            }
            return;
          }

          const safeReason = sanitizeReason(result.reason);
          const safeStatus = result.status !== undefined ? String(result.status) : 'none';
          const safeCategory = result.errorKind === 'terminal' ? 'terminal' : 'transient';

          if (result.errorKind === 'terminal') {
            clearRetryTimer();
            nextRetryAtRef.current = null;
            const logKey = `${safeReason}:${safeStatus}`;
            if (loggedTerminalKeyRef.current !== logKey) {
              loggedTerminalKeyRef.current = logKey;
              console.warn(
                `[push] registration failed category=terminal reason=${safeReason} status=${safeStatus} skipped=${Boolean(result.skippedByBackoff)}`,
              );
            }
            return;
          }

          if (
            result.errorKind === 'transient' &&
            typeof result.retryInMs === 'number' &&
            Number.isFinite(result.retryInMs) &&
            result.retryInMs > 0
          ) {
            if (!result.skippedByBackoff) {
              console.warn(
                `[push] registration failed category=transient reason=${safeReason} status=${safeStatus} retryInMs=${Math.round(result.retryInMs)}`,
              );
            }
            scheduleRetry(result.retryInMs, attemptGen, attemptUid);
            return;
          }

          if (!result.skippedByBackoff) {
            console.warn(
              `[push] registration failed category=${safeCategory} reason=${safeReason} status=${safeStatus}`,
            );
          }
        })
        .catch((err: unknown) => {
          if (!isStillCurrent()) return;
          const errName = sanitizeErrorName(err);
          console.warn(`[push] registration failed category=unexpected name=${errName}`);
        });
    },
    [clearRetryTimer, resetSessionRetryState, scheduleRetry, user?.uid],
  );
  registerNowRef.current = registerNow;

  useEffect(() => {
    activeRef.current = true;
    configureForegroundPushHandler();
    void ensureAnnouncementChannel();
    return () => {
      activeRef.current = false;
      sessionGenRef.current += 1;
      clearRetryTimer();
    };
  }, [clearRetryTimer]);

  useEffect(() => {
    sessionGenRef.current += 1;
    resetSessionRetryState();
    if (!NOTIFICATIONS_CONFIG.enabled || !user?.uid) return;

    registerNow(undefined, 'mount');

    const appSub = AppState.addEventListener('change', (state: AppStateStatus) => {
      const prevState = appStateRef.current;
      appStateRef.current = state;
      if (state === 'active') {
        if (prevState !== 'active') {
          registerNow(undefined, 'resume');
        }
      } else {
        clearRetryTimer();
      }
    });
    const tokenSub = Notifications.addPushTokenListener((pushToken) => {
      if (typeof pushToken.data === 'string' && pushToken.data.trim()) {
        registerNow(pushToken.data.trim(), 'token');
      }
    });
    return () => {
      sessionGenRef.current += 1;
      clearRetryTimer();
      appSub.remove();
      tokenSub.remove();
    };
  }, [clearRetryTimer, registerNow, resetSessionRetryState, user?.uid]);

  const executeTarget = useCallback(
    async (target: NotificationTarget) => {
      const currentRouteName = routeNameRef.current;
      const authorized = decision === 'ready' || decision === 'offlineCached';
      if (!authorized || !currentRouteName || currentRouteName === 'Splash') {
        pendingRef.current = target;
        return;
      }
      pendingRef.current = null;

      if (target.kind === 'update') {
        requestForcedUpdateCheck();
        return;
      }
      if (target.kind === 'stack') {
        navigation.navigate(target.screen);
        return;
      }
      if (target.kind === 'tab') {
        (navigation as { navigate: (name: string, params?: unknown) => void }).navigate('Main', {
          screen: target.tab,
        });
        return;
      }
      if (target.kind === 'detail') {
        try {
          const mediaItem: MediaItem =
            target.mediaType === 'tv'
              ? { ...(await TMDBService.getTVShowDetails(target.tmdbId)), media_type: 'tv' }
              : { ...(await TMDBService.getMovieDetails(target.tmdbId)), media_type: 'movie' };
          navigation.navigate('Detail', { item: mediaItem });
        } catch {
          /* ignore unreachable title details on cold notification tap */
        }
      }
    },
    [decision, navigation],
  );

  useEffect(() => {
    const consumeResponse = (response: Notifications.NotificationResponse | null) => {
      if (!response) return;
      const id = response.notification.request.identifier;
      if (handledIdRef.current === id) return;
      const data = response.notification.request.content.data as
        | Record<string, unknown>
        | undefined;
      const target = parseNotificationTarget(data);
      if (!target) return;
      handledIdRef.current = id;
      void executeTarget(target);
    };

    void Notifications.getLastNotificationResponseAsync()
      .then(consumeResponse)
      .catch(() => undefined);

    const sub = Notifications.addNotificationResponseReceivedListener(consumeResponse);
    return () => sub.remove();
  }, [executeTarget]);

  useEffect(() => {
    if (pendingRef.current) void executeTarget(pendingRef.current);
  }, [executeTarget, routeName]);

  return null;
};
