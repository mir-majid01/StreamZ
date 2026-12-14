import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export const ANNOUNCEMENT_CHANNEL_ID = 'streamz-announcements';
const REGISTRATION_CACHE_KEY = 'streamz.fcmRegistration.v1';
const REGISTRATION_TTL_MS = 7 * 24 * 3_600_000;

export type NotificationTarget =
  | { kind: 'update' }
  | { kind: 'detail'; tmdbId: number; mediaType: 'movie' | 'tv' }
  | { kind: 'stack'; screen: 'Downloads' | 'WatchHistory' | 'Search' | 'MyList' }
  | { kind: 'tab'; tab: 'Home' | 'Live' | 'Settings' };

interface CachedRegistration {
  uid: string;
  token: string;
  workerUrl: string;
  registeredAt: number;
}

export interface RegisterPushDeps {
  getPermissionsAsync?: () => Promise<{ granted?: boolean; status?: string }>;
  getDevicePushTokenAsync?: () => Promise<{ type?: string; data?: unknown }>;
  storageGet?: (key: string) => Promise<string | null>;
  storageSet?: (key: string, value: string) => Promise<void>;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
  platform?: string;
}

export interface RegisterPushOptions {
  uid: string | null | undefined;
  workerUrl: string;
  getIdToken: () => Promise<string | null>;
  appVersion?: string;
  overrideToken?: string;
  deps?: RegisterPushDeps;
}

let handlerConfigured = false;
let channelReady = false;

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
  overrideToken,
  deps = {},
}: RegisterPushOptions): Promise<{ registered: boolean; reason: string }> => {
  const cleanWorker = workerUrl.trim().replace(/\/+$/, '');
  const platform = deps.platform ?? Platform.OS;
  if (!uid) return { registered: false, reason: 'signed-out' };
  if (!cleanWorker) return { registered: false, reason: 'worker-unconfigured' };
  if (platform === 'web') return { registered: false, reason: 'unsupported-platform' };

  const getPermissionsAsync = deps.getPermissionsAsync ?? Notifications.getPermissionsAsync;
  const getDevicePushTokenAsync =
    deps.getDevicePushTokenAsync ?? Notifications.getDevicePushTokenAsync;
  const storageGet = deps.storageGet ?? ((k) => AsyncStorage.getItem(k));
  const storageSet = deps.storageSet ?? ((k, v) => AsyncStorage.setItem(k, v));
  const fetchFn = deps.fetchFn ?? fetch;
  const nowMs = (deps.nowMs ?? Date.now)();

  const perms = await getPermissionsAsync().catch(() => null);
  if (!perms || (!perms.granted && perms.status !== 'granted')) {
    return { registered: false, reason: 'permission-denied' };
  }

  let token = overrideToken?.trim() ?? '';
  if (!token) {
    const pushToken = await getDevicePushTokenAsync().catch(() => null);
    if (!pushToken || typeof pushToken.data !== 'string' || !pushToken.data.trim()) {
      return { registered: false, reason: 'token-unavailable' };
    }
    token = pushToken.data.trim();
  }

  try {
    const rawCache = await storageGet(REGISTRATION_CACHE_KEY);
    if (rawCache) {
      const cached = JSON.parse(rawCache) as Partial<CachedRegistration>;
      if (
        cached.uid === uid &&
        cached.token === token &&
        cached.workerUrl === cleanWorker &&
        typeof cached.registeredAt === 'number' &&
        nowMs - cached.registeredAt < REGISTRATION_TTL_MS
      ) {
        return { registered: false, reason: 'cached' };
      }
    }
  } catch {
    /* corrupt cache refreshes cleanly */
  }

  const idToken = await getIdToken().catch(() => null);
  if (!idToken) return { registered: false, reason: 'no-id-token' };

  const res = await fetchFn(`${cleanWorker}/devices/register`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      token,
      topic: 'streamz-users',
      platform,
      ...(appVersion ? { appVersion } : {}),
    }),
  });
  if (!res.ok) {
    return { registered: false, reason: `http-${res.status}` };
  }

  const nextCache: CachedRegistration = {
    uid,
    token,
    workerUrl: cleanWorker,
    registeredAt: nowMs,
  };
  await storageSet(REGISTRATION_CACHE_KEY, JSON.stringify(nextCache)).catch(() => undefined);
  return { registered: true, reason: 'registered' };
};

export const unregisterPushNotifications = async (opts: {
  workerUrl: string;
  getIdToken: () => Promise<string | null>;
  fetchFn?: typeof fetch;
  storageGet?: (key: string) => Promise<string | null>;
  storageRemove?: (key: string) => Promise<void>;
}): Promise<void> => {
  const cleanWorker = opts.workerUrl.trim().replace(/\/+$/, '');
  const fetchFn = opts.fetchFn ?? fetch;
  const storageGet = opts.storageGet ?? ((k) => AsyncStorage.getItem(k));
  const storageRemove = opts.storageRemove ?? ((k) => AsyncStorage.removeItem(k));
  try {
    const raw = await storageGet(REGISTRATION_CACHE_KEY);
    const cached = raw ? (JSON.parse(raw) as Partial<CachedRegistration>) : null;
    if (cached?.token && cleanWorker) {
      const idToken = await opts.getIdToken().catch(() => null);
      if (idToken) {
        await fetchFn(`${cleanWorker}/devices/unregister`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ token: cached.token }),
        }).catch(() => undefined);
      }
    }
  } catch {
    // Best-effort cleanup on sign-out.
  } finally {
    await storageRemove(REGISTRATION_CACHE_KEY).catch(() => undefined);
  }
};
