import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ExternalLink, Search, Star, X } from 'lucide-react-native';
import { Focusable } from '@/src/components/Focusable';
import { useDebounce } from '@/src/hooks/useDebounce';
import {
  getProviderById,
  getProviderDestinationKind,
} from '@/src/config/streamingProviders';
import {
  EtwCatalogView,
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
  matchesProviderInTitleWatch,
  tagItemsWithProvider,
} from '@/src/services/providerDiscovery';
import {
  getCardWidth,
  getGridColumns,
  getHorizontalPadding,
  getLayoutSize,
} from '@/src/utils/responsive';
import { TV_FOCUS_BORDER_CLASSNAME, isTV } from '@/src/utils/tv';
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

const formatItemMeta = (item: MediaItem, includeRating = true): string => {
  const date = getReleaseDate(item);
  const year = date ? date.slice(0, 4) : '';
  const type = item.media_type === 'tv' ? 'TV' : 'Movie';
  const rating =
    includeRating && item.vote_average && item.vote_average > 0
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
  const isVerifiedListing = Boolean(resolved?.tmdbVerified);
  const queryRegion = resolved?.queryRegion ?? provider?.defaultRegion ?? 'US';

  const [tab, setTab] = useState<ProviderTab>('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebounce(searchQuery, 350);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchScope, setSearchScope] = useState<'provider' | 'all'>('provider');
  const [providerMatches, setProviderMatches] = useState<MediaItem[]>([]);
  const [allMatches, setAllMatches] = useState<MediaItem[]>([]);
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
  // Generation identity for tab pagination: `tab:providerId:counter`, with the
  // counter bumped by the tab effect on every tab/provider/catalog change.
  // onEndReached captures it before fetching the next page and drops the
  // result if it no longer matches — a slow page from the previous tab (or
  // provider) must not append into, mark seen in, or end the current tab.
  const tabGenerationRef = useRef('');
  const tabGenerationSeqRef = useRef(0);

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

        const tagOpts = {
          verified: isVerifiedListing,
          availability: isVerifiedListing ? ('external' as const) : ('unverified' as const),
        };
        const taggedMovies = tagItemsWithProvider(
          tagMedia(moviesRes.results as Movie[], 'movie'),
          provider.id,
          queryRegion,
          tmdbProviderId,
          tagOpts,
        );
        const taggedTv = tagItemsWithProvider(
          tagMedia(tvRes.results as TVShow[], 'tv'),
          provider.id,
          queryRegion,
          tmdbProviderId,
          tagOpts,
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
          tagOpts,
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
    [provider, tmdbProviderId, queryRegion, registryLoading, isVerifiedListing],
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
      const tagOpts = {
        verified: isVerifiedListing,
        availability: isVerifiedListing ? ('external' as const) : ('unverified' as const),
      };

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
          tagOpts,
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
          tagOpts,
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
        tagOpts,
      );
    },
    [provider, tmdbProviderId, queryRegion, isVerifiedListing],
  );

  useEffect(() => {
    // Bump the generation first, even when this tab loads nothing: switching
    // to Overview (or losing the catalog) still invalidates a page fetch the
    // previous tab left in flight. Clearing tabLoadingMore here is what lets
    // the stale fetch's guarded `finally` skip it without leaving the flag
    // stuck on for the new tab.
    tabGenerationSeqRef.current += 1;
    tabGenerationRef.current = `${tab}:${providerId}:${tabGenerationSeqRef.current}`;
    setTabLoadingMore(false);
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
  }, [tab, providerId, provider?.supportsVideoCatalog, tmdbProviderId, fetchTabPage]);

  useEffect(() => {
    if (!provider?.supportsVideoCatalog) return;
    const trimmed = debouncedSearch.trim();
    if (!trimmed) {
      setSearchLoading(false);
      setSearchError(null);
      setProviderMatches([]);
      setAllMatches([]);
      return;
    }

    let cancelled = false;
    setSearchLoading(true);
    setSearchError(null);

    const runSearch = async () => {
      try {
        const res = await TMDBService.searchMulti(trimmed, 1);
        if (cancelled) return;
        const raw = res.results ?? [];
        const checks = await Promise.all(
          raw.slice(0, 12).map(async (entry) => {
            const media: 'movie' | 'tv' = entry.media_type === 'tv' ? 'tv' : 'movie';
            try {
              const watchRes = await TMDBService.getTitleWatchProviders(entry.id, media);
              const confirmed = matchesProviderInTitleWatch(
                watchRes,
                provider,
                queryRegion,
                tmdbProviderId,
              );
              return { entry, confirmed };
            } catch {
              return { entry, confirmed: false };
            }
          }),
        );
        if (cancelled) return;
        const confirmedRaw = checks.filter((c) => c.confirmed).map((c) => c.entry);
        const unconfirmedRaw = [
          ...checks.filter((c) => !c.confirmed).map((c) => c.entry),
          ...raw.slice(12),
        ];
        const taggedConfirmed = tagItemsWithProvider(
          confirmedRaw,
          provider.id,
          queryRegion,
          tmdbProviderId,
          { verified: true, availability: 'external' },
        );
        setProviderMatches(taggedConfirmed);
        setAllMatches([...taggedConfirmed, ...unconfirmedRaw]);
        setSearchScope(taggedConfirmed.length > 0 ? 'provider' : 'all');
      } catch (err) {
        if (!cancelled) {
          setSearchError(
            err instanceof Error ? err.message : 'Unable to search platform catalog.',
          );
          setProviderMatches([]);
          setAllMatches([]);
        }
      } finally {
        if (!cancelled) setSearchLoading(false);
      }
    };

    void runSearch();
    return () => {
      cancelled = true;
    };
  }, [debouncedSearch, provider, queryRegion, tmdbProviderId]);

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
    // Capture the generation this page belongs to; if the tab/provider
    // changed while it was in flight, every write below is dropped.
    const generation = tabGenerationRef.current;
    const isCurrent = () => tabGenerationRef.current === generation;
    setTabLoadingMore(true);
    setTabPage(next);
    void fetchTabPage(tab, next)
      .then((results) => {
        if (!isCurrent()) return;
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
      .catch(() => {
        if (isCurrent()) setTabReachedEnd(true);
      })
      .finally(() => {
        // Guarded so a stale page cannot clear the spinner (and re-arm
        // onEndReached) for a newer generation's in-flight page; the tab
        // effect already cleared the flag when the generation changed.
        if (isCurrent()) setTabLoadingMore(false);
      });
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
          <Focusable
            accessibilityLabel="Go back"
            hitSlop={10}
            onPress={() => navigation.goBack()}
            className="rounded-full"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            {(focused) => (
              <View
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: RADIUS.pill,
                  backgroundColor: isTV && focused ? SURFACE.high : SURFACE.low,
                  borderWidth: isTV && focused ? 2 : 1,
                  borderColor:
                    isTV && focused ? BRAND_COLOR.primary : BORDER_COLOR.subtle,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <ArrowLeft size={20} color={TEXT_COLOR.primary} />
              </View>
            )}
          </Focusable>

          {isSafeHttpsUrl(provider.externalUrl) ? (
            <Focusable
              accessibilityLabel={`Visit ${provider.name}`}
              hitSlop={8}
              onPress={openOfficialSite}
              className="rounded-full"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              {(focused) => (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: RADIUS.pill,
                    backgroundColor: isTV && focused ? SURFACE.high : SURFACE.low,
                    borderWidth: isTV && focused ? 2 : 1,
                    borderColor:
                      isTV && focused ? BRAND_COLOR.primary : BORDER_COLOR.strong,
                  }}
                >
                  <Text
                    style={{
                      color: focused ? TEXT_COLOR.primary : TEXT_COLOR.secondary,
                      fontFamily: FONT.bodyMedium,
                      fontSize: 12,
                    }}
                  >
                    Official Site
                  </Text>
                  <ExternalLink
                    size={13}
                    color={focused ? TEXT_COLOR.primary : TEXT_COLOR.secondary}
                  />
                </View>
              )}
            </Focusable>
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
      {!provider.supportsVideoCatalog ||
      getProviderDestinationKind(provider) === 'music_discovery' ? (
        <MusicProviderView
          provider={provider}
          region={queryRegion}
          bottomInset={insets.bottom}
        />
      ) : provider.id === 'etv_win' && !tmdbProviderId ? (
        <EtwCatalogView
          providerName={provider.name}
          bottomInset={insets.bottom}
        />
      ) : (
        <>
          {/* Platform Catalog Search */}
          <View
            style={{
              paddingHorizontal: padding,
              paddingTop: SPACE.sm,
              paddingBottom: SPACE.xs,
              backgroundColor: '#050505',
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
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder={`Search movies & series on ${provider.shortName}…`}
                placeholderTextColor={TEXT_COLOR.tertiary}
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="search"
                accessibilityLabel={`Search titles on ${provider.name}`}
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
              {searchQuery.length > 0 ? (
                <Focusable
                  accessibilityLabel="Clear search"
                  hitSlop={10}
                  onPress={() => setSearchQuery('')}
                  className="rounded-full p-1"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <X size={16} color={TEXT_COLOR.secondary} />
                </Focusable>
              ) : null}
            </View>
          </View>

          {searchQuery.trim().length > 0 ? (
            <View style={{ flex: 1 }}>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: SPACE.sm,
                  paddingHorizontal: padding,
                  paddingVertical: SPACE.sm,
                  borderBottomWidth: 1,
                  borderBottomColor: BORDER_COLOR.subtle,
                }}
              >
                <Focusable
                  accessibilityLabel={`On ${provider.shortName} matches`}
                  onPress={() => setSearchScope('provider')}
                  className="rounded-full"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  {(focused) => (
                    <View
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: RADIUS.pill,
                        backgroundColor:
                          searchScope === 'provider'
                            ? BRAND_COLOR.primary
                            : isTV && focused
                              ? SURFACE.high
                              : SURFACE.low,
                        borderWidth: 1,
                        borderColor:
                          searchScope === 'provider'
                            ? BRAND_COLOR.primary
                            : BORDER_COLOR.subtle,
                      }}
                    >
                      <Text
                        style={{
                          color:
                            searchScope === 'provider'
                              ? TEXT_COLOR.primary
                              : TEXT_COLOR.secondary,
                          fontFamily: FONT.bodySemiBold,
                          fontSize: 12,
                        }}
                      >
                        On {provider.shortName} ({providerMatches.length})
                      </Text>
                    </View>
                  )}
                </Focusable>
                <Focusable
                  accessibilityLabel="All matching titles"
                  onPress={() => setSearchScope('all')}
                  className="rounded-full"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  {(focused) => (
                    <View
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: RADIUS.pill,
                        backgroundColor:
                          searchScope === 'all'
                            ? BRAND_COLOR.primary
                            : isTV && focused
                              ? SURFACE.high
                              : SURFACE.low,
                        borderWidth: 1,
                        borderColor:
                          searchScope === 'all'
                            ? BRAND_COLOR.primary
                            : BORDER_COLOR.subtle,
                      }}
                    >
                      <Text
                        style={{
                          color:
                            searchScope === 'all'
                              ? TEXT_COLOR.primary
                              : TEXT_COLOR.secondary,
                          fontFamily: FONT.bodySemiBold,
                          fontSize: 12,
                        }}
                      >
                        All matches ({allMatches.length})
                      </Text>
                    </View>
                  )}
                </Focusable>
              </View>

              {searchLoading && allMatches.length === 0 ? (
                <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                  <ActivityIndicator size="large" color={BRAND_COLOR.primary} />
                </View>
              ) : searchError ? (
                <StreamZErrorState
                  title="Search failed"
                  message={searchError}
                  actionLabel="Clear search"
                  onAction={() => setSearchQuery('')}
                />
              ) : (
                <FlatList
                  data={searchScope === 'provider' ? providerMatches : allMatches}
                  key={`provider-search-${columns}-${searchScope}`}
                  numColumns={columns}
                  keyExtractor={itemKey}
                  keyboardShouldPersistTaps="handled"
                  columnWrapperStyle={{ gap }}
                  showsVerticalScrollIndicator={false}
                  contentContainerStyle={{
                    paddingHorizontal: padding,
                    paddingTop: SPACE.md,
                    paddingBottom: insets.bottom + SPACE.xxl,
                    gap,
                    flexGrow: 1,
                  }}
                  renderItem={({ item }) => (
                    <ContentCard
                      item={item}
                      width={gridCardWidth}
                      onPress={openDetail}
                      providerBadge={
                        providerMatches.some((p) => itemKey(p) === itemKey(item))
                          ? badgeInfo
                          : undefined
                      }
                      subtitleMeta={formatItemMeta(item)}
                    />
                  )}
                  ListEmptyComponent={
                    <StreamZEmptyState
                      title={
                        searchScope === 'provider'
                          ? `Not listed on ${provider.shortName} (${queryRegion})`
                          : 'No matching titles'
                      }
                      message={
                        searchScope === 'provider' && allMatches.length > 0
                          ? `No results for “${searchQuery.trim()}” were verified on ${provider.name} in ${queryRegion}. Switch to All matches (${allMatches.length}) to open them anyway.`
                          : `No titles matched “${searchQuery.trim()}”.`
                      }
                      actionLabel={
                        searchScope === 'provider' && allMatches.length > 0
                          ? `Show all ${allMatches.length} matches`
                          : 'Clear search'
                      }
                      onAction={() => {
                        if (searchScope === 'provider' && allMatches.length > 0) {
                          setSearchScope('all');
                        } else {
                          setSearchQuery('');
                        }
                      }}
                    />
                  }
                />
              )}
            </View>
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
              {VIDEO_TABS.map((t, idx) => {
                const selected = tab === t.key;
                return (
                  <Focusable
                    key={t.key}
                    accessibilityLabel={`${t.label} tab`}
                    hasTVPreferredFocus={isTV && idx === 0}
                    onPress={() => setTab(t.key)}
                    className="rounded-full"
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    {(focused) => (
                      <View
                        style={{
                          paddingHorizontal: 14,
                          paddingVertical: 8,
                          borderRadius: RADIUS.pill,
                          backgroundColor: selected
                            ? BRAND_COLOR.primary
                            : isTV && focused
                              ? SURFACE.high
                              : SURFACE.low,
                          borderWidth: isTV && focused ? 2 : 1,
                          borderColor:
                            isTV && focused
                              ? BRAND_COLOR.bright
                              : selected
                                ? BRAND_COLOR.primary
                                : BORDER_COLOR.subtle,
                        }}
                      >
                        <Text
                          style={{
                            color: selected
                              ? TEXT_COLOR.primary
                              : TEXT_COLOR.secondary,
                            fontFamily: selected
                              ? FONT.bodySemiBold
                              : FONT.bodyMedium,
                            fontSize: 13,
                          }}
                        >
                          {t.label}
                        </Text>
                      </View>
                    )}
                  </Focusable>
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
                <Focusable
                  accessibilityLabel={`Featured on ${provider.name}: ${getTitle(overview.featured)}`}
                  onPress={() => openDetail(overview.featured!)}
                  className="rounded-2xl"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  style={{
                    marginHorizontal: padding,
                    borderRadius: RADIUS.lg,
                    overflow: 'hidden',
                  }}
                >
                  {(focused) => (
                    <View
                      style={{
                        borderRadius: RADIUS.lg,
                        overflow: 'hidden',
                        backgroundColor: SURFACE.low,
                        borderWidth: isTV && focused ? 2 : 1,
                        borderColor:
                          isTV && focused ? BRAND_COLOR.primary : BORDER_COLOR.subtle,
                        height: deviceKind === 'tv' ? 270 : deviceKind === 'tablet' ? 240 : 214,
                      }}
                    >
                      {overview.featured!.backdrop_path || overview.featured!.poster_path ? (
                        <Image
                          source={{
                            uri: TMDBService.getImageUrl(
                              overview.featured!.backdrop_path ??
                                overview.featured!.poster_path,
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
                              backgroundColor: 'rgba(229,9,20,0.92)',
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
                            {isVerifiedListing
                              ? `External listing · ${queryRegion}`
                              : `Region fallback · ${queryRegion}`}
                          </Text>
                        </View>
                        <Text
                          numberOfLines={2}
                          style={{
                            color: TEXT_COLOR.primary,
                            fontFamily: FONT.display,
                            fontSize: deviceKind === 'tv' ? 24 : 20,
                            letterSpacing: -0.3,
                          }}
                        >
                          {getTitle(overview.featured!)}
                        </Text>
                        {overview.featured!.overview ? (
                          <Text
                            numberOfLines={2}
                            style={{
                              color: TEXT_COLOR.secondary,
                              fontFamily: FONT.body,
                              fontSize: 12,
                              lineHeight: 16,
                            }}
                          >
                            {overview.featured!.overview}
                          </Text>
                        ) : null}
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          {overview.featured!.vote_average && overview.featured!.vote_average > 0 ? (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                              <Star size={12} color="#F5C518" fill="#F5C518" />
                              <Text
                                style={{
                                  color: TEXT_COLOR.primary,
                                  fontFamily: FONT.bodySemiBold,
                                  fontSize: 12,
                                }}
                              >
                                {overview.featured!.vote_average.toFixed(1)}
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
                            {formatItemMeta(overview.featured!, false)}
                          </Text>
                        </View>
                      </View>
                    </View>
                  )}
                </Focusable>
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
                      initialNumToRender={4}
                      maxToRenderPerBatch={4}
                      windowSize={3}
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
              initialNumToRender={9}
              maxToRenderPerBatch={6}
              windowSize={5}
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
        </>
      )}
    </View>
  );
};
