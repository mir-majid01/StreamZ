import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type Ref,
} from 'react';
import { FlatList, useWindowDimensions } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Search as SearchIcon } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Center } from '@/components/ui/center';
import { Heading } from '@/components/ui/heading';
import { HStack } from '@/components/ui/hstack';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { Input, InputField, InputSlot, InputIcon } from '@/components/ui/input';
import { ContentCard } from '@/src/components/ContentCard';
import { Focusable } from '@/src/components/Focusable';
import { TMDBService } from '@/src/services/TMDBService';
import { useDebounce } from '@/src/hooks/useDebounce';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { releaseFieldFocusRef, type FieldHandle } from '@/src/utils/fieldFocus';
import {
  getGridColumns,
  getHorizontalPadding,
} from '@/src/utils/responsive';
import type { MediaItem } from '@/src/types';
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
  const debouncedQuery = useDebounce(query, 300);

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

  const openDetail = useCallback(
    (item: MediaItem) => {
      leaveWithFieldReleased();
      navigation.navigate('Detail', { item });
    },
    [leaveWithFieldReleased, navigation],
  );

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
    const keyExtractor = useCallback(
    (item: MediaItem) => `${item.media_type ?? ''}-${item.id}`,
    [],
  );

  const renderSearchCard = useCallback(
    ({ item }: { item: MediaItem }) => (
      <ContentCard item={item} width={cardWidth} onPress={openDetail} />
    ),
    [cardWidth, openDetail],
  );

  return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const term = debouncedQuery.trim();
    if (!term) {
      setResults([]);
      setError(null);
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
          setError(err instanceof Error ? err.message : 'Search failed.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    const keyExtractor = useCallback(
    (item: MediaItem) => `${item.media_type ?? ''}-${item.id}`,
    [],
  );

  const renderSearchCard = useCallback(
    ({ item }: { item: MediaItem }) => (
      <ContentCard item={item} width={cardWidth} onPress={openDetail} />
    ),
    [cardWidth, openDetail],
  );

  return () => {
      cancelled = true;
    };
  }, [debouncedQuery]);

  const hasQuery = debouncedQuery.trim().length > 0;
  const showTrending = !hasQuery;
  const rawData = showTrending ? trending : results;
  const data =
    mediaFilter === 'all'
      ? rawData
      : rawData.filter((item) => item.media_type === mediaFilter);

  const columns = getGridColumns(deviceKind);
  const padding = getHorizontalPadding(deviceKind);
  const gap = 12;
  const cardWidth = (width - padding * 2 - gap * (columns - 1)) / columns;

  const keyExtractor = useCallback(
    (item: MediaItem) => `${item.media_type ?? ''}-${item.id}`,
    [],
  );

  const renderSearchCard = useCallback(
    ({ item }: { item: MediaItem }) => (
      <ContentCard item={item} width={cardWidth} onPress={openDetail} />
    ),
    [cardWidth, openDetail],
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
            onPress={() => navigation.goBack()}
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

      <HStack space="sm" className="mb-3">
        {(
          [
            ['all', 'All'],
            ['movie', 'Movies'],
            ['tv', 'TV & Serials'],
          ] as const
        ).map(([key, label]) => {
          const active = mediaFilter === key;
          const keyExtractor = useCallback(
    (item: MediaItem) => `${item.media_type ?? ''}-${item.id}`,
    [],
  );

  const renderSearchCard = useCallback(
    ({ item }: { item: MediaItem }) => (
      <ContentCard item={item} width={cardWidth} onPress={openDetail} />
    ),
    [cardWidth, openDetail],
  );

  return (
            <Focusable
              key={key}
              onPress={() => setMediaFilter(key)}
              className={`rounded-full px-3.5 py-1.5 border ${
                active
                  ? 'bg-primary border-primary'
                  : 'bg-card border-border'
              }`}
            >
              <Text
                size="xs"
                bold
                className={active ? 'text-white' : 'text-muted-foreground'}
              >
                {label}
              </Text>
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
          <Text className="text-center text-muted-foreground">{error}</Text>
        </Center>
      )}

      {!loading && !(showTrending && trendingLoading) && !(hasQuery && error) && (
        <FlatList
          data={data}
          key={columns}
          numColumns={columns}
          keyExtractor={keyExtractor}
          initialNumToRender={9}
          maxToRenderPerBatch={6}
          windowSize={5}
          updateCellsBatchingPeriod={40}
          removeClippedSubviews
          columnWrapperStyle={{ gap }}
          contentContainerStyle={{ gap, paddingBottom: insets.bottom + 16 }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            showTrending && data.length ? (
              <Heading size="lg" className="mb-3 text-foreground">
                Trending now
              </Heading>
            ) : null
          }
          renderItem={renderSearchCard}
          ListEmptyComponent={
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
            )
          }
        />
      )}
    </Box>
  );
};
