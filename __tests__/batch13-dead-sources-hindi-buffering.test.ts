/**
 * Batch 13C: dead sources + Hindi/buffering, from sweep-b12 evidence
 * (3 runs, 16 titles): nine catalog providers and Videasy produced zero
 * probe-ok candidates; Hindi was missing on Doraemon S1E1/E2, Rantaro
 * S1E1 and (flakily) Demon Slayer S1E1; hosts probed ok at 2.65–11.7
 * Mbps while carrying 5000 kbps 1080p rungs.
 */
import { StreamflixService } from '@/src/services/StreamflixService';
import {
  CATALOG_DELISTED_IDS,
  CATALOG_LISTED_PROVIDERS,
} from '@/src/services/catalog/providers';
import { listCatalogSources } from '@/src/services/catalog/CatalogSourcesService';
import {
  fallbackTierOf,
  rankSources,
  throughputPoints,
  type RankableSource,
} from '@/src/utils/sourceRanking';
import {
  budgetForExtractor,
  capCatalogCandidates,
  interleaveExtractorWaves,
  isFallbackOnlyExtractor,
  FIRST_CONTACT_BUDGET_MS,
  VIDEASY_FALLBACK_MAX_CANDIDATES,
} from '@/src/utils/sourceResolution';
import {
  healthPoints,
  parseSourceHealthStore,
  recordHealthOutcome,
} from '@/src/utils/sourceHealth';
import { initialHeightCapForThroughput } from '@/src/utils/streamQuality';

const make = (
  over: Partial<RankableSource> & Pick<RankableSource, 'id' | 'extractor'>,
): RankableSource => ({ kind: 'hls', uri: '', subtitles: [], ...over });

describe('Batch13C dead catalog providers delisted', () => {
  it('lists only the five catalog providers with probe-ok yield', () => {
    const stubs = listCatalogSources({
      title: 'Jawan',
      year: '2023',
      mediaType: 'movie',
    });
    expect(stubs.map((s) => s.extractor).sort()).toEqual(
      ['hdhub4u', 'khdhub', 'movies4u', 'moviesdrive', 'vegamovies'].sort(),
    );
    expect(CATALOG_DELISTED_IDS.size).toBe(9);
    expect(CATALOG_LISTED_PROVIDERS).toHaveLength(5);
    for (const id of [
      'zinkmovies',
      'uhdmovies',
      'moviesmod',
      'hindmoviez',
      'hdmovie2',
      'rogmovies',
      'katmovieshd',
      'filmyfly',
      'skymovieshd',
    ]) {
      expect(stubs.some((s) => s.extractor === id)).toBe(false);
    }
  });
});

describe('Batch13C Videasy/catalog fallback tiering', () => {
  it('ranks normal < catalog < videasy whatever the score', () => {
    const videasy = make({
      id: 'videasy-neon',
      extractor: 'videasy',
      extractUrl: 'https://api.example/x',
    });
    const catalog = make({
      id: 'hdhub4u',
      extractor: 'hdhub4u',
      language: 'Hindi',
      extractUrl: 'https://catalog.example/x',
    });
    const normal = make({
      id: 'vidrock-1',
      extractor: 'vidrock',
      uri: 'https://cdn.example/master.m3u8',
      language: 'English',
    });
    const ranked = rankSources([videasy, catalog, normal], {
      preferredAudioLanguages: ['hi', 'en'],
    }).map((r) => r.source.id);
    expect(ranked).toEqual(['vidrock-1', 'hdhub4u', 'videasy-neon']);
    expect(fallbackTierOf('vidrock')).toBe(0);
    expect(fallbackTierOf('hdhub4u')).toBe(1);
    expect(fallbackTierOf('videasy')).toBe(2);
    expect(isFallbackOnlyExtractor('videasy')).toBe(true);
    expect(isFallbackOnlyExtractor('meowtv')).toBe(false);
  });

  it('caps videasy at 1 and catalog at 3, explicit pick exempt', () => {
    const pool = [
      make({ id: 'v1', extractor: 'videasy' }),
      make({ id: 'v2', extractor: 'videasy' }),
      ...['hdhub4u', 'khdhub', 'moviesdrive', 'movies4u'].map((id) =>
        make({ id, extractor: id }),
      ),
      make({ id: 'n1', extractor: 'vidrock' }),
    ];
    const capped = capCatalogCandidates(pool).map((c) => c.id);
    expect(capped.filter((id) => id.startsWith('v'))).toHaveLength(
      VIDEASY_FALLBACK_MAX_CANDIDATES,
    );
    expect(capped).toEqual(['v1', 'hdhub4u', 'khdhub', 'moviesdrive', 'n1']);
    expect(capCatalogCandidates(pool, 'v2').map((c) => c.id)).toContain('v2');
  });

  it('fallback candidates never fill spare wave-1 slots', () => {
    const pool = [
      make({ id: 'n1', extractor: 'vidrock' }),
      make({ id: 'n2', extractor: 'meowtv' }),
      make({ id: 'c1', extractor: 'hdhub4u' }),
      make({ id: 'v1', extractor: 'videasy' }),
    ];
    // Wave size 8, only 2 normal: fallback still trails both normals.
    expect(interleaveExtractorWaves(pool, 2, 8).map((c) => c.id)).toEqual([
      'n1',
      'n2',
      'c1',
      'v1',
    ]);
    // Explicit pick leads even when it is fallback-only.
    expect(
      interleaveExtractorWaves(pool, 2, 8, 'v1').map((c) => c.id)[0],
    ).toBe('v1');
    // No normal candidates: fallback leads (nothing else to try).
    expect(
      interleaveExtractorWaves(pool.slice(2), 2, 8).map((c) => c.id),
    ).toEqual(['c1', 'v1']);
  });

  it('zero-yield fallback never earns the patient budget', () => {
    expect(budgetForExtractor('videasy', 1, 12_000)).toBe(
      FIRST_CONTACT_BUDGET_MS,
    );
    expect(budgetForExtractor('hdhub4u', 1, 12_000)).toBe(
      FIRST_CONTACT_BUDGET_MS,
    );
    expect(budgetForExtractor('meowtv', 1, 12_000)).toBe(12_000);
  });
});

describe('Batch13C Hindi availability contract', () => {
  // Sweep-b12 Hindi gaps were upstream-shaped, not ranking-shaped:
  // Doraemon S1E1/E2 (MeowTV all-404, Tooniboy unsupported_embed),
  // Rantaro S1E1 (no source at all), Demon Slayer S1E1 (Hindi probe-ok
  // in run 2, timed out in the final run). The ranking contract below
  // is deliberate and unchanged: an unverified Hindi claim does not
  // leapfrog a playable English direct stream (false-claim guard); the
  // screen's patient budget is what gives the Hindi stub its turn, and
  // stream-proven Hindi leads outright.
  const hindiClaimStub = make({
    id: 'meow-hindi',
    extractor: 'meowtv',
    language: 'Hindi',
    extractUrl: 'https://api.example/hindi',
  });
  const englishDirect = make({
    id: 'vidrock-en',
    extractor: 'vidrock',
    language: 'English',
    uri: 'https://cdn.example/master.m3u8',
  });

  it('Hindi-first: claim-only Hindi stays below playable English direct, labelled claimed', () => {
    const ranked = rankSources([hindiClaimStub, englishDirect], {
      preferredAudioLanguages: ['hi', 'en'],
    });
    expect(ranked[0].source.id).toBe('vidrock-en');
    const hindi = ranked.find((r) => r.source.id === 'meow-hindi')!;
    expect(hindi.score.audio.languageProven).toBe(false);
    expect(hindi.score.audio.languageLabel).toContain('(claimed)');
    // …but it still outranks an undeclared stub, so it reaches its
    // patient turn early in the order.
    const undeclared = make({
      id: 'meow-acme',
      extractor: 'meowtv',
      extractUrl: 'https://api.example/acme',
    });
    const withUndeclared = rankSources([undeclared, hindiClaimStub], {
      preferredAudioLanguages: ['hi', 'en'],
    });
    expect(withUndeclared[0].source.id).toBe('meow-hindi');
  });

  it('stream-proven Hindi leads outright for a Hindi-first user', () => {
    const provenHindi = { ...hindiClaimStub, languageProven: true };
    const ranked = rankSources([englishDirect, provenHindi], {
      preferredAudioLanguages: ['hi', 'en'],
    });
    expect(ranked[0].source.id).toBe('meow-hindi');
    expect(ranked[0].score.audio.languageProven).toBe(true);
  });
});

describe('Batch13C buffering: throughput into ranking/health/quality', () => {
  it('throughput points are log-scaled and bounded, unknown is neutral', () => {
    expect(throughputPoints(null)).toBe(0);
    expect(throughputPoints(undefined)).toBe(0);
    expect(throughputPoints(0)).toBe(0);
    expect(throughputPoints(1500)).toBe(0);
    expect(throughputPoints(6000)).toBe(30);
    expect(throughputPoints(50_000)).toBe(30);
    expect(throughputPoints(375)).toBe(-30);
    expect(throughputPoints(2650)).toBeGreaterThan(0);
  });

  it('measured throughput reorders near-ties; unmeasured is not penalised', () => {
    const slow = make({
      id: 'a-slow',
      extractor: 'vidrock',
      uri: 'https://slow.example/master.m3u8',
      language: 'English',
    });
    const fast = make({
      id: 'b-fast',
      extractor: 'vidrock',
      uri: 'https://fast.example/master.m3u8',
      language: 'English',
    });
    const ranked = rankSources([slow, fast], {
      throughputKbpsBySourceId: { 'a-slow': 400, 'b-fast': 8000 },
    });
    expect(ranked[0].source.id).toBe('b-fast');
    expect(ranked[0].score.throughput.points).toBe(30);
    const unmeasured = rankSources([slow, fast]);
    expect(unmeasured.every((r) => r.score.throughput.points === 0)).toBe(
      true,
    );
  });

  it('health store learns throughput EWMA and points reflect it', () => {
    const t0 = 1_700_000_000_000;
    let store = recordHealthOutcome({}, 'vidrock', 'success', {
      durationMs: 1000,
      throughputKbps: 8000,
      now: t0,
    });
    expect(store.vidrock.throughputEwmaKbps).toBe(8000);
    const fastPoints = healthPoints(store.vidrock, t0);
    store = recordHealthOutcome({}, 'vidrock', 'success', {
      durationMs: 1000,
      throughputKbps: 400,
      now: t0,
    });
    expect(healthPoints(store.vidrock, t0)).toBeLessThan(fastPoints);
    // Pre-13C stored entries (no throughput field) parse as unmeasured.
    const legacy = parseSourceHealthStore(
      JSON.stringify({
        vidrock: {
          successEwma: 0.8,
          latencyEwmaMs: 900,
          stallEwma: 0,
          attempts: 3,
          consecutiveHardFailures: 0,
          breakerLevel: 0,
          openUntil: 0,
          lastOutcomeAt: t0,
          lastSuccessAt: t0,
        },
      }),
    );
    expect(legacy.vidrock.throughputEwmaKbps).toBeNull();
  });

  it('initial quality cap follows measured speed, null when unknown/fast', () => {
    expect(initialHeightCapForThroughput(null)).toBeNull();
    expect(initialHeightCapForThroughput(undefined)).toBeNull();
    expect(initialHeightCapForThroughput(900)).toBe(360);
    expect(initialHeightCapForThroughput(2650)).toBe(720);
    expect(initialHeightCapForThroughput(2000)).toBe(480);
    expect(initialHeightCapForThroughput(8000)).toBeNull();
  });

  it('probe measures segment throughput from the capped body read', async () => {
    const originalFetch = global.fetch;
    const playlist = (url: string, body: string) => ({
      ok: true,
      status: 200,
      url,
      headers: { get: (): string => 'application/vnd.apple.mpegurl' },
      text: async () => body,
      body: { cancel: async () => {} },
    });
    let reads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/master.m3u8'))
        return playlist(url, '#EXTM3U\nvariant.m3u8\n');
      if (url.endsWith('/variant.m3u8'))
        return playlist(url, '#EXTM3U\n#EXTINF:6,\nseg0.ts\n');
      return {
        ok: true,
        status: 206,
        url,
        headers: { get: (): string => 'video/mp2t' },
        body: {
          getReader: () => ({
            read: async () => {
              reads += 1;
              return reads <= 4
                ? { done: false, value: new Uint8Array(16_384) }
                : { done: true };
            },
            cancel: async () => {},
          }),
          cancel: async () => {},
        },
      };
    }) as unknown as typeof fetch;
    try {
      const probe = await StreamflixService.probeStreamUrl(
        'https://cdn.example/master.m3u8',
        {},
      );
      expect(probe.status).toBe('ok');
      expect(probe.stage).toBe('segment');
      // 64KB arrived essentially instantly: measured, and fast.
      expect(probe.throughputKbps).not.toBeNull();
      expect(probe.throughputKbps as number).toBeGreaterThan(1500);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('probe throughput is null (unknown) when the body cannot be streamed', async () => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 206,
      url: 'https://cdn.example/movie.mp4',
      headers: { get: (): string => 'video/mp4' },
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;
    try {
      const probe = await StreamflixService.probeStreamUrl(
        'https://cdn.example/movie.mp4',
        {},
      );
      expect(probe.status).toBe('ok');
      expect(probe.throughputKbps).toBeNull();
    } finally {
      global.fetch = originalFetch;
    }
  });
});
