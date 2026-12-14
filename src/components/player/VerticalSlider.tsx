import { useEffect, useMemo, useRef, useState } from 'react';
import { type LayoutChangeEvent, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import type { Sun } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { VStack } from '@/components/ui/vstack';

interface VerticalSliderProps {
  /** Current value in 0..1. */
  value: number;
  onChange: (value: number) => void;
  onAdjustChange?: (adjusting: boolean) => void;
  icon: typeof Sun;
}

const TRACK_HEIGHT_FALLBACK = 140;
const THUMB_SIZE = 14;
const EMIT_THROTTLE_MS = 40;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * UI-thread Reanimated + RNGH vertical scrubber for brightness/volume.
 * Fill and thumb animate at 120fps with zero React re-renders during drag;
 * native system brightness/volume updates are throttled cleanly.
 */
export const VerticalSlider = ({
  value,
  onChange,
  onAdjustChange,
  icon,
}: VerticalSliderProps) => {
  const [dragging, setDragging] = useState(false);
  const [pctLabel, setPctLabel] = useState(() => Math.round(clamp01(value) * 100));

  const trackHeightSV = useSharedValue(TRACK_HEIGHT_FALLBACK);
  const valueSV = useSharedValue(clamp01(value));
  const draggingSV = useSharedValue(false);
  const lastEmitAtRef = useRef(0);

  const onChangeRef = useRef(onChange);
  const onAdjustChangeRef = useRef(onAdjustChange);
  onChangeRef.current = onChange;
  onAdjustChangeRef.current = onAdjustChange;

  useEffect(() => {
    if (!draggingSV.value) {
      valueSV.value = clamp01(value);
    }
  }, [value, draggingSV, valueSV]);

  const emitStart = (v: number) => {
    setDragging(true);
    setPctLabel(Math.round(v * 100));
    onAdjustChangeRef.current?.(true);
    lastEmitAtRef.current = Date.now();
    onChangeRef.current(v);
  };

  const emitMove = (v: number) => {
    const pct = Math.round(v * 100);
    setPctLabel((prev) => (prev === pct ? prev : pct));
    const now = Date.now();
    if (now - lastEmitAtRef.current >= EMIT_THROTTLE_MS) {
      lastEmitAtRef.current = now;
      onChangeRef.current(v);
    }
  };

  const emitEnd = (v: number) => {
    setDragging(false);
    setPctLabel(Math.round(v * 100));
    onChangeRef.current(v);
    onAdjustChangeRef.current?.(false);
  };

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .hitSlop({ left: 16, right: 16, top: 8, bottom: 8 })
        .onBegin((e) => {
          'worklet';
          draggingSV.value = true;
          const h = trackHeightSV.value;
          const v = h > 0 ? Math.min(1, Math.max(0, 1 - e.y / h)) : 0;
          valueSV.value = v;
          runOnJS(emitStart)(v);
        })
        .onUpdate((e) => {
          'worklet';
          const h = trackHeightSV.value;
          const v = h > 0 ? Math.min(1, Math.max(0, 1 - e.y / h)) : 0;
          valueSV.value = v;
          runOnJS(emitMove)(v);
        })
        .onFinalize((e) => {
          'worklet';
          const wasDragging = draggingSV.value;
          draggingSV.value = false;
          const h = trackHeightSV.value;
          const v = h > 0 ? Math.min(1, Math.max(0, 1 - e.y / h)) : valueSV.value;
          if (wasDragging) {
            valueSV.value = v;
            runOnJS(emitEnd)(v);
          }
        }),
    [draggingSV, trackHeightSV, valueSV],
  );

  const fillStyle = useAnimatedStyle(() => ({
    height: valueSV.value * trackHeightSV.value,
  }));

  const thumbStyle = useAnimatedStyle(() => {
    const h = trackHeightSV.value;
    const fill = valueSV.value * h;
    const bottom = Math.min(Math.max(0, h - THUMB_SIZE), Math.max(0, fill - THUMB_SIZE / 2));
    return {
      bottom,
      transform: [{ scale: draggingSV.value ? 1.15 : 1 }],
    };
  });

  const onLayout = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (h > 0) {
      trackHeightSV.value = h;
    }
  };

  return (
    <VStack space="sm" className="items-center">
      {dragging ? (
        <Box
          pointerEvents="none"
          style={{
            backgroundColor: 'rgba(10, 10, 12, 0.86)',
            borderColor: 'rgba(255, 255, 255, 0.16)',
            borderWidth: 1,
            borderRadius: 999,
            paddingHorizontal: 8,
            paddingVertical: 2,
          }}
        >
          <Text size="2xs" bold className="text-white">
            {pctLabel}%
          </Text>
        </Box>
      ) : (
        <Icon as={icon} size="md" className="text-foreground" />
      )}
      <GestureDetector gesture={panGesture}>
        <View
          onLayout={onLayout}
          style={{ height: 140, width: 34, justifyContent: 'center', alignItems: 'center' }}
          collapsable={false}
        >
          <Box className="h-full w-1.5 rounded-full bg-muted-foreground/40 overflow-hidden">
            <Animated.View
              pointerEvents="none"
              style={[
                {
                  position: 'absolute',
                  bottom: 0,
                  width: 6,
                  borderRadius: 999,
                  backgroundColor: '#E50914',
                },
                fillStyle,
              ]}
            />
          </Box>
          <Animated.View
            pointerEvents="none"
            style={[
              {
                position: 'absolute',
                width: THUMB_SIZE,
                height: THUMB_SIZE,
                borderRadius: THUMB_SIZE / 2,
                backgroundColor: '#E50914',
                borderWidth: dragging ? 2 : 0,
                borderColor: '#FFFFFF',
              },
              thumbStyle,
            ]}
          />
        </View>
      </GestureDetector>
    </VStack>
  );
};
