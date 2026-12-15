import { memo, useCallback, useMemo } from 'react';
import { ContentRow } from '@/src/components/ContentRow';
import { TopTenRow } from '@/src/components/TopTenRow';
import type { ProviderBadgeInfo } from '@/src/components/providers/ProviderBadge';
import { ACTIVE_STREAMING_PROVIDERS } from '@/src/config/streamingProviders';
import type { HomeRow } from '@/src/hooks/useHomeData';
import type { MediaItem } from '@/src/types';
import type { DeviceKind } from '@/src/utils/responsive';

interface CatalogRowProps {
  row: HomeRow;
  deviceKind: DeviceKind;
  screenWidth: number;
  onItemPress: (item: MediaItem) => void;
  onViewMore: () => void;
}

const providerBadgeForRow = (row: HomeRow): ProviderBadgeInfo | undefined => {
  const q = row.query;
  if (
    q.kind !== 'providerMixed' &&
    q.kind !== 'providerMovie' &&
    q.kind !== 'providerTv'
  ) {
    return undefined;
  }
  const matched = ACTIVE_STREAMING_PROVIDERS.find((p) =>
    p.fallbackTmdbIds.includes(q.providerId),
  );
  if (!matched) return undefined;
  return {
    providerId: matched.id,
    name: matched.shortName,
    isSquareIcon: matched.isSquareIcon,
  };
};

export const CatalogRow = memo(function CatalogRow({
  row,
  deviceKind,
  screenWidth,
  onItemPress,
  onViewMore,
}: CatalogRowProps) {
  const rowBadge = useMemo(() => providerBadgeForRow(row), [row]);
  const getProviderBadge = useCallback(
    () => rowBadge,
    [rowBadge],
  );
  return row.variant === 'topTen' ? (
    <TopTenRow
      title={row.title}
      data={row.data}
      deviceKind={deviceKind}
      screenWidth={screenWidth}
      onItemPress={onItemPress}
      onViewMore={onViewMore}
    />
  ) : (
    <ContentRow
      title={row.title}
      data={row.data}
      deviceKind={deviceKind}
      screenWidth={screenWidth}
      onItemPress={onItemPress}
      getProviderBadge={rowBadge ? getProviderBadge : undefined}
      onViewMore={onViewMore}
    />
  );
});
