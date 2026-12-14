import React, { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, Sparkles } from 'lucide-react-native';
import { Text } from '@/components/ui/text';
import type { ResearchStageEvent } from '@/src/services/MovieAiService';

interface AiResearchIndicatorProps {
  stages: ResearchStageEvent[];
  active: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
}

export const AiResearchIndicator = ({
  stages,
  active,
  expanded,
  onToggleExpand,
}: AiResearchIndicatorProps) => {
  const reducedMotion = useReducedMotion();
  const pulse = useSharedValue(1);

  useEffect(() => {
    if (active && !reducedMotion) {
      pulse.value = withRepeat(
        withSequence(
          withTiming(0.35, { duration: 650 }),
          withTiming(1, { duration: 650 }),
        ),
        -1,
        false,
      );
    } else {
      cancelAnimation(pulse);
      pulse.value = 1;
    }
    return () => {
      cancelAnimation(pulse);
    };
  }, [active, reducedMotion, pulse]);

  const glowStyle = useAnimatedStyle(() => ({
    opacity: pulse.value,
    transform: [{ scale: 0.92 + pulse.value * 0.08 }],
  }));

  if (stages.length === 0 && !active) return null;

  const currentStage =
    [...stages].reverse().find((s) => s.status === 'active') ??
    stages[stages.length - 1];
  const failedCount = stages.filter((s) => s.status === 'failed').length;
  const doneCount = stages.filter((s) => s.status === 'done').length;

  return (
    <View style={[styles.container, active && styles.containerActive]}>
      <Pressable onPress={onToggleExpand} style={styles.header} hitSlop={6}>
        <View style={styles.headerLeft}>
          <Animated.View style={[styles.dotWrap, glowStyle]}>
            {active ? (
              <Sparkles size={13} color="#E50914" />
            ) : failedCount > 0 ? (
              <AlertCircle size={13} color="#F59E0B" />
            ) : (
              <CheckCircle2 size={13} color="#34D399" />
            )}
          </Animated.View>
          <View style={{ flex: 1 }}>
            <Text size="2xs" bold style={styles.title} numberOfLines={1}>
              {active
                ? currentStage?.label || 'Working on your request…'
                : failedCount > 0
                  ? `Completed with ${failedCount} warning(s)`
                  : `Researched (${doneCount} stages)`}
            </Text>
            {currentStage?.detail && !expanded ? (
              <Text size="2xs" style={styles.subtitle} numberOfLines={1}>
                {currentStage.detail}
              </Text>
            ) : null}
          </View>
        </View>
        {expanded ? (
          <ChevronUp size={14} color="#9CA3AF" />
        ) : (
          <ChevronDown size={14} color="#9CA3AF" />
        )}
      </Pressable>

      {expanded && stages.length > 0 ? (
        <View style={styles.stageList}>
          {stages.map((s, idx) => (
            <View key={`${s.stage}-${idx}`} style={styles.stageRow}>
              <View
                style={[
                  styles.stagePip,
                  s.status === 'done' && styles.pipDone,
                  s.status === 'failed' && styles.pipFailed,
                  s.status === 'active' && styles.pipActive,
                ]}
              />
              <View style={{ flex: 1 }}>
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
          ))}
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#252534',
    backgroundColor: '#111119',
    marginBottom: 8,
    overflow: 'hidden',
  },
  containerActive: {
    borderColor: 'rgba(229,9,20,0.45)',
    backgroundColor: 'rgba(229,9,20,0.06)',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 8,
  },
  headerLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dotWrap: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(229,9,20,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { color: '#F3F4F6' },
  subtitle: { color: '#9CA3AF', marginTop: 1 },
  stageList: {
    borderTopWidth: 1,
    borderTopColor: '#20202E',
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  stageRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  stagePip: {
    width: 7,
    height: 7,
    borderRadius: 4,
    marginTop: 5,
    backgroundColor: '#52525B',
  },
  pipDone: { backgroundColor: '#34D399' },
  pipFailed: { backgroundColor: '#F59E0B' },
  pipActive: { backgroundColor: '#E50914' },
  stageLabel: { color: '#E5E7EB', fontWeight: '600' },
  stageDetail: { color: '#9CA3AF', marginTop: 1 },
});
