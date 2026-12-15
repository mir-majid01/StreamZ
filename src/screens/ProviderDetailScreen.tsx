import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ExternalLink, Star } from 'lucide-react-native';
import { getProviderById } from '@/src/config/streamingProviders';
import {
  MusicProviderView,
  ProviderLogo,
  type ProviderBadgeInfo,
} from '@/src/components/providers';
import { ContentCard } from '@/src/components/ContentCard';
import {
  StreamZEmptyState,
  StreamZErrorState,
} from '@/src/components/streamz';
import { useWatchProviders } from '@/src/hooks/useWatchProviders';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { TMDBService } from '@/src/services/TMDBService';
import {
  interleaveByPopularity,
  tagMedia,
} from '@/src/services/categories';
import {
  buildProviderOverviewData,
  formatProviderCount,
  isoDateDaysAgo,
  isSafeHttpsUrl,
  tagItemsWithProvider,
} from '@/src/services/providerDiscovery';
import {
  getCardWidth,
  getGridColumns,
  getHorizontalPadding,
  getLayoutSize,
} from '@/src/utils/responsive';
import {
  BORDER_COLOR,
  BRAND_COLOR,
  FONT,
  GRADIENT,
  RADIUS,
  SPACE,
  SURFACE,
  TEXT_COLOR,
} from '@/src/theme/tokens';
import {
  getReleaseDate,
  getTitle,
  type MediaItem,
  type Movie,
  type TVShow,
} from '@/src/types';
import type { RootStackScreenProps } from '@/src/navigation/types';

type ProviderTab = 'overview' | 'movies' | 'tv' | 'trending' | 'popular';

const VIDEO_TABS: readonly { key: ProviderTab; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'movies', label: 'Movies' },
  { key: 'tv', label: 'TV Shows' },
  { key: 'trending', label: 'Trending' },
  { key: 'popular', label: 'Popular' },
];

const formatItemMeta = (item: MediaItem): string => {
  const date = getReleaseDate(item);
  const year = date ? date.slice(0, 4) : '';
  const type = item.media_type === 'tv' ? 'TV' : 'Movie';
  const rating =
    item.vote_average && item.vote_average > 0
      ? `★ ${item.vote_average.toFixed(1)}`
      : '';
  return [year, type, rating].filter(Boolean).join(' · ');
};

const itemKey = (item: MediaItem) => `${item.media_type ?? 'movie'}-${item.id}`;

export const ProviderDetailScreen = ({
  route,
  navigation,
}: RootStackScreenProps<'ProviderDetail'>) => {
  const { providerId } = route.params;
  const provider = getProviderById(providerId);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const deviceKind = useDeviceKind();
  const layout = getLayoutSize(width, height);
  const padding = getHorizontalPadding(deviceKind);
  const { loading: registryLoading, resolve } = useWatchProviders();

  const resolved = useMemo(
    () => (provider ? resolve(provider) : null),
    [provider, resolve],
  );
  const tmdbProviderId = resolved?.tmdbProviderId;
  const queryRegion = resolved?.queryRegion ?? provider?.defaultRegion ?? 'US';

  const [tab, setTab] = useState<ProviderTab>('overview');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState<number | null>(null);

  const [movies, setMovies] = useState<MediaItem[]>([]);
  const [tv, setTv] = useState<MediaItem[]>([]);
  const [trending, setTrending] = useState<MediaItem[]>([]);

  // Tab pagination state
  const [tabItems, setTabItems] = useState<MediaItem[]>([]);
  const [tabPage, setTabPage] = useState(1);
  const [tabLoading, setTabLoading] = useState(false);
  const [tabLoadingMore, setTabLoadingMore] = useState(false);
  const [tabReachedEnd, setTabReachedEnd] = useState(false);
  const tabSeenRef = useRef<Set<string>>(new Set());

  const badgeInfo: ProviderBadgeInfo | undefined = useMemo(
    () =>
      provider
        ? {
            providerId: provider.id,
            name: provider.shortName,
            isSquareIcon: provider.isSquareIcon,
            logoUrl: resolved?.tmdbLogoUrl,
          }
        : undefined,
    [provider, resolved?.tmdbLogoUrl],
  );

  const fetchOverview = useCallback(
    async (isRefresh = false) => {
      if (!provider || !provider.supportsVideoCatalog) {
        setLoading(false);
        return;
      }
      if (!tmdbProviderId) {
        if (!registryLoading) {
          setMovies([]);
          setTv([]);
          setTrending([]);
          setTotalCount(null);
          setLoading(false);
          setRefreshing(false);
        }
        return;
      }

      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        const recentDate = isoDateDaysAgo(180);
        const [moviesRes, tvRes, trendingMoviesRes, trendingTvRes] =
          await Promise.all([
            TMDBService.discoverByWatchProviderOptions('movie', tmdbProviderId, {
              page: 1,
              region: queryRegion,
              sortBy: 'popularity.desc',
            }),
            TMDBService.discoverByWatchProviderOptions('tv', tmdbProviderId, {
              page: 1,
              region: queryRegion,
              sortBy: 'popularity.desc',
            }),
            TMDBService.discoverByWatchProviderOptions('movie', tmdbProviderId, {
              page: 1,
              region: queryRegion,
              sortBy: 'popularity.desc',
              releaseDateGte: recentDate,
            }).catch(() => null),
            TMDBService.discoverByWatchProviderOptions('tv', tmdbProviderId, {
              page: 1,
              region: queryRegion,
              sortBy: 'popularity.desc',
              releaseDateGte: recentDate,
            }).catch(() => null),
          ]);

        const taggedMovies = tagItemsWithProvider(
          tagMedia(moviesRes.results as Movie[], 'movie'),
          provider.id,
          queryRegion,
          tmdbProviderId,
        );
        const taggedTv = tagItemsWithProvider(
          tagMedia(tvRes.results as TVShow[], 'tv'),
          provider.id,
          queryRegion,
          tmdbProviderId,
        );
        const recentPool = interleaveByPopularity(
          tagMedia((trendingMoviesRes?.results ?? []) as Movie[], 'movie'),
          tagMedia((trendingTvRes?.results ?? []) as TVShow[], 'tv'),
        );
        const taggedTrending = tagItemsWithProvider(
          recentPool.length > 0
            ? recentPool
            : interleaveByPopularity(taggedMovies, taggedTv),
          provider.id,
          queryRegion,
          tmdbProviderId,
        );

        const realTotal =
          (moviesRes.total_results ?? 0) + (tvRes.total_results ?? 0);
        setTotalCount(realTotal > 0 ? realTotal : null);
        setMovies(taggedMovies);
        setTv(taggedTv);
        setTrending(taggedTrending);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load catalog listings for this platform.',
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [provider, tmdbProviderId, queryRegion, registryLoading],
  );

  useEffect(() => {
    if (!provider || !provider.supportsVideoCatalog) {
      setLoading(false);
      return;
    }
    if (registryLoading && !tmdbProviderId) return;
    void fetchOverview(false);
  }, [provider, tmdbProviderId, registryLoading, fetchOverview]);

  const fetchTabPage = useCallback(
    async (targetTab: Exclude<ProviderTab, 'overview'>, page: number) => {
      if (!provider || !tmdbProviderId) return [];
      const recentDate = isoDateDaysAgo(180);

      if (targetTab === 'movies') {
        const res = await TMDBService.discoverByWatchProviderOptions(
          'movie',
          tmdbProviderId,
          { page, region: queryRegion, sortBy: 'popularity.desc' },
        );
        return tagItemsWithProvider(
          tagMedia(res.results as Movie[], 'movie'),
          provider.id,
          queryRegion,
          tmdbProviderId,
        );
      }
      if (targetTab === 'tv') {
        const res = await TMDBService.discoverByWatchProviderOptions(
          'tv',
          tmdbProviderId,
          { page, region: queryRegion, sortBy: 'popularity.desc' },
        );
        return tagItemsWithProvider(
          tagMedia(res.results as TVShow[], 'tv'),
          provider.id,
          queryRegion,
          tmdbProviderId,
        );
      }
      const [m, t] = await Promise.all([
        TMDBService.discoverByWatchProviderOptions('movie', tmdbProviderId, {
          page,
          region: queryRegion,
          sortBy: targetTab === 'popular' ? 'vote_count.desc' : 'popularity.desc',
          releaseDateGte: targetTab === 'trending' ? recentDate : undefined,
        }),
        TMDBService.discoverByWatchProviderOptions('tv', tmdbProviderId, {
          page,
          region: queryRegion,
          sortBy: targetTab === 'popular' ? 'vote_count.desc' : 'popularity.desc',
          releaseDateGte: targetTab === 'trending' ? recentDate : undefined,
        }),
      ]);
      return tagItemsWithProvider(
        interleaveByPopularity(
          tagMedia(m.results as Movie[], 'movie'),
          tagMedia(t.results as TVShow[], 'tv'),
        ),
        provider.id,
        queryRegion,
        tmdbProviderId,
      );
    },
    [provider, tmdbProviderId, queryRegion],
  );

  useEffect(() => {
    if (tab === 'overview' || !provider?.supportsVideoCatalog || !tmdbProviderId) {
      return;
    }
    let cancelled = false;
    tabSeenRef.current = new Set();
    setTabPage(1);
    setTabReachedEnd(false);
    setTabLoading(true);
    setTabItems([]);

    void fetchTabPage(tab, 1)
      .then((results) => {
        if (cancelled) return;
        results.forEach((i) => tabSeenRef.current.add(itemKey(i)));
        setTabItems(results);
        if (results.length === 0) setTabReachedEnd(true);
      })
      .catch(() => {
        if (!cancelled) setTabReachedEnd(true);
      })
      .finally(() => {
        if (!cancelled) setTabLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tab, provider?.supportsVideoCatalog, tmdbProviderId, fetchTabPage]);

  const onEndReached = useCallback(() => {
    if (
      tab === 'overview' ||
      tabLoading ||
      tabLoadingMore ||
      tabReachedEnd ||
      !tmdbProviderId
    ) {
      return;
    }
    const next = tabPage + 1;
    setTabLoadingMore(true);
    setTabPage(next);
    void fetchTabPage(tab, next)
      .then((results) => {
        if (!results.length) {
          setTabReachedEnd(true);
          return;
        }
        const fresh = results.filter((i) => !tabSeenRef.current.has(itemKey(i)));
        fresh.forEach((i) => tabSeenRef.current.add(itemKey(i)));
        if (!fresh.length) {
          setTabReachedEnd(true);
          return;
        }
        setTabItems((prev) => [...prev, ...fresh]);
      })
      .catch(() => setTabReachedEnd(true))
      .finally(() => setTabLoadingMore(false));
  }, [tab, tabLoading, tabLoadingMore, tabReachedEnd, tabPage, tmdbProviderId, fetchTabPage]);

  const overview = useMemo(
    () =>
      buildProviderOverviewData({
        trending,
        movies,
        tv,
        popular: interleaveByPopularity(movies, tv),
      }),
    [trending, movies, tv],
  );

  const openDetail = useCallback(
    (item: MediaItem) => {
      navigation.push('Detail', { item });
    },
    [navigation],
  );

  const openOfficialSite = useCallback(() => {
    if (!provider || !isSafeHttpsUrl(provider.externalUrl)) return;
    void Linking.openURL(provider.externalUrl).catch(() => {});
  }, [provider]);

  if (!provider) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: '#050505',
          paddingTop: insets.top,
        }}
      >
        <StreamZErrorState
          title="Platform not found"
          message="This streaming platform identifier is not recognized."
          actionLabel="Go Back"
          onAction={() => navigation.goBack()}
        />
      </View>
    );
  }

  const columns = getGridColumns(deviceKind);
  const gap = 12;
  const gridCardWidth = (layout.width - padding * 2 - gap * (columns - 1)) / columns;
  const rowCardWidth = getCardWidth(deviceKind, layout.width);
  const countLabel = formatProviderCount(totalCount);

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: '#050505',
        paddingTop: insets.top,
      }}
    >
      {/* Editorial Provider Header */}
      <View
        style={{
          paddingHorizontal: padding,
          paddingTop: SPACE.sm,
          paddingBottom: SPACE.md,
          borderBottomWidth: 1,
          borderBottomColor: BORDER_COLOR.subtle,
          backgroundColor: '#080808',
          gap: SPACE.md,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            hitSlop={10}
            onPress={() => navigation.goBack()}
            style={({ pressed }) => ({
              width: 40,
              height: 40,
              borderRadius: RADIUS.pill,
              backgroundColor: SURFACE.low,
              borderWidth: 1,
              borderColor: BORDER_COLOR.subtle,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <ArrowLeft size={20} color={TEXT_COLOR.primary} />
          </Pressable>

          {isSafeHttpsUrl(provider.externalUrl) ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={`Visit ${provider.name}`}
              hitSlop={8}
              onPress={openOfficialSite}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: RADIUS.pill,
                backgroundColor: SURFACE.low,
                borderWidth: 1,
                borderColor: BORDER_COLOR.strong,
                opacity: pressed ? 0.72 : 1,
              })}
            >
              <Text
                style={{
                  color: TEXT_COLOR.secondary,
                  fontFamily: FONT.bodyMedium,
                  fontSize: 12,
                }}
              >
                Official Site
              </Text>
              <ExternalLink size={13} color={TEXT_COLOR.secondary} />
            </Pressable>
          ) : null}
        </View>

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: SPACE.md,
          }}
        >
          <View
            style={{
              width: 82,
              height: 54,
              borderRadius: RADIUS.md,
              backgroundColor: SURFACE.low,
              borderWidth: 1,
              borderColor: BORDER_COLOR.strong,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 10,
              paddingVertical: 8,
            }}
          >
            <ProviderLogo
              name={provider.name}
              logoAsset={provider.logoAsset}
              logoUrl={resolved?.tmdbLogoUrl}
              isSquareIcon={provider.isSquareIcon}
              width={62}
              height={34}
              borderRadius={8}
            />
          </View>

          <View style={{ flex: 1, gap: 3 }}>
            <Text
              numberOfLines={1}
              style={{
                color: TEXT_COLOR.primary,
                fontFamily: FONT.displayMedium,
                fontSize: 20,
                letterSpacing: -0.2,
              }}
            >
              {provider.name}
            </Text>
            <Text
              style={{
                color: TEXT_COLOR.secondary,
                fontFamily: FONT.bodyMedium,
                fontSize: 12,
              }}
            >
              {provider.categoryLabel}
              {countLabel ? ` · ${countLabel}` : ''}
            </Text>
          </View>
        </View>

        <Text
          numberOfLines={2}
          style={{
            color: TEXT_COLOR.tertiary,
            fontFamily: FONT.body,
            fontSize: 13,
            lineHeight: 18,
          }}
        >
          {provider.description}
        </Text>
      </View>

      {/* Music Platforms use a separate non-video discovery experience */}
      {!provider.supportsVideoCatalog ? (
        <MusicProviderView
          provider={provider}
          region={queryRegion}
          bottomInset={insets.bottom}
        />
      ) : (
        <>
          {/* Horizontal Video Tabs */}
          <View
            style={{
              borderBottomWidth: 1,
              borderBottomColor: BORDER_COLOR.subtle,
              backgroundColor: '#050505',
            }}
          >
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{
                paddingHorizontal: padding,
                gap: SPACE.sm,
                paddingVertical: SPACE.sm,
              }}
            >
              {VIDEO_TABS.map((t) => {
                const selected = tab === t.key;
                return (
                  <Pressable
                    key={t.key}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    onPress={() => setTab(t.key)}
                    style={({ pressed }) => ({
                      paddingHorizontal: 14,
                      paddingVertical: 8,
                      borderRadius: RADIUS.pill,
                      backgroundColor: selected ? BRAND_COLOR.primary : SURFACE.low,
                      borderWidth: 1,
                      borderColor: selected
                        ? BRAND_COLOR.primary
                        : BORDER_COLOR.subtle,
                      opacity: pressed ? 0.78 : 1,
                    })}
                  >
                    <Text
                      style={{
                        color: selected ? TEXT_COLOR.primary : TEXT_COLOR.secondary,
                        fontFamily: selected ? FONT.bodySemiBold : FONT.bodyMedium,
                        fontSize: 13,
                      }}
                    >
                      {t.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>

          {/* Content Area */}
          {loading ? (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
              <ActivityIndicator size="large" color={BRAND_COLOR.primary} />
            </View>
          ) : !tmdbProviderId ? (
            <StreamZEmptyState
              title="External catalog not indexed"
              message={`Live listings for ${provider.name} are not currently available through TMDB for your region. You can visit ${provider.name} directly using Official Site above.`}
              actionLabel={
                isSafeHttpsUrl(provider.externalUrl) ? `Open ${provider.shortName}` : undefined
              }
              onAction={
                isSafeHttpsUrl(provider.externalUrl) ? openOfficialSite : undefined
              }
            />
          ) : error && movies.length === 0 && tv.length === 0 ? (
            <StreamZErrorState
              title="Could not load catalog"
              message={error}
              actionLabel="Try again"
              onAction={() => void fetchOverview(false)}
            />
          ) : tab === 'overview' ? (
            <ScrollView
              showsVerticalScrollIndicator={false}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={() => void fetchOverview(true)}
                  tintColor={BRAND_COLOR.primary}
                />
              }
              contentContainerStyle={{
                paddingTop: SPACE.lg,
                paddingBottom: insets.bottom + SPACE.xxxl,
                gap: SPACE.xxl,
              }}
            >
              {/* Featured Spotlight */}
              {overview.featured ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Featured on ${provider.name}: ${getTitle(overview.featured)}`}
                  onPress={() => openDetail(overview.featured!)}
                  style={({ pressed }) => ({
                    marginHorizontal: padding,
                    borderRadius: RADIUS.lg,
                    overflow: 'hidden',
                    backgroundColor: SURFACE.low,
                    borderWidth: 1,
                    borderColor: pressed ? BRAND_COLOR.primary : BORDER_COLOR.subtle,
                    height: 204,
                    opacity: pressed ? 0.92 : 1,
                  })}
                >
                  {overview.featured.backdrop_path || overview.featured.poster_path ? (
                    <Image
                      source={{
                        uri: TMDBService.getImageUrl(
                          overview.featured.backdrop_path ??
                            overview.featured.poster_path,
                          'w780',
                        ),
                      }}
                      resizeMode="cover"
                      style={{ position: 'absolute', width: '100%', height: '100%' }}
                    />
                  ) : null}
                  <LinearGradient
                    colors={GRADIENT.scrim}
                    style={{ position: 'absolute', inset: 0 }}
                  />
                  <View
                    style={{
                      flex: 1,
                      justifyContent: 'flex-end',
                      padding: SPACE.lg,
                      gap: 5,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: SPACE.sm,
                      }}
                    >
                      <View
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: RADIUS.sm,
                          backgroundColor: 'rgba(229,9,20,0.9)',
                        }}
                      >
                        <Text
                          style={{
                            color: TEXT_COLOR.primary,
                            fontFamily: FONT.bodySemiBold,
                            fontSize: 10,
                            letterSpacing: 0.4,
                            textTransform: 'uppercase',
                          }}
                        >
                          Featured
                        </Text>
                      </View>
                      <Text
                        style={{
                          color: TEXT_COLOR.secondary,
                          fontFamily: FONT.bodyMedium,
                          fontSize: 11,
                        }}
                      >
                        External listing · {queryRegion}
                      </Text>
                    </View>
                    <Text
                      numberOfLines={2}
                      style={{
                        color: TEXT_COLOR.primary,
                        fontFamily: FONT.display,
                        fontSize: 20,
                        letterSpacing: -0.3,
                      }}
                    >
                      {getTitle(overview.featured)}
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      {overview.featured.vote_average && overview.featured.vote_average > 0 ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                          <Star size={12} color="#F5C518" fill="#F5C518" />
                          <Text
                            style={{
                              color: TEXT_COLOR.primary,
                              fontFamily: FONT.bodySemiBold,
                              fontSize: 12,
                            }}
                          >
                            {overview.featured.vote_average.toFixed(1)}
                          </Text>
                        </View>
                      ) : null}
                      <Text
                        style={{
                          color: TEXT_COLOR.secondary,
                          fontFamily: FONT.body,
                          fontSize: 12,
                        }}
                      >
                        {formatItemMeta(overview.featured)}
                      </Text>
                    </View>
                  </View>
                </Pressable>
              ) : null}

              {/* Overview Shelves */}
              {overview.sections.length === 0 ? (
                <StreamZEmptyState
                  title="No titles found"
                  message={`No movies or series were returned for ${provider.name} in ${queryRegion}.`}
                />
              ) : (
                overview.sections.map((section) => (
                  <View key={section.id} style={{ gap: SPACE.md }}>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingHorizontal: padding,
                      }}
                    >
                      <View
                        style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}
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
                          style={{
                            color: TEXT_COLOR.primary,
                            fontFamily: FONT.displayMedium,
                            fontSize: 17,
                          }}
                        >
                          {section.title}
                        </Text>
                      </View>
                    </View>
                    <FlatList
                      horizontal
                      data={section.items}
                      keyExtractor={itemKey}
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{
                        paddingHorizontal: padding,
                        gap: 12,
                      }}
                      renderItem={({ item }) => (
                        <ContentCard
                          item={item}
                          width={rowCardWidth}
                          onPress={openDetail}
                          providerBadge={badgeInfo}
                          subtitleMeta={formatItemMeta(item)}
                        />
                      )}
                    />
                  </View>
                ))
              )}

              {/* Availability Honesty Note */}
              <Text
                style={{
                  paddingHorizontal: padding,
                  color: TEXT_COLOR.tertiary,
                  fontFamily: FONT.body,
                  fontSize: 11,
                  lineHeight: 16,
                }}
              >
                Platform availability shown for region {queryRegion} reflects external
                catalogue metadata from TMDB and does not guarantee direct hosting by
                {` ${provider.name}`}.
              </Text>
            </ScrollView>
          ) : tabLoading ? (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
              <ActivityIndicator size="large" color={BRAND_COLOR.primary} />
            </View>
          ) : (
            <FlatList
              data={tabItems}
              key={`provider-grid-${tab}-${columns}`}
              numColumns={columns}
              keyExtractor={itemKey}
              columnWrapperStyle={{ gap }}
              showsVerticalScrollIndicator={false}
              onEndReached={onEndReached}
              onEndReachedThreshold={0.5}
              contentContainerStyle={{
                paddingHorizontal: padding,
                paddingTop: SPACE.md,
                paddingBottom: insets.bottom + SPACE.xxl,
                gap,
                flexGrow: tabItems.length === 0 ? 1 : undefined,
              }}
              renderItem={({ item }) => (
                <ContentCard
                  item={item}
                  width={gridCardWidth}
                  onPress={openDetail}
                  providerBadge={badgeInfo}
                  subtitleMeta={formatItemMeta(item)}
                />
              )}
              ListFooterComponent={
                tabLoadingMore ? (
                  <View style={{ paddingVertical: SPACE.lg, alignItems: 'center' }}>
                    <ActivityIndicator color={BRAND_COLOR.primary} />
                  </View>
                ) : null
              }
              ListEmptyComponent={
                <StreamZEmptyState
                  title={`No ${tab === 'movies' ? 'movies' : tab === 'tv' ? 'TV shows' : 'titles'} found`}
                  message={`TMDB returned no ${tab} listings for ${provider.name} in ${queryRegion}.`}
                />
              }
            />
          )}
        </>
      )}
    </View>
  );
};
