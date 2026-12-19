/**
 * Dedicated anime genre coverage:
 *  - safe catalog combines Japanese and Korean animated movies + TV, with
 *    adult titles and the TMDB hentai keyword excluded;
 *  - the VIP 18+ catalog asks TMDB for the hentai keyword explicitly;
 *  - the UI only exposes the 18+ catalog through a VIP-validated route.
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
import { buildBrowseChips } from '@/src/config/homeFeed';
import { fetchCategoryPage } from '@/src/services/categories';
import { TMDBService } from '@/src/services/TMDBService';
import { tmdbMetadataCache } from '@/src/services/tmdbCache';
import type { Movie, TVShow } from '@/src/types';

const ROOT = resolve(__dirname, '..');

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => body,
  }) as unknown as Response;

const originalFetch = (globalThis as { fetch?: unknown }).fetch;
let fetchMock: jest.Mock;

beforeEach(() => {
  fetchMock = jest.fn(async () => jsonResponse({ page: 1, results: [] }));
  (globalThis as { fetch?: unknown }).fetch = fetchMock;
  tmdbMetadataCache.clear();
});

afterEach(() => {
  (globalThis as { fetch?: unknown }).fetch = originalFetch;
  tmdbMetadataCache.clear();
  jest.restoreAllMocks();
});

const requestedUrl = (call: number): URL => {
  const raw = fetchMock.mock.calls[call]?.[0];
  return new URL(String(raw));
};

describe('TMDB anime discover parameters', () => {
  it('safe movie/TV anime query targets ja|ko animation and excludes adult + hentai', async () => {
    await TMDBService.discoverAnimeMovies(2, false);
    const movie = requestedUrl(0);
    expect(movie.pathname).toBe('/3/discover/movie');
    expect(movie.searchParams.get('with_genres')).toBe('16');
    expect(movie.searchParams.get('with_original_language')).toBe('ja|ko');
    expect(movie.searchParams.get('sort_by')).toBe('popularity.desc');
    expect(movie.searchParams.get('include_adult')).toBe('false');
    expect(movie.searchParams.get('without_keywords')).toBe('198385');
    expect(movie.searchParams.get('with_keywords')).toBeNull();
    expect(movie.searchParams.get('page')).toBe('2');

    await TMDBService.discoverAnimeTV(1, false);
    const tv = requestedUrl(1);
    expect(tv.pathname).toBe('/3/discover/tv');
    expect(tv.searchParams.get('with_genres')).toBe('16');
    expect(tv.searchParams.get('with_original_language')).toBe('ja|ko');
    expect(tv.searchParams.get('include_adult')).toBe('false');
    expect(tv.searchParams.get('without_keywords')).toBe('198385');
  });

  it('18+ anime query asks explicitly for the hentai keyword with include_adult=true', async () => {
    await TMDBService.discoverAnimeMovies(1, true);
    const movie = requestedUrl(0);
    expect(movie.searchParams.get('include_adult')).toBe('true');
    expect(movie.searchParams.get('with_keywords')).toBe('198385');
    expect(movie.searchParams.get('without_keywords')).toBeNull();

    await TMDBService.discoverAnimeTV(3, true);
    const tv = requestedUrl(1);
    expect(tv.pathname).toBe('/3/discover/tv');
    expect(tv.searchParams.get('include_adult')).toBe('true');
    expect(tv.searchParams.get('with_keywords')).toBe('198385');
    expect(tv.searchParams.get('with_original_language')).toBe('ja|ko');
    expect(tv.searchParams.get('page')).toBe('3');
  });
});

describe('anime category pagination', () => {
  const movieResponse = (movies: Movie[]) => ({
    page: 1,
    results: movies,
    total_pages: 1,
    total_results: movies.length,
  });
  const tvResponse = (shows: TVShow[]) => ({
    page: 1,
    results: shows,
    total_pages: 1,
    total_results: shows.length,
  });

  it('merges Japanese/Korean anime movies and TV by popularity with media types tagged', async () => {
    const movieSpy = jest.spyOn(TMDBService, 'discoverAnimeMovies').mockResolvedValue(
      movieResponse([
        { id: 1, title: 'Anime Movie', popularity: 40 } as Movie,
        { id: 3, title: 'Another Movie', popularity: 10 } as Movie,
      ]),
    );
    const tvSpy = jest.spyOn(TMDBService, 'discoverAnimeTV').mockResolvedValue(
      tvResponse([
        { id: 2, name: 'Anime Show', popularity: 90 } as TVShow,
        { id: 4, name: 'Another Show', popularity: 20 } as TVShow,
      ]),
    );

    const items = await fetchCategoryPage({ kind: 'anime' }, 2);
    expect(movieSpy).toHaveBeenCalledWith(2, false);
    expect(tvSpy).toHaveBeenCalledWith(2, false);
    expect(items.map((i) => `${i.media_type}:${i.id}`)).toEqual([
      'tv:2',
      'movie:1',
      'tv:4',
      'movie:3',
    ]);
  });

  it('uses the hentai query only for the animeHentai category kind', async () => {
    const movieSpy = jest.spyOn(TMDBService, 'discoverAnimeMovies').mockResolvedValue(
      movieResponse([{ id: 10, title: 'Hentai Movie', popularity: 5 } as Movie]),
    );
    const tvSpy = jest.spyOn(TMDBService, 'discoverAnimeTV').mockResolvedValue(
      tvResponse([{ id: 11, name: 'Hentai Show', popularity: 8 } as TVShow]),
    );

    const items = await fetchCategoryPage({ kind: 'animeHentai' }, 1);
    expect(movieSpy).toHaveBeenCalledWith(1, true);
    expect(tvSpy).toHaveBeenCalledWith(1, true);
    expect(items.map((i) => `${i.media_type}:${i.id}`)).toEqual([
      'tv:11',
      'movie:10',
    ]);
  });
});

describe('anime catalog wiring and VIP isolation', () => {
  it('adds an Anime browse chip but never a hentai chip to general browse', () => {
    const chips = buildBrowseChips('US');
    expect(chips[0]).toEqual({ label: 'Anime', query: { kind: 'anime' } });
    expect(chips.some((chip) => chip.query.kind === 'animeHentai')).toBe(false);
  });

  it('shows Anime in GenreGrid as a dedicated category tile', () => {
    const source = readFileSync(
      resolve(ROOT, 'src/components/GenreGrid.tsx'),
      'utf8',
    );
    expect(source).toContain("name: 'Anime'");
    expect(source).toContain("kind: 'anime'");
    expect(source).toContain('ANIME_TILE_ID');
  });

  it('keeps the hentai anime route behind re-validated VIP access and private playback', () => {
    const source = readFileSync(
      resolve(ROOT, 'src/screens/ViewMoreScreen.tsx'),
      'utf8',
    );
    // VIP access check still guards the hentai catalog route
    expect(source).toContain('validateVipAccess()');
    expect(source).toContain('if (!accessGranted) return;');
    // privateVault is set dynamically from isHentaiCatalog
    expect(source).toContain('privateVault: isHentaiCatalog');
    expect(source).toContain('<VipUnlockModal');
  });

  it('exposes Hentai 18+ entry in the VIP Vault with VIP authorization', () => {
    const source = readFileSync(
      resolve(ROOT, 'src/screens/AdultVaultScreen.tsx'),
      'utf8',
    );
    expect(source).toContain("kind: 'animeHentai'");
    expect(source).toContain('validateVipAccess()');
    expect(source).toContain('Hentai 18+');
  });
});
