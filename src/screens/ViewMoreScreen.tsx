import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Lock, Search as SearchIcon, X } from 'lucide-react-native';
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
import { TMDBService } from '@/src/services/TMDBService';
import { useDebounce } from '@/src/hooks/useDebounce';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { getGridColumns, getHorizontalPadding } from '@/src/utils/responsive';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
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
  const [remoteMatches, setRemoteMatches] = useState<MediaItem[] | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [accessGranted, setAccessGranted] = useState(!isHentaiCatalog);
  const [vipModalOpen, setVipModalOpen] = useState(false);
  const [vipModalNotice, setVipModalNotice] = useState<string | null>(null);
  const checkingVipRef = useRef(false);
  const seenRef = useRef<Set<string>>(new Set());

  // The 18+ anime catalog is an isolated VIP surface. Every entry point
  // validates the VIP session again instead of trusting the caller, and the
  // content is never fetched until that check succeeds.
  useEffect(() => {
    if (!isHentaiCatalog) {
      setAccessGranted(true);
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

  const loadPage = useCallback(
    async (nextPage: number) => {
      try {
        const results = await fetchCategoryPage(query, nextPage);
        if (!results.length) {
          setReachedEnd(true);
          return;
        }
        const fresh = results.filter((i) => !seenRef.current.has(keyOf(i)));
        fresh.forEach((i) => seenRef.current.add(keyOf(i)));
        setItems((prev) => [...prev, ...fresh]);
      } catch {
        setReachedEnd(true);
      }
    },
    [query],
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
        if (!cancelled) setRemoteMatches(res.results);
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
    if (!remoteMatches) return localMatches;
    const seen = new Set(localMatches.map(keyOf));
    return [...localMatches, ...remoteMatches.filter((i) => !seen.has(keyOf(i)))];
  }, [items, filterQuery, remoteMatches]);

  const onEndReached = useCallback(() => {
    if (loading || loadingMore || reachedEnd) return;
    setLoadingMore(true);
    const next = page + 1;
    setPage(next);
    loadPage(next).finally(() => setLoadingMore(false));
  }, [loading, loadingMore, reachedEnd, page, loadPage]);

  const columns = getGridColumns(deviceKind);
  const padding = getHorizontalPadding(deviceKind);
  const gap = 12;
  const cardWidth = (width - padding * 2 - gap * (columns - 1)) / columns;

  const openDetail = useCallback(
    (item: MediaItem) =>
      navigation.push(
        'Detail',
        isHentaiCatalog ? { item, privateVault: true } : { item },
      ),
    [isHentaiCatalog, navigation],
  );

  const openHentaiCatalog = useCallback(async () => {
    if (checkingVipRef.current) return;
    checkingVipRef.current = true;
    try {
      const [verdict, requireKeyEachTime] = await Promise.all([
        validateVipAccess(),
        getVipRequireKeyEachTime(),
      ]);
      if (verdict.active && !requireKeyEachTime) {
        navigation.push('ViewMore', {
          title: 'Hentai Anime (18+)',
          query: { kind: 'animeHentai' },
        });
        return;
      }
      setVipModalNotice(
        verdict.active && requireKeyEachTime
          ? 'VIP lock is enabled. Enter your active VIP key to open the 18+ anime catalog.'
          : verdict.status === 'expired'
            ? 'Your previous VIP key expired. Enter a new VIP key to open the 18+ anime catalog.'
            : verdict.status === 'revoked'
              ? 'Your previous VIP key was revoked. Enter an active VIP key to open the 18+ anime catalog.'
              : null,
      );
      setVipModalOpen(true);
    } catch {
      setVipModalNotice(null);
      setVipModalOpen(true);
    } finally {
      checkingVipRef.current = false;
    }
  }, [navigation]);

  const renderGridItem = useCallback(
    ({ item }: { item: MediaItem }) => (
      <ContentCard item={item} width={cardWidth} onPress={openDetail} />
    ),
    [cardWidth, openDetail],
  );

  return (
    <Box className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <HStack space="md" className="items-center px-4 py-3">
        <Focusable
          onPress={() => navigation.goBack()}
          hitSlop={12}
          className="rounded-full"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Icon as={ArrowLeft} size="xl" className="text-foreground" />
        </Focusable>
        <Heading size="xl" bold className="flex-1 text-foreground" numberOfLines={1}>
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
          <Focusable
            onPress={() => void openHentaiCatalog()}
            className="rounded-full border border-primary/40 bg-primary/15 px-3 py-1.5"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <HStack space="xs" className="items-center">
              <Icon as={Lock} size="sm" className="text-primary" />
              <Text size="xs" bold className="text-foreground">
                Hentai 18+ · VIP
              </Text>
            </HStack>
          </Focusable>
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
            ) : null
          }
          ListEmptyComponent={
            <Center className="mt-20">
              <Text className="text-muted-foreground">Nothing to show.</Text>
            </Center>
          }
        />
      )}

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
    </Box>
  );
};
