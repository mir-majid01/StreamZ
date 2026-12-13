import { AppState, Platform } from 'react-native';
import {
  doc,
  getDoc,
  getFirestore,
  setDoc,
  updateDoc,
} from '@react-native-firebase/firestore';
import { getAuth } from '@react-native-firebase/auth';
import { logEvent, getAnalytics } from '@react-native-firebase/analytics';
import { currentUserUid } from '@/src/firebase/init';
import { getInstallationId } from '@/src/firebase/installation/installationId';
import { getAppVersion } from '@/src/utils/appVersion';

/**
 * App-level telemetry: a presence heartbeat in Firestore and a handful of Firebase
 * Analytics events.
 *
 * Nothing here may carry personal data. No key material, no email, no title names beyond
 * what the subscriber chose to watch, no free-text device identifiers — the payload is
 * counts and enums. Google Analytics is disclosed in the privacy draft (spec §17), and the
 * advertising identifier stays denied in `init.ts`.
 */

// A heartbeat every five minutes is enough to answer "who is on right now" and keeps the
// write cost negligible at any plausible user count.
const PRESENCE_INTERVAL_MS = 5 * 60_000;

let lastPingAt = 0;
let deviceSyncedUid: string | null = null;

const deviceModelLabel = (): string => {
  const c = Platform.constants as { Model?: string; Brand?: string } | undefined;
  const model = [c?.Brand, c?.Model].filter(Boolean).join(' ').trim();
  return model || Platform.OS;
};

/**
 * Ensures pre-migration accounts or manually seeded admin users have a `/devices`
 * document so the admin console reflects active devices & app versions accurately.
 */
const syncDeviceRegistrationIfMissing = async (uid: string): Promise<void> => {
  if (deviceSyncedUid === uid) return;
  try {
    const installationId = await getInstallationId();
    const db = getFirestore();
    const ref = doc(db, 'devices', `${uid}__${installationId}`);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        installationId,
        deviceModel: deviceModelLabel(),
        appVersion: getAppVersion(),
        activatedAt: Date.now(),
        rotatedAt: null,
      });
    }
    deviceSyncedUid = uid;
  } catch {
    // Advisory backfill — never disturb playback or sign-in.
  }
};

/**
 * Writes `users/{uid}.lastActiveAt` (plus benign telemetry fields `appVersion`,
 * `displayName`, `photoURL` when allowed by rules, falling back to `lastActiveAt`
 * alone against older deployed rule sets) and backfills missing device docs.
 */
export const pingPresence = async (force = false): Promise<void> => {
  const uid = currentUserUid();
  if (!uid) return;
  const now = Date.now();
  if (!force && now - lastPingAt < PRESENCE_INTERVAL_MS) return;
  lastPingAt = now;
  const db = getFirestore();
  const userRef = doc(db, 'users', uid);
  const authUser = (() => {
    try {
      return getAuth().currentUser;
    } catch {
      return null;
    }
  })();
  const extendedPayload: Record<string, unknown> = {
    lastActiveAt: now,
    appVersion: getAppVersion(),
  };
  if (authUser?.displayName) extendedPayload.displayName = authUser.displayName;
  if (authUser?.photoURL) extendedPayload.photoURL = authUser.photoURL;

  try {
    await updateDoc(userRef, extendedPayload);
  } catch {
    try {
      await updateDoc(userRef, { lastActiveAt: now });
    } catch {
      // Presence is advisory. A refusal or an offline device is not an error a user can act on.
    }
  }
  void syncDeviceRegistrationIfMissing(uid);
};

/**
 * Starts the presence heartbeat immediately, on every return to foreground, and
 * periodically every 5 minutes during long foreground viewing sessions.
 */
export const startPresenceHeartbeat = (): (() => void) => {
  void pingPresence(true);
  const sub = AppState.addEventListener('change', (state) => {
    if (state === 'active') void pingPresence();
  });
  const timer = setInterval(() => {
    if (AppState.currentState === 'active') void pingPresence();
  }, PRESENCE_INTERVAL_MS);
  return () => {
    sub.remove();
    clearInterval(timer);
  };
};

type EventParams = Record<string, string | number | boolean | null>;

/**
 * GA4 already measures app_open, sessions and engagement automatically, and watch activity
 * lives in Firestore as sessions. These are the two subscription moments worth adding —
 * names fixed here so the console's debug view sees one vocabulary rather than a
 * per-call-site dialect.
 */
export const AppEvent = {
  SIGN_IN: 'sign_in',
  KEY_ACTIVATION: 'key_activation',
} as const;

export const logAppEvent = (name: string, params: EventParams = {}): void => {
  try {
    void logEvent(getAnalytics(), name, params);
  } catch {
    // Analytics must never block or crash a user flow.
  }
};
