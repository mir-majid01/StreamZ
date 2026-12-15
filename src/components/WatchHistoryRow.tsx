import { memo } from 'react';
import { ContentRow } from '@/src/components/ContentRow';
import type { MediaItem } from '@/src/types';
import type { DeviceKind } from '@/src/utils/responsive';

interface WatchHistoryRowProps {
  items: MediaItem[];
  deviceKind: DeviceKind;
  layoutWidth: number;
  onItemPress: (item: MediaItem) => void;
  onViewMore: () => void;
  getProgress: (item: MediaItem) => number | undefined;
  getCaption: (item: MediaItem) => string | undefined;
  selectionEnabled: boolean;
  onEnterSelection: () => void;
  onExitSelection: () => void;
  onConfirmDelete: (item: MediaItem) => void;
}

export const WatchHistoryRow = memo(function WatchHistoryRow({
  items,
  deviceKind,
  layoutWidth,
  onItemPress,
  onViewMore,
  getProgress,
  getCaption,
  selectionEnabled,
  onEnterSelection,
  onExitSelection,
  onConfirmDelete,
}: WatchHistoryRowProps) {
  if (!items.length) return null;
  return (
    <ContentRow
      title="Watch History"
      data={items}
      deviceKind={deviceKind}
      screenWidth={layoutWidth}
      onItemPress={onItemPress}
      onViewMore={onViewMore}
      getProgress={getProgress}
      getCaption={getCaption}
      selectionEnabled={selectionEnabled}
      onEnterSelection={onEnterSelection}
      onExitSelection={onExitSelection}
      onConfirmDelete={onConfirmDelete}
      confirmTitle="Remove from Watch History?"
    />
  );
});
