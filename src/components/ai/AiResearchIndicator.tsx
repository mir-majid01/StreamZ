import React, { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { AlertCircle, Check, ChevronDown, ChevronUp } from 'lucide-react-native';
import { Text } from '@/components/ui/text';
import type { ResearchStageEvent } from '@/src/services/MovieAiService';
import { BRAND_COLOR, RADIUS, SURFACE, TEXT_COLOR } from '@/src/theme/tokens';

interface AiResearchIndicatorProps {
  stages: ResearchStageEvent[];
  active: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
}

const StageWaveDot = ({
  delayMs,
  active,
  reducedMotion,
}: {
  delayMs: number;
  active: boolean;
  reducedMotion: boolean;
}) => {
  const progress = useSharedValue(0.35);

  useEffect(() => {
    if (active && !reducedMotion) {
      progress.value = withDelay(
        delayMs,
        withRepeat(
          withSequence(
            withTiming(1, { duration: 420, easing: Easing.inOut(Easing.ease) }),
            withTiming(0.28, { duration: 420, easing: Easing.inOut(Easing.ease) }),
          ),
          -1,
          false,
        ),
      );
    } else {
      cancelAnimation(progress);
      progress.value = active ? 0.9 : 0.4;
    }
    return () => cancelAnimation(progress);
  }, [active, delayMs, progress, reducedMotion]);

  const style = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scaleY: 0.6 + progress.value * 0.6 }],
  }));

  return <Animated.View style={[styles.waveBar, style]} />;
};

export const AiResearchIndicator = ({
  stages,
  active,
  expanded,
  onToggleExpand,
}: AiResearchIndicatorProps) => {
  const reducedMotion = useReducedMotion();
  const sweep = useSharedValue(0);

  useEffect(() => {
    if (active && !reducedMotion) {
      sweep.value = 0;
      sweep.value = withRepeat(
        withTiming(1, { duration: 1400, easing: Easing.inOut(Easing.ease) }),
        -1,
        false,
      );
    } else {
      cancelAnimation(sweep);
      sweep.value = 0;
    }
    return () => cancelAnimation(sweep);
  }, [active, reducedMotion, sweep]);

  const shimmerStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -120 + sweep.value * 360 }],
    opacity: active && !reducedMotion ? 0.85 : 0,
  }));

  if (stages.length === 0 && !active) return null;

  const currentStage =
    [...stages].reverse().find((s) => s.status === 'active') ??
    stages[stages.length - 1];
  const failedCount = stages.filter((s) => s.status === 'failed').length;
  const doneCount = stages.filter((s) => s.status === 'done').length;

  return (
    <View style={[styles.shell, active && styles.shellActive]}>
      <Pressable
        onPress={onToggleExpand}
        style={styles.pillRow}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={expanded ? 'Collapse research steps' : 'Expand research steps'}
      >
        <View style={styles.left}>
          {active ? (
            <View style={styles.waveWrap}>
              <StageWaveDot delayMs={0} active={active} reducedMotion={Boolean(reducedMotion)} />
              <StageWaveDot delayMs={140} active={active} reducedMotion={Boolean(reducedMotion)} />
              <StageWaveDot delayMs={280} active={active} reducedMotion={Boolean(reducedMotion)} />
            </View>
          ) : failedCount > 0 ? (
            <View style={[styles.badgeCircle, styles.badgeWarn]}>
              <AlertCircle size={11} color="#F59E0B" />
            </View>
          ) : (
            <View style={[styles.badgeCircle, styles.badgeDone]}>
              <Check size={11} color="#34D399" />
            </View>
          )}

          <View style={{ flex: 1 }}>
            <Text size="2xs" bold style={styles.label} numberOfLines={1}>
              {active
                ? currentStage?.label || 'Searching sources…'
                : failedCount > 0
                  ? `Finished with ${failedCount} warning${failedCount === 1 ? '' : 's'}`
                  : `Verified across ${doneCount} step${doneCount === 1 ? '' : 's'}`}
            </Text>
            {currentStage?.detail && !expanded ? (
              <Text size="2xs" style={styles.detail} numberOfLines={1}>
                {currentStage.detail}
              </Text>
            ) : null}
          </View>
        </View>

        <View style={styles.right}>
          {stages.length > 0 ? (
            <View style={styles.miniDots}>
              {stages.slice(-5).map((s, idx) => (
                <View
                  key={`dot-${s.stage}-${idx}`}
                  style={[
                    styles.miniDot,
                    s.status === 'done' && styles.dotDone,
                    s.status === 'failed' && styles.dotWarn,
                    s.status === 'active' && styles.dotActive,
                  ]}
                />
              ))}
            </View>
          ) : null}
          {expanded ? (
            <ChevronUp size={13} color={TEXT_COLOR.tertiary} />
          ) : (
            <ChevronDown size={13} color={TEXT_COLOR.tertiary} />
          )}
        </View>
      </Pressable>

      {active && !reducedMotion ? (
        <View style={styles.progressTrack} pointerEvents="none">
          <Animated.View style={[styles.progressShimmer, shimmerStyle]} />
        </View>
      ) : null}

      {expanded && stages.length > 0 ? (
        <View style={styles.timeline}>
          {stages.map((s, idx) => {
            const isLast = idx === stages.length - 1;
            return (
              <View key={`${s.stage}-${idx}`} style={styles.timelineRow}>
                <View style={styles.railCol}>
                  <View
                    style={[
                      styles.node,
                      s.status === 'done' && styles.dotDone,
                      s.status === 'failed' && styles.dotWarn,
                      s.status === 'active' && styles.dotActive,
                    ]}
                  />
                  {!isLast ? <View style={styles.railLine} /> : null}
                </View>
                <View style={styles.stageBody}>
                  <Text size="2xs" style={styles.stageLabel}>
                    {s.label}
                  </Text>
                  {s.detail ? (
                    <Text size="2xs" style={styles.stageDetail}>
                      {s.detail}
                    </Text>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  shell: {
    borderRadius: RADIUS.md,
    backgroundColor: SURFACE.low,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.07)',
    marginBottom: 8,
    overflow: 'hidden',
  },
  shellActive: {
    backgroundColor: SURFACE.mid,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  pillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 11,
    paddingVertical: 8,
    gap: 10,
  },
  left: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  waveWrap: {
    width: 18,
    height: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2.5,
  },
  waveBar: {
    width: 3,
    height: 12,
    borderRadius: 2,
    backgroundColor: BRAND_COLOR.bright,
  },
  badgeCircle: {
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeDone: { backgroundColor: 'rgba(52,211,153,0.14)' },
  badgeWarn: { backgroundColor: 'rgba(245,158,11,0.14)' },
  label: { color: TEXT_COLOR.primary, letterSpacing: -0.1 },
  detail: { color: TEXT_COLOR.tertiary, marginTop: 1 },
  miniDots: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  miniDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  dotDone: { backgroundColor: '#34D399' },
  dotWarn: { backgroundColor: '#F59E0B' },
  dotActive: { backgroundColor: BRAND_COLOR.bright },
  progressTrack: {
    height: 2,
    width: '100%',
    backgroundColor: 'rgba(255,255,255,0.05)',
    overflow: 'hidden',
  },
  progressShimmer: {
    width: 120,
    height: 2,
    borderRadius: 2,
    backgroundColor: BRAND_COLOR.bright,
  },
  timeline: {
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.06)',
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 6,
  },
  timelineRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 10,
  },
  railCol: {
    width: 10,
    alignItems: 'center',
  },
  node: {
    width: 7,
    height: 7,
    borderRadius: 4,
    marginTop: 4,
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  railLine: {
    flex: 1,
    width: 1,
    marginTop: 3,
    marginBottom: 2,
    backgroundColor: 'rgba(255,255,255,0.1)',
    minHeight: 12,
  },
  stageBody: {
    flex: 1,
    paddingBottom: 8,
  },
  stageLabel: {
    color: TEXT_COLOR.primary,
    fontWeight: '600',
  },
  stageDetail: {
    color: TEXT_COLOR.tertiary,
    marginTop: 1,
  },
});
