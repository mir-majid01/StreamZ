jest.mock('@/src/config/env', () => ({
  FLIXQUEST_CONFIG: { enabled: true, url: 'https://fq.example' },
}));

import {
  StreamflixService,
  type StreamflixSource,
} from '@/src/services/StreamflixService';
import {
  FlixQuestService,
  resetFlixQuestNegativeCache,
} from '@/src/services/FlixQuestService';
import { classifyAvailability } from '@/src/utils/animeAvailability';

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
  const requested: string[] = [];
  const fn = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    requested.push(String(input));
    return handler(String(input), init);
  });
  global.fetch = fn as unknown as typeof fetch;
  return requested;
};

const tooniboySource = (q: string, season = 1, episode = 1): StreamflixSource => ({
  id: 'tooniboy-hindi',
  name: 'Hindi (Tooniboy)',
  language: 'Hindi',
  kind: 'hls',
  uri: '',
  headers: {},
  subtitles: [],
  extractor: 'tooniboy',
  extractUrl: `https://tooniboy.xyz/search/all?q=${encodeURIComponent(q)}&mediaType=tv&season=${season}&episode=${episode}`,
});

beforeEach(() => {
  StreamflixService.resetTransientCaches();
  resetFlixQuestNegativeCache();
});
afterEach(() => {
  global.fetch = originalFetch;
  StreamflixService.resetTransientCaches();
  resetFlixQuestNegativeCache();
  jest.restoreAllMocks();
});

describe('batch12 Tooniboy definitive-miss negative cache', () => {
  it('Rantaro shape: series exists (S23 only), S1E1 404 -> cached, second attempt zero fetches, reason preserved', async () => {
    const requested = installFetch((url) => {
      if (url.includes('/search/all')) {
        return mockResponse(200, {
          data: [
            {
              title: 'Ninja Boy Rantaro',
              type: 'series',
              url: '/series/ninja-boy-rantaro',
            },
          ],
        });
      }
      if (url.includes('/episode/ninja-boy-rantaro-1x1/')) {
        return mockResponse(404, undefined, 'not found', url);
      }
      if (url.includes('/series/ninja-boy-rantaro/season/1')) {
        return mockResponse(500, undefined, 'err', url);
      }
      if (url.includes('/series/ninja-boy-rantaro')) {
        return mockResponse(
          200,
          undefined,
          '<a href="/episode/ninja-boy-rantaro-23x1/">e</a>',
          url,
        );
      }
      return mockResponse(404, undefined, 'not found', url);
    });
    await expect(
      StreamflixService.resolveSourceWithReason(
        tooniboySource('Ninja Boy Rantaro'),
      ),
    ).resolves.toMatchObject({ reason: 'episode_not_found', httpStatus: 404 });
    const before = requested.length;
    expect(before).toBeGreaterThan(1);
    await expect(
      StreamflixService.resolveSourceWithReason(
        tooniboySource('Ninja Boy Rantaro'),
      ),
    ).resolves.toMatchObject({ reason: 'episode_not_found', httpStatus: 404 });
    // Pre-search cache: not even the search hop is re-run.
    expect(requested.length).toBe(before);
    // A different episode is not poisoned by the S1E1 entry.
    await StreamflixService.resolveSourceWithReason(
      tooniboySource('Ninja Boy Rantaro', 1, 2),
    );
    expect(requested.length).toBeGreaterThan(before);
  });

  it('Doraemon shape: episode page with only unsupported iframe embeds -> unsupported_embed, cached', async () => {
    const requested = installFetch((url) => {
      if (url.includes('/search/all')) {
        return mockResponse(200, { data: [] });
      }
      if (url.includes('/episode/doraemon-1x1/')) {
        return mockResponse(
          200,
          undefined,
          '<iframe src="https://unsupported.example/video/abc"></iframe>',
          url,
        );
      }
      return mockResponse(404, undefined, 'not found', url);
    });
    await expect(
      StreamflixService.resolveSourceWithReason(tooniboySource('Doraemon')),
    ).resolves.toMatchObject({ reason: 'unsupported_embed' });
    const before = requested.length;
    await expect(
      StreamflixService.resolveSourceWithReason(tooniboySource('Doraemon')),
    ).resolves.toMatchObject({ reason: 'unsupported_embed' });
    expect(requested.length).toBe(before);
  });

  it('transient search failure is NOT negative-cached', async () => {
    let searches = 0;
    installFetch((url) => {
      if (url.includes('/search/all')) {
        searches += 1;
        return mockResponse(503, undefined, 'err', url);
      }
      return mockResponse(503, undefined, 'err', url);
    });
    await StreamflixService.resolveSourceWithReason(tooniboySource('Doraemon'));
    const afterFirst = searches;
    expect(afterFirst).toBeGreaterThan(0);
    await StreamflixService.resolveSourceWithReason(tooniboySource('Doraemon'));
    // Not cached: the second resolve re-runs search (incl. transient retry).
    expect(searches).toBeGreaterThan(afterFirst);
  });
});

describe('batch12 FlixQuest empty-links negative cache', () => {
  it('empty links cached per provider+title+episode; errors not cached', async () => {
    let calls = 0;
    global.fetch = jest.fn(async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, links: [] }),
      };
    }) as unknown as typeof fetch;
    const req = {
      providerId: 'animeprov',
      tmdbId: 42,
      mediaType: 'tv' as const,
      season: 1,
      episode: 1,
      content: 'anime',
    };
    await expect(FlixQuestService.listSources(req)).resolves.toEqual([]);
    await expect(FlixQuestService.listSources(req)).resolves.toEqual([]);
    expect(calls).toBe(1);
    await FlixQuestService.listSources({ ...req, episode: 2 });
    expect(calls).toBe(2);
  });
});

describe('batch12 classifyAvailability', () => {
  it('all definitive -> unavailable', () => {
    expect(
      classifyAvailability([
        { outcome: 'extract-miss', reason: 'episode_not_found', httpStatus: 404 },
        { outcome: 'extract-miss', reason: 'empty_sources' },
        { outcome: 'extract-miss', reason: 'unsupported_embed' },
      ]),
    ).toBe('unavailable');
  });
  it('transient or probe-dead prevents an unavailable claim', () => {
    expect(
      classifyAvailability([
        { outcome: 'extract-miss', reason: 'episode_not_found', httpStatus: 404 },
        { outcome: 'extract-miss', reason: 'timeout' },
      ]),
    ).toBe('mixed');
    expect(
      classifyAvailability([
        { outcome: 'extract-miss', reason: 'no_embed' },
        { outcome: 'probe-dead', reason: null, httpStatus: 403 },
      ]),
    ).toBe('mixed');
    expect(classifyAvailability([])).toBe('unknown');
    expect(
      classifyAvailability([{ outcome: 'extract-miss', reason: 'network' }]),
    ).toBe('transient');
  });
});
