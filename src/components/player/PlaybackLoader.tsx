import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  RadialGradient,
  Stop,
} from 'react-native-svg';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { Text } from '@/components/ui/text';
import {
  StreamZAmbient,
  StreamZZMark,
  usePrefersReducedMotion,
} from '@/src/components/streamz';
import { AUTH, BRAND_COLOR, MARK_RAMP } from '@/src/theme/tokens';

const ORB_BOX = 84;
const RING_SIZE = 64;
const RING_STROKE = 2.25;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * Calm, cinema-grade playback orb: a soft breathing crimson aura behind two
 * counter-drifting orbital arcs and the centered StreamZ mark. Uses a fixed
 * `84x84` bounding box so transitions between resolution and native buffering
 * never shift position.
 */
export const PlaybackOrb = () => {
  const reduced = usePrefersReducedMotion();
  const primaryAngle = useSharedValue(0);
  const secondaryAngle = useSharedValue(0);
  const breathe = useSharedValue(0);

  useEffect(() => {
    if (reduced) {
      primaryAngle.value = 0;
      secondaryAngle.value = 0;
      breathe.value = 0.5;
      return;
    }
    primaryAngle.value = withRepeat(
      withTiming(360, { duration: 2800, easing: Easing.linear }),
      -1,
      false,
    );
    secondaryAngle.value = withRepeat(
      withTiming(-360, { duration: 4600, easing: Easing.linear }),
      -1,
      false,
    );
    breathe.value = withRepeat(
      withTiming(1, { duration: 2400, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
  }, [reduced, primaryAngle, secondaryAngle, breathe]);

  const haloStyle = useAnimatedStyle(() => ({
    opacity: 0.45 + breathe.value * 0.4,
    transform: [{ scale: 0.92 + breathe.value * 0.14 }],
  }));

  const primaryRingStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${primaryAngle.value}deg` }],
  }));

  const secondaryRingStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${secondaryAngle.value}deg` }],
  }));

  const markStyle = useAnimatedStyle(() => ({
    opacity: 0.85 + breathe.value * 0.15,
  }));

  return (
    <View style={styles.orbBox} pointerEvents="none">
      <Animated.View style={[styles.layerCenter, haloStyle]}>
        <Svg width={ORB_BOX} height={ORB_BOX} accessible={false}>
          <Defs>
            <RadialGradient id="playbackHalo" cx="0.5" cy="0.5" r="0.5">
              <Stop offset="0" stopColor={BRAND_COLOR.primary} stopOpacity={0.38} />
              <Stop offset="0.55" stopColor={MARK_RAMP.deep} stopOpacity={0.14} />
              <Stop offset="1" stopColor={BRAND_COLOR.primary} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle
            cx={ORB_BOX / 2}
            cy={ORB_BOX / 2}
            r={ORB_BOX / 2}
            fill="url(#playbackHalo)"
          />
        </Svg>
      </Animated.View>

      <View style={styles.layerCenter}>
        <Svg width={RING_SIZE} height={RING_SIZE} accessible={false}>
          <Circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            stroke="rgba(255,255,255,0.08)"
            strokeWidth={1.5}
            fill="none"
          />
        </Svg>
      </View>

      <Animated.View style={[styles.layerCenter, secondaryRingStyle]}>
        <Svg width={RING_SIZE} height={RING_SIZE} accessible={false}>
          <Circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            stroke="rgba(255,59,82,0.28)"
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeDasharray={`${RING_CIRCUMFERENCE * 0.22} ${RING_CIRCUMFERENCE * 0.78}`}
            fill="none"
          />
        </Svg>
      </Animated.View>

      <Animated.View style={[styles.layerCenter, primaryRingStyle]}>
        <Svg width={RING_SIZE} height={RING_SIZE} accessible={false}>
          <Defs>
            <LinearGradient id="playbackArc" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor={MARK_RAMP.bright} stopOpacity={1} />
              <Stop offset="0.65" stopColor={BRAND_COLOR.primary} stopOpacity={0.7} />
              <Stop offset="1" stopColor={BRAND_COLOR.primary} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            stroke="url(#playbackArc)"
            strokeWidth={RING_STROKE}
            strokeLinecap="round"
            strokeDasharray={`${RING_CIRCUMFERENCE * 0.34} ${RING_CIRCUMFERENCE * 0.66}`}
            fill="none"
          />
        </Svg>
      </Animated.View>

      <Animated.View style={[styles.layerCenter, markStyle]}>
        <StreamZZMark size={24} />
      </Animated.View>
    </View>
  );
};

interface PlaybackLoaderProps {
  title: string;
  subtitle: string;
  /** Optional right inset when the developer diagnostics rail is open. */
  rightOffset?: number;
}

/**
 * Full-screen pre-playback state. Centered inside `StyleSheet.absoluteFill`
 * with symmetric horizontal margins and a fixed-height subtitle slot so
 * dynamic status changes or system-bar hiding never jump the layout.
 */
export const PlaybackLoader = ({
  title,
  subtitle,
  rightOffset = 0,
}: PlaybackLoaderProps) => (
  <View style={styles.backdrop} pointerEvents="none">
    <StreamZAmbient intensity={0.6} />
    <View
      style={[
        styles.centerWrap,
        rightOffset > 0 ? { paddingRight: rightOffset } : null,
      ]}
    >
      <View style={styles.contentColumn}>
        <PlaybackOrb />
        <Text size="lg" bold className="mt-5 text-center text-foreground">
          {title}
        </Text>
        <View style={styles.subtitleSlot}>
          <Text
            size="sm"
            numberOfLines={2}
            style={styles.subtitleText}
          >
            {subtitle}
          </Text>
        </View>
      </View>
    </View>
  </View>
);

const ABSOLUTE_FILL = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
} as const;

const styles = StyleSheet.create({
  backdrop: {
    ...ABSOLUTE_FILL,
    backgroundColor: '#000000',
  },
  centerWrap: {
    ...ABSOLUTE_FILL,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  contentColumn: {
    alignItems: 'center',
    maxWidth: 420,
    width: '100%',
  },
  orbBox: {
    width: ORB_BOX,
    height: ORB_BOX,
    alignItems: 'center',
    justifyContent: 'center',
  },
  layerCenter: {
    ...ABSOLUTE_FILL,
    alignItems: 'center',
    justifyContent: 'center',
  },
  subtitleSlot: {
    marginTop: 8,
    height: 44,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  subtitleText: {
    color: AUTH.muted,
    textAlign: 'center',
  },
});
