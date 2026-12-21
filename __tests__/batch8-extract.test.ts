import { cbc, gcm } from '@noble/ciphers/aes.js';
import { utf8ToBytes } from '@noble/ciphers/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  clearExtractorNegativeCache,
  StreamflixService,
  type StreamflixSource,
} from '@/src/services/StreamflixService';

const originalFetch = global.fetch;

type MockResponseInit = {
  status?: number;
  json?: unknown;
  text?: string;
  url?: string;
  jsonError?: Error;
};

const mockResponse = ({
  status = 200,
  json,
  text,
  url = '',
  jsonError,
}: MockResponseInit = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  url,
  headers: { get: (): string => '' },
  text: async (): Promise<string> =>
    text ?? (json === undefined ? '' : JSON.stringify(json)),
  json: async (): Promise<unknown> => {
    if (jsonError) throw jsonError;
    return json ?? JSON.parse(text ?? 'null');
  },
  body: { cancel: async (): Promise<void> => {} },
});

type FetchHandler = (
  url: string,
  init?: RequestInit,
) => unknown | Promise<unknown>;

const installFetch = (handler: FetchHandler) => {
  const fn = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  );
  global.fetch = fn as unknown as typeof fetch;
  return fn;
};

const callsContaining = (
  fetchMock: jest.Mock,
  needle: string,
): number =>
  fetchMock.mock.calls.filter(([input]) => String(input).includes(needle))
    .length;

const abortError = (): Error => {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
};

const hangingFetch: FetchHandler = (_url, init) =>
  new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    signal?.addEventListener('abort', () => reject(abortError()), {
      once: true,
    });
  });

const baseSource = (
  overrides: Partial<StreamflixSource>,
): StreamflixSource => ({
  id: 'candidate',
  name: 'Candidate',
  kind: 'hls',
  uri: '',
  headers: {},
  subtitles: [],
  extractor: 'videasy',
  ...overrides,
});

const videasySource = (): StreamflixSource =>
  baseSource({
    id: 'videasy-breach',
    name: 'Breach (Videasy)',
    extractor: 'videasy',
    extractUrl:
      'https://api.videasy.net/m4uhd/sources-with-title?title=Doraemon&mediaType=tv&tmdbId=123&imdbId=&seasonId=1&episodeId=1',
  });

const vidzeeSource = (): StreamflixSource =>
  baseSource({
    id: 'vidzee-hindi',
    name: 'Hindi (Vidzee)',
    language: 'Hindi',
    extractor: 'vidzee',
    extractUrl: 'https://player.vidzee.wtf/api/server?id=123&ss=1&ep=1&sr=9',
  });

const meowSource = (): StreamflixSource =>
  baseSource({
    id: 'meowtv-hindi',
    name: 'Hindi (MeowTV)',
    language: 'Hindi',
    extractor: 'meowtv',
    extractUrl: 'https://api.meowtv.ru/streams/tv/123/1/1?s=hindi',
  });

const tooniboySource = (
  query = 'Doraemon',
  mediaType: 'tv' | 'movie' = 'tv',
): StreamflixSource => {
  const params = new URLSearchParams();
  params.set('q', query);
  params.set('mediaType', mediaType);
  if (mediaType === 'tv') {
    params.set('season', '1');
    params.set('episode', '1');
  }
  return baseSource({
    id: 'tooniboy-hindi',
    name: 'Hindi (Tooniboy)',
    language: 'Hindi',
    extractor: 'tooniboy',
    extractUrl: `https://tooniboy.xyz/search/all?${params.toString()}`,
  });
};

// Mirrors the provider pass already hardcoded in StreamflixService so the
// fixture master key decrypts exactly like a real /api-key payload.
const VIDZEE_PASS = '4f2a9c7d1e8b3a6f0d5c2e9a7b1f4d8c';

const vidzeeMasterKeyPayload = (masterKey: string): string => {
  const iv = new Uint8Array(12).fill(7);
  const encrypted = gcm(
    sha256(utf8ToBytes(VIDZEE_PASS)),
    iv,
  ).encrypt(utf8ToBytes(masterKey));
  const ciphertext = encrypted.subarray(0, encrypted.length - 16);
  const tag = encrypted.subarray(encrypted.length - 16);
  return Buffer.concat([
    Buffer.from(iv),
    Buffer.from(tag),
    Buffer.from(ciphertext),
  ]).toString('base64');
};

const vidzeeLink = (uri: string, masterKey: string): string => {
  const iv = new Uint8Array(16).fill(3);
  const paddedKey = new Uint8Array(32);
  paddedKey.set(utf8ToBytes(masterKey).subarray(0, 32));
  const ciphertext = cbc(paddedKey, iv).encrypt(utf8ToBytes(uri));
  const inner = `${Buffer.from(iv).toString('base64')}:${Buffer.from(
    ciphertext,
  ).toString('base64')}`;
  return Buffer.from(inner).toString('base64');
};

const HINDI_MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio0",NAME="Hindi",LANGUAGE="hi",AUTOSELECT=YES,DEFAULT=YES,URI="https://cdn.example/audio-hi.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="audio0"
https://cdn.example/720.m3u8
`;

const ENGLISH_MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio0",NAME="English",LANGUAGE="en",AUTOSELECT=YES,DEFAULT=YES,URI="https://cdn.example/audio-en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="audio0"
https://cdn.example/720.m3u8
`;

const RUBY_DL_HTML =
  '<script>sources: [{file: "https://cdn.example/master.m3u8"}]</script>';

beforeEach(() => {
  StreamflixService.resetTransientCaches();
});

afterEach(() => {
  jest.useRealTimers();
  global.fetch = originalFetch;
  StreamflixService.resetTransientCaches();
  jest.restoreAllMocks();
});

describe('Batch8 extract outcome interface', () => {
  it('returns a direct source with null reason/status and no extra keys', async () => {
    const direct = baseSource({
      uri: 'https://cdn.example/movie.m3u8',
      extractor: 'vidrock',
    });
    const outcome = await StreamflixService.resolveSourceWithReason(direct);
    expect(outcome).toEqual({
      source: direct,
      reason: null,
      httpStatus: null,
    });
    expect(Object.keys(outcome).sort()).toEqual([
      'httpStatus',
      'reason',
      'source',
    ]);
  });

  it('reports unknown_extractor and no_extract_url without fetching', async () => {
    const fetchMock = installFetch(() => mockResponse());

    await expect(
      StreamflixService.resolveSourceWithReason(
        baseSource({ extractor: 'flixquest', extractUrl: 'https://x.example/' }),
      ),
    ).resolves.toEqual({
      source: null,
      reason: 'unknown_extractor',
      httpStatus: null,
    });
    await expect(
      StreamflixService.resolveSourceWithReason(
        baseSource({ extractor: 'meowtv', extractUrl: undefined }),
      ),
    ).resolves.toEqual({
      source: null,
      reason: 'no_extract_url',
      httpStatus: null,
    });
    await expect(
      StreamflixService.resolveSourceWithReason(
        baseSource({ extractor: 'vidzee', extractUrl: 'not a url' }),
      ),
    ).resolves.toMatchObject({ reason: 'no_extract_url' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps resolveSource free of the transient retry (old behavior)', async () => {
    const fetchMock = installFetch(() => {
      throw new TypeError('socket hang up');
    });
    await expect(
      StreamflixService.resolveSource(videasySource()),
    ).resolves.toBeNull();
    // Second call is negative-cached; neither call retried internally.
    await expect(
      StreamflixService.resolveSource(videasySource()),
    ).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('Batch8 Videasy reasons and retry', () => {
  it('reports upstream_http with status and does not retry a 404', async () => {
    const fetchMock = installFetch(() => mockResponse({ status: 404 }));
    await expect(
      StreamflixService.resolveSourceWithReason(videasySource()),
    ).resolves.toEqual({
      source: null,
      reason: 'upstream_http',
      httpStatus: 404,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries once on upstream 503', async () => {
    const fetchMock = installFetch(() => mockResponse({ status: 503 }));
    await expect(
      StreamflixService.resolveSourceWithReason(videasySource()),
    ).resolves.toEqual({
      source: null,
      reason: 'upstream_http',
      httpStatus: 503,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports dec_http, dec_parse, and empty_sources', async () => {
    installFetch((url) =>
      url.includes('dec-videasy')
        ? mockResponse({ status: 404 })
        : mockResponse({ text: 'encrypted' }),
    );
    await expect(
      StreamflixService.resolveSourceWithReason(videasySource()),
    ).resolves.toEqual({
      source: null,
      reason: 'dec_http',
      httpStatus: 404,
    });

    StreamflixService.resetTransientCaches();
    installFetch((url) =>
      url.includes('dec-videasy')
        ? mockResponse({ json: { result: '{not json' } })
        : mockResponse({ text: 'encrypted' }),
    );
    await expect(
      StreamflixService.resolveSourceWithReason(videasySource()),
    ).resolves.toMatchObject({ reason: 'dec_parse', httpStatus: null });

    StreamflixService.resetTransientCaches();
    installFetch((url) =>
      url.includes('dec-videasy')
        ? mockResponse({
            json: { result: JSON.stringify({ sources: [] }) },
          })
        : mockResponse({ text: 'encrypted' }),
    );
    await expect(
      StreamflixService.resolveSourceWithReason(videasySource()),
    ).resolves.toMatchObject({ reason: 'empty_sources', httpStatus: null });
  });

  it('retries a network miss once, clearing the negative cache it just set', async () => {
    let upstreamCalls = 0;
    const fetchMock = installFetch((url) => {
      if (url.includes('dec-videasy')) {
        return mockResponse({
          json: {
            result: JSON.stringify({
              sources: [{ url: 'https://cdn.example/videasy.m3u8' }],
              subtitles: [],
            }),
          },
        });
      }
      upstreamCalls += 1;
      if (upstreamCalls === 1) throw new TypeError('network down');
      return mockResponse({ text: 'encrypted' });
    });

    const outcome = await StreamflixService.resolveSourceWithReason(
      videasySource(),
      undefined,
      'tt1234567',
    );
    expect(outcome.reason).toBeNull();
    expect(outcome.source?.uri).toBe('https://cdn.example/videasy.m3u8');
    expect(upstreamCalls).toBe(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain('imdbId=tt1234567');
  });

  it('reports negative_cache when a concurrent failure re-poisons it during the retry delay', async () => {
    jest.useFakeTimers();
    const fetchMock = installFetch(() => {
      throw new TypeError('network down');
    });
    await StreamflixService.resolveSource(videasySource());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const pending =
      StreamflixService.resolveSourceWithReason(videasySource());
    // Let the first (negative_cache) outcome reach the abortable delay.
    await Promise.resolve();
    await Promise.resolve();
    // A concurrent candidate fails and re-arms the negative cache.
    await StreamflixService.resolveSource(videasySource());
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(250);
    await expect(pending).resolves.toEqual({
      source: null,
      reason: 'negative_cache',
      httpStatus: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('exports a negative-cache clear for one extractor', async () => {
    const fetchMock = installFetch(() => {
      throw new TypeError('network down');
    });
    await StreamflixService.resolveSource(videasySource());
    clearExtractorNegativeCache('videasy');
    await StreamflixService.resolveSource(videasySource());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('uses a 30s Videasy negative TTL', async () => {
    jest.useFakeTimers();
    const fetchMock = installFetch(() => {
      throw new TypeError('network down');
    });
    await StreamflixService.resolveSource(videasySource());
    await jest.advanceTimersByTimeAsync(29999);
    await StreamflixService.resolveSource(videasySource());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2);
    await StreamflixService.resolveSource(videasySource());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('turns its own 3500ms deadline into a timeout miss, then retries once', async () => {
    jest.useFakeTimers();
    const fetchMock = installFetch(hangingFetch);
    const pending =
      StreamflixService.resolveSourceWithReason(videasySource());
    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    await jest.advanceTimersByTimeAsync(3499);
    expect(settled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // First deadline fires at 3500ms; 250ms retry delay; second deadline.
    await jest.advanceTimersByTimeAsync(1 + 250 + 3500);
    await expect(pending).resolves.toEqual({
      source: null,
      reason: 'timeout',
      httpStatus: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('still throws on parent abort and does not retry', async () => {
    const fetchMock = installFetch(hangingFetch);
    const controller = new AbortController();
    const pending = StreamflixService.resolveSourceWithReason(
      videasySource(),
      controller.signal,
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('aborts during the transient-retry delay', async () => {
    jest.useFakeTimers();
    installFetch(() => mockResponse({ status: 503 }));
    const controller = new AbortController();
    const pending = StreamflixService.resolveSourceWithReason(
      videasySource(),
      controller.signal,
    );
    // Flush microtasks so the first 503 outcome reaches the retry delay.
    await jest.advanceTimersByTimeAsync(0);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('Batch8 Vidzee reasons and key refresh', () => {
  it('reports key_unavailable and retries it once after clearing negative cache', async () => {
    const fetchMock = installFetch(() => mockResponse({ status: 404 }));
    await expect(
      StreamflixService.resolveSourceWithReason(vidzeeSource()),
    ).resolves.toEqual({
      source: null,
      reason: 'key_unavailable',
      httpStatus: 404,
    });
    expect(callsContaining(fetchMock, 'core.vidzee.wtf/api-key')).toBe(2);
  });

  it('reports empty_url_list when the server returns no links', async () => {
    installFetch((url) =>
      url.includes('/api-key')
        ? mockResponse({ text: vidzeeMasterKeyPayload('master-a') })
        : mockResponse({ json: { url: [], tracks: [] } }),
    );
    await expect(
      StreamflixService.resolveSourceWithReason(vidzeeSource()),
    ).resolves.toEqual({
      source: null,
      reason: 'empty_url_list',
      httpStatus: null,
    });
  });

  it('clears the cached master key and succeeds after decrypt_all_failed', async () => {
    let keyCalls = 0;
    let serverCalls = 0;
    installFetch((url) => {
      if (url.includes('/api-key')) {
        keyCalls += 1;
        return mockResponse({
          text: vidzeeMasterKeyPayload(
            keyCalls === 1 ? 'stale-master' : 'fresh-master',
          ),
        });
      }
      serverCalls += 1;
      return mockResponse({
        json: {
          url: [
            {
              link: vidzeeLink(
                'https://cdn.example/vidzee.m3u8',
                'fresh-master',
              ),
            },
          ],
          tracks: [],
        },
      });
    });

    const outcome =
      await StreamflixService.resolveSourceWithReason(vidzeeSource());
    expect(outcome.reason).toBeNull();
    expect(outcome.source?.uri).toBe('https://cdn.example/vidzee.m3u8');
    expect(keyCalls).toBe(2);
    expect(serverCalls).toBe(2);
  });

  it('reports decrypt_all_failed after the one key-refresh retry', async () => {
    let keyCalls = 0;
    let serverCalls = 0;
    installFetch((url) => {
      if (url.includes('/api-key')) {
        keyCalls += 1;
        return mockResponse({ text: vidzeeMasterKeyPayload('master-a') });
      }
      serverCalls += 1;
      return mockResponse({
        json: {
          url: [
            {
              link: vidzeeLink(
                'https://cdn.example/vidzee.m3u8',
                'someone-elses-master',
              ),
            },
          ],
        },
      });
    });

    await expect(
      StreamflixService.resolveSourceWithReason(vidzeeSource()),
    ).resolves.toEqual({
      source: null,
      reason: 'decrypt_all_failed',
      httpStatus: null,
    });
    expect(keyCalls).toBe(2);
    expect(serverCalls).toBe(2);
  });

  it('does not stack the transient retry on the key-refresh retry', async () => {
    let keyCalls = 0;
    let serverCalls = 0;
    installFetch((url) => {
      if (url.includes('/api-key')) {
        keyCalls += 1;
        return mockResponse({
          text: vidzeeMasterKeyPayload(
            keyCalls === 1 ? 'stale-master' : 'fresh-master',
          ),
        });
      }
      serverCalls += 1;
      if (serverCalls === 1) {
        return mockResponse({
          json: {
            url: [
              {
                link: vidzeeLink(
                  'https://cdn.example/vidzee.m3u8',
                  'fresh-master',
                ),
              },
            ],
          },
        });
      }
      return mockResponse({ status: 500 });
    });

    await expect(
      StreamflixService.resolveSourceWithReason(vidzeeSource()),
    ).resolves.toEqual({
      source: null,
      reason: 'upstream_http',
      httpStatus: 500,
    });
    // Internal retry only: no third server attempt from the outer layer.
    expect(serverCalls).toBe(2);
    expect(keyCalls).toBe(2);
  });
});

describe('Batch8 MeowTV reasons and ticket refresh', () => {
  it('reports ticket_unavailable and retries it once', async () => {
    const fetchMock = installFetch(() => mockResponse({ status: 503 }));
    await expect(
      StreamflixService.resolveSourceWithReason(meowSource()),
    ).resolves.toEqual({
      source: null,
      reason: 'ticket_unavailable',
      httpStatus: 503,
    });
    expect(callsContaining(fetchMock, '/streams/ticket')).toBe(2);
  });

  it('clears a rejected ticket, fetches a fresh one, and succeeds on 401', async () => {
    let ticketCalls = 0;
    const streamTickets: string[] = [];
    installFetch((url, init) => {
      if (url.includes('/streams/ticket')) {
        ticketCalls += 1;
        return mockResponse({ json: { ticket: `ticket-${ticketCalls}` } });
      }
      if (url.includes('dec-meowtv')) {
        return mockResponse({
          json: {
            result: { url: 'https://cdn.example/meow.m3u8', subtitles: [] },
          },
        });
      }
      const headers = (init?.headers ?? {}) as Record<string, string>;
      streamTickets.push(headers['X-Stream-Ticket']);
      return streamTickets.length === 1
        ? mockResponse({ status: 401 })
        : mockResponse({ json: { encrypted: true } });
    });

    const outcome =
      await StreamflixService.resolveSourceWithReason(meowSource());
    expect(outcome.reason).toBeNull();
    expect(outcome.source?.uri).toBe('https://cdn.example/meow.m3u8');
    expect(ticketCalls).toBe(2);
    expect(streamTickets).toEqual(['ticket-1', 'ticket-2']);
  });

  it('does not stack the transient retry on the fresh-ticket retry', async () => {
    let ticketCalls = 0;
    let streamCalls = 0;
    installFetch((url) => {
      if (url.includes('/streams/ticket')) {
        ticketCalls += 1;
        return mockResponse({ json: { ticket: `ticket-${ticketCalls}` } });
      }
      streamCalls += 1;
      return mockResponse({ status: streamCalls === 1 ? 403 : 500 });
    });

    await expect(
      StreamflixService.resolveSourceWithReason(meowSource()),
    ).resolves.toEqual({
      source: null,
      reason: 'upstream_http',
      httpStatus: 500,
    });
    expect(ticketCalls).toBe(2);
    expect(streamCalls).toBe(2);
  });

  it('reports dec_http, dec_parse, empty_sources, and exception', async () => {
    const installMeowDec = (dec: () => unknown) =>
      installFetch((url) => {
        if (url.includes('/streams/ticket')) {
          return mockResponse({ json: { ticket: 'ticket-1' } });
        }
        if (url.includes('dec-meowtv')) return dec();
        return mockResponse({ json: { encrypted: true } });
      });

    installMeowDec(() => mockResponse({ status: 404 }));
    await expect(
      StreamflixService.resolveSourceWithReason(meowSource()),
    ).resolves.toEqual({
      source: null,
      reason: 'dec_http',
      httpStatus: 404,
    });

    StreamflixService.resetTransientCaches();
    installMeowDec(() =>
      mockResponse({ jsonError: new SyntaxError('bad json') }),
    );
    await expect(
      StreamflixService.resolveSourceWithReason(meowSource()),
    ).resolves.toMatchObject({ reason: 'dec_parse' });

    StreamflixService.resetTransientCaches();
    installMeowDec(() => mockResponse({ json: { result: {} } }));
    await expect(
      StreamflixService.resolveSourceWithReason(meowSource()),
    ).resolves.toMatchObject({ reason: 'empty_sources' });

    StreamflixService.resetTransientCaches();
    installMeowDec(() =>
      mockResponse({ json: { result: { url: 123 } } }),
    );
    await expect(
      StreamflixService.resolveSourceWithReason(meowSource()),
    ).resolves.toMatchObject({ reason: 'exception' });
  });
});

describe('Batch8 Tooniboy slug fallthrough and reasons', () => {
  const installSlugSuccess = (search: () => unknown) => {
    const requested: string[] = [];
    installFetch((url) => {
      requested.push(url);
      if (url.includes('/search/all')) return search();
      if (url.includes('/series/doraemon/season/')) {
        return mockResponse({ status: 404, text: 'no season page' });
      }
      if (url.endsWith('/series/doraemon')) {
        return mockResponse({ status: 404, text: 'no series page' });
      }
      if (url.includes('/episode/doraemon-1x1/')) {
        return mockResponse({
          text: '<a href="https://rubystm.com/e/ABC123.html">Ruby</a>',
          url,
        });
      }
      if (url.includes('rubystm.com/e/')) {
        return mockResponse({
          text: '<form action="/dl"></form>',
          url: 'https://nuvorel.top/e/ABC123.html',
        });
      }
      if (url.endsWith('nuvorel.top/dl')) {
        return mockResponse({ text: RUBY_DL_HTML, url });
      }
      if (url.includes('cdn.example/master.m3u8')) {
        return mockResponse({ text: HINDI_MASTER, url });
      }
      return mockResponse({ status: 404, text: 'not found', url });
    });
    return requested;
  };

  it.each([
    [
      'search_http',
      () => mockResponse({ status: 503, text: 'search down' }),
    ],
    ['search_parse', () => mockResponse({ text: 'not json at all' })],
    [
      'no_title_match',
      () =>
        mockResponse({
          json: {
            data: [
              { title: 'Naruto', type: 'series', url: '/series/naruto' },
            ],
          },
        }),
    ],
    [
      'ambiguous_title',
      () =>
        mockResponse({
          json: {
            data: [
              { title: 'Doraemon', type: 'series', url: '/series/doraemon' },
              {
                title: 'Doraemon Hindi Dub',
                type: 'series',
                url: '/series/doraemon-hindi-dub',
              },
            ],
          },
        }),
    ],
  ])(
    'falls through %s to the Doraemon slug candidate',
    async (_reason, search) => {
      const requested = installSlugSuccess(search);
      const outcome =
        await StreamflixService.resolveSourceWithReason(tooniboySource());
      expect(outcome.reason).toBeNull();
      expect(outcome.source?.uri).toBe('https://cdn.example/master.m3u8');
      expect(outcome.source?.language).toBe('Hindi');
      expect(
        requested.some((u) => u.includes('/episode/doraemon-1x1/')),
      ).toBe(true);
    },
  );

  it('reports search reasons when no slug candidate exists (movie)', async () => {
    let searchCalls = 0;
    installFetch(() => {
      searchCalls += 1;
      return mockResponse({ status: 503, text: 'search down' });
    });
    await expect(
      StreamflixService.resolveSourceWithReason(
        tooniboySource('Fight Club', 'movie'),
      ),
    ).resolves.toEqual({
      source: null,
      reason: 'search_http',
      httpStatus: 503,
    });
    // 503 is transient, so the outer layer retried the whole extract once.
    expect(searchCalls).toBe(2);

    installFetch(() => mockResponse({ text: '<html>oops</html>' }));
    await expect(
      StreamflixService.resolveSourceWithReason(
        tooniboySource('Fight Club', 'movie'),
      ),
    ).resolves.toMatchObject({ reason: 'search_parse' });

    installFetch(() =>
      mockResponse({
        json: {
          data: [{ title: 'Naruto', type: 'movie', url: '/movies/naruto' }],
        },
      }),
    );
    await expect(
      StreamflixService.resolveSourceWithReason(
        tooniboySource('Fight Club', 'movie'),
      ),
    ).resolves.toMatchObject({ reason: 'no_title_match' });

    installFetch(() =>
      mockResponse({
        json: {
          data: [
            { title: 'Fight Club', type: 'movie', url: '/movies/a' },
            {
              title: 'Fight Club Hindi Dub',
              type: 'movie',
              url: '/movies/b',
            },
          ],
        },
      }),
    );
    await expect(
      StreamflixService.resolveSourceWithReason(
        tooniboySource('Fight Club', 'movie'),
      ),
    ).resolves.toMatchObject({ reason: 'ambiguous_title' });
  });

  const installCandidate = ({
    episodeStatus = 200,
    episodeHtml = '<html>no embeds</html>',
    dlHtml = RUBY_DL_HTML,
    master = HINDI_MASTER,
  }: {
    episodeStatus?: number;
    episodeHtml?: string;
    dlHtml?: string;
    master?: string;
  } = {}) =>
    installFetch((url) => {
      if (url.includes('/search/all')) {
        return mockResponse({
          json: {
            data: [
              { title: 'Doraemon', type: 'series', url: '/series/doraemon' },
            ],
          },
        });
      }
      if (
        url.includes('/series/doraemon/season/') ||
        url.endsWith('/series/doraemon')
      ) {
        return mockResponse({ text: '<html>no episode links</html>', url });
      }
      if (url.includes('/episode/doraemon-1x1/')) {
        return mockResponse({ status: episodeStatus, text: episodeHtml, url });
      }
      if (url.includes('rubystm.com/e/')) {
        return mockResponse({
          text: '<form action="/dl"></form>',
          url: 'https://nuvorel.top/e/ABC123.html',
        });
      }
      if (url.endsWith('nuvorel.top/dl')) {
        return mockResponse({ text: dlHtml, url });
      }
      if (url.includes('cdn.example/master.m3u8')) {
        return mockResponse({ text: master, url });
      }
      return mockResponse({ status: 404, text: 'not found', url });
    });

  it('reports episode_not_found, no_embed, embed_failed, and manifest_no_hindi', async () => {
    installCandidate({ episodeStatus: 404, episodeHtml: 'gone' });
    await expect(
      StreamflixService.resolveSourceWithReason(tooniboySource()),
    ).resolves.toEqual({
      source: null,
      reason: 'episode_not_found',
      httpStatus: 404,
    });

    installCandidate();
    await expect(
      StreamflixService.resolveSourceWithReason(tooniboySource()),
    ).resolves.toMatchObject({ reason: 'no_embed', httpStatus: null });

    installCandidate({
      episodeHtml:
        '<a href="https://rubystm.com/e/ABC123.html">Ruby</a>',
      dlHtml: '<html>sign up interstitial, no sources</html>',
    });
    await expect(
      StreamflixService.resolveSourceWithReason(tooniboySource()),
    ).resolves.toMatchObject({ reason: 'embed_failed', httpStatus: null });

    installCandidate({
      episodeHtml:
        '<a href="https://rubystm.com/e/ABC123.html">Ruby</a>',
      master: ENGLISH_MASTER,
    });
    await expect(
      StreamflixService.resolveSourceWithReason(tooniboySource()),
    ).resolves.toMatchObject({
      reason: 'manifest_no_hindi',
      httpStatus: null,
    });
  });

  it('reports search network/timeout and retries each once', async () => {
    let calls = 0;
    installFetch(() => {
      calls += 1;
      throw new TypeError('network down');
    });
    await expect(
      StreamflixService.resolveSourceWithReason(tooniboySource()),
    ).resolves.toMatchObject({ reason: 'network' });
    expect(calls).toBe(2);

    calls = 0;
    installFetch(() => {
      calls += 1;
      throw abortError();
    });
    await expect(
      StreamflixService.resolveSourceWithReason(tooniboySource()),
    ).resolves.toMatchObject({ reason: 'timeout' });
    expect(calls).toBe(2);
  });
});
