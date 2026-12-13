import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, StyleSheet, View, useWindowDimensions } from 'react-native';
import Svg, {
  Circle,
  Defs,
  LinearGradient as SvgLinearGradient,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Box } from '@/components/ui/box';
import { UpdateModal } from '@/src/components/UpdateModal';
import {
  StreamZText,
  StreamZAmbient,
  usePrefersReducedMotion,
} from '@/src/components/streamz';
import {
  StreamZSplashWordmark,
} from '@/src/components/splash/StreamZSplashWordmark';
import { AUTH, BRAND_COLOR, MARK_RAMP } from '@/src/theme/tokens';
import { UPDATE_CONFIG } from '@/src/config/env';
import { useServers } from '@/src/hooks/useServers';
import { useHomeData } from '@/src/hooks/useHomeData';
import { useCatalogRegion } from '@/src/hooks/useCatalogRegion';
import { useSession } from '@/src/firebase/auth/SessionProvider';
import { evaluateReleasePolicy } from '@/src/firebase/release/policy';
import type { RootStackScreenProps } from '@/src/navigation/types';
import { mark } from '@/src/utils/startupTiming';
import {
  bootMustWaitForReleaseCheck,
  identTimeline,
  splashMayEnter,
  splashStatusMessage,
} from '@/src/utils/startupSequence';
import { installedReleaseVersion } from '@/src/utils/appVersion';
import type { UpdateInfo } from '@/src/services/UpdateService';
import {
  policyUpdateInfo,
  type ReleasePolicy,
  type UpdateDecision,
  type UpdateVerdict,
} from '@/src/utils/releasePolicy';
import {
  clearSkippedVersion,
  saveLastUpdateCheck,
} from '@/src/utils/updateCheckStorage';

/**
 * The boot-time release check is a soft failure by design: no policy, a refused read, a timeout,
 * or a malformed document all resolve to `unknown`, and `unknown` lets the user in. Only a policy
 * that says this build is below `minimumSupportedVersion` is allowed to hold the splash open.
 * With `FEATURES.updateChecker` off this never runs at all.
 */
const checkPolicySafe = async (): Promise<UpdateDecision | null> => {
  if (!UPDATE_CONFIG.enabled) return null;
  try {
    return await evaluateReleasePolicy();
  } catch {
    return null;
  }
};

/**
 * The modal renders `UpdateInfo`; the policy is the authoritative source, so the
 * view fields are derived from it rather than fetched a second time from GitHub.
 * `installedVersion` is read through the same helper the gate compared against,
 * so the version shown and the version decided on cannot disagree.
 */
const infoFromPolicy = (policy: ReleasePolicy, verdict: UpdateVerdict): UpdateInfo =>
  policyUpdateInfo(policy, verdict, installedReleaseVersion());

const PROGRESS_TRACK_WIDTH = 160;
const PROGRESS_BEAM_WIDTH = 76;

/**
 * Slow counter-drifting architectural halo rings + soft studio spotlight
 * framing the splash emblem. Never mounted under reduce-motion.
 */
const SplashStudioRings = () => {
  const { width, height } = useWindowDimensions();
  const outerSize = Math.round(Math.min(width, height) * 0.96);
  const innerSize = Math.round(outerSize * 0.72);
  const cw = useSharedValue(0);
  const ccw = useSharedValue(0);

  useEffect(() => {
    cw.value = withRepeat(
      withTiming(360, { duration: 16000, easing: Easing.linear }),
      -1,
      false,
    );
    ccw.value = withRepeat(
      withTiming(-360, { duration: 24000, easing: Easing.linear }),
      -1,
      false,
    );
  }, [cw, ccw]);

  const outerStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${cw.value}deg` }],
  }));
  const innerStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${ccw.value}deg` }],
  }));

  const rOuter = outerSize / 2 - 2;
  const cOuter = 2 * Math.PI * rOuter;
  const rInner = innerSize / 2 - 2;
  const cInner = 2 * Math.PI * rInner;

  return (
    <View style={styles.ringsLayer} pointerEvents="none">
      <Svg width={outerSize} height={outerSize} style={styles.centeredSvg} accessible={false}>
        <Defs>
          <RadialGradient id="studioSpot" cx="0.5" cy="0.5" r="0.5">
            <Stop offset="0" stopColor={BRAND_COLOR.primary} stopOpacity={0.14} />
            <Stop offset="0.55" stopColor={MARK_RAMP.deep} stopOpacity={0.05} />
            <Stop offset="1" stopColor={BRAND_COLOR.primary} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Circle cx={outerSize / 2} cy={outerSize / 2} r={outerSize / 2} fill="url(#studioSpot)" />
      </Svg>

      <Animated.View style={[styles.centeredSvg, outerStyle]}>
        <Svg width={outerSize} height={outerSize} accessible={false}>
          <Circle
            cx={outerSize / 2}
            cy={outerSize / 2}
            r={rOuter}
            stroke="rgba(255,255,255,0.045)"
            strokeWidth={1}
            fill="none"
          />
          <Circle
            cx={outerSize / 2}
            cy={outerSize / 2}
            r={rOuter}
            stroke="rgba(229,9,20,0.22)"
            strokeWidth={1.25}
            strokeLinecap="round"
            strokeDasharray={`${cOuter * 0.16} ${cOuter * 0.84}`}
            fill="none"
          />
        </Svg>
      </Animated.View>

      <Animated.View style={[styles.centeredSvg, innerStyle]}>
        <Svg width={innerSize} height={innerSize} accessible={false}>
          <Circle
            cx={innerSize / 2}
            cy={innerSize / 2}
            r={rInner}
            stroke="rgba(255,255,255,0.04)"
            strokeWidth={1}
            strokeDasharray="3 9"
            fill="none"
          />
          <Circle
            cx={innerSize / 2}
            cy={innerSize / 2}
            r={rInner}
            stroke="rgba(255,59,82,0.18)"
            strokeWidth={1.25}
            strokeLinecap="round"
            strokeDasharray={`${cInner * 0.12} ${cInner * 0.88}`}
            fill="none"
          />
        </Svg>
      </Animated.View>
    </View>
  );
};

/** Smooth sweeping crimson light beam inside a subtle capsule track. */
const SplashProgressTrack = ({ reduced }: { reduced: boolean }) => {
  const sweep = useSharedValue(0);

  useEffect(() => {
    if (reduced) {
      sweep.value = 0.5;
      return;
    }
    sweep.value = withRepeat(
      withTiming(1, { duration: 1450, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
  }, [reduced, sweep]);

  const beamStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: -PROGRESS_BEAM_WIDTH + sweep.value * (PROGRESS_TRACK_WIDTH + PROGRESS_BEAM_WIDTH) },
    ],
  }));

  return (
    <View style={styles.trackShell}>
      <Animated.View style={[styles.trackBeam, beamStyle]}>
        <Svg width={PROGRESS_BEAM_WIDTH} height={4} accessible={false}>
          <Defs>
            <SvgLinearGradient id="splashTrackPulse" x1="0" y1="0.5" x2="1" y2="0.5">
              <Stop offset="0" stopColor={BRAND_COLOR.primary} stopOpacity={0} />
              <Stop offset="0.35" stopColor={BRAND_COLOR.primary} stopOpacity={0.95} />
              <Stop offset="0.5" stopColor="#FFD2D8" stopOpacity={1} />
              <Stop offset="0.65" stopColor={MARK_RAMP.bright} stopOpacity={0.95} />
              <Stop offset="1" stopColor={BRAND_COLOR.primary} stopOpacity={0} />
            </SvgLinearGradient>
          </Defs>
          <Rect
            x={0}
            y={0}
            width={PROGRESS_BEAM_WIDTH}
            height={4}
            rx={2}
            fill="url(#splashTrackPulse)"
          />
        </Svg>
      </Animated.View>
    </View>
  );
};

export const SplashScreen = ({ navigation }: RootStackScreenProps<'Splash'>) => {
  const insets = useSafeAreaInsets();
  const reduced = usePrefersReducedMotion();
  const timeline = useMemo(() => identTimeline(reduced), [reduced]);
  useEffect(() => {
    mark('splash-mounted');
  }, []);
  const [showCopy, setShowCopy] = useState(false);
  const { refreshBuiltInServers } = useServers();
  const { prefetch } = useHomeData();
  const { loaded: regionLoaded } = useCatalogRegion();
  const { route: gateRoute, decision: gateDecision } = useSession();
  const gateRef = useRef({ route: gateRoute, decision: gateDecision });
  gateRef.current = { route: gateRoute, decision: gateDecision };

  const [updaterOpen, setUpdaterOpen] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updatePolicy, setUpdatePolicy] = useState<ReleasePolicy | null>(null);
  const [updateMandatory, setUpdateMandatory] = useState(false);
  const drawDoneRef = useRef(false);
  // With the updater off there is no boot work that has to precede entry, so boot is settled
  // at mount instead of after two AsyncStorage round-trips whose only possible answer is
  // "no verdict, continue". See `bootMustWaitForReleaseCheck`.
  const bootDoneRef = useRef(!bootMustWaitForReleaseCheck(UPDATE_CONFIG.enabled));
  const didStartExitRef = useRef(false);
  const didNavigateRef = useRef(false);
  const bootFnsRef = useRef({ refreshBuiltInServers, prefetch });
  bootFnsRef.current = { refreshBuiltInServers, prefetch };

  const goMain = useCallback(() => {
    if (didNavigateRef.current) return;
    didNavigateRef.current = true;
    const target = gateRef.current.route;
    mark(`splash-exit:${target}`);
    if (target === 'Main') {
      // Home data is only fetched once the gate has actually let the user in.
      void Promise.resolve(bootFnsRef.current.prefetch()).catch(() => undefined);
    }
    navigation.replace(target);
  }, [navigation]);

  const maybeExit = useCallback(() => {
    if (didStartExitRef.current) return;
    // `gateKnown` is the clause that used to be missing its own name: the gate's
    // `bootstrapping` decision is the gate saying "I do not know yet", and leaving Splash on
    // that answer is how the app showed Login for a beat before the real session landed.
    if (
      !splashMayEnter({
        drawn: drawDoneRef.current,
        booted: bootDoneRef.current,
        gateKnown: gateRef.current.decision !== 'bootstrapping',
      })
    ) {
      return;
    }
    didStartExitRef.current = true;
    goMain();
  }, [goMain]);
  const maybeExitRef = useRef(maybeExit);
  maybeExitRef.current = maybeExit;

  /**
   * The ident reports its own completion from the animation's finish callback, so "drawn" is
   * something that happened rather than something that was assumed. `markDrawDone` is also the
   * guard for the one case where that callback cannot be trusted — a surface that never gets a
   * frame because the app was backgrounded mid-animation — which is what the bounded watchdog
   * below exists to release, never to hold.
   */
  const markDrawDone = useCallback(() => {
    drawDoneRef.current = true;
    setShowCopy(true);
    maybeExitRef.current();
  }, []);
  const markDrawDoneRef = useRef(markDrawDone);
  markDrawDoneRef.current = markDrawDone;
  const onIdentDrawEnd = useCallback(() => {
    markDrawDoneRef.current();
  }, []);
  /** The copy appears when the lockup is in place, not on a separately guessed schedule. */
  const onIdentSettled = useCallback(() => setShowCopy(true), []);

  const finishBoot = useCallback(async () => {
    bootDoneRef.current = true;
    maybeExitRef.current();
  }, []);

  const handleCloseUpdater = useCallback(() => {
    // Belt and braces: the mandatory modal never renders a close affordance,
    // and closing it is not a path into the app even if something calls this.
    if (updateMandatory) return;
    setUpdaterOpen(false);
    // The check happened, so the interval clock starts here — but after the readiness
    // signal, never as a delay in front of it.
    void saveLastUpdateCheck();
    void finishBoot();
  }, [finishBoot, updateMandatory]);

  // A mandatory update has no way into the app, so the only thing Exit can
  // honestly do is close it. There is no "continue anyway" behind it.
  const handleExitApp = useCallback(() => {
    BackHandler.exitApp();
  }, []);

  /**
   * A bound, not a schedule. The ident's own animation callback is what marks the draw done;
   * this exists only for the case where that callback never arrives (a surface that got no
   * frame while the app was backgrounded), and it fires at the ident's own nominal end rather
   * than at a pad on top of it, so it cannot make the handoff later than the artwork already
   * promised. Under reduce-motion there is no ident to wait for and nothing is armed.
   */
  useEffect(() => {
    if (!timeline.animated) return;
    const watchdog = setTimeout(() => markDrawDoneRef.current(), timeline.totalMs);
    return () => clearTimeout(watchdog);
  }, [timeline.animated, timeline.totalMs]);

  // The gate is the other half of the readiness signal: it can become known before or after
  // the ident, so the handoff is evaluated on every change of either.
  useEffect(() => {
    if (gateDecision !== 'bootstrapping') mark(`gate-decision:${gateRoute}`);
    maybeExitRef.current();
  }, [gateDecision, gateRoute]);

  useEffect(() => {
    // Playback servers are needed for the player, not for the gate — fetch them
    // in the background from mount (cache first, then network) so the splash
    // never waits on a server round-trip before handing off to Login/Main.
    void Promise.resolve(bootFnsRef.current.refreshBuiltInServers()).catch(
      () => undefined,
    );
  }, []);

  useEffect(() => {
    // The updater being off is not a state that has to be discovered: `checkPolicySafe` would
    // return `null` and the rest of this body would be one AsyncStorage write whose only
    // possible result is "continue". Boot is already settled at mount in that case, so the
    // splash must not wait on the region read to say so.
    if (!UPDATE_CONFIG.enabled) return;
    if (!regionLoaded) return;

    let cancelled = false;
    void (async () => {
      const decision = await checkPolicySafe();
      if (cancelled) return;

      // `unknown` and `upToDate` both continue: not knowing the release state
      // is never a reason to hold the door shut, and never a claim of being current either.
      if (
        decision &&
        (decision.verdict === 'mandatory' || decision.verdict === 'optional') &&
        decision.policy
      ) {
        const policy = decision.policy;
        // Nothing here is skippable any more, so a skip recorded by an older build has to be
        // erased rather than honoured — otherwise a device that once dismissed a release would
        // never be shown the one that replaced it.
        await clearSkippedVersion();
        if (cancelled) return;
        setUpdateInfo(infoFromPolicy(policy, decision.verdict));
        setUpdatePolicy(policy);
        setUpdateMandatory(decision.blocks);
        setUpdaterOpen(true);
        return;
      }

      await saveLastUpdateCheck();
      if (!cancelled) {
        bootDoneRef.current = true;
        maybeExitRef.current();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [regionLoaded]);

  // Status copy is keyed to the REAL gate state (PRD §4): it may never promise
  // anything the session layer has not actually decided, and technical stages
  // (firebase module, firestore fetch) are never named. The mapping itself lives in
  // `startupSequence.ts` because a screen cannot be imported into this Jest setup.
  const statusMessage = splashStatusMessage(gateDecision);

  return (
    <Box className="flex-1 bg-background">
      {/* The ambient bloom and studio rings are continuous drift. Under reduce-motion it
          is not "a slower drift", it is motion that was asked not to happen, so it is
          not mounted at all — the ident and the copy are what carry the screen. */}
      {reduced ? null : (
        <Box className="absolute inset-0" pointerEvents="none">
          <StreamZAmbient intensity={1.2} />
          <SplashStudioRings />
        </Box>
      )}

      <View style={styles.centerStage} pointerEvents="none">
        {/* Counter-balances the lower status slot so the emblem stays centered. */}
        <View style={styles.balanceSlot} />

        <StreamZSplashWordmark
          reduced={reduced}
          onSettled={onIdentSettled}
          onDrawEnd={onIdentDrawEnd}
        />

        <View style={[styles.hudSlot, { opacity: showCopy ? 1 : 0 }]}>
          {reduced ? <View style={styles.reducedRule} /> : <SplashProgressTrack reduced={reduced} />}
          <View style={styles.statusBox}>
            <StreamZText variant="secondary" style={styles.statusText}>
              {statusMessage}
            </StreamZText>
          </View>
        </View>
      </View>

      <View
        style={[
          styles.footerWrap,
          { bottom: Math.max(insets.bottom, 16) + 12, opacity: showCopy ? 1 : 0 },
        ]}
        pointerEvents="none"
      >
        <View style={styles.footerHairline} />
        <StreamZText variant="metadata" style={styles.footerLabel}>
          CINEMA  ·  LIVE TV
        </StreamZText>
        <View style={styles.footerHairline} />
      </View>

      <UpdateModal
        visible={updaterOpen}
        onClose={handleCloseUpdater}
        initialUpdateInfo={updateInfo}
        policy={updatePolicy}
        onExit={handleExitApp}
      />
    </Box>
  );
};

const styles = StyleSheet.create({
  ringsLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centeredSvg: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  balanceSlot: {
    height: 76,
  },
  hudSlot: {
    marginTop: 22,
    height: 54,
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  trackShell: {
    width: PROGRESS_TRACK_WIDTH,
    height: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
    overflow: 'hidden',
  },
  trackBeam: {
    width: PROGRESS_BEAM_WIDTH,
    height: 4,
  },
  reducedRule: {
    width: PROGRESS_TRACK_WIDTH,
    height: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(229,9,20,0.45)',
  },
  statusBox: {
    marginTop: 14,
    paddingHorizontal: 16,
  },
  statusText: {
    textAlign: 'center',
    color: AUTH.muted,
    letterSpacing: 0.4,
  },
  footerWrap: {
    position: 'absolute',
    left: 32,
    right: 32,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  footerHairline: {
    width: 24,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  footerLabel: {
    color: AUTH.dim,
    fontSize: 10,
    letterSpacing: 2.2,
  },
});
