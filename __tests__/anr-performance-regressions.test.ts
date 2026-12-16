/**
 * Guards for the ANR / lag fixes across Detail, Search <-> Home, TMDB metadata
 * and background downloads. The pure modules are exercised directly; screen
 * wiring is pinned against the source because those screens mount native
 * modules that are not available in this unit runner.
 */

jest.mock('@/src/config/env', () => {
  const actual = jest.requireActual('@/src/config/env');
  return {
    ...actual,
    TMDB_CONFIG: { ...actual.TMDB_CONFIG, API_KEY: 'unit-test-tmdb-key' },
  };
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TMDBService } from '@/src/services/TMDBService';
import {
  BoundedTtlCache,
  tmdbMetadataCache,
} from '@/src/services/tmdbCache';
import { holdVerticalInsets } from '@/src/utils/shellInsets';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }) as unknown as Response;

let fetchMock: jest.Mock;
const originalFetch = (globalThis as { fetch?: unknown }).fetch;

beforeEach(() => {
  fetchMock = jest.fn();
  (globalThis as { fetch?: unknown }).fetch = fetchMock;
  tmdbMetadataCache.clear();
});

afterEach(() => {
  (globalThis as { fetch?: unknown }).fetch = originalFetch;
});

describe('TMDB metadata cache performance', () => {
  it('refreshes recency on read, so hot entries survive eviction (LRU)', () => {
    const cache = new BoundedTtlCache<number>(10_000, 2, () => 0);
    cache.set('hot', 1);
    cache.set('cold', 2);
    // Reading `hot` must move it behind `cold` in eviction order.
    expect(cache.get('hot')).toBe(1);
    cache.set('new', 3);
    expect(cache.get('hot')).toBe(1);
    expect(cache.get('cold')).toBeUndefined();
  });

  it('deduplicates concurrent identical metadata requests into one fetch', async () => {
    let resolveFetch!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    fetchMock.mockReturnValue(pending);

    const first = TMDBService.getMovieDetails(7001);
    const second = TMDBService.getMovieDetails(7001);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(jsonResponse({ id: 7001, title: 'Dune' }));
    const [a, b] = await Promise.all([first, second]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);

    // The resolved answer now comes from the cache.
    await TMDBService.getMovieDetails(7001);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('clears the in-flight entry after a failure so the next attempt can retry', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ status_message: 'Invalid api key' }, 401),
    );
    await expect(TMDBService.getMovieDetails(7002)).rejects.toMatchObject({
      kind: 'auth',
    });
    await expect(TMDBService.getMovieDetails(7002)).rejects.toMatchObject({
      kind: 'auth',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('offers a synchronous season cache read for cache-hit switches', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ id: 9, season_number: 1, episodes: [{ id: 1 }] }),
    );
    expect(TMDBService.getCachedSeasonDetails(9, 1)).toBeUndefined();
    await TMDBService.getSeasonDetails(9, 1);
    expect(TMDBService.getCachedSeasonDetails(9, 1)?.episodes).toHaveLength(1);
  });
});

describe('Detail progressive loading and episode virtualization wiring', () => {
  const detail = read('src/screens/DetailScreen.tsx');
  const detailTv = read('src/components/tv/DetailScreenTV.tsx');
  const picker = read('src/components/SeasonEpisodePicker.tsx');
  const hook = read('src/hooks/useDetailData.ts');

  it('commits primary details without waiting on secondary endpoints', () => {
    expect(hook).not.toContain('Promise.all');
    expect(hook).toContain('getTVShowDetails(item.id)');
    expect(hook).toContain('seasons: seasonsFrom(details)');
    expect(hook).toContain('.sort((a, b) => a.season_number - b.season_number)');
    // Every secondary request is individually guarded.
    const secondaryFetches = [
      'getMovieVideos(item.id)',
      'getTVShowVideos(item.id)',
      'getSimilarMovies(item.id)',
      'getSimilarTVShows(item.id)',
      'getMovieCredits(item.id)',
      'getTVShowCredits(item.id)',
      'getCertification(item.id, mediaPrefix)',
      'getTitleWatchProviders(item.id, mediaPrefix)',
    ];
    for (const call of secondaryFetches) expect(hook).toContain(call);
    expect(hook).toContain('.catch(() => {})');
    expect(hook).toContain('cancelled = true');
    expect(hook).toContain('getCachedSeasonDetails(tvId, seasonNumber)');
  });

  it('derives the first season synchronously instead of via a post-render effect', () => {
    expect(detail).not.toContain('useIsFocused');
    expect(detail).not.toContain('setSelectedSeason(');
    expect(detail).toContain('const firstSeasonNumber =');
    expect(detail).toContain('selectedSeasonChoice');
  });

  it('root-virtualizes episodes in a FlatList with a windowed list config', () => {
    expect(picker).not.toContain('episodes.map');
    expect(picker).toContain('EPISODE_LIST_WINDOW');
    expect(picker).toContain('export const EpisodeRow');
    expect(picker).toContain('export const SeasonSelector');
    expect(picker).toContain('{open ? (');
    expect(picker).not.toMatch(/removeClippedSubviews\s*$/m);
    expect(detail).toContain('<Animated.FlatList');
    expect(detail).toContain('{...EPISODE_LIST_WINDOW}');
    expect(detail).toContain('ListHeaderComponent={');
    expect(detail).toContain('ItemSeparatorComponent={EpisodeRowSeparator}');
    // The FlatList must be the root scroller, not nested inside a ScrollView.
    expect(detail.match(/<Animated\.ScrollView/g)).toHaveLength(1);
    expect(detail).toContain(
      '      {showingEpisodes ? (\n        <Animated.FlatList\n          style={{ flex: 1 }}',
    );
    expect(detailTv).toContain('<FlatList\n          style={{ flex: 1 }}');
    expect(detailTv).toContain('{...EPISODE_LIST_WINDOW}');
    expect(detailTv).not.toContain('<SeasonEpisodePicker');
  });

  it('keeps the Fabric removeClippedSubviews hazard off feed lists, except the pinned Live TV invariant', () => {
    for (const rel of [
      'src/screens/HomeScreen.tsx',
      'src/screens/SearchScreen.tsx',
      'src/components/ContentRow.tsx',
      'src/components/HeroCarousel.tsx',
      'src/components/TopTenRow.tsx',
      'src/components/GenreGrid.tsx',
      'src/components/MangaRow.tsx',
      'src/components/providers/StreamingPlatformsRow.tsx',
    ]) {
      expect(read(rel)).not.toContain('removeClippedSubviews');
    }
    // Preserved intentionally for live-tv-design-screen.test.ts.
    expect(read('src/screens/LiveTvScreen.tsx')).toContain('removeClippedSubviews');
  });
});

describe('Search <-> Home transition fixes', () => {
  it('keeps FloatingTabBar mounted on keyboard and fades it instead of returning null', () => {
    const floating = read('src/components/navigation/FloatingTabBar.tsx');
    expect(floating).not.toContain('if (keyboardVisible) return null');
    expect(floating).toContain('keyboardOpacity');
    expect(floating).toContain("keyboardVisible ? 'none' : 'box-none'");
    expect(floating).toContain('Keyboard.addListener');
  });

  it('freezes blurred screens at the navigator layers', () => {
    expect(read('index.ts')).toContain('enableFreeze(true)');
    expect(read('src/navigation/TabNavigator.tsx')).toContain('freezeOnBlur: true');
    expect(read('src/navigation/AppNavigator.tsx')).toContain('freezeOnBlur: true');
  });

  it('reuses the held insets object when nothing changed', () => {
    const held = { top: 39, bottom: 15.7, left: 0, right: 0 };
    expect(holdVerticalInsets({ ...held }, held)).toBe(held);
    expect(holdVerticalInsets({ ...held, top: 0 }, held).top).toBe(39);
  });

  it('does not mount closed Modal hosts in Home rows or detail party overlays', () => {
    expect(read('src/components/ConfirmDialog.tsx')).toContain('if (!visible) return null;');
    const detail = read('src/screens/DetailScreen.tsx');
    expect(detail).toContain('{partyIntroOpen ? (');
    expect(detail).toContain('{partyOpen ? (');
  });

  it('reduces the Search grid first pass and releases the field on back', () => {
    const search = read('src/screens/SearchScreen.tsx');
    expect(search).toContain('initialNumToRender={4}');
    expect(search).not.toContain('removeClippedSubviews');
    expect(search).toContain('goBackWithFieldReleased');
    expect(search).toContain('onPress={goBackWithFieldReleased}');
  });

  it('memoizes the session context value and keeps push handling subscriptions stable', () => {
    expect(read('src/firebase/auth/SessionProvider.tsx')).toContain('const value: SessionValue = useMemo(');
    const push = read('src/components/PushNotificationHandler.tsx');
    expect(push).toContain('routeNameRef');
    expect(push).toContain('[decision, navigation]');
  });
});

describe('Download progress throttling and stable download bindings', () => {
  const service = read('src/services/DownloadService.ts');
  const provider = read('src/hooks/useDownloads.tsx');
  const detail = read('src/screens/DetailScreen.tsx');

  it('coalesces byte-progress updates while flushing terminal transitions immediately', () => {
    expect(service).toContain('PROGRESS_UPDATE_INTERVAL_MS = 250');
    expect(service).toContain('isProgressOnlyPatch');
    expect(service).toContain('this.clearProgressFlush(id)');
    expect(service).toContain("key === 'bytesWritten'");
    expect(service).toContain("key === 'totalBytes'");
    expect(service).toContain("key === 'completedSegments'");
    expect(service).toContain('if (!this.isProgressOnlyPatch(patch))');
  });

  it('keeps download action identities independent of the jobs snapshot', () => {
    expect(provider).toContain('satisfies Omit<DownloadsContextValue, \'jobs\'>');
    expect(provider).toContain('() => ({ jobs, ...downloadActions })');
  });

  it('caches per-job download state objects by job identity in Detail', () => {
    expect(detail).toContain('new WeakMap<object, EpisodeDownloadState>()');
    expect(detail).toContain('episodeStatusCacheRef.current.get(job)');
    expect(detail).toContain('RESOLVING_DOWNLOAD_STATE');
  });
});
