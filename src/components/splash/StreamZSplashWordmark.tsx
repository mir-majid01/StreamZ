import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { Box } from '@/components/ui/box';
import {
  AnimatedStreamZZMark,
  StreamZLogo,
} from '@/src/components/streamz';
import { BRAND_COLOR, MARK_RAMP, SURFACE } from '@/src/theme/tokens';
import { identTimeline } from '@/src/utils/startupSequence';

/**
 * The StreamZ splash ident: animated signature crest + full lockup fading and
 * scaling smoothly into position over a specular horizon beam.
 *
 * The schedule is decided in `startupSequence.ts` and only consumed here, because the screen
 * has to be able to hold the app open for exactly as long as this component says it will take,
 * and two copies of a timeline are how a handoff ends up racing the animation it is waiting on.
 *
 * Completion is reported from the animation's own finish callback, not from a timer aimed at
 * it. The screen still keeps a bounded watchdog in case a callback is lost, but that bound is
 * this same number, so the artwork can never be the reason the app was late.
 */

const LOGO_WIDTH_RATIO = 0.72;
const LOGO_MAX_WIDTH = 340;

export const splashLogoSize = (windowWidth: number) => {
  const width = Math.min(windowWidth * LOGO_WIDTH_RATIO, LOGO_MAX_WIDTH);
  return { width, height: Math.max(168, Math.round(width * 0.62)) };
};

export const StreamZSplashWordmark = ({
  reduced = false,
  onSettled,
  onDrawEnd,
}: {
  reduced?: boolean;
  /** The lockup is in place; status copy may appear from here on. */
  onSettled?: () => void;
  /** The ident has fully drawn. The screen's own readiness signal. */
  onDrawEnd?: () => void;
}) => {
  const { width: windowWidth } = useWindowDimensions();
  const { width } = splashLogoSize(windowWidth);
  const logoSize = Math.round(Math.min(width * 0.14, 38));
  const crestSize = Math.round(Math.min(width * 0.28, 78));
  const beamWidth = Math.round(width * 0.76);
  const timeline = useMemo(() => identTimeline(reduced), [reduced]);

  const enter = useSharedValue(reduced ? 1 : 0);
  const rule = useSharedValue(reduced ? 1 : 0);

  // Kept in refs so a parent re-render cannot restart the ident halfway through, which would
  // re-run the animation from zero and push the handoff back by a whole timeline. The two
  // stable callbacks below are what the worklets hand to `runOnJS`: a worklet may capture a
  // function, but reading a ref's `.current` from the UI thread is not a thing it can do, so
  // the ref is only ever touched back on the JS thread.
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  const drawEndRef = useRef(onDrawEnd);
  drawEndRef.current = onDrawEnd;
  const reportSettled = useCallback(() => settledRef.current?.(), []);
  const reportDrawEnd = useCallback(() => drawEndRef.current?.(), []);

  useEffect(() => {
    if (!timeline.animated) {
      // Nothing to draw out: place the ident at its finished state and report both signals
      // now, so the handoff waits on the gate alone.
      enter.value = 1;
      rule.value = 1;
      reportSettled();
      reportDrawEnd();
      return;
    }

    enter.value = withDelay(
      timeline.logoDelayMs,
      withTiming(
        1,
        { duration: timeline.logoDurationMs, easing: Easing.out(Easing.cubic) },
        (finished) => {
          'worklet';
          // `finished` is false when the animation was superseded rather than completed; the
          // screen's watchdog owns that case, and reporting a draw that did not happen would
          // be worse than being late for one.
          if (finished) runOnJS(reportSettled)();
        },
      ),
    );
    rule.value = withDelay(
      timeline.settleMs,
      withTiming(
        1,
        { duration: timeline.ruleDurationMs, easing: Easing.out(Easing.quad) },
        (finished) => {
          'worklet';
          if (finished) runOnJS(reportDrawEnd)();
        },
      ),
    );
  }, [
    enter,
    rule,
    reportDrawEnd,
    reportSettled,
    timeline.animated,
    timeline.logoDelayMs,
    timeline.logoDurationMs,
    timeline.ruleDurationMs,
    timeline.settleMs,
  ]);

  const logoStyle = useAnimatedStyle(() => ({
    opacity: enter.value,
    transform: [
      { translateY: (1 - enter.value) * 8 },
      { scale: 0.94 + enter.value * 0.06 },
    ],
  }));

  const crestHaloStyle = useAnimatedStyle(() => ({
    opacity: 0.25 + enter.value * 0.75,
    transform: [{ scale: 0.86 + enter.value * 0.14 }],
  }));

  const ruleStyle = useAnimatedStyle(() => ({
    transform: [{ scaleX: rule.value }],
    opacity: 0.15 + rule.value * 0.85,
  }));

  return (
    <Box
      style={{ width }}
      className="items-center justify-center py-2"
      accessible
      accessibilityLabel="StreamZ"
    >
      <View style={styles.crestArea}>
        <Animated.View style={[styles.crestGlowWrap, crestHaloStyle]} pointerEvents="none">
          <Svg width={crestSize + 72} height={crestSize + 72} accessible={false}>
            <Defs>
              <RadialGradient id="splashCrestGlow" cx="0.5" cy="0.5" r="0.5">
                <Stop offset="0" stopColor={MARK_RAMP.bright} stopOpacity={0.28} />
                <Stop offset="0.52" stopColor={BRAND_COLOR.primary} stopOpacity={0.1} />
                <Stop offset="1" stopColor={BRAND_COLOR.primary} stopOpacity={0} />
              </RadialGradient>
            </Defs>
            <Circle
              cx={(crestSize + 72) / 2}
              cy={(crestSize + 72) / 2}
              r={(crestSize + 72) / 2}
              fill="url(#splashCrestGlow)"
            />
          </Svg>
        </Animated.View>

        <View
          style={[
            styles.crestBadge,
            {
              width: crestSize,
              height: crestSize,
              borderRadius: Math.round(crestSize * 0.28),
            },
          ]}
        >
          <View style={styles.crestTopSpecular} pointerEvents="none" />
          <AnimatedStreamZZMark
            size={Math.round(crestSize * 0.56)}
            delay={reduced ? 0 : 80}
            reduced={reduced}
          />
        </View>
      </View>

      <Animated.View style={[styles.wordmarkRow, logoStyle]}>
        <Box className="w-full items-center">
          <StreamZLogo size={logoSize} showMark={false} />
        </Box>
      </Animated.View>

      <Animated.View style={[styles.beamWrap, { width: beamWidth }, ruleStyle]} pointerEvents="none">
        <Svg width={beamWidth} height={8} accessible={false}>
          <Defs>
            <LinearGradient id="splashBeam" x1="0" y1="0.5" x2="1" y2="0.5">
              <Stop offset="0" stopColor={BRAND_COLOR.primary} stopOpacity={0} />
              <Stop offset="0.2" stopColor={MARK_RAMP.deep} stopOpacity={0.55} />
              <Stop offset="0.5" stopColor="#FFE6EA" stopOpacity={0.95} />
              <Stop offset="0.8" stopColor={MARK_RAMP.bright} stopOpacity={0.55} />
              <Stop offset="1" stopColor={BRAND_COLOR.primary} stopOpacity={0} />
            </LinearGradient>
            <RadialGradient id="splashBeamBloom" cx="0.5" cy="0.5" r="0.5">
              <Stop offset="0" stopColor={MARK_RAMP.bright} stopOpacity={0.28} />
              <Stop offset="1" stopColor={BRAND_COLOR.primary} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect x={0} y={1} width={beamWidth} height={6} fill="url(#splashBeamBloom)" />
          <Rect x={beamWidth * 0.06} y={3.25} width={beamWidth * 0.88} height={1.5} rx={0.75} fill="url(#splashBeam)" />
        </Svg>
      </Animated.View>
    </Box>
  );
};

const styles = StyleSheet.create({
  crestArea: {
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  crestGlowWrap: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  crestBadge: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    backgroundColor: SURFACE.low,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
    shadowColor: BRAND_COLOR.primary,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.28,
    shadowRadius: 24,
    elevation: 10,
  },
  crestTopSpecular: {
    position: 'absolute',
    top: 0,
    left: '16%',
    right: '16%',
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.28)',
  },
  wordmarkRow: {
    width: '100%',
    alignItems: 'center',
  },
  beamWrap: {
    marginTop: 14,
    height: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
