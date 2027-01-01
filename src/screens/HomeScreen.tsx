import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { RefreshControl, useWindowDimensions } from 'react-native';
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
import { MangaRow } from '@/src/components/MangaRow';
import { StreamingPlatformsRow } from '@/src/components/providers';
import { WatchHistoryRow } from '@/src/components/WatchHistoryRow';
import { TelegramJoinPrompt } from '@/src/components/TelegramJoinPrompt';
import { useTelegramPrompt } from '@/src/hooks/useTelegramPrompt';
import { HomeScreenTV } from '@/src/components/tv/HomeScreenTV';
import type { MangaItem } from '@/src/services/MangaService';
import type { TVSideNavHandle } from '@/src/components/tv/TVSideNav';
import { useHomeData, type HomeRow } from '@/src/hooks/useHomeData';
import { useMyList } from '@/src/hooks/useMyList';
import { useContinueWatching } from '@/src/hooks/useContinueWatching';
import { useWatchHistory } from '@/src/hooks/useWatchHistory';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import type { StreamingProvider } from '@/src/config/streamingProviders';
import type { CategoryQuery } from '@/src/services/categories';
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
  // "Join our Telegram" prompt: shown each time the app is opened, dismissed
  // for the rest of the calendar day by its cross button.
  const telegramPrompt = useTelegramPrompt();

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

  const openDetail = useCallback(
    (item: MediaItem) => navigation.navigate('Detail', { item }),
    [navigation],
  );

  const play = useCallback(
    (item: MediaItem, resumeFrom?: number) =>
      navigation.navigate('Player', {
        item,
        title: getTitle(item),
        resumeFrom,
      }),
    [navigation],
  );

  const continueMap = useMemo(() => {
    const map = new Map<string, (typeof continueWatching)[number]>();
    for (const e of continueWatching) {
      map.set(`${e.item.media_type ?? 'movie'}:${e.item.id}`, e);
    }
    return map;
  }, [continueWatching]);

  const playContinue = useCallback(
    (item: MediaItem) => {
      const entry = continueMap.get(`${item.media_type ?? 'movie'}:${item.id}`);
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
    },
    [continueMap, navigation],
  );

  const historyMap = useMemo(() => {
    const map = new Map<string, (typeof watchHistory)[number]>();
    for (const e of watchHistory) {
      map.set(`${e.item.media_type ?? 'movie'}:${e.item.id}`, e);
    }
    return map;
  }, [watchHistory]);

  const playHistory = useCallback(
    (item: MediaItem) => {
      const entry = historyMap.get(`${item.media_type ?? 'movie'}:${item.id}`);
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
    },
    [historyMap, navigation],
  );

  const continueItems = useMemo(
    () => continueWatching.map((e) => e.item),
    [continueWatching],
  );
  const continueProgress = useCallback(
    (item: MediaItem) => {
      const entry = continueMap.get(`${item.media_type ?? 'movie'}:${item.id}`);
      if (!entry || entry.duration <= 0) return undefined;
      return entry.position / entry.duration;
    },
    [continueMap],
  );
  const continueCaption = useCallback(
    (item: MediaItem) => {
      if ((item.media_type ?? 'movie') !== 'tv') return undefined;
      const entry = continueMap.get(`${item.media_type ?? 'movie'}:${item.id}`);
      if (!entry || entry.season == null || entry.episode == null) return undefined;
      return `S${entry.season} E${entry.episode}`;
    },
    [continueMap],
  );

  const historyItems = useMemo(
    () => watchHistory.map((e) => e.item),
    [watchHistory],
  );
  const historyProgress = useCallback(
    (item: MediaItem) => {
      const entry = historyMap.get(`${item.media_type ?? 'movie'}:${item.id}`);
      if (!entry || entry.duration <= 0) return undefined;
      return entry.completed ? 1 : entry.position / entry.duration;
    },
    [historyMap],
  );
  const historyCaption = useCallback(
    (item: MediaItem) => {
      const entry = historyMap.get(`${item.media_type ?? 'movie'}:${item.id}`);
      if (!entry) return undefined;
      if ((item.media_type ?? 'movie') === 'tv' && entry.season != null && entry.episode != null) {
        return entry.completed ? `S${entry.season} E${entry.episode} · Watched` : `S${entry.season} E${entry.episode}`;
      }
      return entry.completed ? 'Watched' : undefined;
    },
    [historyMap],
  );

  const getHeroComingSoonLabel = useCallback((item: MediaItem): string | undefined => {
    const c = getComingSoon({ releaseDate: getReleaseDate(item) });
    return c.comingSoon ? c.label : undefined;
  }, []);

  const heroHeight = layout.height * 0.6;
  const openPlatforms = useCallback(
    () => navigation.navigate('ExplorePlatforms'),
    [navigation],
  );
  const selectProvider = useCallback(
    (provider: StreamingProvider) =>
      navigation.navigate('ProviderDetail', { providerId: provider.id }),
    [navigation],
  );
  const selectCategory = useCallback(
    (title: string, query: CategoryQuery) =>
      navigation.navigate('ViewMore', { title, query }),
    [navigation],
  );
  const openRegionSettings = useCallback(
    () => navigation.navigate('RegionSettings'),
    [navigation],
  );
  const openMangaHome = useCallback(
    () => navigation.navigate('MangaHome'),
    [navigation],
  );
  const openMangaDetail = useCallback(
    (manga: MangaItem) =>
      navigation.navigate('MangaDetail', {
        mangaId: manga.id,
        initialManga: manga,
      }),
    [navigation],
  );
  const openMyList = useCallback(() => navigation.navigate('MyList'), [navigation]);
  const openWatchHistory = useCallback(
    () => navigation.navigate('WatchHistory'),
    [navigation],
  );
  const enterCwSelection = useCallback(() => setCwSelecting(true), []);
  const exitCwSelection = useCallback(() => setCwSelecting(false), []);
  const enterMyListSelection = useCallback(() => setMyListSelecting(true), []);
  const exitMyListSelection = useCallback(() => setMyListSelecting(false), []);
  const enterHistorySelection = useCallback(() => setHistorySelecting(true), []);
  const exitHistorySelection = useCallback(() => setHistorySelecting(false), []);
  const handlePlayHero = useCallback((item: MediaItem) => play(item), [play]);

  const listHeader = useMemo(
    () => (
      <Box>
        <Box className="relative">
          <HeroCarousel
            items={hero}
            deviceKind={deviceKind}
            height={heroHeight}
            width={layout.width}
            isInList={isInList}
            onPlay={handlePlayHero}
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
            onSelectProvider={selectProvider}
            onViewAll={openPlatforms}
          />

          <GenreGrid deviceKind={deviceKind} onSelect={selectCategory} />

          <BrowseChips
            deviceKind={deviceKind}
            onSelect={selectCategory}
            onRegionPress={openRegionSettings}
            onMangaPress={openMangaHome}
          />

          <MangaRow
            deviceKind={deviceKind}
            screenWidth={layout.width}
            onSelectManga={openMangaDetail}
            onViewAll={openMangaHome}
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
              onEnterSelection={enterCwSelection}
              onExitSelection={exitCwSelection}
              onConfirmDelete={removeContinue}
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
              onViewMore={openMyList}
              selectionEnabled={myListSelecting}
              onEnterSelection={enterMyListSelection}
              onExitSelection={exitMyListSelection}
              onConfirmDelete={toggle}
              confirmTitle="Remove from My List?"
            />
          )}

          <WatchHistoryRow
            items={historyItems}
            deviceKind={deviceKind}
            layoutWidth={layout.width}
            onItemPress={playHistory}
            onViewMore={openWatchHistory}
            getProgress={historyProgress}
            getCaption={historyCaption}
            selectionEnabled={historySelecting}
            onEnterSelection={enterHistorySelection}
            onExitSelection={exitHistorySelection}
            onConfirmDelete={removeHistory}
          />
        </Box>
      </Box>
    ),
    [
      hero,
      deviceKind,
      heroHeight,
      layout.width,
      isInList,
      handlePlayHero,
      toggle,
      openDetail,
      getHeroComingSoonLabel,
      notice,
      selectProvider,
      openPlatforms,
      selectCategory,
      openRegionSettings,
      openMangaHome,
      openMangaDetail,
      continueItems,
      playContinue,
      continueProgress,
      continueCaption,
      cwSelecting,
      enterCwSelection,
      exitCwSelection,
      removeContinue,
      myList,
      openMyList,
      myListSelecting,
      enterMyListSelection,
      exitMyListSelection,
      historyItems,
      playHistory,
      openWatchHistory,
      historyProgress,
      historyCaption,
      historySelecting,
      enterHistorySelection,
      exitHistorySelection,
      removeHistory,
    ],
  );

  const renderCatalogRow = useCallback(
    ({ item: row }: { item: HomeRow }) => (
      <CatalogRow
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
    ),
    [deviceKind, layout.width, openDetail, navigation],
  );

  const rowKeyExtractor = useCallback((row: HomeRow) => row.id, []);
  const listFooter = useMemo(
    () => <Box style={{ height: insets.bottom + FLOATING_TAB_BAR_CLEARANCE }} />,
    [insets.bottom],
  );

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

  if (deviceKind === 'tv') {
    return (
      <HomeScreenTV
        hero={hero}
        rows={rows}
        continueItems={continueItems}
        myList={myList}
        isInList={isInList}
        onPlay={handlePlayHero}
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
        onOpenHistory={openWatchHistory}
        historySelecting={historySelecting}
        setHistorySelecting={setHistorySelecting}
        cwSelecting={cwSelecting}
        setCwSelecting={setCwSelecting}
        myListSelecting={myListSelecting}
        setMyListSelecting={setMyListSelecting}
        onViewMore={(row) =>
          navigation.navigate('ViewMore', { title: row.title, query: row.query })
        }
        onSelectGenre={selectCategory}
        onOpenPlatforms={openPlatforms}
        onSelectProvider={selectProvider}
        onOpenManga={openMangaHome}
        onSelectManga={openMangaDetail}
        sidebarRef={sidebarRef}
      />
    );
  }

  return (
    <Box className="flex-1 bg-background">
      <Animated.FlatList
        data={rows}
        keyExtractor={rowKeyExtractor}
        renderItem={renderCatalogRow}
        ListHeaderComponent={listHeader}
        ListFooterComponent={listFooter}
        initialNumToRender={3}
        maxToRenderPerBatch={2}
        windowSize={5}
        updateCellsBatchingPeriod={40}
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
      />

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

      <TelegramJoinPrompt
        visible={telegramPrompt.visible}
        onJoin={telegramPrompt.join}
        onDismiss={telegramPrompt.dismiss}
      />
    </Box>
  );
};
