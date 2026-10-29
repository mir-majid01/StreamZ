/**
 * The TMDB metadata cache. Four things have to be true and stay true:
 *
 *   - a second identical read inside the TTL costs zero network calls,
 *   - an expired read costs exactly one,
 *   - a failure is never stored, so the next attempt can still succeed,
 *   - a per-viewer endpoint is never stored, and the API key never appears in a key.
 *
 * `useHomeData`'s pull-to-refresh is checked against its source text because a hook that
 * mounts a React context is not importable here; the assertion is on the line that matters.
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
  TMDB_CACHE_MAX_ENTRIES,
  TMDB_CACHE_TTL_MS,
  cacheKeyForRequest,
  isSharedTmdbPath,
  tmdbCacheKey,
  tmdbMetadataCache,
} from '@/src/services/tmdbCache';

const ROOT = resolve(__dirname, '..');

const jsonResponse = (body: unknown, status = 200): Response =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

const page = (title: string) => ({ page: 1, results: [{ id: 7, title }] });

let fetchMock: jest.Mock;
const originalFetch = (globalThis as { fetch?: unknown }).fetch;
let nowSpy: jest.SpyInstance<number, []>;
let clock = 1_700_000_000_000;

beforeEach(() => {
  fetchMock = jest.fn();
  (globalThis as { fetch?: unknown }).fetch = fetchMock;
  clock = 1_700_000_000_000;
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
  tmdbMetadataCache.clear();
});

afterEach(() => {
  (globalThis as { fetch?: unknown }).fetch = originalFetch;
  nowSpy.mockRestore();
});

describe('what may be cached, and under what key', () => {
  it('keys on the endpoint path plus its parameters, sorted and gap-free', () => {
    expect(tmdbCacheKey('/movie/popular')).toBe('/movie/popular');
    expect(tmdbCacheKey('/movie/popular', { region: 'US', page: 2 })).toBe(
      '/movie/popular?page=2&region=US',
    );
    // Same parameters, different insertion order: one entry, not two.
    expect(tmdbCacheKey('/movie/popular', { page: 2, region: 'US' })).toBe(
      tmdbCacheKey('/movie/popular', { region: 'US', page: 2 }),
    );
    // An absent parameter is not part of the answer.
    expect(tmdbCacheKey('/movie/popular', { page: 1, region: undefined })).toBe(
      tmdbCacheKey('/movie/popular', { page: 1 }),
    );
  });

  it('keeps the API key out of the key even if a caller ever passes one', () => {
    const key = tmdbCacheKey('/movie/1', { api_key: 'unit-test-tmdb-key', language: 'en' });
    expect(key).not.toContain('unit-test-tmdb-key');
    expect(key).not.toContain('api_key');
    expect(key).toBe('/movie/1?language=en');
  });

  it('refuses to share an answer that belongs to a viewer', () => {
    for (const path of [
      '/account/42/lists',
      '/authentication/token/new',
      '/guest_session/abc/ratings',
      '/list/9',
      '/movie/5/rating',
      '/tv/7/favorite',
      '/movie/5/watchlist',
    ]) {
      expect(isSharedTmdbPath(path)).toBe(false);
      expect(cacheKeyForRequest(path)).toBeNull();
    }
  });

  it('still shares the endpoints the app actually calls', () => {
    for (const path of [
      '/movie/popular',
      '/trending/movie/week',
      '/search/multi',
      '/movie/123',
      '/movie/123/credits',
      '/discover/tv',
      // The trap: TMDB names its genre endpoints `.../list`, and they are public.
      '/genre/movie/list',
      '/genre/tv/list',
    ]) {
      expect(isSharedTmdbPath(path)).toBe(true);
      expect(cacheKeyForRequest(path)).toBe(path);
    }
  });
});

describe('BoundedTtlCache', () => {
  const fixed = (start: number) => {
    let t = start;
    return { now: () => t, advance: (ms: number) => { t += ms; } };
  };

  it('serves a value until its deadline and drops it after', () => {
    const clock = fixed(0);
    const cache = new BoundedTtlCache<string>(1000, 10, clock.now);
    cache.set('a', 'one');
    clock.advance(999);
    expect(cache.get('a')).toBe('one');
    clock.advance(1);
    expect(cache.get('a')).toBeUndefined();
    // Reading past the deadline also freed the slot.
    expect(cache.size).toBe(0);
  });

  it('bounds its size by dropping the least recently written entry', () => {
    const clock = fixed(0);
    const cache = new BoundedTtlCache<number>(10_000, 3, clock.now);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    cache.set('d', 4);
    expect(cache.size).toBe(3);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('d')).toBe(4);
  });

  it('treats a rewritten entry as the newest, so refreshing keeps it alive', () => {
    const clock = fixed(0);
    const cache = new BoundedTtlCache<number>(10_000, 3, clock.now);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    cache.set('a', 9);
    cache.set('d', 4);
    expect(cache.get('a')).toBe(9);
    expect(cache.get('b')).toBeUndefined();
  });

  it('ships with a TTL and a ceiling rather than growing without bound', () => {
    expect(TMDB_CACHE_TTL_MS).toBeGreaterThan(0);
    expect(TMDB_CACHE_MAX_ENTRIES).toBeGreaterThan(0);
    expect(Number.isFinite(TMDB_CACHE_TTL_MS)).toBe(true);
  });
});

describe('TMDBService through the cache', () => {
  it('makes zero network calls for a second identical read inside the TTL', async () => {
    fetchMock.mockResolvedValue(jsonResponse(page('Dune')));
    const first = await TMDBService.getMovieDetails(42);
    const callsAfterFirst = fetchMock.mock.calls.length;
    const second = await TMDBService.getMovieDetails(42);
    expect(callsAfterFirst).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it('makes exactly one call again once the entry has expired', async () => {
    fetchMock.mockResolvedValue(jsonResponse(page('Dune')));
    await TMDBService.getMovieDetails(42);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clock += TMDB_CACHE_TTL_MS - 1;
    await TMDBService.getMovieDetails(42);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clock += 2;
    await TMDBService.getMovieDetails(42);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keys per parameter set, so a second page is not served from the first', async () => {
    fetchMock.mockResolvedValue(jsonResponse(page('Dune')));
    await TMDBService.getPopularMovies(1, 'US');
    await TMDBService.getPopularMovies(2, 'US');
    await TMDBService.getPopularMovies(1, 'IN');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await TMDBService.getPopularMovies(1, 'US');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not cache a refused key, so a fixed build can still load', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status_message: 'Invalid api key' }, 401));
    await expect(TMDBService.getPopularMovies(1, 'US')).rejects.toMatchObject({ kind: 'auth' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(TMDBService.getPopularMovies(1, 'US')).rejects.toMatchObject({ kind: 'auth' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not cache a rate limit or a timeout, so the retry can win', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status_message: 'Too many requests' }, 429));
    await expect(TMDBService.getMovieDetails(7)).rejects.toMatchObject({ kind: 'rateLimit' });
    const callsAfterFailure = fetchMock.mock.calls.length;
    expect(callsAfterFailure).toBeGreaterThan(1);

    fetchMock.mockResolvedValue(jsonResponse({ id: 7, results: [] }));
    await TMDBService.getMovieDetails(7);
    expect(fetchMock.mock.calls.length).toBe(callsAfterFailure + 1);
  });

  it('does not cache a response that was not JSON', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    } as unknown as Response);
    await expect(TMDBService.getMovieDetails(9)).rejects.toMatchObject({ kind: 'http' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(TMDBService.getMovieDetails(9)).rejects.toMatchObject({ kind: 'http' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('caches the raw search page and filters it per caller', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ page: 1, results: [{ id: 1, media_type: 'movie' }, { id: 2, media_type: 'person' }] }),
    );
    const first = await TMDBService.searchMulti('dune');
    const second = await TMDBService.searchMulti('dune');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.results).toHaveLength(1);
    expect(second.results).toHaveLength(1);
  });

  it('never writes a cache key that carries the credential', async () => {
    const seen: string[] = [];
    const set = jest.spyOn(tmdbMetadataCache, 'set');
    fetchMock.mockResolvedValue(jsonResponse(page('Dune')));
    await TMDBService.getMovieDetails(42);
    await TMDBService.getPopularMovies(1, 'US');
    for (const call of set.mock.calls) seen.push(String(call[0]));
    expect(seen).toHaveLength(2);
    for (const key of seen) {
      expect(key).not.toContain('api_key');
      expect(key).not.toContain('unit-test-tmdb-key');
    }
  });

  it('is emptied by a pull-to-refresh rather than read back at the user', () => {
    const source = readFileSync(resolve(ROOT, 'src/hooks/useHomeData.tsx'), 'utf8');
    const start = source.indexOf('const refresh = useCallback');
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf('}, [loadWave1', start));
    expect(body).toContain('tmdbMetadataCache.clear()');
    // The first load must stay cacheable, so the clear belongs to refresh alone.
    const prefetch = source.slice(
      source.indexOf('const prefetch = useCallback'),
      start,
    );
    expect(prefetch).not.toContain('tmdbMetadataCache.clear()');
  });
});
