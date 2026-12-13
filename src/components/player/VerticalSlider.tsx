import { useMemo, useRef, useState } from 'react';
import { type LayoutChangeEvent, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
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

/**
 * RNGH-driven vertical scrubber for brightness/volume. Computes local `y` directly
 * inside the track container with zero async bridge geometry lookup, keeping the
 * thumb responsive without fighting backdrop gestures.
 */
export const VerticalSlider = ({
  value,
  onChange,
  onAdjustChange,
  icon,
}: VerticalSliderProps) => {
  const [height, setHeight] = useState(TRACK_HEIGHT_FALLBACK);
  const [dragging, setDragging] = useState(false);
  const [dragValue, setDragValue] = useState(0);

  const trackHeightRef = useRef(TRACK_HEIGHT_FALLBACK);
  const draggingRef = useRef(false);
  const onChangeRef = useRef(onChange);
  const onAdjustChangeRef = useRef(onAdjustChange);
  onChangeRef.current = onChange;
  onAdjustChangeRef.current = onAdjustChange;

  const clamp = (v: number) => Math.min(1, Math.max(0, v));

  const valueFromLocalY = (y: number) => {
    const h = trackHeightRef.current;
    if (h <= 0) return 0;
    return clamp(1 - y / h);
  };

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .hitSlop({ left: 16, right: 16, top: 8, bottom: 8 })
        .runOnJS(true)
        .onBegin((e) => {
          draggingRef.current = true;
          setDragging(true);
          onAdjustChangeRef.current?.(true);
          const v = valueFromLocalY(e.y);
          setDragValue(v);
          onChangeRef.current(v);
        })
        .onUpdate((e) => {
          const v = valueFromLocalY(e.y);
          setDragValue(v);
          onChangeRef.current(v);
        })
        .onFinalize((e) => {
          if (draggingRef.current) {
            const v = valueFromLocalY(e.y);
            onChangeRef.current(v);
          }
          draggingRef.current = false;
          setDragging(false);
          onAdjustChangeRef.current?.(false);
        }),
    [],
  );

  const onLayout = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (h > 0) {
      trackHeightRef.current = h;
      setHeight(h);
    }
  };

  const display = dragging ? dragValue : clamp(value);
  const fillHeight = display * height;
  const thumbBottom = Math.min(
    Math.max(0, height - THUMB_SIZE),
    Math.max(0, fillHeight - THUMB_SIZE / 2),
  );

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
            {Math.round(display * 100)}%
          </Text>
        </Box>
      ) : (
        <Icon as={icon} size="md" className="text-foreground" />
      )}
      <GestureDetector gesture={panGesture}>
        <View
          onLayout={onLayout}
          style={{ height: 140, width: 32, justifyContent: 'center', alignItems: 'center' }}
          collapsable={false}
        >
          <Box className="h-full w-1.5 rounded-full bg-muted-foreground/40">
            <Box
              className="absolute bottom-0 w-1.5 rounded-full bg-primary"
              style={{ height: fillHeight }}
              pointerEvents="none"
            />
          </Box>
          <Box
            className="absolute rounded-full bg-primary"
            style={{
              width: dragging ? THUMB_SIZE + 2 : THUMB_SIZE,
              height: dragging ? THUMB_SIZE + 2 : THUMB_SIZE,
              bottom: thumbBottom,
              borderWidth: dragging ? 2 : 0,
              borderColor: '#FFFFFF',
            }}
            pointerEvents="none"
          />
        </View>
      </GestureDetector>
    </VStack>
  );
};
