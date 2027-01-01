/**
 * Behavioral regression tests for Stage 3: VIP Mixed Smart Feed ranking.
 *
 * Covers popularity ordering (log-scaled + per-source normalized), confidence-
 * weighted ratings, missing/malformed metadata (never fabricated), optional
 * recency decay, diversity & duplicate reduction, deterministic tie-breaking,
 * pagination integrity, and non-Mixed category isolation.
 */
jest.mock('@/src/firebase/vip/api', () => ({
  fetchVipCatalogConfig: jest.fn(async () => ({ enabled: false, title: 'VIP', playlistUrl: null })),
}));

import {
  fetchAdultVideos,
  rankMixedAdultVideos,
  type AdultVideoItem,
} from '@/src/services/AdultCatalogService';

const NOW_MS = Date.UTC(2027, 0, 1, 0, 0, 0);
const DAY_MS = 86_400_000;

const makeItem = (overrides: Partial<AdultVideoItem> & { id: string }): AdultVideoItem => ({
  title: `Distinct Video ${overrides.id}`,
  thumbUrl: `https://cdn.example.com/${overrides.id}.jpg`,
  durationSec: 600,
  durationLabel: '10:00',
  views: 0,
  rating: '',
  tags: [],
  embedUrl: `https://www.eporner.com/embed/${overrides.id}/`,
  source: 'eporner',
  ...overrides,
});

describe('rankMixedAdultVideos', () => {
  it('orders by log-scaled popularity when ratings and timestamps are absent, without mutating inputs', () => {
    const items = [
      makeItem({ id: 'low', views: 500, title: 'Alpha One' }),
      makeItem({ id: 'high', views: 500_000, title: 'Beta Two' }),
      makeItem({ id: 'mid', views: 15_000, title: 'Gamma Three' }),
    ];
    const snapshot = items.map((x) => ({ ...x }));

    const ranked = rankMixedAdultVideos(items, { nowMs: NOW_MS });

    expect(ranked.map((i) => i.id)).toEqual(['high', 'mid', 'low']);
    // Missing metadata stays missing (never invented)
    expect(ranked[0].rating).toBe('');
    expect(ranked[0].publishedAt).toBeUndefined();
    expect(ranked[0].ratingCount).toBeUndefined();
    // Original array is untouched
    expect(items).toEqual(snapshot);
  });

  it('prevents cross-provider view-scale bias via per-source normalization', () => {
    const items = [
      // Eporner scale: 1M - 10M views
      makeItem({ id: 'ep-top', source: 'eporner', views: 10_000_000, rating: '4.4', title: 'Alpha' }),
      makeItem({ id: 'ep-low', source: 'eporner', views: 1_000_000, rating: '4.4', title: 'Beta' }),
      // RedTube scale: 1k - 50k views (much smaller raw counts)
      makeItem({ id: 'rt:top', source: 'redtube', views: 50_000, rating: '4.4', title: 'Gamma' }),
      makeItem({ id: 'rt:low', source: 'redtube', views: 1_000, rating: '4.4', title: 'Delta' }),
    ];

    const ranked = rankMixedAdultVideos(items, { nowMs: NOW_MS });

    // Top performers from BOTH providers must land in the top 2 rather than
    // letting 1M raw views bury the top-performing 50k RedTube video.
    expect(new Set(ranked.slice(0, 2).map((i) => i.id))).toEqual(new Set(['ep-top', 'rt:top']));
    expect(new Set(ranked.slice(2, 4).map((i) => i.id))).toEqual(new Set(['ep-low', 'rt:low']));
  });

  it('weights ratings by confidence so an isolated 5.0 cannot outrank a well-supported 4.5', () => {
    const withVoteCounts = [
      makeItem({ id: 'isolated-5', views: 10_000, rating: '5.0', ratingCount: 1, title: 'One Vote' }),
      makeItem({ id: 'proven-45', views: 10_000, rating: '4.5', ratingCount: 250, title: 'Many Votes' }),
      makeItem({ id: 'proven-low', views: 10_000, rating: '2.0', ratingCount: 250, title: 'Low Rated' }),
      makeItem({ id: 'unrated', views: 10_000, rating: '', title: 'No Rating' }),
    ];
    expect(rankMixedAdultVideos(withVoteCounts, { nowMs: NOW_MS }).map((i) => i.id)).toEqual([
      'proven-45',
      'isolated-5',
      'unrated',
      'proven-low',
    ]);

    // When vote counts are absent, zero-view isolated 5.0 gets 0 confidence credit
    const withoutVoteCounts = [
      makeItem({ id: 'zero-view-5', views: 0, rating: '5.0', title: 'Ghost Five' }),
      makeItem({ id: 'popular-45', views: 20_000, rating: '4.5', title: 'Solid Performer' }),
    ];
    expect(rankMixedAdultVideos(withoutVoteCounts, { nowMs: NOW_MS }).map((i) => i.id)).toEqual([
      'popular-45',
      'zero-view-5',
    ]);
  });

  it('handles missing and malformed metadata gracefully without NaN or fabricated values', () => {
    const items = [
      makeItem({ id: 'nan-views', views: Number.NaN, rating: 'not-a-rating', publishedAt: Number.NaN, ratingCount: -5 }),
      makeItem({ id: 'neg-views', views: -100, rating: '9.9', publishedAt: Date.UTC(1990, 0, 1) }),
      makeItem({ id: 'future-ts', views: 500, rating: '0', publishedAt: NOW_MS + 30 * DAY_MS }),
      makeItem({ id: 'valid', views: 5_000, rating: '4.2', ratingCount: 40, publishedAt: NOW_MS - 10 * DAY_MS }),
    ];

    const ranked = rankMixedAdultVideos(items, { nowMs: NOW_MS });

    expect(ranked[0].id).toBe('valid');
    expect(ranked).toHaveLength(4);
    expect(ranked.find((i) => i.id === 'nan-views')?.rating).toBe('not-a-rating');
    expect(ranked.find((i) => i.id === 'nan-views')?.publishedAt).toBeNaN();
  });

  it('renormalizes per-item weights so missing or invalid timestamps stay neutral (never penalized as old)', () => {
    const noTimestamps = [
      makeItem({ id: 'a', views: 10_000, rating: '4.0', title: 'First Item' }),
      makeItem({ id: 'b', views: 10_000, rating: '4.0', title: 'Second Item' }),
    ];
    // Changing nowMs must not alter ordering when timestamps are absent
    expect(rankMixedAdultVideos(noTimestamps, { nowMs: NOW_MS }).map((i) => i.id)).toEqual(
      rankMixedAdultVideos(noTimestamps, { nowMs: NOW_MS + 500 * DAY_MS }).map((i) => i.id),
    );

    const withTimestamps = [
      makeItem({ id: 'old', views: 10_000, rating: '4.0', publishedAt: NOW_MS - 400 * DAY_MS, title: 'Old Clip' }),
      makeItem({ id: 'undated', views: 10_000, rating: '4.0', title: 'No Date Clip' }),
      makeItem({ id: 'fresh', views: 10_000, rating: '4.0', publishedAt: NOW_MS - 3 * DAY_MS, title: 'Fresh Clip' }),
    ];
    // Missing timestamp sits strictly between genuinely fresh and genuinely old items
    expect(rankMixedAdultVideos(withTimestamps, { nowMs: NOW_MS }).map((i) => i.id)).toEqual([
      'fresh',
      'undated',
      'old',
    ]);

    // Invalid timestamp behaves identically to missing timestamp (falls through to ID tie-breaker)
    const invalidVsMissing = [
      makeItem({ id: 'z-missing', views: 10_000, rating: '4.0', title: 'Missing Date' }),
      makeItem({ id: 'a-invalid', views: 10_000, rating: '4.0', publishedAt: Date.UTC(1995, 0, 1), title: 'Invalid Date' }),
    ];
    expect(rankMixedAdultVideos(invalidVsMissing, { nowMs: NOW_MS }).map((i) => i.id)).toEqual([
      'a-invalid',
      'z-missing',
    ]);

    // A zero-view unrated fresh item must not hijack #1 over an established popular video
    const zeroViewFreshVsPopular = [
      makeItem({ id: 'zero-fresh', views: 0, rating: '', publishedAt: NOW_MS - DAY_MS, title: 'Zero Fresh' }),
      makeItem({ id: 'pop-mid', views: 20_000, rating: '4.2', title: 'Popular Mid' }),
      makeItem({ id: 'pop-top', views: 200_000, rating: '4.5', title: 'Popular Top' }),
    ];
    expect(rankMixedAdultVideos(zeroViewFreshVsPopular, { nowMs: NOW_MS }).map((i) => i.id)).toEqual([
      'pop-top',
      'pop-mid',
      'zero-fresh',
    ]);
  });

  it('ignores malformed ratingCount values and falls back conservatively without fabricating counts', () => {
    const items = [
      makeItem({ id: 'bool-count', views: 10_000, rating: '5.0', ratingCount: true as any, title: 'Bool Count' }),
      makeItem({ id: 'arr-count', views: 10_000, rating: '5.0', ratingCount: [500] as any, title: 'Arr Count' }),
      makeItem({ id: 'float-count', views: 10_000, rating: '5.0', ratingCount: 120.5, title: 'Float Count' }),
      makeItem({ id: 'str-count', views: 10_000, rating: '5.0', ratingCount: '500' as any, title: 'Str Count' }),
      makeItem({ id: 'real-count', views: 10_000, rating: '4.5', ratingCount: 250, title: 'Verified Count' }),
    ];
    // Verified integer count outranks malformed 5.0 counts; valid numeric string '500' also parses cleanly
    const ranked = rankMixedAdultVideos(items, { nowMs: NOW_MS }).map((i) => i.id);
    expect(ranked[0]).toBe('str-count');
    expect(ranked[1]).toBe('real-count');
    // The three malformed counts tie on identical conservative fallback -> sorted lexicographically by id
    expect(ranked.slice(2)).toEqual(['arr-count', 'bool-count', 'float-count']);
  });

  it('reduces consecutive duplicate titles, studios, tags, and deduplicates IDs', () => {
    const items = [
      makeItem({
        id: 'dup-1',
        title: 'Brazzers Night Show Part 1',
        views: 100_000,
        rating: '4.4',
        tags: ['studio', 'glamour', 'hd'],
      }),
      makeItem({
        id: 'dup-1', // duplicate ID must be removed
        title: 'Brazzers Night Show Part 1 Copy',
        views: 100_000,
      }),
      makeItem({
        id: 'dup-2',
        title: 'Brazzers Night Show Part 2',
        views: 98_000,
        rating: '4.4',
        tags: ['studio', 'glamour', 'hd'],
      }),
      makeItem({
        id: 'varied',
        title: 'Coastal Sunset Documentary',
        views: 90_000,
        rating: '4.4',
        tags: ['indie', 'outdoor'],
      }),
    ];

    const ranked = rankMixedAdultVideos(items, { nowMs: NOW_MS });

    expect(ranked.map((i) => i.id)).toEqual(['dup-1', 'varied', 'dup-2']);
  });

  it('is strictly deterministic with stable tie-breaking on equal scores', () => {
    const a = makeItem({ id: 'c', views: 10_000, rating: '4.0', title: 'Delta' });
    const b = makeItem({ id: 'a', views: 10_000, rating: '4.0', title: 'Echo' });
    const c = makeItem({ id: 'b', views: 10_000, rating: '4.0', title: 'Foxtrot' });

    const r1 = rankMixedAdultVideos([a, b, c], { nowMs: NOW_MS }).map((i) => i.id);
    const r2 = rankMixedAdultVideos([c, b, a], { nowMs: NOW_MS }).map((i) => i.id);

    expect(r1).toEqual(['a', 'b', 'c']);
    expect(r2).toEqual(['a', 'b', 'c']);
  });
});

describe('fetchAdultVideos Mixed vs non-Mixed behavior', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const makeEpornerResponse = (videos: any[], totalPages = 5) =>
    ({
      ok: true,
      json: async () => ({ total_pages: totalPages, videos }),
    }) as unknown as Response;

  it('ranks Mixed feed pages smartly while preserving pagination, IDs, and optional API metadata', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const q = new URL(String(input)).searchParams.get('query');
      if (q === 'all') {
        return makeEpornerResponse([
          {
            id: 'ep-low',
            title: 'Low Views Clip',
            keywords: 'solo',
            views: 200,
            rate: '3.0',
            added: '2025-01-01 00:00:00',
            length_sec: 300,
            length_min: '5:00',
            embed: 'https://www.eporner.com/embed/ep-low/',
            default_thumb: { src: 'https://cdn.example.com/1.jpg' },
          },
          {
            id: 'ep-top',
            title: 'Top Performer Clip',
            keywords: 'hd, popular',
            views: 250_000,
            rate: '4.7',
            added: 'invalid-date',
            votes: 120,
            length_sec: 900,
            length_min: '15:00',
            embed: 'https://www.eporner.com/embed/ep-top/',
            default_thumb: { src: 'https://cdn.example.com/2.jpg' },
          },
        ], 7);
      }
      if (q === 'american') {
        return makeEpornerResponse([
          {
            id: 'ep-top', // duplicate across streams
            title: 'Top Performer Clip',
            keywords: 'hd, popular',
            views: 250_000,
            rate: '4.7',
            length_sec: 900,
            length_min: '15:00',
            embed: 'https://www.eporner.com/embed/ep-top/',
            default_thumb: { src: 'https://cdn.example.com/2.jpg' },
          },
          {
            id: 'ep-mid',
            title: 'Solid Mid Clip',
            keywords: 'amateur',
            views: 25_000,
            rate: '',
            length_sec: 600,
            length_min: '10:00',
            embed: 'https://www.eporner.com/embed/ep-mid/',
            default_thumb: { src: 'https://cdn.example.com/3.jpg' },
          },
        ], 9);
      }
      return makeEpornerResponse([], 1);
    }) as unknown as typeof fetch;

    const res = await fetchAdultVideos({ categoryQuery: '__mixed__', page: 2 });

    expect(res.page).toBe(2);
    expect(res.totalPages).toBe(9);
    expect(res.items.map((i) => i.id)).toEqual(['ep-top', 'ep-mid', 'ep-low']);
    // Invalid date omitted; unverified Eporner `votes` must NOT be trusted as ratingCount
    expect(res.items[0].publishedAt).toBeUndefined();
    expect(res.items[0].ratingCount).toBeUndefined();
    expect(res.items[1].rating).toBe('');
    expect(res.items[2].publishedAt).toBe(Date.UTC(2025, 0, 1, 0, 0, 0));
  });

  it('does not treat unverified RedTube `ratings` field as ratingCount in Mixed fallback', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('api.redtube.com')) {
        return {
          ok: true,
          json: async () => ({
            count: 20,
            videos: [
              {
                video: {
                  video_id: '77',
                  title: 'RedTube Item',
                  duration: '5:00',
                  views: 15_000,
                  rating: '86',
                  ratings: 999,
                  publish_date: '2026-12-20 00:00:00',
                  default_thumb: 'https://cdn.example.com/rt.jpg',
                  embed_url: 'https://embed.redtube.com/?id=77',
                },
              },
            ],
          }),
        } as unknown as Response;
      }
      return makeEpornerResponse([], 1);
    }) as unknown as typeof fetch;

    const res = await fetchAdultVideos({ categoryQuery: '__mixed__', page: 1 });
    expect(res.items[0].id).toBe('rt:77');
    expect(res.items[0].ratingCount).toBeUndefined();
    expect(res.items[0].publishedAt).toBe(Date.UTC(2026, 11, 20, 0, 0, 0));
  });

  it('leaves non-Mixed category ordering and fields completely unchanged', async () => {
    global.fetch = jest.fn(async () =>
      makeEpornerResponse([
        {
          id: 'first-api',
          title: 'First From API',
          keywords: 'milf',
          views: 100,
          rate: '2.0',
          added: '2026-12-01 00:00:00',
          votes: 50,
          length_sec: 600,
          length_min: '10:00',
          embed: 'https://www.eporner.com/embed/first-api/',
          default_thumb: { src: 'https://cdn.example.com/a.jpg' },
        },
        {
          id: 'second-api',
          title: 'Second From API',
          keywords: 'milf',
          views: 500_000,
          rate: '4.9',
          added: '2026-12-30 00:00:00',
          votes: 500,
          length_sec: 600,
          length_min: '10:00',
          embed: 'https://www.eporner.com/embed/second-api/',
          default_thumb: { src: 'https://cdn.example.com/b.jpg' },
        },
      ], 4),
    ) as unknown as typeof fetch;

    const res = await fetchAdultVideos({ categoryQuery: 'milf', page: 1 });

    // Non-Mixed must preserve raw API order and omit Mixed-only optional metadata
    expect(res.items.map((i) => i.id)).toEqual(['first-api', 'second-api']);
    expect(res.items[0].publishedAt).toBeUndefined();
    expect(res.items[0].ratingCount).toBeUndefined();
  });

  it('preserves pagination uniqueness across page 1 and page 2 when appending', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const params = new URL(String(input)).searchParams;
      const p = Number(params.get('page'));
      if (params.get('query') !== 'all') return makeEpornerResponse([], 3);
      if (p === 1) {
        return makeEpornerResponse([
          { id: 'p1-a', title: 'Alpha One', views: 5_000, rate: '4.0', length_sec: 300, length_min: '5:00', embed: 'https://www.eporner.com/embed/p1-a/', default_thumb: { src: 'https://cdn.example.com/1.jpg' } },
          { id: 'p1-b', title: 'Beta Two', views: 50_000, rate: '4.5', length_sec: 300, length_min: '5:00', embed: 'https://www.eporner.com/embed/p1-b/', default_thumb: { src: 'https://cdn.example.com/2.jpg' } },
        ], 3);
      }
      return makeEpornerResponse([
        { id: 'p1-b', title: 'Beta Two', views: 50_000, rate: '4.5', length_sec: 300, length_min: '5:00', embed: 'https://www.eporner.com/embed/p1-b/', default_thumb: { src: 'https://cdn.example.com/2.jpg' } },
        { id: 'p2-c', title: 'Gamma Three', views: 80_000, rate: '4.6', length_sec: 300, length_min: '5:00', embed: 'https://www.eporner.com/embed/p2-c/', default_thumb: { src: 'https://cdn.example.com/3.jpg' } },
        { id: 'p2-d', title: 'Delta Four', views: 10_000, rate: '4.1', length_sec: 300, length_min: '5:00', embed: 'https://www.eporner.com/embed/p2-d/', default_thumb: { src: 'https://cdn.example.com/4.jpg' } },
      ], 3);
    }) as unknown as typeof fetch;

    const page1 = await fetchAdultVideos({ categoryQuery: '__mixed__', page: 1 });
    const page2 = await fetchAdultVideos({ categoryQuery: '__mixed__', page: 2 });
    const seen = new Set(page1.items.map((i) => i.id));
    const appended = [...page1.items, ...page2.items.filter((i) => !seen.has(i.id))];

    expect(appended.map((i) => i.id)).toEqual(['p1-b', 'p1-a', 'p2-c', 'p2-d']);
    expect(new Set(appended.map((i) => i.id)).size).toBe(4);
  });
});
