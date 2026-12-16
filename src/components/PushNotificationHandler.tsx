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
  // Read the live route through a ref so `executeTarget` — and therefore the
  // notification-response subscription below — keeps one identity across every
  // navigation. Depending on `routeName` tore down and re-registered the native
  // listener (and re-queried the last response) on each Main <-> Search step.
  const routeNameRef = useRef(routeName);
  routeNameRef.current = routeName;

  const registerNow = useCallback(
    (overrideToken?: string) => {
      if (!NOTIFICATIONS_CONFIG.enabled || !user?.uid) return;
      void registerPushTokenIfPermitted({
        uid: user.uid,
        workerUrl: NOTIFICATIONS_CONFIG.workerUrl,
        appVersion: getAppVersion(),
        overrideToken,
        getIdToken: async () => (await getAuth().currentUser?.getIdToken()) ?? null,
      }).catch(() => undefined);
    },
    [user?.uid],
  );

  useEffect(() => {
    configureForegroundPushHandler();
    void ensureAnnouncementChannel();
  }, []);

  useEffect(() => {
    registerNow();
    if (!NOTIFICATIONS_CONFIG.enabled || !user?.uid) return;

    const appSub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') registerNow();
    });
    const tokenSub = Notifications.addPushTokenListener((pushToken) => {
      if (typeof pushToken.data === 'string' && pushToken.data.trim()) {
        registerNow(pushToken.data.trim());
      }
    });
    return () => {
      appSub.remove();
      tokenSub.remove();
    };
  }, [registerNow, user?.uid]);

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
