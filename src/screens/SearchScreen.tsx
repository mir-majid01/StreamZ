import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type Ref,
} from 'react';
import { FlatList, Text as RNText, useWindowDimensions } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Search as SearchIcon } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Center } from '@/components/ui/center';
import { Heading } from '@/components/ui/heading';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { Input, InputField, InputSlot, InputIcon } from '@/components/ui/input';
import { ContentCard } from '@/src/components/ContentCard';
import { Focusable } from '@/src/components/Focusable';
import { TitleClashModal } from '@/src/components/TitleClashModal';
import { Button, ButtonText } from '@/components/ui/button';
import { TMDBService, TMDBError } from '@/src/services/TMDBService';
import { useDebounce } from '@/src/hooks/useDebounce';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { releaseFieldFocusRef, type FieldHandle } from '@/src/utils/fieldFocus';
import {
  getGridColumns,
  getHorizontalPadding,
} from '@/src/utils/responsive';
import {
  findTitleClashes,
  formatDisambiguationMeta,
  hasLanguageSpread,
  itemClashKey,
  normalizeClashTitle,
} from '@/src/utils/titleDisambiguation';
import { FONT, RADIUS, TEXT_COLOR } from '@/src/theme/tokens';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import { getTitle, type MediaItem } from '@/src/types';
import type { RootStackParamList } from '@/src/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** Alternate two lists so the trending grid mixes movies and TV shows. */
const interleave = <T,>(a: T[], b: T[]): T[] => {
  const out: T[] = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i += 1) {
    if (i < a.length) out.push(a[i]);
    if (i < b.length) out.push(b[i]);
  }
  return out;
};

/**
 * Batch15: map failures to what the viewer can do about them. "Search
 * failed." reads as the phone's fault; a dead Wi-Fi or a rate-limited key
 * each need their own sentence — and only the retryable ones get a button.
 */
const describeSearchError = (err: unknown): string => {
  if (err instanceof TMDBError) {
    const status = err.status ?? 0;
    if (status === 401 || status === 403) {
      return 'Search is unavailable right now (invalid service key).';
    }
    if (status === 429) {
      return 'Search is rate-limited — try again in a minute.';
    }
    if (status >= 500) {
      return 'The search service is having trouble. Try again shortly.';
    }
    return 'Search is unavailable right now.';
  }
  const message = err instanceof Error ? err.message : String(err);
  if (
    /network|offline|socket|timeout|fetch|connection|reset|abort/i.test(
      message,
    )
  ) {
    return "You're offline — check your connection and try again.";
  }
  return 'Search is unavailable right now. Check your connection.';
};

export const SearchScreen = () => {
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const deviceKind = useDeviceKind();

  const [query, setQuery] = useState('');
  const [mediaFilter, setMediaFilter] = useState<'all' | 'movie' | 'tv'>('all');
  const [results, setResults] = useState<MediaItem[]>([]);
  const [trending, setTrending] = useState<MediaItem[]>([]);
  const [trendingLoading, setTrendingLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Batch15: bumped by the Retry button; included in the search effect deps
  // so a failed query can be re-run without the user retyping it.
  const [retryNonce, setRetryNonce] = useState(0);
  const [clashState, setClashState] = useState<{
    title: string;
    selectedKey: string;
    candidates: MediaItem[];
  } | null>(null);
  const debouncedQuery = useDebounce(query, 300);

  const hasQuery = debouncedQuery.trim().length > 0;
  const showTrending = !hasQuery;
  const rawData = showTrending ? trending : results;
  const data = useMemo(
    () =>
      mediaFilter === 'all'
        ? rawData
        : rawData.filter((item) => item.media_type === mediaFilter),
    [mediaFilter, rawData],
  );
  const titleClashes = useMemo(
    () => (hasQuery ? findTitleClashes(data) : new Map<string, MediaItem[]>()),
    [hasQuery, data],
  );

  useEffect(() => {
    setClashState(null);
  }, [debouncedQuery, mediaFilter]);

  /**
   * The search field is the only text input on the path that opens a movie, and
   * Android keeps it as the keyboard's target after this screen is covered:
   * react-native-screens deliberately does not clear focus while a transitioned
   * screen is invisible, so the IME can surface over Detail (and over the
   * Player, which rotates the window) with nothing tapped. Releasing the field as
   * this screen loses focus — and before pushing Detail — is what stops that.
   * See `src/utils/fieldFocus.ts`.
   */
  const fieldRef = useRef<FieldHandle | null>(null);
  const leaveWithFieldReleased = useCallback(() => {
    releaseFieldFocusRef(fieldRef);
  }, []);
  useFocusEffect(
    useCallback(() => leaveWithFieldReleased, [leaveWithFieldReleased]),
  );

  const navigateToDetail = useCallback(
    (item: MediaItem) => {
      leaveWithFieldReleased();
      setClashState(null);
      navigation.navigate('Detail', { item });
    },
    [leaveWithFieldReleased, navigation],
  );

  const openDetail = useCallback(
    (item: MediaItem) => {
      leaveWithFieldReleased();
      if (hasQuery) {
        const candidates = titleClashes.get(normalizeClashTitle(item));
        if (candidates && candidates.length > 1) {
          setClashState({
            title: getTitle(item),
            selectedKey: itemClashKey(item),
            candidates,
          });
          return;
        }
      }
      navigation.navigate('Detail', { item });
    },
    [leaveWithFieldReleased, hasQuery, titleClashes, navigation],
  );

  const goBackWithFieldReleased = useCallback(() => {
    leaveWithFieldReleased();
    navigation.goBack();
  }, [leaveWithFieldReleased, navigation]);

  // Load trending movies + TV once for the empty-query state.
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      TMDBService.getTrendingMovies(),
      TMDBService.getTrendingTVShows(),
    ])
      .then(([movies, tv]) => {
        if (cancelled) return;
        const m: MediaItem[] = movies.results.map((i) => ({
          ...i,
          media_type: 'movie' as const,
        }));
        const t: MediaItem[] = tv.results.map((i) => ({
          ...i,
          media_type: 'tv' as const,
        }));
        setTrending(interleave<MediaItem>(m, t));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setTrendingLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const term = debouncedQuery.trim();
    if (!term) {
      setResults([]);
      setError(null);
      // Clearing the query cancels the in-flight search (its cleanup flips
      // `cancelled`, so its `finally` never clears this) — without this the
      // spinner would stick over the trending grid forever.
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    TMDBService.searchMulti(term)
      .then((res) => {
        if (!cancelled) setResults(res.results);
      })
      .catch((err) => {
        if (!cancelled)
          setError(
            err instanceof Error
              ? describeSearchError(err)
              : 'Search is unavailable right now. Check your connection.',
          );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, retryNonce]);

  const columns = getGridColumns(deviceKind);
  const padding = getHorizontalPadding(deviceKind);
  const gap = 12;
  const cardWidth = (width - padding * 2 - gap * (columns - 1)) / columns;

  const columnWrapperStyle = useMemo(() => ({ gap }), [gap]);
  const contentContainerStyle = useMemo(
    () => ({ gap, paddingBottom: insets.bottom + 16 }),
    [gap, insets.bottom],
  );
  const listHeader = useMemo(
    () =>
      showTrending && data.length ? (
        <Heading size="lg" className="mb-3 text-foreground">
          Trending now
        </Heading>
      ) : null,
    [showTrending, data.length],
  );
  const listEmpty = useMemo(
    () =>
      hasQuery ? (
        <Center className="mt-20">
          <Text className="text-muted-foreground">
            No results for “{debouncedQuery.trim()}”.
          </Text>
        </Center>
      ) : (
        <Center className="mt-20">
          <Text className="text-muted-foreground">
            Find something to watch.
          </Text>
        </Center>
      ),
    [hasQuery, debouncedQuery],
  );

  const keyExtractor = useCallback(
    (item: MediaItem) => itemClashKey(item),
    [],
  );

  const renderSearchCard = useCallback(
    ({ item }: { item: MediaItem }) => {
      const clashGroup = hasQuery
        ? titleClashes.get(normalizeClashTitle(item))
        : undefined;
      const includeLanguage = clashGroup ? hasLanguageSpread(clashGroup) : false;
      return (
        <ContentCard
          item={item}
          width={cardWidth}
          subtitleMeta={formatDisambiguationMeta(item, { includeLanguage })}
          caption={clashGroup ? `${clashGroup.length} matches` : undefined}
          onPress={openDetail}
        />
      );
    },
    [cardWidth, hasQuery, titleClashes, openDetail],
  );

  return (
    <Box
      className="flex-1 bg-background"
      style={{ paddingTop: insets.top + 8, paddingHorizontal: padding }}
    >
      {/* Search moved out of the tab bar, so on phones it is a pushed screen and
          needs its own way back. The TV rail renders this same screen at the
          root of `Main`, where there is nothing to go back to. */}
      <HStack space="sm" className="mb-4 items-center">
        {navigation.canGoBack() ? (
          <Focusable
            onPress={goBackWithFieldReleased}
            hitSlop={12}
            className="rounded-full p-1"
          >
            <Icon as={ArrowLeft} size="xl" className="text-foreground" />
          </Focusable>
        ) : null}
        <Box className="flex-1">
          <Input className="h-12 rounded-full bg-card">
            <InputSlot className="pl-3">
              <InputIcon as={SearchIcon} />
            </InputSlot>
            <InputField
              // gluestack types this ref as the component's props bag but
              // forwards it to the React Native `TextInput`, which is the object
              // that owns `blur`/`isFocused` — hence the cast to what is read back.
              ref={fieldRef as unknown as Ref<ComponentRef<typeof InputField>>}
              placeholder="Search movies & TV shows"
              value={query}
              onChangeText={setQuery}
              autoCorrect={false}
              returnKeyType="search"
              className="text-foreground"
            />
          </Input>
        </Box>
      </HStack>

      <HStack space="sm" className="mb-3 items-center">
        {(
          [
            ['all', 'All'],
            ['movie', 'Movies'],
            ['tv', 'TV & Serials'],
          ] as const
        ).map(([key, label]) => {
          const active = mediaFilter === key;
          return (
            <Focusable
              key={key}
              onPress={() => setMediaFilter(key)}
              className={`border ${
                active
                  ? 'bg-primary border-primary'
                  : 'bg-card border-border'
              }`}
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              style={{
                minHeight: 34,
                paddingHorizontal: 14,
                borderRadius: RADIUS.pill,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <RNText
                numberOfLines={1}
                style={{
                  color: active ? '#FFFFFF' : TEXT_COLOR.secondary,
                  fontFamily: active ? FONT.bodySemiBold : FONT.bodyMedium,
                  fontSize: 12,
                  includeFontPadding: false,
                }}
              >
                {label}
              </RNText>
            </Focusable>
          );
        })}
      </HStack>

      {(loading || (showTrending && trendingLoading)) && (
        <Center className="flex-1">
          <Spinner size="large" color="#E50914" />
        </Center>
      )}

      {!loading && hasQuery && error && (
        <Center className="flex-1">
          <VStack space="md" className="items-center px-8">
            <Text className="text-center text-muted-foreground">{error}</Text>
            <Button
              variant="outline"
              size="sm"
              onPress={() => setRetryNonce((n) => n + 1)}
            >
              <ButtonText>Try again</ButtonText>
            </Button>
          </VStack>
        </Center>
      )}

      {!loading && !(showTrending && trendingLoading) && !(hasQuery && error) && (
        <FlatList
          data={data}
          key={columns}
          numColumns={columns}
          keyExtractor={keyExtractor}
          // FlatList counts rows for numColumns, so 4 renders 12 cards on the
          // first pass instead of 27 (9 rows) mount-blocking the Search push.
          initialNumToRender={4}
          maxToRenderPerBatch={4}
          windowSize={5}
          updateCellsBatchingPeriod={40}
          columnWrapperStyle={columnWrapperStyle}
          contentContainerStyle={contentContainerStyle}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={listHeader}
          renderItem={renderSearchCard}
          ListEmptyComponent={listEmpty}
        />
      )}

      <TitleClashModal
        visible={clashState != null}
        title={clashState?.title ?? ''}
        selectedKey={clashState?.selectedKey ?? null}
        candidates={clashState?.candidates ?? []}
        onSelect={navigateToDetail}
        onClose={() => setClashState(null)}
      />
    </Box>
  );
};
