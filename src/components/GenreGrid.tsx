import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Text as RNText } from 'react-native';
import {
  Baby,
  Clapperboard,
  Compass,
  Drama,
  Ghost,
  Heart,
  Landmark,
  Laugh,
  Music,
  Newspaper,
  Rocket,
  Shield,
  Skull,
  Sparkles,
  Swords,
  Tv,
  Users,
  type LucideIcon,
} from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Focusable } from '@/src/components/Focusable';
import { TMDBService } from '@/src/services/TMDBService';
import { useCatalogRegion } from '@/src/hooks/useCatalogRegion';
import type { CategoryQuery } from '@/src/services/categories';
import type { Genre } from '@/src/types';
import type { DeviceKind } from '@/src/utils/responsive';
import { getHorizontalPadding } from '@/src/utils/responsive';
import { FONT, RADIUS, TEXT_COLOR } from '@/src/theme/tokens';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

type GenreKind = 'movie' | 'tv';

interface GenreGridProps {
  deviceKind: DeviceKind;
  onSelect: (title: string, query: CategoryQuery) => void;
}

const ICON_BY_NAME: Record<string, LucideIcon> = {
  action: Swords,
  'action & adventure': Swords,
  adventure: Compass,
  animation: Sparkles,
  comedy: Laugh,
  crime: Shield,
  documentary: Landmark,
  drama: Drama,
  family: Users,
  fantasy: Sparkles,
  history: Landmark,
  horror: Ghost,
  music: Music,
  mystery: Skull,
  romance: Heart,
  'science fiction': Rocket,
  'sci-fi & fantasy': Rocket,
  thriller: Skull,
  war: Swords,
  'war & politics': Swords,
  western: Landmark,
  kids: Baby,
  news: Newspaper,
  reality: Tv,
  soap: Drama,
  talk: Newspaper,
  'tv movie': Clapperboard,
  anime: Sparkles,
};

const ANIME_TILE_ID = -1;
const ANIME_TILE: Genre = { id: ANIME_TILE_ID, name: 'Anime' };

const iconFor = (name: string): LucideIcon =>
  ICON_BY_NAME[name.trim().toLowerCase()] ?? Clapperboard;

const GENRE_COL_WIDTH = 176;
const GENRE_COL_GAP = 8;

export const GenreGrid = memo(function GenreGrid({ deviceKind, onSelect }: GenreGridProps) {
  const padding = getHorizontalPadding(deviceKind);
  const { region } = useCatalogRegion();
  const [kind, setKind] = useState<GenreKind>('movie');
  const [movieGenres, setMovieGenres] = useState<Genre[]>([]);
  const [tvGenres, setTvGenres] = useState<Genre[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    // allSettled: one list failing must not discard the other, and a
    // total failure surfaces a retry instead of silently vanishing.
    Promise.allSettled([TMDBService.getMovieGenres(), TMDBService.getTVGenres()])
      .then(([movies, tv]) => {
        if (cancelled) return;
        if (movies.status === 'fulfilled') setMovieGenres(movies.value.genres ?? []);
        if (tv.status === 'fulfilled') setTvGenres(tv.value.genres ?? []);
        setLoadFailed(movies.status === 'rejected' || tv.status === 'rejected');
      });
    return () => {
      cancelled = true;
    };
  }, [reloadTick]);

  const genres = useMemo(
    () => [ANIME_TILE, ...(kind === 'movie' ? movieGenres : tvGenres)],
    [kind, movieGenres, tvGenres],
  );
  const columns = useMemo(() => {
    const cols: Genre[][] = [];
    for (let i = 0; i < genres.length; i += 2) {
      cols.push(genres.slice(i, i + 2));
    }
    return cols;
  }, [genres]);

  const getItemLayout = useCallback(
    (_data: ArrayLike<Genre[]> | null | undefined, index: number) => ({
      length: GENRE_COL_WIDTH + GENRE_COL_GAP,
      offset: (GENRE_COL_WIDTH + GENRE_COL_GAP) * index,
      index,
    }),
    [],
  );

  const renderColumn = useCallback(
    ({ item: col }: { item: Genre[] }) => (
      <VStack space="sm" className="w-44">
        {col.map((genre) => (
          <Focusable
            key={genre.id}
            onPress={() =>
              onSelect(
                genre.name,
                genre.id === ANIME_TILE_ID
                  ? { kind: 'anime' }
                  : {
                      kind: kind === 'movie' ? 'genreMovie' : 'genreTv',
                      genreId: genre.id,
                      region,
                    },
              )
            }
            className={`rounded-xl border px-3 py-3 ${
              genre.id === ANIME_TILE_ID
                ? 'border-primary/40 bg-primary/15'
                : 'border-border bg-card'
            }`}
            focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
          >
            <HStack space="sm" className="items-center">
              <Box className="h-8 w-8 items-center justify-center rounded-lg bg-primary/15">
                <Icon
                  as={iconFor(genre.name)}
                  size="sm"
                  className="text-primary"
                />
              </Box>
              <RNText
                style={{
                  flex: 1,
                  color: TEXT_COLOR.primary,
                  fontFamily: FONT.bodyMedium,
                  fontSize: 13,
                  includeFontPadding: false,
                }}
                numberOfLines={1}
              >
                {genre.name}
              </RNText>
            </HStack>
          </Focusable>
        ))}
      </VStack>
    ),
    [kind, region, onSelect],
  );

  if (!movieGenres.length && !tvGenres.length && !loadFailed) return null;

  return (
    <Box className="mb-6">
      <HStack
        className="mb-3 items-center justify-between"
        style={{ paddingHorizontal: padding }}
      >
        <Heading
          size="md"
          className="text-foreground"
          style={{ fontFamily: FONT.displayMedium }}
        >
          Genres
        </Heading>
        <HStack space="sm" className="items-center">
          <Focusable
            onPress={() => setKind('movie')}
            className={
              kind === 'movie'
                ? 'border border-primary/40 bg-primary/20'
                : 'border border-border bg-card'
            }
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            style={{
              minHeight: 32,
              paddingHorizontal: 14,
              borderRadius: RADIUS.pill,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <RNText
              numberOfLines={1}
              style={{
                color: kind === 'movie' ? TEXT_COLOR.primary : TEXT_COLOR.secondary,
                fontFamily: kind === 'movie' ? FONT.bodySemiBold : FONT.bodyMedium,
                fontSize: 13,
                includeFontPadding: false,
              }}
            >
              Movies
            </RNText>
          </Focusable>
          <Focusable
            onPress={() => setKind('tv')}
            className={
              kind === 'tv'
                ? 'border border-primary/40 bg-primary/20'
                : 'border border-border bg-card'
            }
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            style={{
              minHeight: 32,
              paddingHorizontal: 14,
              borderRadius: RADIUS.pill,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <RNText
              numberOfLines={1}
              style={{
                color: kind === 'tv' ? TEXT_COLOR.primary : TEXT_COLOR.secondary,
                fontFamily: kind === 'tv' ? FONT.bodySemiBold : FONT.bodyMedium,
                fontSize: 13,
                includeFontPadding: false,
              }}
            >
              TV
            </RNText>
          </Focusable>
        </HStack>
      </HStack>

      {loadFailed ? (
        <Focusable
          onPress={() => setReloadTick((t) => t + 1)}
          hitSlop={12}
          className="mb-3 self-start rounded-full border border-border bg-card px-3 py-1"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          style={{ marginLeft: padding }}
        >
          <Text size="sm" className="text-foreground">
            Genres didn't load fully. Tap to retry.
          </Text>
        </Focusable>
      ) : null}
      <FlatList
        horizontal
        data={columns}
        keyExtractor={(col, idx) => `${kind}-${col[0]?.id ?? idx}`}
        getItemLayout={getItemLayout}
        initialNumToRender={4}
        maxToRenderPerBatch={4}
        windowSize={3}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: padding,
          gap: GENRE_COL_GAP,
        }}
        renderItem={renderColumn}
      />
    </Box>
  );
});
