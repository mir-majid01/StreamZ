import {
  clearExtractorNegativeCache,
  isTransientExtractOutcome,
  StreamflixService,
  type StreamflixSource,
} from '@/src/services/StreamflixService';
import {
  budgetForExtractor,
  FIRST_CONTACT_BUDGET_MS,
  interleaveExtractorWaves,
} from '@/src/utils/sourceResolution';

const originalFetch = global.fetch;
const mockResponse = (status = 200, json?: unknown, text?: string, url = '') => ({
  ok: status >= 200 && status < 300,
  status,
  url,
  headers: { get: (): string => '' },
  text: async (): Promise<string> => text ?? JSON.stringify(json ?? null),
  json: async (): Promise<unknown> => json ?? JSON.parse(text ?? 'null'),
  body: { cancel: async (): Promise<void> => {} },
});
type Handler = (url: string, init?: RequestInit) => unknown;
const installFetch = (handler: Handler) => {
  const fn = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  );
  global.fetch = fn as unknown as typeof fetch;
  return fn;
};
const meowSource = (id = 'meowtv-hindi'): StreamflixSource => ({
  id,
  name: 'Hindi (MeowTV)',
  language: 'Hindi',
  kind: 'hls',
  uri: '',
  headers: {},
  subtitles: [],
  extractor: 'meowtv',
  extractUrl: 'https://api.meowtv.ru/streams/tv/123/1/1?s=hindi',
});

beforeEach(() => StreamflixService.resetTransientCaches());
afterEach(() => {
  global.fetch = originalFetch;
  StreamflixService.resetTransientCaches();
  jest.restoreAllMocks();
});

describe('Batch11A MeowTV single-use ticket', () => {
  it('mints a fresh ticket per extract, POST {} JSON, never reuses', async () => {
    let ticketCalls = 0;
    const ticketInits: RequestInit[] = [];
    const usedTickets: string[] = [];
    installFetch((url, init) => {
      if (url.includes('/streams/ticket')) {
        ticketCalls += 1;
        ticketInits.push(init ?? {});
        return mockResponse(200, { ticket: `ticket-${ticketCalls}` });
      }
      if (url.includes('dec-meowtv')) {
        return mockResponse(200, {
          result: { url: 'https://cdn.example/meow.m3u8', subtitles: [] },
        });
      }
      usedTickets.push(
        ((init?.headers ?? {}) as Record<string, string>)['X-Stream-Ticket'],
      );
      return mockResponse(200, { encrypted: true });
    });
    await StreamflixService.resolveSourceWithReason(meowSource());
    await StreamflixService.resolveSourceWithReason(meowSource('meowtv-english'));
    expect(ticketCalls).toBe(2);
    expect(usedTickets).toEqual(['ticket-1', 'ticket-2']);
    for (const init of ticketInits) {
      expect(init.method).toBe('POST');
      expect(init.body).toBe('{}');
      expect(
        ((init.headers ?? {}) as Record<string, string>)['Content-Type'],
      ).toBe('application/json');
    }
  });

  it('retries the ticket POST once on network failure, then succeeds', async () => {
    let ticketCalls = 0;
    installFetch((url) => {
      if (url.includes('/streams/ticket')) {
        ticketCalls += 1;
        if (ticketCalls === 1) throw new TypeError('socket reset');
        return mockResponse(200, { ticket: 'ticket-fresh' });
      }
      if (url.includes('dec-meowtv')) {
        return mockResponse(200, {
          result: { url: 'https://cdn.example/meow.m3u8', subtitles: [] },
        });
      }
      return mockResponse(200, { encrypted: true });
    });
    const outcome =
      await StreamflixService.resolveSourceWithReason(meowSource());
    expect(outcome.source?.uri).toBe('https://cdn.example/meow.m3u8');
    expect(ticketCalls).toBe(2);
  });

  it('410 (consumed ticket) retries once with a fresh ticket; 404 does not', async () => {
    let ticketCalls = 0;
    let streamCalls = 0;
    installFetch((url) => {
      if (url.includes('/streams/ticket')) {
        ticketCalls += 1;
        return mockResponse(200, { ticket: `t-${ticketCalls}` });
      }
      if (url.includes('dec-meowtv')) {
        return mockResponse(200, {
          result: { url: 'https://cdn.example/meow.m3u8', subtitles: [] },
        });
      }
      streamCalls += 1;
      return mockResponse(streamCalls === 1 ? 410 : 200, { encrypted: true });
    });
    const outcome =
      await StreamflixService.resolveSourceWithReason(meowSource());
    expect(outcome.reason).toBeNull();
    expect(ticketCalls).toBe(2);
    expect(streamCalls).toBe(2);

    StreamflixService.resetTransientCaches();
    ticketCalls = 0;
    streamCalls = 0;
    installFetch((url) => {
      if (url.includes('/streams/ticket')) {
        ticketCalls += 1;
        return mockResponse(200, { ticket: `t-${ticketCalls}` });
      }
      streamCalls += 1;
      return mockResponse(404);
    });
    await expect(
      StreamflixService.resolveSourceWithReason(meowSource()),
    ).resolves.toMatchObject({ reason: 'upstream_http', httpStatus: 404 });
    expect(ticketCalls).toBe(1);
    expect(streamCalls).toBe(1);
  });
});

describe('Batch11A transient retry policy', () => {
  const miss = (reason: string, httpStatus: number | null = null) => ({
    source: null,
    reason,
    httpStatus,
  });
  it('only network/timeout/429/5xx are transient', () => {
    expect(isTransientExtractOutcome(miss('network'))).toBe(true);
    expect(isTransientExtractOutcome(miss('timeout'))).toBe(true);
    expect(isTransientExtractOutcome(miss('upstream_http', 429))).toBe(true);
    expect(isTransientExtractOutcome(miss('upstream_http', 503))).toBe(true);
    expect(isTransientExtractOutcome(miss('search_http', 500))).toBe(true);
  });
  it('never 404/410 or credential/negative-cache reasons, even on 5xx', () => {
    expect(isTransientExtractOutcome(miss('upstream_http', 404))).toBe(false);
    expect(isTransientExtractOutcome(miss('upstream_http', 410))).toBe(false);
    expect(isTransientExtractOutcome(miss('key_unavailable', 503))).toBe(false);
    expect(isTransientExtractOutcome(miss('ticket_unavailable', 503))).toBe(false);
    expect(isTransientExtractOutcome(miss('negative_cache'))).toBe(false);
    expect(isTransientExtractOutcome(miss('empty_sources'))).toBe(false);
    expect(isTransientExtractOutcome(miss('no_embed'))).toBe(false);
  });
  it('never clears shared-credential negative caches', async () => {
    const fetchMock = installFetch(() => mockResponse(404));
    const vidzee: StreamflixSource = {
      ...meowSource('vidzee-hindi'),
      extractor: 'vidzee',
      extractUrl: 'https://player.vidzee.wtf/api/server?id=123&sr=9',
    };
    await StreamflixService.resolveSource(vidzee);
    expect(StreamflixService.isExtractorUnavailable('vidzee')).toBe(true);
    clearExtractorNegativeCache('vidzee');
    clearExtractorNegativeCache('meowtv');
    clearExtractorNegativeCache('hexa');
    expect(StreamflixService.isExtractorUnavailable('vidzee')).toBe(true);
    await StreamflixService.resolveSource(vidzee);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('Batch11A listing caps', () => {
  it('delists census-dead API extractors from listing entirely (Batch 14)', async () => {
    installFetch(() => mockResponse(404, undefined, 'not found'));
    const listed = await StreamflixService.listSources({
      tmdbId: 123,
      mediaType: 'tv',
      season: 1,
      episode: 1,
      title: 'Doraemon',
      isAnime: true,
    });
    // Batch 14 live census: MeowTV (DNS-gone), Videasy (404), Vidzee (404),
    // Hexa (403), VidLink API (Cloudflare) no longer answer for real users,
    // so none of them is listed even when a mock answers here.
    expect(listed.filter((s) => s.extractor === 'vidzee')).toEqual([]);
    expect(listed.filter((s) => s.extractor === 'videasy')).toEqual([]);
    expect(listed.filter((s) => s.extractor === 'meowtv')).toEqual([]);
    expect(listed.filter((s) => s.extractor === 'hexa')).toEqual([]);
    expect(listed.filter((s) => s.extractor === 'vidlink')).toEqual([]);
  });
});

describe('Batch11A wave cap + Tooniboy budget', () => {
  it('interleaves so a wave holds at most 2 per extractor', () => {
    const pool = [
      ...Array.from({ length: 5 }, (_, i) => ({ id: `m${i}`, extractor: 'meowtv' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, extractor: 'catalog' })),
      { id: 't0', extractor: 'tooniboy' },
    ];
    const ordered = interleaveExtractorWaves(pool, 2, 8);
    // First wave = leading run until an extractor would exceed the cap
    // (PlayerScreen's batch builder stops there); with 3 extractors
    // that wave is 5 wide, not 8.
    const wave = ordered.slice(0, 5);
    const counts = new Map<string, number>();
    for (const c of wave) counts.set(c.extractor, (counts.get(c.extractor) ?? 0) + 1);
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(2);
    expect(ordered).toHaveLength(pool.length);
    expect(new Set(ordered.map((c) => c.id)).size).toBe(pool.length);
    // Rank preserved within extractor; deferred lead next wave.
    expect(ordered.filter((c) => c.extractor === 'meowtv').map((c) => c.id)).toEqual([
      'm0', 'm1', 'm2', 'm3', 'm4',
    ]);
    const picked = interleaveExtractorWaves(pool, 2, 8, 'm4');
    expect(picked[0].id).toBe('m4');
  });
  it('Tooniboy gets the patient budget up front (its 4-hop chain cannot fit 5s)', () => {
    // Batch14 reversal of the Batch11A cap: the 5s budget timed the only
    // Hindi-anime extractor out before its manifest hop on every attempt.
    expect(budgetForExtractor('tooniboy', 0, 12_000)).toBe(12_000);
    expect(budgetForExtractor('tooniboy', 1, 12_000)).toBe(12_000);
    // The first-contact cap still applies to the rest (attempt 1).
    expect(budgetForExtractor('vidrock', 1, 12_000)).toBe(12_000);
    expect(budgetForExtractor('vidrock', 0, 12_000)).toBe(FIRST_CONTACT_BUDGET_MS);
  });
});

describe('Batch11A Tooniboy deterministic-first + no_embed cache', () => {
  const tooniboySource = (): StreamflixSource => ({
    id: 'tooniboy-hindi',
    name: 'Hindi (Tooniboy)',
    language: 'Hindi',
    kind: 'hls',
    uri: '',
    headers: {},
    subtitles: [],
    extractor: 'tooniboy',
    extractUrl:
      'https://tooniboy.xyz/search/all?q=Doraemon&mediaType=tv&season=1&episode=1',
  });
  it('fetches the deterministic episode URL before season/series pages', async () => {
    const requested: string[] = [];
    installFetch((url) => {
      requested.push(url);
      if (url.includes('/search/all')) {
        return mockResponse(200, {
          data: [{ title: 'Doraemon', type: 'series', url: '/series/doraemon' }],
        });
      }
      if (url.includes('/episode/doraemon-1x1/')) {
        return mockResponse(200, undefined, '<html>no embeds</html>', url);
      }
      return mockResponse(404, undefined, 'not found', url);
    });
    await expect(
      StreamflixService.resolveSourceWithReason(tooniboySource()),
    ).resolves.toMatchObject({ reason: 'no_embed' });
    const episodeIdx = requested.findIndex((u) => u.includes('/episode/'));
    expect(episodeIdx).toBeGreaterThanOrEqual(0);
    expect(requested.some((u) => u.includes('/series/'))).toBe(false);
    // Batch 12B: definitive-miss negative cache is checked before search
    // and preserves the original reason; second attempt fetches nothing.
    const before = requested.length;
    await expect(
      StreamflixService.resolveSourceWithReason(tooniboySource()),
    ).resolves.toMatchObject({ reason: 'no_embed' });
    expect(requested.length).toBe(before);
  });
});
