import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  doc,
  getDoc,
  getFirestore,
  onSnapshot,
  type FirebaseFirestoreTypes,
} from '@react-native-firebase/firestore';
import { ensureFirebase } from '@/src/firebase/init';
import {
  parseMaintenancePolicy,
  type MaintenancePolicy,
  type MaintenanceRead,
} from '@/src/utils/maintenancePolicy';

/**
 * The service-wide availability notice lives beside the release policy rather than inside
 * `config/app`, because it has to be readable **before** sign-in: a device parked on the login
 * screen, or one whose session has not been restored yet, is still a device the operator meant
 * to hold. Rules grant an unconditional read of `maintenancePolicy/latest` and nothing else in
 * that collection, matching the `releasePolicy/latest` precedent.
 */
export const MAINTENANCE_COLLECTION = 'maintenancePolicy';
export const MAINTENANCE_DOCUMENT = 'latest';

/**
 * The last notice this device successfully parsed. It exists for one narrow case: a notice that
 * is in force when the device goes offline. Without it, closing the app and reopening it on a
 * plane would put the user straight back inside — because an unreadable document is `unknown`,
 * and `unknown` deliberately never blocks. Only an `unreachable` read may consult it; a refusal,
 * a missing document or a malformed one never does, and never overwrites it.
 */
const MAINTENANCE_CACHE_KEY = 'streamz.maintenancePolicy.v1';

/** A hung read must not park boot behind the splash; the notice is one small document. */
const MAINTENANCE_TIMEOUT_MS = 6000;

/**
 * Turn a thrown Firestore error into an outcome. `permission-denied` is kept apart from "there
 * is no notice": a rule that started refusing is an operator problem, and reporting it as an
 * all-clear would hide it. Neither one blocks on its own.
 */
export const classifyMaintenanceError = (error: unknown): MaintenanceRead => {
  const code = (error as { code?: unknown } | null)?.code;
  return {
    outcome: code === 'permission-denied' ? 'forbidden' : 'unreachable',
    policy: null,
  };
};

const withTimeout = async <T,>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('maintenance-read-timeout')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** The modular SDK exposes a server-forced read under one of these names. */
type ServerRead = (
  ref: FirebaseFirestoreTypes.DocumentReference,
) => Promise<FirebaseFirestoreTypes.DocumentSnapshot>;

const serverRead = async (
  ref: FirebaseFirestoreTypes.DocumentReference,
): Promise<FirebaseFirestoreTypes.DocumentSnapshot> => {
  const mod = (await import('@react-native-firebase/firestore')) as unknown as Record<
    string,
    unknown
  >;
  const forced = mod.getDocFromServer as ServerRead | undefined;
  // `getDocFromServer` is what makes "Check again" honest: the cached copy is exactly the one
  // that may be wrong when a notice has been lifted. When the API is absent the plain read still
  // re-subscribes, so the outcome is merely slower, never wrong in the other direction.
  return forced ? forced(ref) : getDoc(ref);
};

const saveCachedPolicy = async (policy: MaintenancePolicy): Promise<void> => {
  try {
    await AsyncStorage.setItem(MAINTENANCE_CACHE_KEY, JSON.stringify(policy));
  } catch {
    /* a device with a full store simply reads again next launch */
  }
};

const loadCachedPolicy = async (): Promise<MaintenancePolicy | null> => {
  try {
    const raw = await AsyncStorage.getItem(MAINTENANCE_CACHE_KEY);
    if (!raw) return null;
    return parseMaintenancePolicy(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
};

/**
 * Read the notice. `force` is the "Check again" path: it goes to the server so a lifted notice
 * clears immediately instead of waiting for the local cache to age out.
 *
 * A successful read is cached; an `unreachable` read may fall back to that cache, because a
 * device that already knows the service is closed must keep believing it while offline. Every
 * other outcome is reported as itself and never borrows a cached answer.
 */
export const readMaintenancePolicy = async (
  options: { force?: boolean } = {},
): Promise<MaintenanceRead> => {
  if (!ensureFirebase()) {
    const cached = await loadCachedPolicy();
    return cached ? { outcome: 'ok', policy: cached } : { outcome: 'unreachable', policy: null };
  }

  let snap: FirebaseFirestoreTypes.DocumentSnapshot;
  try {
    const ref = doc(getFirestore(), MAINTENANCE_COLLECTION, MAINTENANCE_DOCUMENT);
    snap = await withTimeout(
      options.force ? serverRead(ref) : getDoc(ref),
      MAINTENANCE_TIMEOUT_MS,
    );
  } catch (error) {
    const classified = classifyMaintenanceError(error);
    if (classified.outcome !== 'unreachable') return classified;
    const cached = await loadCachedPolicy();
    return cached ? { outcome: 'ok', policy: cached } : classified;
  }

  if (!snap.exists()) return { outcome: 'missing', policy: null };
  const policy = parseMaintenancePolicy(snap.data() as Record<string, unknown>);
  if (!policy) return { outcome: 'malformed', policy: null };
  await saveCachedPolicy(policy);
  return { outcome: 'ok', policy };
};

/**
 * Keeps the gate's copy of the notice current while the app is open, so switching it on lands on
 * devices that are already signed in instead of waiting for their next cold start. A listener
 * rather than a poll: the document is public and tiny, and the operator's expectation is that
 * flipping the switch closes the app now, not within a minute.
 *
 * Errors are reported through `onError` as an outcome instead of being retried in a loop — a
 * device that cannot read the notice keeps running, and the cached value from the last good read
 * still applies.
 */
export const subscribeMaintenancePolicy = (
  onRead: (read: MaintenanceRead) => void,
  onError: (read: MaintenanceRead) => void,
): (() => void) => {
  if (!ensureFirebase()) {
    onError({ outcome: 'unreachable', policy: null });
    return () => undefined;
  }
  return onSnapshot(
    doc(getFirestore(), MAINTENANCE_COLLECTION, MAINTENANCE_DOCUMENT),
    (snap) => {
      if (!snap.exists()) {
        onRead({ outcome: 'missing', policy: null });
        return;
      }
      const policy = parseMaintenancePolicy(snap.data() as Record<string, unknown>);
      if (policy) void saveCachedPolicy(policy);
      onRead(policy ? { outcome: 'ok', policy } : { outcome: 'malformed', policy: null });
    },
    (error) => onError(classifyMaintenanceError(error)),
  );
};
