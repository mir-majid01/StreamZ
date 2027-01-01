import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Search as SearchIcon, X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Center } from '@/components/ui/center';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Icon } from '@/components/ui/icon';
import { Input, InputField, InputIcon, InputSlot } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { ContentCard } from '@/src/components/ContentCard';
import { Focusable } from '@/src/components/Focusable';
import { VipUnlockModal } from '@/src/components/VipUnlockModal';
import {
  clearCachedVipSession,
  getVipRequireKeyEachTime,
  validateVipAccess,
} from '@/src/firebase/vip/api';
import { fetchCategoryPage } from '@/src/services/categories';
import { FEATURES } from '@/src/config/features';
import { TMDBService } from '@/src/services/TMDBService';
import { useDebounce } from '@/src/hooks/useDebounce';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { getGridColumns, getHorizontalPadding } from '@/src/utils/responsive';
import { resolveAnimeIdentity } from '@/src/utils/animeIdentity';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import {
  BORDER_COLOR,
  FONT,
  HEADER,
  RADIUS,
  SURFACE,
} from '@/src/theme/tokens';
import { getTitle, type MediaItem } from '@/src/types';
import type { RootStackScreenProps } from '@/src/navigation/types';

export const ViewMoreScreen = ({
  route,
  navigation,
}: RootStackScreenProps<'ViewMore'>) => {
  const { title, query } = route.params;
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const deviceKind = useDeviceKind();
  const isAnimeCatalog = query.kind === 'anime';
  const isHentaiCatalog = query.kind === 'animeHentai';

  const [items, setItems] = useState<MediaItem[]>([]);
  const [filterQuery, setFilterQuery] = useState('');
  const debouncedFilter = useDebounce(filterQuery, 300);
  const [remoteMatches, setRemoteMatches] = useState<{
    q: string;
    items: MediaItem[];
  } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [accessGranted, setAccessGranted] = useState(!isHentaiCatalog);
  const [vipModalOpen, setVipModalOpen] = useState(false);
  const [vipModalNotice, setVipModalNotice] = useState<string | null>(null);
  const seenRef = useRef<Set<string>>(new Set());
  const generationRef = useRef(0);
  const queryKey = JSON.stringify(query);

  // The 18+ anime catalog is an isolated VIP surface. Every entry point
  // validates the VIP session again instead of trusting the caller, and the
  // content is never fetched until that check succeeds.
  useEffect(() => {
    if (!isHentaiCatalog) {
      setAccessGranted(true);
      return;
    }
    if (!FEATURES.adultVault) {
      setAccessGranted(false);
      setLoading(false);
      navigation.goBack();
      return;
    }
    let cancelled = false;
    setAccessGranted(false);
    setLoading(true);
    (async () => {
      try {
        const verdict = await validateVipAccess();
        if (cancelled) return;
        if (verdict.active) {
          setAccessGranted(true);
          return;
        }
        await clearCachedVipSession();
      } catch {
        // Fall through to the same locked exit as an inactive verdict.
      }
      if (!cancelled) navigation.goBack();
    })();
    return () => {
      cancelled = true;
    };
  }, [isHentaiCatalog, navigation]);

  const keyOf = (i: MediaItem) => `${i.media_type ?? ''}-${i.id}`;

  // A reused screen with a new category must not append to (or dedupe
  // against) the previous category's items.
  useEffect(() => {
    generationRef.current += 1;
    seenRef.current = new Set();
    setItems([]);
    setPage(1);
    setReachedEnd(false);
    setLoadError(false);
    setRemoteMatches(null);
  }, [queryKey]);

  // Returns false on failure so pagination does not skip the page and
  // the footer can offer a retry; an empty page is a real end-of-list.
  const loadPage = useCallback(
    async (nextPage: number): Promise<boolean> => {
      const generation = generationRef.current;
      try {
        const results = await fetchCategoryPage(query, nextPage);
        if (generation !== generationRef.current) return true;
        setLoadError(false);
        if (!results.length) {
          setReachedEnd(true);
          return true;
        }
        const fresh = results.filter((i) => !seenRef.current.has(keyOf(i)));
        fresh.forEach((i) => seenRef.current.add(keyOf(i)));
        setItems((prev) => [...prev, ...fresh]);
        return true;
      } catch {
        if (generation === generationRef.current) setLoadError(true);
        return false;
      }
    },
    // queryKey captures query identity; query object itself may be recreated.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryKey],
  );

  useEffect(() => {
    if (!accessGranted) return;
    let cancelled = false;
    loadPage(1).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [accessGranted, loadPage]);

  useEffect(() => {
    const q = debouncedFilter.trim();
    if (!q || isHentaiCatalog) {
      setRemoteMatches(null);
      return;
    }
    let cancelled = false;
    TMDBService.searchMulti(q, 1)
      .then((res) => {
        if (!cancelled) setRemoteMatches({ q, items: res.results });
      })
      .catch(() => {
        if (!cancelled) setRemoteMatches(null);
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedFilter, isHentaiCatalog]);

  const displayedItems = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return items;
    const localMatches = items.filter((i) => getTitle(i).toLowerCase().includes(q));
    // Remote results belong to the query that produced them; showing the
    // previous query's matches under new filter text is a stale-result bug.
    if (!remoteMatches || remoteMatches.q.toLowerCase() !== q) return localMatches;
    const seen = new Set(localMatches.map(keyOf));
    return [
      ...localMatches,
      ...remoteMatches.items.filter((i) => !seen.has(keyOf(i))),
    ];
  }, [items, filterQuery, remoteMatches]);

  const onEndReached = useCallback(() => {
    if (loading || loadingMore || reachedEnd || loadError) return;
    setLoadingMore(true);
    const next = page + 1;
    loadPage(next)
      .then((ok) => {
        if (ok) setPage(next);
      })
      .finally(() => setLoadingMore(false));
  }, [loading, loadingMore, reachedEnd, loadError, page, loadPage]);

  const retryLoad = useCallback(() => {
    if (loadingMore) return;
    setLoadError(false);
    if (!items.length) {
      setLoading(true);
      loadPage(1).finally(() => setLoading(false));
      return;
    }
    setLoadingMore(true);
    const next = page + 1;
    loadPage(next)
      .then((ok) => {
        if (ok) setPage(next);
      })
      .finally(() => setLoadingMore(false));
  }, [items.length, loadPage, loadingMore, page]);

  const columns = getGridColumns(deviceKind);
  const padding = getHorizontalPadding(deviceKind);
  const gap = 12;
  const cardWidth = (width - padding * 2 - gap * (columns - 1)) / columns;

  const openDetail = useCallback(
    (item: MediaItem) =>
      navigation.push('Detail', {
        item,
        privateVault: isHentaiCatalog,
        isAnime: resolveAnimeIdentity(
          item,
          isAnimeCatalog || isHentaiCatalog ? true : undefined,
        ),
      }),
    [isAnimeCatalog, isHentaiCatalog, navigation],
  );

  const renderGridItem = useCallback(
    ({ item }: { item: MediaItem }) => (
      <ContentCard item={item} width={cardWidth} onPress={openDetail} />
    ),
    [cardWidth, openDetail],
  );

  if (isHentaiCatalog && !FEATURES.adultVault) {
    return (
      <Box className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
        <Center className="flex-1 px-6">
          <Text className="text-foreground">
            Adult Vault is disabled pending review.
          </Text>
        </Center>
      </Box>
    );
  }

  return (
    <Box className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <HStack
        space="md"
        className="items-center px-4 py-2"
        style={{ minHeight: HEADER.rowHeight }}
      >
        <Focusable
          accessibilityLabel="Go back"
          onPress={() => navigation.goBack()}
          hitSlop={10}
          className="rounded-full"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          style={{
            width: 40,
            height: 40,
            borderRadius: RADIUS.pill,
            backgroundColor: SURFACE.low,
            borderWidth: 1,
            borderColor: BORDER_COLOR.subtle,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon as={ArrowLeft} size="xl" className="text-foreground" />
        </Focusable>
        <Heading
          size="xl"
          bold
          className="flex-1 text-foreground"
          numberOfLines={1}
          style={{ fontFamily: FONT.displayMedium, letterSpacing: -0.3 }}
        >
          {title}
        </Heading>
      </HStack>

      {isAnimeCatalog ? (
        <HStack
          className="items-center justify-between pb-3"
          style={{ paddingHorizontal: padding }}
        >
          <Text size="xs" className="flex-1 pr-3 text-muted-foreground">
            Japanese &amp; Korean anime · Movies &amp; TV
          </Text>
        </HStack>
      ) : null}

      {isHentaiCatalog ? (
        <Box className="pb-2" style={{ paddingHorizontal: padding }}>
          <Text size="xs" className="text-muted-foreground">
            VIP private catalog · never saved to history or My List
          </Text>
        </Box>
      ) : null}

      <Box className="px-4 pb-3">
        <Input className="h-11 rounded-xl border border-border bg-card">
          <InputSlot className="pl-3">
            <InputIcon as={SearchIcon} className="text-muted-foreground" />
          </InputSlot>
          <InputField
            value={filterQuery}
            onChangeText={setFilterQuery}
            placeholder={`Search in ${title}…`}
            placeholderTextColor="#71717A"
            autoCorrect={false}
          />
          {filterQuery ? (
            <InputSlot className="pr-3" onPress={() => setFilterQuery('')}>
              <InputIcon as={X} className="text-muted-foreground" />
            </InputSlot>
          ) : null}
        </Input>
      </Box>

      {loading ? (
        <Center className="flex-1">
          <Spinner size="large" color="#E50914" />
        </Center>
      ) : (
        <FlatList
          data={displayedItems}
          key={columns}
          numColumns={columns}
          keyExtractor={keyOf}
          initialNumToRender={9}
          maxToRenderPerBatch={6}
          windowSize={5}
          updateCellsBatchingPeriod={40}
          columnWrapperStyle={{ gap }}
          contentContainerStyle={{
            gap,
            paddingHorizontal: padding,
            paddingBottom: insets.bottom + 16,
          }}
          showsVerticalScrollIndicator={false}
          onEndReached={onEndReached}
          onEndReachedThreshold={0.5}
          renderItem={renderGridItem}
          ListFooterComponent={
            loadingMore ? (
              <Center className="py-6">
                <Spinner color="#E50914" />
              </Center>
            ) : loadError && items.length ? (
              <Center className="py-6">
                <Focusable onPress={retryLoad} hitSlop={12}>
                  <Text className="text-foreground">Couldn't load more. Tap to retry.</Text>
                </Focusable>
              </Center>
            ) : null
          }
          ListEmptyComponent={
            <Center className="mt-20">
              {loadError ? (
                <Focusable onPress={retryLoad} hitSlop={12}>
                  <Text className="text-foreground">Couldn't load. Tap to retry.</Text>
                </Focusable>
              ) : (
                <Text className="text-muted-foreground">Nothing to show.</Text>
              )}
            </Center>
          }
        />
      )}

      {FEATURES.adultVault ? (
        <VipUnlockModal
          visible={vipModalOpen}
          initialMessage={vipModalNotice}
          onClose={() => setVipModalOpen(false)}
          onUnlocked={() => {
            setVipModalOpen(false);
            navigation.push('ViewMore', {
              title: 'Hentai Anime (18+)',
              query: { kind: 'animeHentai' },
            });
          }}
        />
      ) : null}
    </Box>
  );
};
