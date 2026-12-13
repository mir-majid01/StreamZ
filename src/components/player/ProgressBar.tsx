import { useMemo, useRef, useState } from 'react';
import { type LayoutChangeEvent, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { Box } from '@/components/ui/box';

interface ProgressBarProps {
  progress: number; // 0..1
  /** Buffered fraction 0..1 shown behind the played fill. */
  buffered?: number;
  onScrubStart?: () => void;
  onScrub: (value: number) => void;
  onScrubEnd: (value: number) => void;
}

const THUMB_SIZE = 14;

/**
 * RNGH-driven timeline scrubber. Uses local `event.x` against the measured
 * container width without async `measureInWindow` bridge delays, eliminating
 * touch jump/lag when scrubbing rapidly.
 */
export const ProgressBar = ({
  progress,
  buffered = 0,
  onScrubStart,
  onScrub,
  onScrubEnd,
}: ProgressBarProps) => {
  const [width, setWidth] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [dragValue, setDragValue] = useState(0);

  const trackWidthRef = useRef(0);
  const draggingRef = useRef(false);
  const onScrubStartRef = useRef(onScrubStart);
  const onScrubRef = useRef(onScrub);
  const onScrubEndRef = useRef(onScrubEnd);
  onScrubStartRef.current = onScrubStart;
  onScrubRef.current = onScrub;
  onScrubEndRef.current = onScrubEnd;

  const clamp = (v: number) => Math.min(1, Math.max(0, v));

  const valueFromLocalX = (x: number) => {
    const w = trackWidthRef.current;
    if (w <= 0) return 0;
    return clamp(x / w);
  };

  const scrubGesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .hitSlop({ top: 16, bottom: 16, left: 10, right: 10 })
        .runOnJS(true)
        .onBegin((e) => {
          draggingRef.current = true;
          setDragging(true);
          onScrubStartRef.current?.();
          const v = valueFromLocalX(e.x);
          setDragValue(v);
          onScrubRef.current(v);
        })
        .onUpdate((e) => {
          const v = valueFromLocalX(e.x);
          setDragValue(v);
          onScrubRef.current(v);
        })
        .onFinalize((e) => {
          if (!draggingRef.current) return;
          const v = valueFromLocalX(e.x);
          draggingRef.current = false;
          setDragging(false);
          onScrubEndRef.current(v);
        }),
    [],
  );

  const onLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (w > 0) {
      trackWidthRef.current = w;
      setWidth(w);
    }
  };

  const value = dragging ? dragValue : clamp(progress);
  const bufferedValue = clamp(buffered);
  const thumbLeft =
    width > THUMB_SIZE
      ? Math.min(width - THUMB_SIZE, Math.max(0, value * width - THUMB_SIZE / 2))
      : 0;

  return (
    <GestureDetector gesture={scrubGesture}>
      <View
        onLayout={onLayout}
        style={{ paddingVertical: 16, justifyContent: 'center' }}
        collapsable={false}
      >
        <Box
          className={`${dragging ? 'h-1.5' : 'h-1'} w-full rounded-full bg-muted-foreground/40`}
        >
          <Box
            className="absolute inset-y-0 left-0 rounded-full bg-muted-foreground/60"
            style={{ width: bufferedValue * width }}
            pointerEvents="none"
          />
          <Box
            className="h-full rounded-full bg-primary"
            style={{ width: value * width }}
            pointerEvents="none"
          />
        </Box>
        <Box
          className="absolute rounded-full bg-primary"
          style={{
            width: dragging ? THUMB_SIZE + 4 : THUMB_SIZE,
            height: dragging ? THUMB_SIZE + 4 : THUMB_SIZE,
            left: thumbLeft,
            borderWidth: dragging ? 2 : 0,
            borderColor: '#FFFFFF',
          }}
          pointerEvents="none"
        />
      </View>
    </GestureDetector>
  );
};
