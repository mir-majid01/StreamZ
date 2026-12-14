import { doc, getDoc, getFirestore, runTransaction } from '@react-native-firebase/firestore';
import { getAuth } from '@react-native-firebase/auth';
import { modelName } from 'expo-device';
import { currentUserUid, ensureFirebase } from '@/src/firebase/init';
import { getInstallationId } from '@/src/firebase/installation/installationId';
import { normalizeKeyBody } from '@/src/firebase/subscriptions/keyFormat';
import { saveActivationKey } from '@/src/firebase/subscriptions/savedKey';
import { keyDocId } from '@/src/firebase/subscriptions/keyHash';
import { sha256Hex } from '@/src/firebase/subscriptions/digests';
import {
  fetchNetworkTimeMs,
  trustedNowSyncMs,
  resolveTrustedNowMs,
  recordClockAnchor,
} from '@/src/firebase/subscriptions/trustedClock';
import { getMonotonicUptimeMs } from '@/src/utils/apkIntegrity';
import { getAppVersion } from '@/src/utils/appVersion';
import {
  CONFIG_DEFAULTS,
  DAY_MS,
  type AccessResult,
  type AccessStatus,
  type ActivateCode,
  type ActivateResult,
  type AppConfigDoc,
  type DeviceDoc,
  type ExpiryOwner,
} from '@/src/firebase/models';
import {
  isRulesRefusalError,
  isTransportFailureText,
} from '@/src/firebase/subscriptions/keyOutcome';

/**
 * There is no Cloud Functions tier — the project is on the free Spark plan — so the client
 * talks to Firestore directly and security rules are the only authority. That is why these
 * two functions read narrowly (one user document; one transaction on one key document
 * addressed by hash) and why every invariant the abandoned `activateKey` callable enforced
 * in code now has a counterpart in firestore.rules.
 */

/** Thrown when Firestore could not be reached. The gate maps this onto offline grace. */
export class TransportError extends Error {
  readonly code = 'unavailable';
  constructor(message = 'transport') {
    super(message);
    this.name = 'TransportError';
  }
}

// A hung read would otherwise leave the gate on `bootstrapping` behind a blank splash.
// The code is deliberately `deadline-exceeded` so it classifies as transport.
const VALIDATE_TIMEOUT_MS = 10_000;
const ACTIVATE_TIMEOUT_MS = 15_000;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TransportError('deadline-exceeded')), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * The classification itself lives in `keyOutcome.ts`, next to the sentences it produces, so a
 * screen cannot reach a different answer than the mapping does. These two names stay here
 * because callers already read them as properties of the access layer.
 *
 * `isRulesRefusal` distinguishes "the rules refused this write" from "the network was down".
 * The two need different copy: a refusal will fail identically on the next attempt, while a
 * transport error is worth retrying — and neither one is ever evidence that a key is invalid.
 */
export const isRulesRefusal = isRulesRefusalError;

/**
 * `permission-denied` is a rules verdict and must surface as itself: folding it into the
 * transport bucket would hand offline grace to someone the rules just refused.
 */
export function isFirestoreTransportFailure(e: unknown): boolean {
  if (e instanceof TransportError) return true;
  return isTransportFailureText(e);
}

const verdict = (
  status: AccessStatus,
  expiresAt: number | null,
  expiryOwner: ExpiryOwner = 'unknown',
  serverTimeMs: number = trustedNowSyncMs(),
): AccessResult => ({
  status,
  expiresAt,
  serverTimeMs,
  // Only a verdict that names an instant can name whose instant it was.
  expiryOwner: expiresAt === null ? 'unknown' : expiryOwner,
});

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const maybeNum = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const deviceDocId = (uid: string, installationId: string): string => `${uid}__${installationId}`;

/**
 * A refusal grants no access, so it carries no term length. It also carries no expiry, with one
 * exception handled at the call site: `EXPIRED` reports the expiry the key document stated,
 * because that timestamp is the observation the refusal was made from, not a value the client
 * decided.
 */
const refused = (code: ActivateCode): ActivateResult => ({
  code,
  expiresAt: null,
  durationDays: null,
  durationMs: null,
});

const deviceRecord = (
  uid: string,
  installationId: string,
  activatedAt: number,
  rotatedAt: number | null,
): DeviceDoc => ({
  uid,
  installationId,
  deviceModel: modelName ?? 'Android device',
  appVersion: getAppVersion(),
  activatedAt,
  rotatedAt,
});

/**
 * The user's own document plus the key it points at. The key is read too because it is the
 * surface an admin's revoke/expire actually lands on — with nothing running on a schedule,
 * nothing copies that verdict onto the user document, and a revoked subscriber would
 * otherwise sit comfortably inside its offline grace forever.
 */
export async function validate(): Promise<AccessResult> {
  if (!ensureFirebase()) throw new TransportError('firebase-unconfigured');
  const uid = currentUserUid();
  // SessionProvider only calls this once an auth uid exists; a caller without one is a
  // bug, and 'error' is the one status that cannot be mistaken for a subscription state.
  if (!uid) return verdict('error', null);
  const db = getFirestore();

  try {
    const [userSnap, netNow] = await Promise.all([
      withTimeout(getDoc(doc(db, 'users', uid)), VALIDATE_TIMEOUT_MS),
      fetchNetworkTimeMs(1500),
    ]);
    const nowMs = resolveTrustedNowMs(
      Date.now(),
      netNow,
      null,
      getMonotonicUptimeMs(),
    );
    recordClockAnchor(nowMs, getMonotonicUptimeMs());
    // Rules do not reveal whether a document exists, so "absent" covers both the account
    // that has never activated and a document this caller may not read. Both mean: no
    // subscription on this account.
    if (!userSnap.exists()) return verdict('needsKey', null, 'unknown', nowMs);
    const user = asRecord(userSnap.data());
    const status = String(user.status ?? 'active');
    if (status === 'suspended') return verdict('suspended', null, 'unknown', nowMs);
    if (status === 'disabled') return verdict('disabled', null, 'unknown', nowMs);

    const subscriptionId = typeof user.subscriptionId === 'string' ? user.subscriptionId : null;
    const userExpiry = num(user.expiresAt, 0);
    if (!subscriptionId || userExpiry <= 0) return verdict('needsKey', null, 'unknown', nowMs);

    const installationId = await getInstallationId();
    const boundInstallationId =
      typeof user.installationId === 'string' && user.installationId.length > 0
        ? user.installationId
        : null;

    const keySnap = await withTimeout(
      getDoc(doc(db, 'subscriptionKeys', subscriptionId)),
      VALIDATE_TIMEOUT_MS,
    );
    if (!keySnap.exists()) {
      // Fail closed when the backing key document is missing or unreadable:
      // already-expired accounts still report 'expired', while unexpired
      // accounts pointing to a missing key are treated as 'revoked'.
      return userExpiry <= nowMs
        ? verdict('expired', userExpiry, 'account', nowMs)
        : verdict('revoked', null, 'unknown', nowMs);
    }
    const key = asRecord(keySnap.data());
    const keyStatus = String(key.status ?? '').toUpperCase();
    const keyExpiry = maybeNum(key.expiresAt);
    if (keyStatus === 'REVOKED') return verdict('revoked', null, 'unknown', nowMs);
    if (keyStatus === 'EXPIRED') {
      return verdict('expired', keyExpiry, keyExpiry === null ? 'unknown' : 'key', nowMs);
    }

    if (keyStatus !== 'ACTIVE' || keyExpiry === null || keyExpiry <= 0) {
      return verdict('needsKey', null, 'unknown', nowMs);
    }
    const effective = Math.min(userExpiry, keyExpiry);
    const owner: ExpiryOwner =
      keyExpiry < userExpiry ? 'key' : userExpiry < keyExpiry ? 'account' : 'both';
    // Resolve expiry before checking installation binding so an expired account from a prior
    // install sees "Subscription Expired" (with renewal / free key actions) instead of a dead end.
    if (effective <= nowMs) {
      return verdict('expired', effective, owner, nowMs);
    }

    // Enforce device binding while `users/{uid}.installationId` is set. When staff clears it
    // via Reset Device Binding (including older admin-z-app builds that only cleared the user
    // doc), let the owning account back in without stranding them on the old key binding.
    const keyInstallationId =
      typeof key.installationId === 'string' && key.installationId.length > 0
        ? key.installationId
        : null;
    if (boundInstallationId) {
      if (boundInstallationId !== installationId) {
        return verdict('installationCeiling', null, 'unknown', nowMs);
      }
      if (keyInstallationId && keyInstallationId !== installationId) {
        return verdict('installationCeiling', null, 'unknown', nowMs);
      }
    }

    return verdict('authorized', effective, owner, nowMs);
  } catch (e) {
    if (isFirestoreTransportFailure(e)) throw new TransportError('transport');
    throw e;
  }
}

export async function activate(rawKey: string): Promise<ActivateResult> {
  const body = normalizeKeyBody(rawKey);
  if (!body) return refused('NOT_FOUND');
  if (!ensureFirebase()) throw new TransportError('firebase-unconfigured');
  const uid = currentUserUid();
  if (!uid) return refused('UNAUTHENTICATED');
  const keyId = await keyDocId(body, sha256Hex);
  if (!keyId) return refused('NOT_FOUND');

  const installationId = await getInstallationId();
  const db = getFirestore();
  const profile = getAuth().currentUser;

  try {
    const result = await withTimeout(
      runTransaction<ActivateResult>(db, async (tx) => {
        const keyRef = doc(db, 'subscriptionKeys', keyId);
        const userRef = doc(db, 'users', uid);
        const keySnap = await tx.get(keyRef);
        if (!keySnap.exists()) return refused('NOT_FOUND');
        const key = asRecord(keySnap.data());

        const now = Date.now();
        const keyStatus = String(key.status ?? 'UNUSED').toUpperCase();
        const keyExpiry = maybeNum(key.expiresAt);
        // The admin owns these fields, and they are the only statement of how long the term
        // was meant to last — an already-owned key reports them unchanged from when it minted.
        const durationDays = Math.max(
          1,
          Math.floor(num(key.durationDays, CONFIG_DEFAULTS.keyDurationDays)),
        );
        // durationMs is authoritative; durationDays is its whole-day ceiling, and is all
        // keys minted before sub-day durations existed carry.
        const durationMs = maybeNum(key.durationMs) ?? durationDays * DAY_MS;
        if (keyStatus === 'REVOKED') return refused('REVOKED');
        if (keyStatus === 'EXPIRED' || (keyExpiry !== null && keyExpiry <= now)) {
          // The instant the key document itself stated, which is the fact this refusal rests
          // on and the only thing that lets a screen say "expired 3 days ago" instead of
          // "expired". Null when the document carried no timestamp — the caller must then fall
          // back to the plain sentence rather than borrow the account's expiry as the key's.
          return { code: 'EXPIRED', expiresAt: keyExpiry, durationDays: null, durationMs: null };
        }
        if (keyStatus === 'ACTIVE') {
          // `ALREADY_BOUND` is mapped but rarely reachable for an ordinary subscriber: the
          // rules only let a caller read a key that is UNUSED or already its own
          // (`allow get: ... resource.data.status == 'UNUSED' || resource.data.uid == request.auth.uid`),
          // so a key bound to somebody else refuses this very read and the call throws
          // `permission-denied` instead. That is deliberate — being able to tell "somebody
          // else holds this key" apart from "no such key" is an existence oracle over the
          // keyspace — so the screen reports the refusal as a check that could not be
          // completed, never as a claim about who owns the key.
          return key.uid === uid
            ? { code: 'ALREADY_OWNED', expiresAt: keyExpiry, durationDays, durationMs }
            : refused('ALREADY_BOUND');
        }

        // Read inside the transaction: the rotation ceiling must be decided against the
        // value this write is conditioned on, not a snapshot that may have moved.
        const userSnap = await tx.get(userRef);
        const existing = userSnap.exists() ? asRecord(userSnap.data()) : null;
        const boundTo = typeof existing?.installationId === 'string' ? existing.installationId : null;
        const rotating = boundTo !== null && boundTo !== installationId;
        const rotations = num(existing?.installationRotations, 0);
        // Mirror `rotationCeiling()` in firestore.rules exactly: the ceiling is the counter on
        // an existing config/app, and zero when that document is absent. Substituting the client
        // default here let the pre-check pass and the user-document write be refused, so the
        // user saw "the check couldn't be completed" instead of the real device-change limit.
        const configSnap = await tx.get(doc(db, 'config', 'app'));
        const config = configSnap.exists() ? asRecord(configSnap.data()) : {};
        const maxRotations = configSnap.exists() ? num(config.maxInstallationRotations, 0) : 0;
        if (rotating && rotations >= maxRotations) return refused('CEILING');

        // The record this installation already owns is history, and the rules let a device
        // change only `rotatedAt` on it. Re-stamping `activatedAt` here is what refused a
        // renewal: the devices write failed, and a transaction that fails one write commits
        // none of them, so the key was never bound. Read before the first write, because a
        // transaction may not read after it has written.
        const selfDeviceRef = doc(db, 'devices', deviceDocId(uid, installationId));
        const selfDevice = await tx.get(selfDeviceRef);
        // The installation being replaced may have no record at all: the binding can predate the
        // devices collection, have been seeded by hand in the admin app, or survive a data clear
        // that wiped SecureStore but not Firestore. The rules let a device create a record only
        // with `rotatedAt == null`, so stamping one here is refused — and one refused write
        // cancels the whole transaction, which is how a valid key came to fail activation.
        const oldDeviceRef = rotating ? doc(db, 'devices', deviceDocId(uid, boundTo!)) : null;
        const oldDevice = oldDeviceRef ? await tx.get(oldDeviceRef) : null;

        const expiresAt = now + durationMs;

        // Merge, never replace: keyHash, durationDays, createdAt and createdBy are
        // admin-owned, and the rules refuse a write that drops them.
        tx.set(keyRef, {
          status: 'ACTIVE',
          uid,
          installationId,
          activatedAt: now,
          expiresAt,
          lastValidatedAt: now,
        }, { merge: true });

        const userFields = {
          uid,
          status: 'active',
          subscriptionId: keyId,
          installationId,
          activatedAt: now,
          expiresAt,
          lastLoginAt: now,
          lastActiveAt: now,
          appVersion: getAppVersion(),
          installationRotations: rotating ? rotations + 1 : rotations,
        };
        if (existing) {
          tx.update(userRef, userFields);
        } else {
          tx.set(userRef, {
            ...userFields,
            email: profile?.email ?? '',
            displayName: profile?.displayName ?? null,
            photoURL: profile?.photoURL ?? null,
            createdAt: now,
          });
        }

        if (oldDeviceRef && oldDevice?.exists()) {
          // Only `rotatedAt` may move on a record that already exists. The rules keep a
          // device's history immutable, and that record carries the appVersion and
          // deviceModel of the installation that left — re-asserting them here refused the
          // write, and one refused write cancels the whole transaction, so an install whose
          // id had been reset could never activate a key.
          tx.set(oldDeviceRef, { rotatedAt: now }, { merge: true });
        }
        if (!selfDevice.exists()) {
          tx.set(selfDeviceRef, deviceRecord(uid, installationId, now, null), { merge: true });
        } else if (maybeNum(asRecord(selfDevice.data()).rotatedAt) !== null) {
          // A device that rotated away and came back. Its history stays, except the one
          // field the rules allow it to move.
          tx.set(selfDeviceRef, { rotatedAt: null }, { merge: true });
        }
        return { code: 'ACTIVATED', expiresAt, durationDays, durationMs };
      }),
      ACTIVATE_TIMEOUT_MS,
    );
    if (result.code === 'ACTIVATED' || result.code === 'ALREADY_OWNED') {
      // Cache the exact key the user typed (uid-scoped, SecureStore) so the
      // Settings account panel can re-display it later. The auth model itself
      // only ever stores the hash; this is a deliberate, opt-in convenience.
      void saveActivationKey(uid, body);
    }
    return result;
  } catch (e) {
    if (isFirestoreTransportFailure(e)) throw new TransportError('transport');
    // `permission-denied` is not proof the key was unreadable. The transaction's first read can
    // succeed and one of its writes can still be refused, and Firestore reports both the same
    // way — which is why a valid key used to produce "this device can't read that key". One read
    // outside the transaction separates the two with exactly the permission the transaction had:
    // if the key is readable, the refusal was on the account side and the key is not the problem.
    if (isRulesRefusalError(e) && (await keyIsReadable(db, keyId))) {
      return refused('ACTIVATION_REFUSED');
    }
    throw e;
  }
}

/**
 * Whether this device may read the key document at all, asked under the same rule the
 * transaction's first read is subject to. Only called after a refusal, to choose between the
 * "we cannot see this key" sentence and the "this account was refused" sentence. It never
 * widens what the caller can learn: same document, same caller, same rules.
 */
async function keyIsReadable(
  db: ReturnType<typeof getFirestore>,
  keyId: string,
): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, 'subscriptionKeys', keyId));
    // A document this caller may not see and a document that does not exist both fail this
    // probe, which is the same refusal the transaction met. Only a document that was actually
    // read proves the key was reachable.
    return snap.exists();
  } catch {
    return false;
  }
}

/** Bounds the app will honour, independent of what the config document happens to say. */
const clamp = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = num(value, fallback);
  return n < min || n > max ? fallback : n;
};

/**
 * `config/app` is written by staff, so it is treated as untrusted input on the way into the
 * gate: an out-of-range grace period would either lock every offline user out or hand them
 * unlimited access. The rules bound admin writes; this bounds what a device will act on.
 */
export async function readConfig(): Promise<AppConfigDoc> {
  if (!ensureFirebase()) return CONFIG_DEFAULTS;
  try {
    const snap = await withTimeout(
      getDoc(doc(getFirestore(), 'config', 'app')),
      VALIDATE_TIMEOUT_MS,
    );
    if (!snap.exists()) return CONFIG_DEFAULTS;
    const raw = asRecord(snap.data());
    return {
      offlineGraceMinutes: clamp(raw.offlineGraceMinutes, 0, 10_080, CONFIG_DEFAULTS.offlineGraceMinutes),
      keyDurationDays: clamp(raw.keyDurationDays, 1, 3650, CONFIG_DEFAULTS.keyDurationDays),
      maxInstallationRotations: clamp(
        raw.maxInstallationRotations,
        0,
        100,
        CONFIG_DEFAULTS.maxInstallationRotations,
      ),
      staleSessionMinutes: clamp(raw.staleSessionMinutes, 1, 1440, CONFIG_DEFAULTS.staleSessionMinutes),
      minAppVersion: typeof raw.minAppVersion === 'string' ? raw.minAppVersion : CONFIG_DEFAULTS.minAppVersion,
    };
  } catch (e) {
    if (isFirestoreTransportFailure(e)) return CONFIG_DEFAULTS;
    throw e;
  }
}
