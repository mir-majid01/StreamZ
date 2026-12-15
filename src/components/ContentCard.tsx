import { memo, useCallback, useState } from 'react';
import { Pressable } from 'react-native';
import { X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Image } from '@/components/ui/image';
import { Text } from '@/components/ui/text';
import { Center } from '@/components/ui/center';
import { VStack } from '@/components/ui/vstack';
import { Icon } from '@/components/ui/icon';
import { Focusable } from '@/src/components/Focusable';
import { CardProviderBadge, type ProviderBadgeInfo } from '@/src/components/providers/ProviderBadge';
import { primaryBadgeForItem } from '@/src/services/providerDiscovery';
import { TMDBService } from '@/src/services/TMDBService';
import { reportImageFailure } from '@/src/utils/imageHealth';
import { getTitle, type MediaItem } from '@/src/types';
import { POSTER_ASPECT_RATIO } from '@/src/utils/responsive';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface ContentCardProps {
  item: MediaItem;
  width: number;
  onPress: (item: MediaItem) => void;
  onLongPress?: (item: MediaItem) => void;
  hasTVPreferredFocus?: boolean;
  showTitle?: boolean;
  /** 0..1 progress bar overlay for Continue Watching. */
  progress?: number;
  /** Optional secondary line under the title (e.g. "S1 E3"). */
  caption?: string;
  /** Optional subtle provider logo pill pinned top-left when verified. */
  providerBadge?: ProviderBadgeInfo;
  /** Optional muted metadata line beneath the title (year · type · rating). */
  subtitleMeta?: string;
  /**
   * When true, an "X" overlay is rendered in the top-right corner. Tapping it
   * calls `onRequestDelete` (typically the parent row's delete-with-confirm
   * flow). The card's regular `onPress` is suppressed while `selectable`.
   */
  selectable?: boolean;
  onRequestDelete?: (item: MediaItem) => void;
}

export const ContentCard = memo(function ContentCard({
  item,
  width,
  onPress,
  onLongPress,
  hasTVPreferredFocus,
  showTitle = true,
  progress,
  caption,
  providerBadge,
  subtitleMeta,
  selectable = false,
  onRequestDelete,
}: ContentCardProps) {
  const posterUrl = TMDBService.getImageUrl(item.poster_path, 'w300');
  const height = width * POSTER_ASPECT_RATIO;
  /**
   * Which poster URL failed, or null when nothing has failed.
   *
   * Recorded as a URL rather than a boolean because a card is reused for whatever item comes
   * next — search results, a refetched row, a list that re-renders after returning from playback.
   * A boolean flag says "this card is broken" and stays set, so the next title inherits the
   * previous one's failure and shows its name where its artwork should be. Keying the flag to the
   * URL makes it a fact about the thing actually being drawn: a new poster gets a fresh chance,
   * and the same poster that failed keeps its fallback without silently retrying every render.
   */
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showFallback = !posterUrl || failedUrl === posterUrl;

  const resolvedBadge = primaryBadgeForItem(item, providerBadge);

  const handlePress = useCallback(() => {
    if (selectable) {
      // In selection mode, tapping the card body does nothing so the
      // user can't accidentally play something while trying to prune the
      // row.
      return;
    }
    onPress(item);
  }, [selectable, onPress, item]);

  const handleLongPress = useCallback(() => {
    onLongPress?.(item);
  }, [onLongPress, item]);

  const handleDeletePress = useCallback(() => {
    onRequestDelete?.(item);
  }, [onRequestDelete, item]);

  return (
    <Focusable
      onPress={handlePress}
      onLongPress={onLongPress ? handleLongPress : undefined}
      hasTVPreferredFocus={hasTVPreferredFocus}
      className="rounded-md"
      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
    >
      <VStack space="xs" style={{ width }}>
        <Box
          className="overflow-hidden rounded-md bg-card"
          style={{ width, height }}
        >
          {showFallback ? (
            <Center className="h-full w-full p-2">
              <Text
                size="xs"
                className="text-center text-muted-foreground"
                numberOfLines={3}
              >
                {getTitle(item)}
              </Text>
            </Center>
          ) : (
            <Image
              source={{ uri: posterUrl }}
              alt={getTitle(item)}
              resizeMode="cover"
              fadeDuration={0}
              className="h-full w-full"
              onError={() => {
                setFailedUrl(posterUrl);
                reportImageFailure();
              }}
            />
          )}
          {caption ? (<Box
                className="absolute bottom-0 left-0 right-0 h-1 bg-muted/60 justify-center px-1"
                style={{ width, height: 20 }}
              >
              <Text size="xs" className="text-muted-foreground" numberOfLines={1}>
                {caption}
              </Text>
            </Box>
          ) : null}

          {progress != null && progress > 0 && (
            <Box className="absolute bottom-0 left-0 right-0 h-1 bg-muted">
              <Box
                className="h-1 bg-primary"
                style={{ width: `${Math.min(100, Math.max(0, progress * 100))}%` }}
              />
            </Box>
          )}

          {resolvedBadge && !selectable ? (
            <CardProviderBadge info={resolvedBadge} />
          ) : null}

          {selectable && onRequestDelete ? (
            <Pressable
              onPress={handleDeletePress}
              hitSlop={12}
              style={{ position: 'absolute', top: 4, right: 4, zIndex: 20 }}
            >
              <Box className="rounded-full bg-black/80 p-1.5">
                <Icon as={X} className="text-primary" />
              </Box>
            </Pressable>
          ) : null}
        </Box>
        {showTitle ? (
          <VStack space="xs">
            <Text
              size="xs"
              className="text-foreground"
              numberOfLines={2}
            >
              {getTitle(item)}
            </Text>
            {subtitleMeta ? (
              <Text
                size="xs"
                className="text-muted-foreground"
                style={{ fontSize: 10, lineHeight: 13 }}
                numberOfLines={1}
              >
                {subtitleMeta}
              </Text>
            ) : null}
          </VStack>
        ) : null}
      </VStack>
    </Focusable>
  );
});
