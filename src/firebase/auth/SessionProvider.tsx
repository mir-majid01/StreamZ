import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  getAuth,
  onAuthStateChanged,
  signOut as firebaseSignOut,
  type User,
} from '@react-native-firebase/auth';
import { doc, getFirestore, onSnapshot } from '@react-native-firebase/firestore';
import {
  decideGate,
  routeFor,
  shouldRevalidate,
  type GateFacts,
  type GateRoute,
} from '@/src/firebase/subscriptions/gate';
import { readConfig, validate, TransportError } from '@/src/firebase/subscriptions/api';
import {
  readMaintenancePolicy,
  subscribeMaintenancePolicy,
} from '@/src/firebase/release/maintenance';
import {
  maintenanceMessage,
  maintenanceStateAt,
  type MaintenanceRead,
} from '@/src/utils/maintenancePolicy';
import {
  clearSealedAccessCache,
  effectiveOfflineNowMs,
  loadSealedAccessCache,
  saveSealedAccessCache,
  type SealedAccessRecord,
} from '@/src/firebase/subscriptions/offlineCache';
import { trustedNowSyncMs } from '@/src/firebase/subscriptions/trustedClock';
import { startPresenceHeartbeat } from '@/src/firebase/analytics/appEvents';
import { disableAdvertisingId, ensureFirebase, setAnalyticsUser } from '@/src/firebase/init';
import {
  CONFIG_DEFAULTS,
  graceMsFrom,
  type AccessResult,
  type AppConfigDoc,
} from '@/src/firebase/models';
import type { GateDecision } from '@/src/firebase/models';
import {
  checkRuntimeIntegrity,
  checkRuntimeIntegritySync,
  getMonotonicUptimeMs,
} from '@/src/utils/apkIntegrity';
import { mark } from '@/src/utils/startupTiming';
import {
  AUTH_HYDRATION_BUDGET_MS,
  didAuthHydrationTimeOut,
} from '@/src/utils/startupSequence';

const REVALIDATE_MS = 10 * 60_000;

export interface SessionSnapshot {
  uid: string | null;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

interface SessionValue {
  decision: GateDecision;
  route: GateRoute;
  user: SessionSnapshot | null;
  access: AccessResult | null;
  integrityTampered: boolean;
  tamperReasons: string[];
  refresh: () => Promise<void>;
  /** The sentence the maintenance screen shows while the notice is in force. */
  maintenanceText: string;
  /** Whether a notice is currently in force, for screens that must not offer a way past it. */
  maintenanceActive: boolean;
  /** "Check again": force a server read of the notice and re-arm the listener. */
  retryMaintenance: () => Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [uid, setUid] = useState<string | null>(null);
  const [user, setUser] = useState<SessionSnapshot | null>(null);
  const [liveUid, setLiveUid] = useState<string | null>(null);
  const [live, setLive] = useState<AccessResult | null>(null);
  const [transportFailed, setTransportFailed] = useState(false);
  const [sealedCache, setSealedCache] = useState<SealedAccessRecord | null>(null);
  const [config, setConfig] = useState<AppConfigDoc>(CONFIG_DEFAULTS);
  /**
   * The service notice, as last read. Held as `null` until the first read answers, so the gate
   * does not invent an all-clear before it has asked: `decideGate` only blocks on a positive
   * `true`, and "not asked yet" is therefore the same as "not in force" for the few hundred
   * milliseconds before the read lands.
   */
  const [maintenance, setMaintenance] = useState<MaintenanceRead | null>(null);
  /** Bumped by "Check again" so the listener effect re-arms with a fresh server read. */
  const [maintenanceEpoch, setMaintenanceEpoch] = useState(0);
  const [nowMs, setNowMs] = useState(() => trustedNowSyncMs());
  const [integrityTampered, setIntegrityTampered] = useState(() => {
    const report = checkRuntimeIntegritySync();
    return Boolean(report && !report.ok);
  });
  const [tamperReasons, setTamperReasons] = useState<string[]>(() => {
    const report = checkRuntimeIntegritySync();
    return report && !report.ok ? report.reasons : [];
  });
  // Two separate facts, because `uid === null` means two different things depending on
  // whether Firebase has reported yet. Collapsing them is what let the app answer
  // "signed out" for a returning user and flash Login before the real session landed.
  const [authHydrated, setAuthHydrated] = useState(false);
  const [authInitFailed, setAuthInitFailed] = useState(false);
  const inFlight = useRef<Promise<void> | null>(null);
  const authMarkedRef = useRef(false);
  // Read from the watchdog callback and from `refresh`, both of which outlive the render that
  // scheduled them. Held in refs as well as state so neither has to depend on a state value
  // just to read it back — that would hand `refresh` a new identity on every auth change and
  // fire an extra subscription round-trip each time.
  const authHydratedRef = useRef(false);
  const authInitFailedRef = useRef(false);

  const failAuthInit = useCallback(
    (reason: string): void => {
      if (authHydratedRef.current) return;
      mark(`auth-init-failed:${reason}`);
      authInitFailedRef.current = true;
      setAuthInitFailed(true);
    },
    [],
  );

  /**
   * The single place the app learns whether a session exists. `source` distinguishes the
   * listener's own report from the retry that reads `currentUser` after the budget expired;
   * only the listener path feeds analytics, because a retry is a recovery, not a change.
   */
  const acceptAuthReport = useCallback(
    (firebaseUser: User | null, source: 'listener' | 'retry'): void => {
      if (!authMarkedRef.current) {
        const outcome = firebaseUser ? 'auth-restored' : 'auth-restored:signed-out';
        authMarkedRef.current = true;
        mark(source === 'retry' ? `${outcome}-by-retry` : outcome);
      }
      authHydratedRef.current = true;
      authInitFailedRef.current = false;
      setAuthHydrated(true);
      setAuthInitFailed(false);
      const nextUid = firebaseUser?.uid ?? null;
      setUid(nextUid);
      setNowMs(Date.now());
      setUser(
        firebaseUser
          ? {
              uid: firebaseUser.uid,
              email: firebaseUser.email,
              displayName: firebaseUser.displayName,
              photoURL: firebaseUser.photoURL,
            }
          : null,
      );
      if (source === 'listener') void setAnalyticsUser(nextUid);
    },
    [],
  );

  const verifyIntegrityNow = useCallback(async (): Promise<boolean> => {
    const report = await checkRuntimeIntegrity();
    if (report && !report.ok) {
      setIntegrityTampered(true);
      setTamperReasons(report.reasons);
      mark(`runtime-integrity-failed:${report.reasons.join(',')}`);
      return false;
    }
    return true;
  }, []);

  useEffect(() => {
    void disableAdvertisingId();
    void verifyIntegrityNow();
    // Grace is configured, not hardcoded: the admin may shorten it, and a device that kept
    // using the compiled default would silently enforce a policy the project changed.
    void readConfig()
      .then(setConfig)
      .catch(() => setConfig(CONFIG_DEFAULTS));
  }, [verifyIntegrityNow]);

  /**
   * The notice is read on every boot — signed in or not — because a device parked on Login is
   * still a device the operator meant to hold. The first read decides the boot verdict, and the
   * listener keeps it current afterwards, so a switch flipped while the app is open lands on
   * every phone without waiting for a restart.
   */
  useEffect(() => {
    let cancelled = false;
    void readMaintenancePolicy({ force: maintenanceEpoch > 0 }).then((read) => {
      if (!cancelled) setMaintenance(read);
    });
    return () => {
      cancelled = true;
    };
  }, [maintenanceEpoch]);

  useEffect(() => {
    // Re-armed on every "Check again" as well: a notice published right after the retry must
    // still be delivered, and a listener that died quietly would otherwise never be replaced.
    return subscribeMaintenancePolicy(
      (read) => setMaintenance(read),
      () => {
        /* transient listener errors keep the last good value; the next boot retries it */
      },
    );
  }, [maintenanceEpoch]);

  /**
   * The gate evaluates the window against `nowMs`, which otherwise only moves on auth or
   * server-time events. A notice with a `startsAt`/`endsAt` window needs the clock to move on
   * its own: without this tick a device left open across the boundary stays on the old
   * verdict — a scheduled notice never became active, and an active one never self-cleared —
   * until an unrelated state change or a restart. 30 s keeps the transition prompt enough
   * for an operator's schedule while costing one cheap re-render per interval, and the
   * interval only exists while a windowed notice is actually held.
   */
  useEffect(() => {
    const policy = maintenance?.policy;
    if (!policy || (policy.startsAt === null && policy.endsAt === null)) return;
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [maintenance]);

  useEffect(() => {
    if (!uid) {
      setSealedCache(null);
      return;
    }
    let cancelled = false;
    void loadSealedAccessCache(uid).then((rec) => {
      if (!cancelled) setSealedCache(rec);
    });
    return () => {
      cancelled = true;
    };
  }, [uid]);

  const sealedCacheRef = useRef(sealedCache);
  sealedCacheRef.current = sealedCache;
  const inFlightUidRef = useRef<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    const intact = await verifyIntegrityNow();
    if (!intact) return;
    if (authInitFailedRef.current && !authHydratedRef.current && ensureFirebase()) {
      acceptAuthReport(getAuth().currentUser, 'retry');
    }
    const target = uid;
    if (inFlight.current && inFlightUidRef.current === target) return inFlight.current;
    inFlightUidRef.current = target;
    const work = (async () => {
      if (!target) {
        setLive(null);
        setLiveUid(null);
        await clearSealedAccessCache();
        setSealedCache(null);
        return;
      }
      // Verify Firebase Auth ID token has not been remotely disabled/revoked.
      try {
        const current = getAuth().currentUser;
        if (current) {
          await current.getIdTokenResult(true);
        }
      } catch (tokenErr) {
        const code = String((tokenErr as { code?: unknown })?.code ?? '');
        if (
          code.includes('user-not-found') ||
          code.includes('invalid-user-token') ||
          code.includes('user-token-revoked')
        ) {
          await clearSealedAccessCache();
          setSealedCache(null);
          await firebaseSignOut(getAuth()).catch(() => {});
          return;
        }
        if (
          code.includes('user-disabled') ||
          code.includes('user-token-expired')
        ) {
          await clearSealedAccessCache();
          setSealedCache(null);
          setLive({ status: 'disabled', expiresAt: null, serverTimeMs: trustedNowSyncMs() });
          setLiveUid(target);
          return;
        }
      }
      try {
        const result = await validate();
        if (inFlightUidRef.current !== target) return;
        setNowMs(result.serverTimeMs);
        setLive(result);
        setLiveUid(target);
        setTransportFailed(false);
        mark(`subscription-verdict:${result.status}`);
        if (result.status === 'authorized' && result.expiresAt !== null) {
          await saveSealedAccessCache(target, result.serverTimeMs, result.expiresAt);
          setSealedCache({
            uid: target,
            lastGoodAuthorizedAt: result.serverTimeMs,
            expiresAt: result.expiresAt,
            monotonicAt: getMonotonicUptimeMs(),
            certAnchor: checkRuntimeIntegritySync()?.certAnchor ?? '',
          });
        } else {
          await clearSealedAccessCache();
          setSealedCache(null);
        }
      } catch (e) {
        if (inFlightUidRef.current !== target) return;
        setNowMs(effectiveOfflineNowMs(trustedNowSyncMs(), sealedCacheRef.current, getMonotonicUptimeMs()));
        if (e instanceof TransportError) {
          setTransportFailed(true);
          mark('subscription-verdict:transport-error');
          return;
        }
        setTransportFailed(false);
        await clearSealedAccessCache();
        setSealedCache(null);
        setLive({ status: 'error', expiresAt: null, serverTimeMs: trustedNowSyncMs() });
        setLiveUid(target);
      }
    })();
    inFlight.current = work;
    try {
      await work;
    } finally {
      if (inFlight.current === work) {
        inFlight.current = null;
        inFlightUidRef.current = null;
      }
    }
  }, [uid, acceptAuthReport, verifyIntegrityNow]);

  useEffect(() => {
    if (!ensureFirebase()) {
      // No Firebase app means no auth state will ever be reported, so this is a named dead
      // end rather than a wait. Without it the gate would hold on `bootstrapping` forever.
      failAuthInit('firebase-unconfigured');
      return;
    }
    mark('firebase-ready');
    const subscribedAt = Date.now();
    const subscriber = onAuthStateChanged(getAuth(), (firebaseUser: User | null) => {
      acceptAuthReport(firebaseUser, 'listener');
    });
    // A ceiling on the wait, never the thing that ends it. The first callback reads persisted
    // state and needs no network, so silence past the budget means the listener is not coming;
    // the app then routes to the designed dead end instead of parking the user on Splash. The
    // elapsed time is measured rather than assumed, because a timer that fires late under load
    // must not declare a failure the app has already recovered from.
    const watchdog = setTimeout(() => {
      if (didAuthHydrationTimeOut(Date.now() - subscribedAt, authHydratedRef.current)) {
        failAuthInit('hydration-budget');
      }
    }, AUTH_HYDRATION_BUDGET_MS);
    return () => {
      clearTimeout(watchdog);
      subscriber();
    };
  }, [acceptAuthReport, failAuthInit]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!uid || !ensureFirebase()) return;
    let firstSnapshot = true;
    const unsub = onSnapshot(
      doc(getFirestore(), 'users', uid),
      () => {
        if (firstSnapshot) {
          firstSnapshot = false;
          return;
        }
        void refresh();
      },
      () => {
        /* ignore transient snapshot errors */
      },
    );
    return () => unsub();
  }, [uid, refresh]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void verifyIntegrityNow();
        if (shouldRevalidate(live?.serverTimeMs ?? null, trustedNowSyncMs(), REVALIDATE_MS)) {
          void refresh();
        }
      }
    });
    return () => sub.remove();
  }, [live, refresh, verifyIntegrityNow]);

  const effectiveOfflineNow = effectiveOfflineNowMs(nowMs, sealedCache, getMonotonicUptimeMs());

  /**
   * The notice is evaluated against the same clock the rest of the gate uses, so a window that
   * has ended stops blocking at the moment the device believes it ended — not at the next read.
   */
  const maintenanceInForce = useMemo(
    () => maintenance?.outcome === 'ok' && maintenanceStateAt(maintenance.policy, nowMs) === 'active',
    [maintenance, nowMs],
  );

  const facts: GateFacts = useMemo(
    () => ({
      uid,
      maintenanceActive: maintenanceInForce,
      authHydrated,
      authInitFailed,
      liveUid,
      live,
      transportFailed,
      lastGoodAuthorizedAt:
        sealedCache && sealedCache.uid === uid ? sealedCache.lastGoodAuthorizedAt : null,
      nowMs: effectiveOfflineNow,
      graceMs: graceMsFrom(config),
      integrityOk: !integrityTampered,
      cachedExpiresAt:
        sealedCache && sealedCache.uid === uid ? sealedCache.expiresAt : null,
    }),
    [
      uid,
      authHydrated,
      authInitFailed,
      liveUid,
      live,
      transportFailed,
      sealedCache,
      effectiveOfflineNow,
      config,
      integrityTampered,
      maintenanceInForce,
    ],
  );

  const decision = decideGate(facts);

  const retryMaintenance = useCallback(async () => {
    setMaintenanceEpoch((e) => e + 1);
  }, []);

  const maintenanceText = maintenance?.outcome === 'ok'
    ? maintenanceMessage(maintenance.policy)
    : '';

  const access = liveUid === uid ? live : null;

  const value: SessionValue = useMemo(
    () => ({
      decision,
      route: routeFor(decision),
      user,
      access,
      integrityTampered,
      tamperReasons,
      refresh,
      maintenanceText,
      maintenanceActive: maintenanceInForce,
      retryMaintenance,
    }),
    [
      decision,
      user,
      access,
      integrityTampered,
      tamperReasons,
      refresh,
      maintenanceText,
      maintenanceInForce,
      retryMaintenance,
    ],
  );

  // Presence is only meaningful for someone who is allowed in.
  useEffect(() => {
    if (decision !== 'ready' && decision !== 'offlineCached') return;
    return startPresenceHeartbeat();
  }, [decision, uid]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}
