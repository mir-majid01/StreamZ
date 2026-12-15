import { useEffect, useRef, useState, type RefObject } from 'react';
import { useWindowDimensions } from 'react-native';
import { RefreshControl } from 'react-native';
import Animated, {
  clamp,
  useAnimatedScrollHandler,
  useSharedValue,
} from 'react-native-reanimated';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { Center } from '@/components/ui/center';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { VStack } from '@/components/ui/vstack';
import { HStack } from '@/components/ui/hstack';
import { Search as SearchIcon, Sparkles } from 'lucide-react-native';
import { Focusable } from '@/src/components/Focusable';
import { AppHeader, HEADER_ACTION_SIZE } from '@/src/components/AppHeader';
import { HeroCarousel } from '@/src/components/HeroCarousel';
import { ContentRow } from '@/src/components/ContentRow';
import { CatalogRow } from '@/src/components/CatalogRow';
import { BrowseChips } from '@/src/components/BrowseChips';
import { GenreGrid } from '@/src/components/GenreGrid';
import { FLOATING_TAB_BAR_CLEARANCE } from '@/src/components/navigation/FloatingTabBar';
import { StreamingPlatformsRow } from '@/src/components/providers';
import { WatchHistoryRow } from '@/src/components/WatchHistoryRow';
import { HomeScreenTV } from '@/src/components/tv/HomeScreenTV';
import type { TVSideNavHandle } from '@/src/components/tv/TVSideNav';
import { useHomeData } from '@/src/hooks/useHomeData';
import { useMyList } from '@/src/hooks/useMyList';
import { useContinueWatching } from '@/src/hooks/useContinueWatching';
import { useWatchHistory } from '@/src/hooks/useWatchHistory';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { getReleaseDate, getTitle, type MediaItem } from '@/src/types';
import { getComingSoon } from '@/src/utils/comingSoon';
import { getLayoutSize } from '@/src/utils/responsive';
import { mark } from '@/src/utils/startupTiming';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import { SPACE } from '@/src/theme/tokens';
import type { RootStackParamList } from '@/src/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** Scroll distance (px) over which the sticky AppHeader fades from fully
 * transparent (over the hero) to a solid backdrop. */
const HEADER_FADE_DISTANCE = 140;

interface HomeScreenProps {
  /**
   * TV-only: ref to the sidebar rail, forwarded down to `HomeScreenTV`'s
   * hero so it can hand D-pad focus back to the sidebar on a dead-end
   * "Left" press. Undefined on phone/tablet (`TabNavigator` renders
   * `HomeScreen` with no props).
   */
  sidebarRef?: RefObject<TVSideNavHandle | null>;
}

export const HomeScreen = ({ sidebarRef }: HomeScreenProps = {}) => {
  const navigation = useNavigation<Nav>();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const deviceKind = useDeviceKind();
  // The rows and the hero are sized from the window, so they are the parts that
  // visibly snap when the live window still reports the player's landscape
  // metrics for a moment after Back. `getLayoutSize` pins the portrait-locked
  // shell to the portrait box so a rotation on the way out cannot resize them.
  const layout = getLayoutSize(width, height);
  const { hero, rows, loading, error, notice, canRetry, refreshing, refresh, prefetch } =
    useHomeData();
  const { items: myList, isInList, toggle } = useMyList();
  const { entries: continueWatching, remove: removeContinue } =
    useContinueWatching();
  const { entries: watchHistory, remove: removeHistory } = useWatchHistory();

  // Row-scoped selection mode: long-pressing a card in "Continue Watching"
  // only affects that row (and same for "My List"). Users tap "Done" in the
  // header to exit selection mode without deleting anything.
  const [cwSelecting, setCwSelecting] = useState(false);
  const [myListSelecting, setMyListSelecting] = useState(false);
  const [historySelecting, setHistorySelecting] = useState(false);

  // Cold-start stage 10: the first time real catalogue rows exist to render.
  const contentMarkedRef = useRef(false);
  useEffect(() => {
    if (contentMarkedRef.current || rows.length === 0) return;
    contentMarkedRef.current = true;
    mark('home-content-ready');
  }, [rows.length]);

  // Home is normally pre-warmed by the Splash hand-off, but that only runs
  // when the gate's route was already `Main` at splash time. A user who signs
  // in and activates a key *in this session* reaches Main via the gate reset,
  // which never prefetches — leaving Home spinning forever until an app
  // restart. Main can only mount behind the gate, so kicking off the (idempotent)
  // prefetch on mount makes the first real load self-heal: it's a no-op when
  // Splash already fetched, and starts the fetch when it didn't.
  useEffect(() => {
    void prefetch();
  }, [prefetch]);

  // Drives the sticky AppHeader's fade-in backdrop + logo shrink as the hero
  // scrolls out of view — see AppHeader's `progress` prop.
  const headerProgress = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((event) => {
    headerProgress.value = clamp(
      event.contentOffset.y / HEADER_FADE_DISTANCE,
      0,
      1,
    );
  });

  const openDetail = (item: MediaItem) => navigation.navigate('Detail', { item });

  const play = (item: MediaItem, resumeFrom?: number) =>
    navigation.navigate('Player', {
      item,
      title: getTitle(item),
      resumeFrom,
    });

  const playContinue = (item: MediaItem) => {
    const entry = continueWatching.find(
      (e) =>
        e.item.id === item.id &&
        (e.item.media_type ?? 'movie') === (item.media_type ?? 'movie'),
    );
    // For TV, hand the Player the latest watched season/episode so it resumes
    // that exact episode. For movies, `entry.season`/`entry.episode` are
    // undefined and Player treats it as a movie source.
    navigation.navigate('Player', {
      item,
      title: getTitle(item),
      season: entry?.season,
      episode: entry?.episode,
      subtitle:
        entry?.season != null && entry?.episode != null
          ? `S${entry.season} E${entry.episode}`
          : undefined,
      resumeFrom: entry?.position,
    });
  };

  if (loading) {
    return (
      <Center className="flex-1 bg-background">
        <Spinner size="large" color="#E50914" />
      </Center>
    );
  }

  if (error && !rows.length) {
    return (
      <Center className="flex-1 bg-background px-8">
        <VStack space="lg" className="items-center">
          <Text className="text-center text-muted-foreground">{error}</Text>
          {/* Held back when the reason cannot retry itself (no key in the build,
              or TMDB refusing it) — a button that only fails again is noise. */}
          {canRetry ? (
            <Button variant="outline" onPress={refresh} isDisabled={refreshing}>
              <ButtonText>{refreshing ? 'Retrying…' : 'Try again'}</ButtonText>
            </Button>
          ) : null}
        </VStack>
      </Center>
    );
  }

  const heroHeight = layout.height * 0.6;
  const continueItems = continueWatching.map((e) => e.item);
  const findContinueEntry = (item: MediaItem) =>
    continueWatching.find(
      (e) =>
        e.item.id === item.id &&
        (e.item.media_type ?? 'movie') === (item.media_type ?? 'movie'),
    );
  const continueProgress = (item: MediaItem) => {
    const entry = findContinueEntry(item);
    if (!entry || entry.duration <= 0) return undefined;
    return entry.position / entry.duration;
  };
  const continueCaption = (item: MediaItem) => {
    if ((item.media_type ?? 'movie') !== 'tv') return undefined;
    const entry = findContinueEntry(item);
    if (!entry || entry.season == null || entry.episode == null) return undefined;
    return `S${entry.season} E${entry.episode}`;
  };

  const historyItems = watchHistory.map((e) => e.item);
  const findHistoryEntry = (item: MediaItem) =>
    watchHistory.find(
      (e) =>
        e.item.id === item.id &&
        (e.item.media_type ?? 'movie') === (item.media_type ?? 'movie'),
    );
  const playHistory = (item: MediaItem) => {
    const entry = findHistoryEntry(item);
    navigation.navigate('Player', {
      item,
      title: getTitle(item),
      season: entry?.season,
      episode: entry?.episode,
      subtitle:
        entry?.season != null && entry?.episode != null
          ? `S${entry.season} E${entry.episode}`
          : undefined,
      resumeFrom: entry && !entry.completed && entry.position > 0 ? entry.position : undefined,
    });
  };
  const historyProgress = (item: MediaItem) => {
    const entry = findHistoryEntry(item);
    if (!entry || entry.duration <= 0) return undefined;
    return entry.completed ? 1 : entry.position / entry.duration;
  };
  const historyCaption = (item: MediaItem) => {
    const entry = findHistoryEntry(item);
    if (!entry) return undefined;
    if ((item.media_type ?? 'movie') === 'tv' && entry.season != null && entry.episode != null) {
      return entry.completed ? `S${entry.season} E${entry.episode} · Watched` : `S${entry.season} E${entry.episode}`;
    }
    return entry.completed ? 'Watched' : undefined;
  };

  // Trending / Popular endpoints only return `MediaItem` (no TMDB `status`)
  // so we detect "coming soon" purely from the release/first-air date here.
  // The Detail screen re-checks with `status` once details are fetched.
  const getHeroComingSoonLabel = (item: MediaItem): string | undefined => {
    const c = getComingSoon({ releaseDate: getReleaseDate(item) });
    return c.comingSoon ? c.label : undefined;
  };

  if (deviceKind === 'tv') {
    return (
      <HomeScreenTV
        hero={hero}
        rows={rows}
        continueItems={continueItems}
        myList={myList}
        isInList={isInList}
        onPlay={(item) => play(item)}
        onToggleList={toggle}
        onPress={openDetail}
        getComingSoonLabel={getHeroComingSoonLabel}
        onPlayContinue={playContinue}
        getContinueProgress={continueProgress}
        getContinueCaption={continueCaption}
        onRemoveContinue={removeContinue}
        historyItems={historyItems}
        onPlayHistory={playHistory}
        getHistoryProgress={historyProgress}
        getHistoryCaption={historyCaption}
        onRemoveHistory={removeHistory}
        onOpenHistory={() => navigation.navigate('WatchHistory')}
        historySelecting={historySelecting}
        setHistorySelecting={setHistorySelecting}
        cwSelecting={cwSelecting}
        setCwSelecting={setCwSelecting}
        myListSelecting={myListSelecting}
        setMyListSelecting={setMyListSelecting}
        onViewMore={(row) =>
          navigation.navigate('ViewMore', { title: row.title, query: row.query })
        }
        onSelectGenre={(title, query) =>
          navigation.navigate('ViewMore', { title, query })
        }
        onOpenPlatforms={() => navigation.navigate('ExplorePlatforms')}
        onSelectProvider={(provider) =>
          navigation.navigate('ProviderDetail', { providerId: provider.id })
        }
        sidebarRef={sidebarRef}
      />
    );
  }

  return (
    <Box className="flex-1 bg-background">
      <Animated.ScrollView
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refresh}
            tintColor="#E50914"
          />
        }
      >
        <Box className="relative">
          <HeroCarousel
            items={hero}
            deviceKind={deviceKind}
            height={heroHeight}
            width={layout.width}
            isInList={isInList}
            onPlay={(item) => play(item)}
            onToggleList={toggle}
            onPress={openDetail}
            getComingSoonLabel={getHeroComingSoonLabel}
          />
        </Box>

        <Box className="mt-4">
          {/* A partially-loaded feed says which half is missing and why, instead
              of either hiding it or blanking out the rows that did arrive. */}
          {notice ? (
            <Box className="mx-4 mb-3 rounded-md border border-border bg-card px-3 py-2">
              <Text size="xs" className="text-muted-foreground">
                {notice}
              </Text>
            </Box>
          ) : null}

          <StreamingPlatformsRow
            deviceKind={deviceKind}
            onSelectProvider={(provider) =>
              navigation.navigate('ProviderDetail', { providerId: provider.id })
            }
            onViewAll={() => navigation.navigate('ExplorePlatforms')}
          />

          <GenreGrid
            deviceKind={deviceKind}
            onSelect={(title, query) =>
              navigation.navigate('ViewMore', { title, query })
            }
          />

          <BrowseChips
            deviceKind={deviceKind}
            onSelect={(title, query) =>
              navigation.navigate('ViewMore', { title, query })
            }
            onRegionPress={() => navigation.navigate('RegionSettings')}
          />

          {continueItems.length > 0 && (
            <ContentRow
              title="Continue Watching"
              data={continueItems}
              deviceKind={deviceKind}
              screenWidth={layout.width}
              onItemPress={playContinue}
              getProgress={continueProgress}
              getCaption={continueCaption}
              selectionEnabled={cwSelecting}
              onEnterSelection={() => setCwSelecting(true)}
              onExitSelection={() => setCwSelecting(false)}
              onConfirmDelete={(item) => removeContinue(item)}
              confirmTitle="Remove from Continue Watching?"
            />
          )}

          {myList.length > 0 && (
            <ContentRow
              title="My List"
              data={myList}
              deviceKind={deviceKind}
              screenWidth={layout.width}
              onItemPress={openDetail}
              onViewMore={() => navigation.navigate('MyList')}
              selectionEnabled={myListSelecting}
              onEnterSelection={() => setMyListSelecting(true)}
              onExitSelection={() => setMyListSelecting(false)}
              onConfirmDelete={(item) => toggle(item)}
              confirmTitle="Remove from My List?"
            />
          )}

          <WatchHistoryRow
            items={historyItems}
            deviceKind={deviceKind}
            layoutWidth={layout.width}
            onItemPress={playHistory}
            onViewMore={() => navigation.navigate('WatchHistory')}
            getProgress={historyProgress}
            getCaption={historyCaption}
            selectionEnabled={historySelecting}
            onEnterSelection={() => setHistorySelecting(true)}
            onExitSelection={() => setHistorySelecting(false)}
            onConfirmDelete={(item) => removeHistory(item)}
          />

          {rows.map((row) => (
            <CatalogRow
              key={row.id}
              row={row}
              deviceKind={deviceKind}
              screenWidth={layout.width}
              onItemPress={openDetail}
              onViewMore={() =>
                navigation.navigate('ViewMore', {
                  title: row.title,
                  query: row.query,
                })
              }
            />
          ))}
        </Box>
        <Box style={{ height: insets.bottom + FLOATING_TAB_BAR_CLEARANCE }} />
      </Animated.ScrollView>

      <Box className="absolute left-0 right-0 top-0" pointerEvents="box-none">
        <AppHeader
          paddingHorizontal={SPACE.lg}
          progress={headerProgress}
          topInset={insets.top}
          right={
            <HStack space="sm" className="items-center">
              <Focusable
                onPress={() => navigation.navigate('AiAssistant')}
                accessibilityLabel="StreamZ AI"
                className="items-center justify-center rounded-full border border-border bg-card"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                style={{
                  width: HEADER_ACTION_SIZE,
                  height: HEADER_ACTION_SIZE,
                }}
              >
                <Icon as={Sparkles} size="lg" className="text-primary" />
              </Focusable>
              <Focusable
                onPress={() => navigation.navigate('Search')}
                accessibilityLabel="Search"
                className="items-center justify-center rounded-full border border-border bg-card"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                style={{
                  width: HEADER_ACTION_SIZE,
                  height: HEADER_ACTION_SIZE,
                }}
              >
                <Icon as={SearchIcon} size="xl" className="text-foreground" />
              </Focusable>
            </HStack>
          }
        />
      </Box>
    </Box>
  );
};
