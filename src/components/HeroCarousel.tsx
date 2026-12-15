import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewToken,
} from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { HeroBanner } from '@/src/components/HeroBanner';
import type { MediaItem } from '@/src/types';
import type { DeviceKind } from '@/src/utils/responsive';

/** Props every hero banner variant needs, minus the per-item `item`. */
export interface HeroBannerCommonProps {
  deviceKind: DeviceKind;
  height: number;
  inMyList: boolean;
  onPlay: (item: MediaItem) => void;
  onToggleList: (item: MediaItem) => void;
  onPress: (item: MediaItem) => void;
  comingSoonLabel?: string;
}

interface HeroCarouselProps {
  items: MediaItem[];
  deviceKind: DeviceKind;
  height: number;
  width: number;
  isInList: (item: MediaItem) => boolean;
  onPlay: (item: MediaItem) => void;
  onToggleList: (item: MediaItem) => void;
  onPress: (item: MediaItem) => void;
  /**
   * When set, returning a non-empty string for an item switches its hero
   * Play button to a "Coming {date}" stand-in. Home passes this in based
   * on `getReleaseDate(item)`.
   */
  getComingSoonLabel?: (item: MediaItem) => string | undefined;
  /**
   * Swaps the banner rendered for each page. Defaults to `HeroBanner`
   * (phone/tablet, unchanged). The paging/auto-advance/dot-indicator logic
   * here stays shared across every variant.
   */
  renderBanner?: (item: MediaItem, common: HeroBannerCommonProps) => ReactNode;
}

const AUTO_ADVANCE_MS = 6000;

const HeroDots = memo(function HeroDots({
  count,
  activeIndex,
}: {
  count: number;
  activeIndex: number;
}) {
  if (count <= 1) return null;
  return (
    <HStack
      space="sm"
      className="absolute bottom-3 left-0 right-0 items-center justify-center"
      pointerEvents="none"
    >
      {Array.from({ length: count }, (_, i) => (
        <Box
          key={i}
          className={
            i === activeIndex
              ? 'h-1.5 w-4 rounded-full bg-primary'
              : 'h-1.5 w-1.5 rounded-full bg-muted-foreground/60'
          }
        />
      ))}
    </HStack>
  );
});

export const HeroCarousel = memo(function HeroCarousel({
  items,
  deviceKind,
  height,
  width,
  isInList,
  onPlay,
  onToggleList,
  onPress,
  getComingSoonLabel,
  renderBanner,
}: HeroCarouselProps) {
  const isFocused = useIsFocused();
  const listRef = useRef<FlatList<MediaItem>>(null);
  const [index, setIndex] = useState(0);
  const indexRef = useRef(0);
  indexRef.current = index;
  const draggingRef = useRef(false);

  const scrollTo = useCallback(
    (next: number) => {
      if (!items.length || draggingRef.current) return;
      const clamped = ((next % items.length) + items.length) % items.length;
      listRef.current?.scrollToIndex({ index: clamped, animated: true });
      setIndex(clamped);
    },
    [items.length],
  );

  useEffect(() => {
    if (!isFocused || items.length < 2) return;
    const timer = setInterval(() => {
      scrollTo(indexRef.current + 1);
    }, AUTO_ADVANCE_MS);
    return () => clearInterval(timer);
  }, [isFocused, items.length, scrollTo]);

  const onMomentumEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      draggingRef.current = false;
      const next = Math.round(e.nativeEvent.contentOffset.x / width);
      if (next >= 0 && next < items.length) {
        setIndex((prev) => (prev === next ? prev : next));
      }
    },
    [width, items.length],
  );

  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      const first = viewableItems[0];
      if (first?.index != null) {
        setIndex((prev) => (prev === first.index ? prev : first.index!));
      }
    },
  ).current;

  const getItemLayout = useCallback(
    (_data: ArrayLike<MediaItem> | null | undefined, i: number) => ({
      length: width,
      offset: width * i,
      index: i,
    }),
    [width],
  );

  const renderItem = useCallback(
    ({ item }: { item: MediaItem }) => {
      const common: HeroBannerCommonProps = {
        deviceKind,
        height,
        inMyList: isInList(item),
        onPlay,
        onToggleList,
        onPress,
        comingSoonLabel: getComingSoonLabel?.(item),
      };
      return (
        <Box style={{ width, height }}>
          {renderBanner ? (
            renderBanner(item, common)
          ) : (
            <HeroBanner item={item} {...common} />
          )}
        </Box>
      );
    },
    [deviceKind, height, width, isInList, onPlay, onToggleList, onPress, getComingSoonLabel, renderBanner],
  );

  if (!items.length) return null;

  return (
    <Box style={{ height }} className="w-full">
      <FlatList
        ref={listRef}
        data={items}
        horizontal
        pagingEnabled
        decelerationRate="fast"
        disableIntervalMomentum
        showsHorizontalScrollIndicator={false}
        initialNumToRender={1}
        maxToRenderPerBatch={1}
        windowSize={3}
        removeClippedSubviews
        keyExtractor={(item) => `hero-${item.media_type ?? 'm'}-${item.id}`}
        getItemLayout={getItemLayout}
        onScrollBeginDrag={() => {
          draggingRef.current = true;
        }}
        onScrollEndDrag={() => {
          draggingRef.current = false;
        }}
        onMomentumScrollEnd={onMomentumEnd}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={{ itemVisiblePercentThreshold: 60 }}
        renderItem={renderItem}
      />
      <HeroDots count={items.length} activeIndex={index} />
    </Box>
  );
});
