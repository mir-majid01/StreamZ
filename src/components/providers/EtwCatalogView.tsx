import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ExternalLink,
  Play,
  Search,
  Star,
  X,
} from 'lucide-react-native';
import { Focusable } from '@/src/components/Focusable';
import { useDebounce } from '@/src/hooks/useDebounce';
import {
  StreamZEmptyState,
  StreamZErrorState,
} from '@/src/components/streamz';
import {
  fetchEtwDetail,
  fetchEtwHome,
  searchEtw,
  type EtwItem,
  type EtwSection,
} from '@/src/services/EtwCatalogService';
import {
  BORDER_COLOR,
  BRAND_COLOR,
  FONT,
  RADIUS,
  SPACE,
  SURFACE,
  TEXT_COLOR,
} from '@/src/theme/tokens';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface EtwCatalogViewProps {
  providerName: string;
  bottomInset: number;
}

const contentTypeLabel = (contentType: string): string => {
  switch (contentType) {
    case 'Videos':
      return 'Movie';
    case 'Series':
      return 'Series';
    case 'Episodes':
      return 'Episode';
    case 'LiveTV':
      return 'Live TV';
    case 'Season':
      return 'Season';
    default:
      return contentType;
  }
};

const formatDuration = (seconds?: number): string => {
  if (!seconds || seconds <= 0) return '';
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${totalMinutes} min`;
};

const formatMetaLine = (item: EtwItem): string => {
  const year = item.releasedAt ? item.releasedAt.slice(0, 4) : '';
  const duration = formatDuration(item.durationSeconds);
  const parts = [contentTypeLabel(item.contentType), year, duration];
  if (item.episodeNo) {
    parts.push(
      item.seasonNo ? `S${item.seasonNo} E${item.episodeNo}` : `Ep ${item.episodeNo}`,
    );
  }
  return parts.filter(Boolean).join(' · ');
};

const EtwPosterCard = ({
  item,
  width,
  onPress,
}: {
  item: EtwItem;
  width: number;
  onPress: (item: EtwItem) => void;
}) => (
  <Focusable
    accessibilityLabel={`${item.title} — ${contentTypeLabel(item.contentType)} on ETV Win`}
    onPress={() => onPress(item)}
    className="rounded-xl"
    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
    style={{ width }}
  >
    <View style={{ width, gap: 6 }}>
      <View
        style={{
          width,
          height: width * 1.5,
          borderRadius: RADIUS.md,
          overflow: 'hidden',
          backgroundColor: SURFACE.mid,
          borderWidth: 1,
          borderColor: BORDER_COLOR.subtle,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {item.posterUrl ? (
          <Image
            source={{ uri: item.posterUrl }}
            resizeMode="cover"
            style={{ width: '100%', height: '100%' }}
          />
        ) : (
          <Play size={Math.max(18, width * 0.24)} color={TEXT_COLOR.tertiary} />
        )}
        {item.isPremium ? (
          <View
            style={{
              position: 'absolute',
              top: 6,
              left: 6,
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: RADIUS.sm,
              backgroundColor: 'rgba(0,0,0,0.72)',
            }}
          >
            <Text
              style={{
                color: '#F5C518',
                fontFamily: FONT.bodySemiBold,
                fontSize: 9,
                letterSpacing: 0.3,
              }}
            >
              PREMIUM
            </Text>
          </View>
        ) : null}
      </View>
      <Text
        numberOfLines={2}
        style={{
          color: TEXT_COLOR.primary,
          fontFamily: FONT.bodySemiBold,
          fontSize: 12,
          lineHeight: 16,
        }}
      >
        {item.title}
      </Text>
      <Text
        numberOfLines={1}
        style={{
          color: TEXT_COLOR.secondary,
          fontFamily: FONT.body,
          fontSize: 11,
        }}
      >
        {[contentTypeLabel(item.contentType), item.releasedAt?.slice(0, 4)]
          .filter(Boolean)
          .join(' · ')}
      </Text>
    </View>
  </Focusable>
);

const EtwShelf = ({
  section,
  cardWidth,
  onOpenItem,
}: {
  section: EtwSection;
  cardWidth: number;
  onOpenItem: (item: EtwItem) => void;
}) => (
  <View style={{ gap: SPACE.md }}>
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: SPACE.sm,
        paddingHorizontal: SPACE.lg,
      }}
    >
      <View
        style={{
          width: 3,
          height: 16,
          borderRadius: RADIUS.pill,
          backgroundColor: BRAND_COLOR.primary,
        }}
      />
      <Text
        numberOfLines={1}
        style={{
          flex: 1,
          color: TEXT_COLOR.primary,
          fontFamily: FONT.displayMedium,
          fontSize: 17,
        }}
      >
        {section.title}
      </Text>
      <Text
        style={{
          color: TEXT_COLOR.tertiary,
          fontFamily: FONT.bodyMedium,
          fontSize: 11,
        }}
      >
        {section.items.length}
      </Text>
    </View>
    <FlatList
      horizontal
      data={section.items}
      keyExtractor={(item) => `${section.id}-${item.id}`}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: SPACE.lg, gap: 12 }}
      renderItem={({ item }) => (
        <EtwPosterCard item={item} width={cardWidth} onPress={onOpenItem} />
      )}
    />
  </View>
);

const EtwDetailModal = ({
  item,
  onClose,
}: {
  item: EtwItem | null;
  onClose: () => void;
}) => {
  const insets = useSafeAreaInsets();
  const [detail, setDetail] = useState<EtwItem | null>(item);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setDetail(item);
    if (!item) return;
    let cancelled = false;
    setLoading(true);
    void fetchEtwDetail(item.id)
      .then((full) => {
        if (!cancelled && full) {
          setDetail((current) => ({
            ...current,
            ...full,
            posterUrl: current?.posterUrl ?? full.posterUrl,
            backdropUrl: current?.backdropUrl ?? full.backdropUrl,
          }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [item]);

  if (!item) return null;
  const current = detail ?? item;
  const metaLine = formatMetaLine(current);

  const openOnEtw = () => {
    if (!current.webUrl.startsWith('https://')) return;
    void Linking.openURL(current.webUrl).catch(() => {});
  };

  return (
    <Modal
      visible={Boolean(item)}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.modalBackdrop,
          {
            paddingTop: Math.max(24, insets.top + 12),
            paddingBottom: Math.max(24, insets.bottom + 12),
          },
        ]}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={styles.modalCard}>
          <View style={styles.modalHeader}>
            <Text
              numberOfLines={2}
              style={{
                flex: 1,
                color: TEXT_COLOR.primary,
                fontFamily: FONT.displayMedium,
                fontSize: 17,
                paddingRight: SPACE.sm,
              }}
            >
              {current.title}
            </Text>
            <Focusable
              onPress={onClose}
              accessibilityLabel="Close details"
              className="rounded-full p-2"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <X size={18} color={TEXT_COLOR.secondary} />
            </Focusable>
          </View>
          <ScrollView
            style={{ flexShrink: 1 }}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ padding: SPACE.lg, gap: SPACE.md }}
          >
            {current.backdropUrl || current.posterUrl ? (
              <View
                style={{
                  width: '100%',
                  aspectRatio: 16 / 9,
                  borderRadius: RADIUS.md,
                  overflow: 'hidden',
                  backgroundColor: SURFACE.mid,
                }}
              >
                <Image
                  source={{
                    uri: current.backdropUrl ?? current.posterUrl!,
                  }}
                  resizeMode="cover"
                  style={{ width: '100%', height: '100%' }}
                />
              </View>
            ) : null}

            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: SPACE.sm,
              }}
            >
              {current.rating ? (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 3,
                  }}
                >
                  <Star size={12} color="#F5C518" fill="#F5C518" />
                  <Text
                    style={{
                      color: TEXT_COLOR.primary,
                      fontFamily: FONT.bodySemiBold,
                      fontSize: 12,
                    }}
                  >
                    {current.rating.toFixed(1)}
                  </Text>
                </View>
              ) : null}
              {metaLine ? (
                <Text
                  style={{
                    color: TEXT_COLOR.secondary,
                    fontFamily: FONT.body,
                    fontSize: 12,
                  }}
                >
                  {metaLine}
                </Text>
              ) : null}
              {current.ageRating ? (
                <View
                  style={{
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                    borderRadius: RADIUS.sm,
                    borderWidth: 1,
                    borderColor: BORDER_COLOR.strong,
                  }}
                >
                  <Text
                    style={{
                      color: TEXT_COLOR.secondary,
                      fontFamily: FONT.bodyMedium,
                      fontSize: 10,
                    }}
                  >
                    {current.ageRating}
                  </Text>
                </View>
              ) : null}
            </View>

            {current.seriesName ? (
              <Text
                style={{
                  color: TEXT_COLOR.secondary,
                  fontFamily: FONT.bodyMedium,
                  fontSize: 12,
                }}
              >
                {current.seriesName}
                {current.seasonName ? ` · ${current.seasonName}` : ''}
              </Text>
            ) : null}

            {current.genres.length > 0 || current.languages.length > 0 ? (
              <Text
                style={{
                  color: TEXT_COLOR.tertiary,
                  fontFamily: FONT.body,
                  fontSize: 12,
                  lineHeight: 17,
                }}
              >
                {[
                  current.genres.length > 0
                    ? current.genres.join(', ')
                    : null,
                  current.languages.length > 0
                    ? current.languages.join(', ')
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            ) : null}

            {current.description ? (
              <Text
                style={{
                  color: TEXT_COLOR.secondary,
                  fontFamily: FONT.body,
                  fontSize: 13,
                  lineHeight: 19,
                }}
              >
                {current.description}
              </Text>
            ) : null}

            {current.casts.length > 0 ? (
              <View style={{ gap: 4 }}>
                <Text
                  style={{
                    color: TEXT_COLOR.primary,
                    fontFamily: FONT.bodySemiBold,
                    fontSize: 12,
                  }}
                >
                  Cast
                </Text>
                <Text
                  style={{
                    color: TEXT_COLOR.secondary,
                    fontFamily: FONT.body,
                    fontSize: 12,
                    lineHeight: 17,
                  }}
                >
                  {current.casts.slice(0, 12).join(', ')}
                </Text>
              </View>
            ) : null}

            {loading ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: SPACE.sm,
                }}
              >
                <ActivityIndicator size="small" color={BRAND_COLOR.primary} />
                <Text
                  style={{
                    color: TEXT_COLOR.tertiary,
                    fontFamily: FONT.body,
                    fontSize: 11,
                  }}
                >
                  Loading more details…
                </Text>
              </View>
            ) : null}
          </ScrollView>
          <View style={styles.modalFooter}>
            <Focusable
              accessibilityLabel={`Open ${current.title} on ETV Win`}
              onPress={openOnEtw}
              className="rounded-xl"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: SPACE.sm,
                  paddingVertical: 13,
                  borderRadius: RADIUS.md,
                  backgroundColor: BRAND_COLOR.primary,
                }}
              >
                <ExternalLink size={15} color={TEXT_COLOR.primary} />
                <Text
                  style={{
                    color: TEXT_COLOR.primary,
                    fontFamily: FONT.bodySemiBold,
                    fontSize: 14,
                  }}
                >
                  Open on ETV Win
                </Text>
              </View>
            </Focusable>
          </View>
        </View>
      </View>
    </Modal>
  );
};

/**
 * Dedicated ETV Win catalog experience backed by ETV Win's public catalog
 * API, replacing the generic TMDB provider listing (ETV Win is not indexed by
 * TMDB / JustWatch). Supports home shelves, live search with pagination, and
 * an in-app detail sheet with an explicit "Open on ETV Win" action.
 */
export const EtwCatalogView = ({
  providerName,
  bottomInset,
}: EtwCatalogViewProps) => {
  const { width } = useWindowDimensions();
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounce(query, 350);
  const trimmedQuery = debouncedQuery.trim();

  const [sections, setSections] = useState<EtwSection[]>([]);
  const [homeLoading, setHomeLoading] = useState(true);
  const [homeRefreshing, setHomeRefreshing] = useState(false);
  const [homeError, setHomeError] = useState<string | null>(null);

  const [results, setResults] = useState<EtwItem[]>([]);
  const [resultTotal, setResultTotal] = useState(0);
  const [resultPage, setResultPage] = useState(1);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchNonce, setSearchNonce] = useState(0);

  const [selected, setSelected] = useState<EtwItem | null>(null);

  const searchRequestRef = useRef(0);
  const loadMoreRef = useRef(false);

  const loadHome = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setHomeRefreshing(true);
    else setHomeLoading(true);
    setHomeError(null);
    try {
      const next = await fetchEtwHome({ forceRefresh });
      setSections(next);
    } catch (err) {
      setHomeError(
        err instanceof Error
          ? err.message
          : `Unable to load ${providerName} catalog.`,
      );
    } finally {
      setHomeLoading(false);
      setHomeRefreshing(false);
    }
  }, [providerName]);

  useEffect(() => {
    void loadHome(false);
  }, [loadHome]);

  useEffect(() => {
    const requestId = ++searchRequestRef.current;
    loadMoreRef.current = false;

    if (!trimmedQuery) {
      setResults([]);
      setResultTotal(0);
      setResultPage(1);
      setSearchLoading(false);
      setSearchLoadingMore(false);
      setSearchError(null);
      return;
    }

    setSearchLoading(true);
    setSearchError(null);
    setResults([]);
    setResultTotal(0);
    setResultPage(1);

    void searchEtw(trimmedQuery, { page: 1, size: 24 })
      .then((res) => {
        if (searchRequestRef.current !== requestId) return;
        setResults(res.items);
        setResultTotal(res.total);
        setResultPage(1);
      })
      .catch((err) => {
        if (searchRequestRef.current !== requestId) return;
        setSearchError(
          err instanceof Error
            ? err.message
            : `Unable to search ${providerName}.`,
        );
      })
      .finally(() => {
        if (searchRequestRef.current === requestId) setSearchLoading(false);
      });
  }, [trimmedQuery, providerName, searchNonce]);

  const loadMoreResults = useCallback(() => {
    if (
      !trimmedQuery ||
      searchLoading ||
      searchLoadingMore ||
      loadMoreRef.current ||
      results.length === 0 ||
      results.length >= resultTotal
    ) {
      return;
    }
    const nextPage = resultPage + 1;
    const requestId = searchRequestRef.current;
    loadMoreRef.current = true;
    setSearchLoadingMore(true);

    void searchEtw(trimmedQuery, { page: nextPage, size: 24 })
      .then((res) => {
        if (searchRequestRef.current !== requestId) return;
        setResults((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          const merged = [...prev];
          for (const item of res.items) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
          return merged;
        });
        setResultTotal(res.total);
        setResultPage(nextPage);
      })
      .catch(() => {})
      .finally(() => {
        if (searchRequestRef.current === requestId) {
          loadMoreRef.current = false;
          setSearchLoadingMore(false);
        }
      });
  }, [
    trimmedQuery,
    searchLoading,
    searchLoadingMore,
    results.length,
    resultTotal,
    resultPage,
  ]);

  const grid = useMemo(() => {
    const padding = 16;
    const gap = 12;
    const columns = width >= 1000 ? 5 : width >= 700 ? 4 : 3;
    const cardWidth = Math.floor(
      (width - padding * 2 - gap * (columns - 1)) / columns,
    );
    return { columns, gap, cardWidth, padding };
  }, [width]);

  const shelfCardWidth = width >= 700 ? 132 : 112;

  return (
    <View style={{ flex: 1 }}>
      {/* Search */}
      <View
        style={{
          paddingHorizontal: SPACE.lg,
          paddingTop: SPACE.sm,
          paddingBottom: SPACE.xs,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: SPACE.sm,
            minHeight: 44,
            borderRadius: RADIUS.md,
            backgroundColor: SURFACE.low,
            borderWidth: 1,
            borderColor: BORDER_COLOR.strong,
            paddingHorizontal: SPACE.md,
            paddingVertical: 6,
          }}
        >
          <Search size={17} color={TEXT_COLOR.tertiary} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={`Search movies & shows on ${providerName}…`}
            placeholderTextColor={TEXT_COLOR.tertiary}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            accessibilityLabel={`Search titles on ${providerName}`}
            style={{
              flex: 1,
              color: TEXT_COLOR.primary,
              fontFamily: FONT.body,
              fontSize: 14,
              paddingVertical: 0,
            }}
          />
          {searchLoading ? (
            <ActivityIndicator size="small" color={BRAND_COLOR.primary} />
          ) : null}
          {query.length > 0 ? (
            <Focusable
              accessibilityLabel="Clear search"
              hitSlop={10}
              onPress={() => setQuery('')}
              className="rounded-full p-1"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <X size={16} color={TEXT_COLOR.secondary} />
            </Focusable>
          ) : null}
        </View>
      </View>

      {trimmedQuery ? (
        searchLoading && results.length === 0 ? (
          <View
            style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}
          >
            <ActivityIndicator size="large" color={BRAND_COLOR.primary} />
          </View>
        ) : searchError && results.length === 0 ? (
          <StreamZErrorState
            title="Could not search catalog"
            message={searchError}
            actionLabel="Try again"
            onAction={() => setSearchNonce((n) => n + 1)}
          />
        ) : results.length === 0 ? (
          <StreamZEmptyState
            title="No ETV Win results"
            message={`Nothing on ${providerName} matched “${trimmedQuery}”.`}
            actionLabel="Clear search"
            onAction={() => setQuery('')}
          />
        ) : (
          <FlatList
            data={results}
            key={`etw-search-${grid.columns}`}
            numColumns={grid.columns}
            keyExtractor={(item) => item.id}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            columnWrapperStyle={{ gap: grid.gap }}
            contentContainerStyle={{
              paddingHorizontal: grid.padding,
              paddingTop: SPACE.md,
              paddingBottom: bottomInset + SPACE.xxxl,
              gap: grid.gap,
            }}
            onEndReached={loadMoreResults}
            onEndReachedThreshold={0.4}
            renderItem={({ item }) => (
              <EtwPosterCard
                item={item}
                width={grid.cardWidth}
                onPress={setSelected}
              />
            )}
            ListFooterComponent={
              searchLoadingMore ? (
                <View style={{ paddingVertical: SPACE.md, alignItems: 'center' }}>
                  <ActivityIndicator size="small" color={BRAND_COLOR.primary} />
                </View>
              ) : results.length >= resultTotal ? (
                <Text
                  style={{
                    textAlign: 'center',
                    paddingTop: SPACE.md,
                    color: TEXT_COLOR.tertiary,
                    fontFamily: FONT.body,
                    fontSize: 11,
                  }}
                >
                  {results.length} of {resultTotal} results
                </Text>
              ) : null
            }
          />
        )
      ) : homeLoading && sections.length === 0 ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator size="large" color={BRAND_COLOR.primary} />
        </View>
      ) : homeError && sections.length === 0 ? (
        <StreamZErrorState
          title="Could not load catalog"
          message={homeError}
          actionLabel="Try again"
          onAction={() => void loadHome(true)}
        />
      ) : sections.length === 0 ? (
        <StreamZEmptyState
          title="No catalog items"
          message={`${providerName} did not return any catalog shelves right now.`}
          actionLabel="Retry"
          onAction={() => void loadHome(true)}
        />
      ) : (
        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={homeRefreshing}
              onRefresh={() => void loadHome(true)}
              tintColor={BRAND_COLOR.primary}
            />
          }
          contentContainerStyle={{
            paddingTop: SPACE.md,
            paddingBottom: bottomInset + SPACE.xxxl,
            gap: SPACE.xxl,
          }}
        >
          {sections.map((section) => (
            <EtwShelf
              key={section.id}
              section={section}
              cardWidth={shelfCardWidth}
              onOpenItem={setSelected}
            />
          ))}
          <Text
            style={{
              paddingHorizontal: SPACE.lg,
              color: TEXT_COLOR.tertiary,
              fontFamily: FONT.body,
              fontSize: 11,
              lineHeight: 16,
            }}
          >
            Live catalog from {providerName}. Tap any title for details; playback
            and sign-in are handled on {providerName}.
          </Text>
        </ScrollView>
      )}

      <EtwDetailModal item={selected} onClose={() => setSelected(null)} />
    </View>
  );
};

const styles = StyleSheet.create({
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 460,
    maxHeight: '100%',
    alignSelf: 'center',
    backgroundColor: SURFACE.low,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: BORDER_COLOR.strong,
    overflow: 'hidden',
  },
  modalHeader: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
    borderBottomWidth: 1,
    borderBottomColor: BORDER_COLOR.subtle,
  },
  modalFooter: {
    flexShrink: 0,
    paddingHorizontal: SPACE.lg,
    paddingTop: SPACE.sm,
    paddingBottom: SPACE.lg,
    borderTopWidth: 1,
    borderTopColor: BORDER_COLOR.subtle,
  },
});
