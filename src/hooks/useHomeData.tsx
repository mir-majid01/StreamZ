import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { buildHomeFeed, type HomeRowSpec } from '@/src/config/homeFeed';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fetchCategoryPage, type CategoryQuery } from '@/src/services/categories';
import {
  describeWave1Failures,
  fetchHomeWave1,
  posterFailureNotice,
  wave1IsBlocked,
  wave1Retryable,
} from '@/src/services/homeFeedFetch';
import { POSTER_FAILURE_THRESHOLD, subscribeImageHealth } from '@/src/utils/imageHealth';
import { tmdbMetadataCache } from '@/src/services/tmdbCache';
import type { MediaItem } from '@/src/types';
import { getRegionName, useCatalogRegion } from '@/src/hooks/useCatalogRegion';

export interface HomeRow {
  id: string;
  title: string;
  data: MediaItem[];
  /** Category descriptor enabling a paginated "View More" screen. */
  query: CategoryQuery;
  variant: HomeRowSpec['variant'];
}

interface HomeDataContextValue {
  hero: MediaItem[];
  rows: HomeRow[];
  loading: boolean;
  /** Set only when nothing loaded at all — Home replaces the feed with a retry. */
  error: string | null;
  /**
   * A half-loaded feed says so here instead of hiding it: one section failing
   * used to be reported as a whole-feed error, and posters failing was silent.
   */
  notice: string | null;
  /** False when the failure was a missing/refused key: retrying repeats it. */
  canRetry: boolean;
  refreshing: boolean;
  /** Splash-blocking: regional popular movies + TV → hero + country Top 10s. */
  prefetch: () => Promise<void>;
  refresh: () => void;
}

const TOP_TEN_COUNT = 10;
const HERO_COUNT = 5;

/**
 * Batch15 stale-while-revalidate: the last fully-successful wave-1 feed is
 * persisted to disk, and a cold start with a dead network hydrates it instead
 * of showing the retry screen. Wave-2 rows stay network-only (they arrive
 * after the snapshot is saved and are not worth a second write per row).
 */
const FEED_CACHE_KEY = 'home.feed.snapshot.v1';
const FEED_CACHE_MAX_ROWS = 10;
const FEED_CACHE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // two weeks

interface FeedSnapshot {
  region: string;
  savedAt: number;
  hero: MediaItem[];
  rows: HomeRow[];
}

const persistFeedSnapshot = (
  region: string,
  hero: MediaItem[],
  rows: HomeRow[],
): void => {
  const snapshot: FeedSnapshot = {
    region,
    savedAt: Date.now(),
    hero: hero.slice(0, HERO_COUNT),
    rows: rows.slice(0, FEED_CACHE_MAX_ROWS),
  };
  void AsyncStorage.setItem(FEED_CACHE_KEY, JSON.stringify(snapshot)).catch(
    () => {
      /* a full disk must never break the live feed */
    },
  );
};

const readFeedSnapshot = async (
  region: string,
): Promise<FeedSnapshot | null> => {
  try {
    const raw = await AsyncStorage.getItem(FEED_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FeedSnapshot;
    if (
      parsed?.region !== region ||
      !Array.isArray(parsed.hero) ||
      !Array.isArray(parsed.rows)
    ) {
      return null;
    }
    if (Date.now() - parsed.savedAt > FEED_CACHE_MAX_AGE_MS) return null;
    return parsed;
  } catch {
    return null;
  }
};

const HomeDataContext = createContext<HomeDataContextValue>({
  hero: [],
  rows: [],
  loading: true,
  error: null,
  notice: null,
  canRetry: true,
  refreshing: false,
  prefetch: async () => {},
  refresh: () => {},
});

const assembleRows = (
  feed: HomeRowSpec[],
  filled: Map<string, HomeRow>,
): HomeRow[] =>
  feed.flatMap((spec) => {
    const row = filled.get(spec.id);
    return row && row.data.length > 0 ? [row] : [];
  });

const rowFromSpec = (spec: HomeRowSpec, data: MediaItem[]): HomeRow => ({
  id: spec.id,
  title: spec.title,
  data: spec.variant === 'topTen' ? data.slice(0, TOP_TEN_COUNT) : data,
  query: spec.query,
  variant: spec.variant,
});

export const HomeDataProvider = ({ children }: { children: ReactNode }) => {
  const { region } = useCatalogRegion();
  const feed = useMemo(
    () => buildHomeFeed(region, getRegionName(region)),
    [region],
  );

  const [hero, setHero] = useState<MediaItem[]>([]);
  const [rows, setRows] = useState<HomeRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [contentNotice, setContentNotice] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(true);
  // Poster loads report through imageHealth (a failed <Image> never reaches this
  // hook), so content failures and CDN failures are combined into one honest line.
  const [failedPosters, setFailedPosters] = useState(0);

  useEffect(
    () => subscribeImageHealth((count) => setFailedPosters(count)),
    [],
  );

  const filledRef = useRef<Map<string, HomeRow>>(new Map());
  const wave1PromiseRef = useRef<Promise<void> | null>(null);
  const wave1DoneRef = useRef(false);
  // One generation for both waves: every attempt (prefetch, refresh,
  // region change) supersedes all earlier ones, so a slow stale wave-1
  // can never overwrite newer hero/rows or launch wave-2 for a dead feed.
  const generationRef = useRef(0);
  const startedRef = useRef(false);
  const loadedRegionRef = useRef<string | null>(null);

  const notice = useMemo(() => {
    const parts = [
      contentNotice,
      posterFailureNotice(failedPosters, POSTER_FAILURE_THRESHOLD),
    ].filter(Boolean);
    return parts.length ? parts.join(' ') : null;
  }, [contentNotice, failedPosters]);

  const commitRows = useCallback((feedSnapshot: HomeRowSpec[]) => {
    setRows(assembleRows(feedSnapshot, filledRef.current));
  }, []);

  const loadWave2 = useCallback(
    (generation: number, feedSnapshot: HomeRowSpec[]) => {
      const specs = feedSnapshot.filter((spec) => spec.wave === 2);
      for (const spec of specs) {
        void fetchCategoryPage(spec.query, 1)
          .then((data) => {
            if (generation !== generationRef.current) return;
            if (!data.length) return;
            filledRef.current.set(spec.id, rowFromSpec(spec, data));
            commitRows(feedSnapshot);
          })
          .catch(() => {
            // Failed wave-2 rows are omitted; they must not fail the home feed.
          });
      }
    },
    [commitRows],
  );

  /**
   * Returns blocked, or null when superseded by a newer attempt.
   * Region/feed are snapshots captured at attempt start — never refs,
   * which may already hold the next region.
   */
  const loadWave1 = useCallback(
    async (
      generation: number,
      regionSnapshot: string,
      feedSnapshot: HomeRowSpec[],
    ): Promise<boolean | null> => {
      const wave = await fetchHomeWave1(regionSnapshot);
      if (generation !== generationRef.current) return null;
      const blocked = wave1IsBlocked(wave);
      const sentence = describeWave1Failures(wave.failures);

      // A failed refresh/region change must not destroy a good feed:
      // keep hero/rows and surface the failure as a notice instead.
      if (blocked && filledRef.current.size > 0) {
        setError(null);
        setContentNotice(
          sentence ?? 'Could not refresh. Showing saved results.',
        );
        setCanRetry(wave1Retryable(wave.failures));
        return blocked;
      }

      setHero(wave.movies.slice(0, HERO_COUNT));

      const next = new Map<string, HomeRow>();
      for (const spec of feedSnapshot) {
        if (spec.wave !== 1) continue;
        const data = spec.query.kind === 'popularTv' ? wave.tv : wave.movies;
        if (!data.length) continue;
        next.set(spec.id, rowFromSpec(spec, data));
      }
      filledRef.current = next;
      commitRows(feedSnapshot);

      // Batch15: persist the proven-good feed for the next cold start.
      if (!blocked) {
        persistFeedSnapshot(
          regionSnapshot,
          wave.movies.slice(0, HERO_COUNT),
          Array.from(next.values()),
        );
      }

      setError(blocked ? (sentence ?? 'No titles are available right now.') : null);
      setContentNotice(blocked ? null : sentence);
      setCanRetry(wave1Retryable(wave.failures));
      return blocked;
    },
    [commitRows],
  );

  const runAttempt = useCallback(
    async (isRefresh: boolean): Promise<void> => {
      const generation = ++generationRef.current;
      const regionSnapshot = region;
      const feedSnapshot = feed;
      // Batch15: on the very first attempt, hydrate the disk snapshot before
      // the network round-trip. If the network then fails, loadWave1 already
      // takes the filledRef>0 path and keeps this feed on screen with a
      // notice instead of the retry screen.
      const coldStart = !startedRef.current;
      if (
        coldStart &&
        filledRef.current.size === 0 &&
        hero.length === 0 &&
        rows.length === 0
      ) {
        const snapshot = await readFeedSnapshot(regionSnapshot);
        if (
          snapshot &&
          generation === generationRef.current &&
          filledRef.current.size === 0
        ) {
          filledRef.current = new Map(
            snapshot.rows.map((row) => [row.id, row]),
          );
          setHero(snapshot.hero);
          commitRows(feedSnapshot);
          setLoading(false);
        }
      }
      startedRef.current = true;
      loadedRegionRef.current = regionSnapshot;
      wave1DoneRef.current = false;
      if (isRefresh) setRefreshing(true);
      try {
        const blocked = await loadWave1(generation, regionSnapshot, feedSnapshot);
        if (blocked === null) return; // superseded; newer attempt owns state
        wave1DoneRef.current = true;
        if (!blocked) loadWave2(generation, feedSnapshot);
      } finally {
        if (generation === generationRef.current) {
          setRefreshing(false);
          setLoading(false);
        }
      }
    },
    [feed, region, hero.length, rows.length, loadWave1, loadWave2, commitRows],
  );

  // Region change (settings pick or stored region landing after an early
  // US prefetch) refetches for the new region. Guarded by startedRef so
  // nothing fetches before splash/home first asks.
  const runAttemptRef = useRef(runAttempt);
  runAttemptRef.current = runAttempt;
  useEffect(() => {
    if (!startedRef.current) return;
    if (loadedRegionRef.current === region) return;
    setRefreshing(true);
    void runAttemptRef.current(false);
  }, [region]);

  const prefetch = useCallback(async () => {
    if (wave1DoneRef.current && loadedRegionRef.current === region) return;
    if (wave1PromiseRef.current && loadedRegionRef.current === region) {
      return wave1PromiseRef.current;
    }
    const run = runAttempt(false);
    wave1PromiseRef.current = run;
    try {
      await run;
    } finally {
      if (wave1PromiseRef.current === run) wave1PromiseRef.current = null;
    }
  }, [region, runAttempt]);

  const refresh = useCallback(() => {
    // The metadata cache would otherwise serve this gesture its own answer from
    // minutes ago: a refresh that shows the same rows did nothing, visibly.
    tmdbMetadataCache.clear();
    void runAttempt(true);
  }, [loadWave1, runAttempt]);

  const value = useMemo(
    () => ({
      hero,
      rows,
      loading,
      error,
      notice,
      canRetry,
      refreshing,
      prefetch,
      refresh,
    }),
    [hero, rows, loading, error, notice, canRetry, refreshing, prefetch, refresh],
  );

  return (
    <HomeDataContext.Provider value={value}>{children}</HomeDataContext.Provider>
  );
};

export const useHomeData = (): HomeDataContextValue => useContext(HomeDataContext);
