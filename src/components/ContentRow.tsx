import { memo, useCallback, useState } from 'react';
import { FlatList } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { ContentCard } from '@/src/components/ContentCard';
import type { ProviderBadgeInfo } from '@/src/components/providers/ProviderBadge';
import { ConfirmDialog } from '@/src/components/ConfirmDialog';
import { Focusable } from '@/src/components/Focusable';
import { getTitle, type MediaItem } from '@/src/types';
import type { DeviceKind } from '@/src/utils/responsive';
import { getCardWidth, getHorizontalPadding } from '@/src/utils/responsive';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface ContentRowProps {
  title: string;
  data: MediaItem[];
  deviceKind: DeviceKind;
  screenWidth: number;
  onItemPress: (item: MediaItem) => void;
  onItemLongPress?: (item: MediaItem) => void;
  /** Optional progress lookup for Continue Watching cards. */
  getProgress?: (item: MediaItem) => number | undefined;
  /** Optional caption lookup (e.g. "S1 E3" for TV Continue Watching). */
  getCaption?: (item: MediaItem) => string | undefined;
  /** Optional subtle provider badge lookup for verified platform rows. */
  getProviderBadge?: (item: MediaItem) => ProviderBadgeInfo | undefined;
  /** When provided, renders a "View More" affordance in the header. */
  onViewMore?: () => void;

  // ---- Row-scoped selection mode ------------------------------------------
  /** When true, every card shows a top-right X and taps are suppressed. */
  selectionEnabled?: boolean;
  /** Fired when the user long-presses a card while selection is off. */
  onEnterSelection?: () => void;
  /** Fired when the user hits the row's "Done" chip. */
  onExitSelection?: () => void;
  /** Called after confirmation with the item the user chose to delete. */
  onConfirmDelete?: (item: MediaItem) => void;
  /** Header for the confirm dialog (e.g. "Remove from Continue Watching?"). */
  confirmTitle?: string;
}

const ROW_ITEM_GAP = 12;

export const ContentRow = memo(function ContentRow({
  title,
  data,
  deviceKind,
  screenWidth,
  onItemPress,
  onItemLongPress,
  getProgress,
  getCaption,
  getProviderBadge,
  onViewMore,
  selectionEnabled = false,
  onEnterSelection,
  onExitSelection,
  onConfirmDelete,
  confirmTitle = 'Remove from list?',
}: ContentRowProps) {
  const [pendingDelete, setPendingDelete] = useState<MediaItem | null>(null);
  const cardWidth = getCardWidth(deviceKind, screenWidth);
  const padding = getHorizontalPadding(deviceKind);
  const isTv = deviceKind === 'tv';

  const handleRequestDelete = useCallback((it: MediaItem) => {
    setPendingDelete(it);
  }, []);

  const handleLongPress = useCallback(
    (it: MediaItem) => {
      if (onEnterSelection) {
        if (!selectionEnabled) onEnterSelection();
        return;
      }
      onItemLongPress?.(it);
    },
    [onEnterSelection, selectionEnabled, onItemLongPress],
  );

  const keyExtractor = useCallback(
    (item: MediaItem) => `${item.media_type ?? ''}-${item.id}`,
    [],
  );

  const getItemLayout = useCallback(
    (_data: ArrayLike<MediaItem> | null | undefined, index: number) => ({
      length: cardWidth + ROW_ITEM_GAP,
      offset: (cardWidth + ROW_ITEM_GAP) * index,
      index,
    }),
    [cardWidth],
  );

  const renderItem = useCallback(
    ({ item }: { item: MediaItem }) => (
      <ContentCard
        item={item}
        width={cardWidth}
        onPress={onItemPress}
        onLongPress={
          onEnterSelection || onItemLongPress ? handleLongPress : undefined
        }
        progress={getProgress?.(item)}
        caption={getCaption?.(item)}
        providerBadge={getProviderBadge?.(item)}
        selectable={selectionEnabled}
        onRequestDelete={onConfirmDelete ? handleRequestDelete : undefined}
      />
    ),
    [
      cardWidth,
      onItemPress,
      onEnterSelection,
      onItemLongPress,
      handleLongPress,
      getProgress,
      getCaption,
      getProviderBadge,
      selectionEnabled,
      onConfirmDelete,
      handleRequestDelete,
    ],
  );

  if (!data.length) return null;

  return (
    <Box className={isTv ? 'mb-10' : 'mb-6'}>
      {title ? (
        <HStack
          className="mb-3 items-center justify-between"
          style={{ paddingHorizontal: padding }}
        >
          <HStack space="sm" className="items-center">
            <Box className="h-6 w-1 rounded-full bg-primary" />
            <Heading size={isTv ? '2xl' : 'lg'} className="text-foreground">
              {title}
            </Heading>
          </HStack>
          <HStack space="sm" className="items-center">
            {selectionEnabled ? (
              <Focusable
                onPress={onExitSelection}
                className="rounded-full bg-primary/20 px-3 py-1"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <Text size="sm" className="font-semibold text-primary">
                  Done
                </Text>
              </Focusable>
            ) : null}
            {onViewMore && !selectionEnabled ? (
              <Focusable
                onPress={onViewMore}
                className="flex-row items-center gap-1 rounded-md"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <Text size="sm" className="text-muted-foreground">
                  View More
                </Text>
                <Icon
                  as={ChevronRight}
                  size="sm"
                  className="text-muted-foreground"
                />
              </Focusable>
            ) : null}
          </HStack>
        </HStack>
      ) : null}
      <FlatList
        horizontal
        data={data}
        keyExtractor={keyExtractor}
        getItemLayout={getItemLayout}
        initialNumToRender={4}
        maxToRenderPerBatch={4}
        windowSize={3}
        updateCellsBatchingPeriod={40}
        removeClippedSubviews
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: padding, gap: ROW_ITEM_GAP }}
        renderItem={renderItem}
      />

      <ConfirmDialog
        visible={pendingDelete != null}
        title={confirmTitle}
        message={
          pendingDelete
            ? `Remove "${getTitle(pendingDelete)}"?`
            : ''
        }
        confirmLabel="Remove"
        destructive
        onConfirm={() => {
          if (pendingDelete && onConfirmDelete) onConfirmDelete(pendingDelete);
          setPendingDelete(null);
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </Box>
  );
});
