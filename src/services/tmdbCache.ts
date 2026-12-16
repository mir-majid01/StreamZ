/**
 * Bounded TTL cache for TMDB metadata reads.
 *
 * Kept separate from `TMDBService` so the decision logic — what may be cached, under
 * what key, for how long — is a pure module a test can drive without a network, and so
 * the service stays what it was: a fetch with a retry policy.
 *
 * What is cached is deliberately narrow: an idempotent metadata GET whose answer is the
 * same for every viewer. Home, Detail and Search re-request the same titles on every
 * visit, and TMDB's answers to those change on the scale of minutes, not seconds.
 */

type QueryParams = Record<string, string | number | boolean | undefined>;

/**
 * Ten minutes: long enough that a Home → Detail → Search → back trip in one sitting
 * costs zero repeat requests, short enough that a trending row a user pulls up again
 * after a coffee is refetched rather than served stale.
 */
export const TMDB_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * A discover page is ~60 KB of parsed JSON, so the ceiling is what bounds memory on a
 * 4 GB phone, not the TTL. Home's wave-2 alone issues ~20 metadata reads, and opening a
 * serial detail adds 8-9 more (another season per switch); 160 keeps a browsing session
 * warm without letting the cache grow without bound.
 */
export const TMDB_CACHE_MAX_ENTRIES = 160;

/**
 * Endpoints whose answer belongs to a viewer rather than to the title: an account's
 * lists, its ratings, its favorites, the session token that created them. None of them
 * are called today, and none of them may be cached silently if someone adds one — the
 * first viewer's private answer would be served to the second.
 *
 * `list` is anchored to the root on purpose: TMDB's own genre endpoints end in
 * `/genre/movie/list`, and those are as public as a response gets.
 */
const USER_SCOPED_PATH = [
  /^\/(account|authentication|guest_session|list)(\/|$)/i,
  /\/(rating|ratings|favorite|favorites|watchlist|watchlist_provider)(\/|$)/i,
];

/** True when a response for `path` is the same for every viewer, so it may be shared. */
export const isSharedTmdbPath = (path: string): boolean =>
  !USER_SCOPED_PATH.some((scoped) => scoped.test(path));

/**
 * Cache key: endpoint path plus its parameters, sorted so two callers who pass the same
 * params in a different order share one entry.
 *
 * `api_key` is dropped even though `TMDBService` never puts it in `params` — the key is
 * appended to the URL — because a key that ended up in a cache key would sit in memory
 * next to the response and leak through any future log of the cache. This is the same
 * property `TMDBError.path` keeps by carrying the path without the query string.
 */
export const tmdbCacheKey = (path: string, params: QueryParams = {}): string => {
  const query = Object.keys(params)
    .filter((key) => key !== 'api_key' && params[key] !== undefined)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');
  return query ? `${path}?${query}` : path;
};

/**
 * The cache decision, in one place: a key to store under, or null when this call must
 * go to the network and stay uncached.
 */
export const cacheKeyForRequest = (
  path: string,
  params: QueryParams = {},
): string | null => (isSharedTmdbPath(path) ? tmdbCacheKey(path, params) : null);

interface Timed<T> {
  value: T;
  expiresAt: number;
}

/**
 * LRU + TTL cache with a hard entry ceiling: a read refreshes an entry's recency, the
 * least-recently-used entry is evicted when the ceiling is reached, and an entry is
 * dropped the first time it is read after its deadline. Reads never return an expired
 * value, so a stale answer cannot outlive the TTL just because the app stayed open.
 */
export class BoundedTtlCache<T> {
  private readonly entries = new Map<string, Timed<T>>();

  constructor(
    private readonly ttlMs: number = TMDB_CACHE_TTL_MS,
    private readonly maxEntries: number = TMDB_CACHE_MAX_ENTRIES,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get(key: string): T | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh recency: the map's iteration order is the eviction order, so a hot
    // page (Home's trending, a re-opened show) must move to the back on read.
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.value;
  }

  set(key: string, value: T): void {
    // Re-inserting moves the key to the end, so a refreshed entry is the last to be
    // evicted rather than the first.
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}

/** The one cache the service uses. Metadata is public, so it is shared app-wide. */
export const tmdbMetadataCache = new BoundedTtlCache<unknown>();
