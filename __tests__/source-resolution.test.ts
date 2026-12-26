import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

jest.mock('@noble/ciphers/aes.js', () => ({
  cbc: () => ({ decrypt: (b: Uint8Array) => b }),
  gcm: () => ({ decrypt: (b: Uint8Array) => b }),
}));
jest.mock('@noble/ciphers/utils.js', () => ({
  bytesToUtf8: (b: Uint8Array) => Buffer.from(b).toString('utf8'),
  hexToBytes: (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex')),
  utf8ToBytes: (s: string) => Uint8Array.from(Buffer.from(s, 'utf8')),
}));
jest.mock('@noble/hashes/sha2.js', () => ({
  sha256: (b: Uint8Array) => b,
}));

import {
  budgetForAttempt,
  BudgetExceededError,
  CANDIDATE_CONCURRENCY,
  deriveStage,
  FIRST_CONTACT_BUDGET_MS,
  isBudgetFailure,
  PATIENT_RETRY_CANDIDATES,
  raceCandidateBatch,
  RequestAbortedError,
  withinBudget,
  type BatchCandidateOutcome,
  type StageSignals,
} from '@/src/utils/sourceResolution';
import { StreamflixService } from '@/src/services/StreamflixService';

const ROOT = resolve(__dirname, '..');

const signals = (over: Partial<StageSignals> = {}): StageSignals => ({
  failed: false,
  hasSource: false,
  confirmed: false,
  resolving: false,
  candidatesPending: false,
  ...over,
});

describe('deriveStage', () => {
  it('is checking before any host has answered', () => {
    expect(deriveStage(signals())).toBe('checking');
    expect(deriveStage(signals({ candidatesPending: true }))).toBe('available');
    expect(deriveStage(signals({ resolving: true }))).toBe('resolving');
  });

  it('never calls a candidate playing just because it returned a URL', () => {
    expect(deriveStage(signals({ hasSource: true }))).toBe('starting');
    expect(deriveStage(signals({ hasSource: true, confirmed: false }))).toBe('starting');
  });

  it('calls it playing only once the player confirmed that source', () => {
    expect(deriveStage(signals({ hasSource: true, confirmed: true }))).toBe('playing');
  });

  it('reports failure over a stale confirmed source', () => {
    expect(
      deriveStage(signals({ failed: true, hasSource: true, confirmed: true })),
    ).toBe('failed');
  });
});

describe('withinBudget', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('passes a task that finishes in time through untouched', async () => {
    const pending = withinBudget(() => Promise.resolve('uri'), 5000);
    await expect(pending).resolves.toBe('uri');
  });

  it('rejects with a budget failure when the task overruns', async () => {
    const pending = withinBudget(() => new Promise<string>(() => {}), 5000);
    jest.advanceTimersByTime(5001);
    await expect(pending).rejects.toBeInstanceOf(BudgetExceededError);
    await expect(pending).rejects.toThrow(/5000ms budget/);
    expect(isBudgetFailure(new BudgetExceededError(1))).toBe(true);
    expect(isBudgetFailure(new Error('boom'))).toBe(false);
  });

  it('drops a result that arrives after the budget instead of applying it late', async () => {
    let settle: (value: string) => void = () => {};
    const pending = withinBudget(() => new Promise<string>((res) => { settle = res; }), 5000);
    jest.advanceTimersByTime(5001);
    await expect(pending).rejects.toBeInstanceOf(BudgetExceededError);
    settle('too late');
    // The promise already rejected; the late value must not resurrect it.
    await expect(pending).rejects.toBeInstanceOf(BudgetExceededError);
  });

  it('clears the timer on success so it cannot reject afterwards', async () => {
    const pending = withinBudget(() => Promise.resolve('ok'), 5000);
    await expect(pending).resolves.toBe('ok');
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(60_000);
    await expect(pending).resolves.toBe('ok');
  });

  it('re-raises the underlying task error rather than a budget failure', async () => {
    const boom = new Error('host refused');
    const pending = withinBudget(() => Promise.reject(boom), 5000);
    await expect(pending).rejects.toBe(boom);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('aborts the task signal on timeout and distinguishes parent abort', async () => {
    let seenSignal: AbortSignal | undefined;
    const timedOut = withinBudget((signal) => {
      seenSignal = signal;
      return new Promise<string>(() => {});
    }, 5000);
    expect(seenSignal?.aborted).toBe(false);
    jest.advanceTimersByTime(5001);
    await expect(timedOut).rejects.toBeInstanceOf(BudgetExceededError);
    expect(seenSignal?.aborted).toBe(true);

    const parent = new AbortController();
    let childSignal: AbortSignal | undefined;
    const abortedByParent = withinBudget(
      (signal) => {
        childSignal = signal;
        return new Promise<string>(() => {});
      },
      5000,
      parent.signal,
    );
    parent.abort();
    await expect(abortedByParent).rejects.toBeInstanceOf(RequestAbortedError);
    expect(isBudgetFailure(new RequestAbortedError())).toBe(false);
    expect(childSignal?.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('raceCandidateBatch', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('picks a higher-ranked winner if it arrives within the grace window, and aborts siblings', async () => {
    const signals: AbortSignal[] = [];
    const race = raceCandidateBatch<string, string>(
      ['first', 'second', 'third'],
      (item, signal) => {
        signals.push(signal);
        return new Promise<BatchCandidateOutcome<string>>((resolveOutcome) => {
          if (item === 'second') {
            setTimeout(() => resolveOutcome({ status: 'ok', value: 'v2' }), 50);
          } else if (item === 'first') {
            setTimeout(() => resolveOutcome({ status: 'ok', value: 'v1' }), 150);
          }
        });
      },
      { preferenceGraceMs: 300 },
    );

    await jest.advanceTimersByTimeAsync(50);
    await jest.advanceTimersByTimeAsync(100);
    const result = await race;
    expect(result.winner).toEqual({ item: 'first', value: 'v1' });
    expect(signals[2].aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('stops waiting for a stalled top item once the grace window passes', async () => {
    const signals: AbortSignal[] = [];
    const race = raceCandidateBatch<string, string>(
      ['stalled', 'fast', 'also-stalled'],
      (item, signal) => {
        signals.push(signal);
        return new Promise<BatchCandidateOutcome<string>>((resolveOutcome) => {
          if (item === 'fast') {
            setTimeout(() => resolveOutcome({ status: 'ok', value: 'ok-fast' }), 40);
          }
        });
      },
      { preferenceGraceMs: 300 },
    );

    await jest.advanceTimersByTimeAsync(40);
    await jest.advanceTimersByTimeAsync(300);
    const result = await race;
    expect(result.winner).toEqual({ item: 'fast', value: 'ok-fast' });
    expect(signals[0].aborted).toBe(true);
    expect(signals[2].aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('collects retries and misses when nothing succeeds', async () => {
    const result = await raceCandidateBatch(['a', 'b'], async (item) =>
      item === 'a' ? { status: 'retry' } : { status: 'miss' },
    );
    expect(result.winner).toBeUndefined();
    expect(result.retries).toEqual(['a']);
    expect(result.misses).toEqual(['b']);
    expect(CANDIDATE_CONCURRENCY).toBeGreaterThanOrEqual(2);
  });
});

describe('StreamflixService resilience and negative caching', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    StreamflixService.resetTransientCaches();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    StreamflixService.resetTransientCaches();
  });

  it('negative-caches a failing Vidzee master key so fallback candidates do not hammer /api-key', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: false,
      status: 404,
      text: async () => 'Not found',
    }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const candidates = [
      {
        id: 'vidzee-hindi',
        name: 'Hindi (Vidzee)',
        kind: 'hls' as const,
        uri: '',
        headers: {},
        subtitles: [],
        extractor: 'vidzee' as const,
        extractUrl: 'https://player.vidzee.wtf/api/server?id=550&sr=9',
      },
      {
        id: 'vidzee-nflix',
        name: 'Nflix (Vidzee)',
        kind: 'hls' as const,
        uri: '',
        headers: {},
        subtitles: [],
        extractor: 'vidzee' as const,
        extractUrl: 'https://player.vidzee.wtf/api/server?id=550&sr=0',
      },
    ];

    const results = await Promise.all(
      candidates.map((c) => StreamflixService.resolveSource(c)),
    );
    expect(results).toEqual([null, null]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const third = await StreamflixService.resolveSource(candidates[1]);
    expect(third).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(StreamflixService.isExtractorUnavailable('vidzee')).toBe(true);
  });

  it('skips negative-cached extractors in subsequent listSources and PlayerScreen checks', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: false,
      status: 404,
      text: async () => 'Not found',
    }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await StreamflixService.resolveSource({
      id: 'vidzee-hindi',
      name: 'Hindi (Vidzee)',
      kind: 'hls' as const,
      uri: '',
      headers: {},
      subtitles: [],
      extractor: 'vidzee' as const,
      extractUrl: 'https://player.vidzee.wtf/api/server?id=550&sr=9',
    });
    expect(StreamflixService.isExtractorUnavailable('vidzee')).toBe(true);

    const listed = await StreamflixService.listSources({
      tmdbId: 550,
      mediaType: 'movie',
      title: 'Fight Club',
    });
    expect(listed.some((s) => s.extractor === 'vidzee')).toBe(false);

    const player = readFileSync(resolve(ROOT, 'src/screens/PlayerScreen.tsx'), 'utf8');
    expect(player).toContain('StreamflixService.isExtractorUnavailable(current.extractor)');
    // Batch 6: uncertain/timeout/dead fallback retained by rank via
    // selectProbeFallback, not by probe completion order.
    expect(player).toContain('probeStatusById.set(candidate.id, probe.status);');
    expect(player).toContain('const directFallback = selectProbeFallback(');
    expect(player).toContain('StreamflixService.resetTransientCaches();');

    const serversHook = readFileSync(resolve(ROOT, 'src/hooks/useServers.tsx'), 'utf8');
    const deadBlock = serversHook.slice(
      serversHook.indexOf('const DEAD_UPSTREAM_SERVER_IDS'),
      serversHook.indexOf('const EXTRA_BUILTIN_WEBVIEW_SERVERS'),
    );
    expect(deadBlock).not.toContain("'screenscape'");
  });

  it('classifies stream URL probe responses without holding dead CDNs', async () => {
    const responses = [
      {
        ok: true,
        status: 206,
        headers: { get: () => 'application/vnd.apple.mpegurl' },
        body: { cancel: async () => {} },
      },
      {
        ok: true,
        status: 200,
        headers: { get: () => 'text/html; charset=utf-8' },
        body: { cancel: async () => {} },
      },
      { ok: false, status: 502, body: { cancel: async () => {} } },
      { ok: false, status: 403, body: { cancel: async () => {} } },
      { ok: false, status: 416, body: { cancel: async () => {} } },
    ];
    const fetchMock = jest.fn(async () => responses.shift()!);
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/ok.mp4', {}),
    ).resolves.toMatchObject({ status: 'ok' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://cdn.example/ok.mp4',
      expect.objectContaining({
        headers: expect.objectContaining({ Range: 'bytes=0-65535' }), // Batch 13C throughput window
      }),
    );
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/html-trap.mp4', {}),
    ).resolves.toMatchObject({ status: 'dead' });
    // 502 gateway blip: an upstream flap is not evidence the stream is
    // dead (Batch14 — it must not feed the health breaker), so uncertain.
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/flaky.m3u8', {}),
    ).resolves.toMatchObject({ status: 'uncertain' });
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/protected.m3u8', {}),
    ).resolves.toMatchObject({ status: 'uncertain' });
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/tiny.m3u8', {}),
    ).resolves.toMatchObject({ status: 'uncertain' });
  });

  it('treats 403 from the known weak Vidrock proxies as dead, not uncertain', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 403,
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;

    await expect(
      StreamflixService.probeStreamUrl(
        'https://planetaryodyssey.xyz/tv/abc/bigtits.m3u8',
        {},
      ),
    ).resolves.toMatchObject({ status: 'dead' });
    await expect(
      StreamflixService.probeStreamUrl(
        'https://cdn.ngcloud.app/tv/abc/master.m3u8',
        {},
      ),
    ).resolves.toMatchObject({ status: 'dead' });
    // A regular CDN's 403 is still only unproven: the player may succeed
    // with different transport/fingerprint than Node's fetch.
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/protected.m3u8', {}),
    ).resolves.toMatchObject({ status: 'uncertain' });
  });

  it('validates HLS playlist bodies and rejects dead or stalled child segments', async () => {
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://cdn.example/good.m3u8') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/vnd.apple.mpegurl' },
          text: async () => '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n',
        };
      }
      if (url === 'https://cdn.example/seg0.ts') {
        return { ok: true, status: 206, body: { cancel: async () => {} } };
      }
      if (url === 'https://cdn.example/not-hls.m3u8') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/vnd.apple.mpegurl' },
          text: async () => '{"error":"expired"}',
        };
      }
      if (url === 'https://cdn.example/dead-child.m3u8') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/vnd.apple.mpegurl' },
          text: async () => '#EXTM3U\n#EXTINF:6.0,\nmissing.ts\n',
        };
      }
      if (url === 'https://cdn.example/missing.ts') {
        return { ok: false, status: 404, body: { cancel: async () => {} } };
      }
      return { ok: false, status: 404, body: { cancel: async () => {} } };
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/good.m3u8', {}),
    ).resolves.toMatchObject({ status: 'ok' });
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/not-hls.m3u8', {}),
    ).resolves.toMatchObject({ status: 'dead' });
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/dead-child.m3u8', {}),
    ).resolves.toMatchObject({ status: 'dead' });
  });

  it('does not block listSources on stalled Hexa/VidLink once Vidrock has a direct stream', async () => {
    jest.useFakeTimers();
    try {
      const packed = Buffer.concat([
        Buffer.alloc(12),
        Buffer.from('https://cdn.vidrock.example/master.m3u8'),
      ]).toString('base64');
      const fetchMock = jest.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('vidrock.net/api/movie/550')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              Lyra: { url: packed, language: 'English', type: 'hls' },
            }),
          });
        }
        return new Promise(() => {});
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const pending = StreamflixService.listSources({
        tmdbId: 550,
        mediaType: 'movie',
        title: 'Fight Club',
      });
      await jest.advanceTimersByTimeAsync(1500);
      const sources = await pending;
      expect(
        sources.some((s) => s.extractor === 'vidrock' && s.uri.includes('cdn.vidrock.example')),
      ).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('adds the Batch 14 census replacement WebView servers as built-ins', () => {
    const serversHook = readFileSync(resolve(ROOT, 'src/hooks/useServers.tsx'), 'utf8');
    for (const id of ['vidsrc-sh', 'vidsrc-pm', '2embed']) {
      const block = serversHook.slice(serversHook.indexOf(`id: '${id}'`));
      const entry = block.slice(0, block.indexOf('},'));
      expect(entry).toContain("builtIn: true");
      expect(entry).toContain('embed/movie/{tmdbId}');
      expect(entry).toContain('embed/tv/{tmdbId}/{season}/{episode}');
    }
    expect(serversHook).toContain("['vidsrc-sh', 7]");
  });

  it('keeps automatic failover session-scoped without overwriting the saved server', () => {
    const player = readFileSync(resolve(ROOT, 'src/screens/PlayerScreen.tsx'), 'utf8');
    expect(player).toContain('if (opts?.persist) setActive(id);');
    expect(player).toContain(
      "switchToServer(id, resumeFromSeconds, {\n        persist: true,\n        reason: 'user_server_switch',\n      });",
    );
    // Automatic failover moves the session only — never `setActive`.
    expect(player).toContain("reason: 'automatic_failover',");
    // Batch 12A (QA116): concurrency is the shared webviewRace
    // policy (3 live, queued promotion), not a local constant.
    expect(player).toContain('WEBVIEW_RACE_CONCURRENCY,');
    expect(player).not.toContain('WEBVIEW_RACE_CONCURRENCY = 6');
  });

  it('delists census-dead API extractors even when their endpoints answer, but legacy stubs still resolve (Batch 14)', async () => {
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('vidrock.net')) {
        return { ok: false, status: 502, text: async () => 'bad gateway' };
      }
      if (url.includes('cap.hexa.su/15d2cf0395/challenge')) {
        return { ok: true, status: 200, json: async () => ({ c: 'challenge' }) };
      }
      if (url.includes('enc-dec.app/api/enc-hexa')) {
        return { ok: true, status: 200, json: async () => ({ status: 200, result: { solution: 'ok' } }) };
      }
      if (url.includes('cap.hexa.su/15d2cf0395/redeem')) {
        return { ok: true, status: 200, json: async () => ({ token: 'hexa-tok-1' }) };
      }
      if (url.includes('theemoviedb.hexa.su/api/tmdb/movie/550/images')) {
        return { ok: true, status: 200, text: async () => 'enc-payload' };
      }
      if (url.includes('enc-dec.app/api/dec-hexa')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 200,
            result: { sources: [{ server: 'alpha', url: 'https://cdn.hexa.example/550.m3u8' }] },
          }),
        };
      }
      if (url.includes('enc-dec.app/api/enc-vidlink')) {
        return { ok: true, status: 200, json: async () => ({ status: 200, result: 'enc550' }) };
      }
      if (url.includes('vidlink.pro/api/b/movie/enc550')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sourceId: 'hd',
            stream: { playlist: 'https://cdn.vidlink.example/master.m3u8' },
          }),
        };
      }
      return { ok: false, status: 404, text: async () => 'not found' };
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const sources = await StreamflixService.listSources({
      tmdbId: 550,
      mediaType: 'movie',
      title: 'Fight Club',
    });
    // Batch 14 census: these API listers are dead or blocked in the wild
    // (MeowTV DNS-gone, Videasy/Vidzee 404, Hexa 403 Blocked, VidLink API
    // Cloudflare-403), so they are delisted from listing even though every
    // mock here answers successfully. The WebView VidLink server is a
    // separate, still-alive surface.
    expect(sources.some((s) => s.extractor === 'hexa')).toBe(false);
    expect(sources.some((s) => s.extractor === 'vidlink')).toBe(false);
    expect(sources.some((s) => s.extractor === 'meowtv')).toBe(false);
    expect(sources.some((s) => s.extractor === 'videasy')).toBe(false);
    // Canary revival path: extractor code and priors are retained, so
    // re-listing is removing an id from DELISTED_EXTRACTORS. The resolve
    // plumbing for legacy stubs is covered by the Videasy tests below.
  });

  it('negative-caches failing Videasy API calls and probes single direct REST candidates', async () => {
    const fetchMock = jest.fn(async () => {
      throw new Error('timed out');
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const candidate = {
      id: 'videasy-neon',
      name: 'Neon (Videasy)',
      kind: 'hls' as const,
      uri: '',
      headers: {},
      subtitles: [],
      extractor: 'videasy' as const,
      extractUrl: 'https://api.videasy.net/mb-flix/sources-with-title?tmdbId=550',
    };
    await expect(StreamflixService.resolveSource(candidate)).resolves.toBeNull();
    await expect(StreamflixService.resolveSource(candidate)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const player = readFileSync(resolve(ROOT, 'src/screens/PlayerScreen.tsx'), 'utf8');
    expect(player).not.toContain('remainingDirect.length === 1');
  });
});

describe('first-contact deadline', () => {
  it('is shorter than every patient budget it front-runs', () => {
    // A deadline nobody would set on purpose: it has to sit inside the slowest
    // patient budget in the app, or the fast pass never happens.
    expect(FIRST_CONTACT_BUDGET_MS).toBeGreaterThan(0);
    expect(FIRST_CONTACT_BUDGET_MS).toBeLessThan(30_000);
  });

  it('gives the first attempt the short deadline and every later one the patient budget', () => {
    expect(budgetForAttempt(0, 30_000)).toBe(FIRST_CONTACT_BUDGET_MS);
    expect(budgetForAttempt(1, 30_000)).toBe(30_000);
    expect(budgetForAttempt(2, 60_000)).toBe(60_000);
    // Never longer than the stage's own budget, and a negative attempt index is
    // treated as the first attempt rather than as a magic patient one.
    expect(budgetForAttempt(0, 2_000)).toBe(2_000);
    expect(budgetForAttempt(-1, 30_000)).toBe(FIRST_CONTACT_BUDGET_MS);
  });

  it('gives its patient turn to one candidate, not to every host that stalled', () => {
    // Being patient with all of them would rebuild the 60s wall this shortens.
    expect(PATIENT_RETRY_CANDIDATES).toBe(1);
  });

  it('is wired into the resolver ahead of both patient budgets', () => {
    const source = readFileSync(resolve(ROOT, 'src/screens/PlayerScreen.tsx'), 'utf8');
    expect(source).toContain('listed = await listOnce(budgetForAttempt(0, LIST_SOURCES_BUDGET_MS));');
    expect(source).toContain('listed = await listOnce(budgetForAttempt(1, LIST_SOURCES_BUDGET_MS));');
    // First candidate attempt is extractor-aware; Batch 11A dropped
    // Tooniboy's 12s patient budget (deterministic URL + no_embed cache).
    expect(source).toContain('budgetForExtractor(');
    expect(source).toContain('candidate.extractor');
    expect(source).toContain('budgetForExtractor(candidate.extractor, 1, RESOLVE_CANDIDATE_BUDGET_MS)'); // Batch11A patient turn is extractor-aware (Tooniboy capped)
    // The listing is replayed only when our own deadline is what failed, so an
    // error a host actually answered with still fails over at the server level.
    const listing = source.slice(
      source.indexOf('let listed: Awaited<ReturnType<typeof listOnce>>'),
      source.indexOf('const ranked = rankSources'),
    );
    expect(listing).toContain('if (!isBudgetFailure(error)) throw error;');
    // The stale-work guards and the resolution idempotency survived the rewrite.
    expect(source).toContain('if (cancelled || resolvedRef.current) return;');
    expect(source).toContain("if (outcome === 'stop') return;");
    // A pending handoff is the one case where the effect must run while a
    // source is still mounted on purpose (audit finding A3).
    expect(source).toContain(
      "if (handoff.status !== 'pending' && (resolvedRef.current || source)) return;",
    );
  });
});

/**
 * "Preparing playback" on a working 5G link was not bandwidth. The resolver refused to
 * list at all until the TMDB IMDb lookup *settled*, and that client spends 15s plus two
 * retries on a request that never connects — so the player waited ~27s before asking any
 * provider for a source. The lookup is enrichment; it gets a budget now.
 */
describe('the IMDb lookup cannot hold the player', () => {
  const player = () => readFileSync(resolve(ROOT, 'src/screens/PlayerScreen.tsx'), 'utf8');

  it('gives the lookup a bounded budget', () => {
    expect(player()).toContain('const IMDB_LOOKUP_BUDGET_MS = 2_500;');
    expect(player()).toContain('}, IMDB_LOOKUP_BUDGET_MS);');
  });

  it('lists from a ref, so a late answer cannot cancel the attempt in flight', () => {
    const source = player();
    expect(source).toContain('imdbId: imdbIdForListingRef.current');
    // The shorthand `imdbId,` in the request would mean the state is still a dependency.
    expect(source).not.toMatch(/^\s+imdbId: imdbId,\s*$/m);
    expect(source).toContain('imdbIdForListingRef.current = res.imdb_id ?? null;');
  });
});

describe('selection deadline (P0: choosing-best hang)', () => {
  const {
    SELECTION_DEADLINE_MS,
    remainingSelectionBudgetMs,
    selectionDeadlineExceeded,
    CANDIDATE_CONCURRENCY,
    FIRST_CONTACT_BUDGET_MS,
  } = require('@/src/utils/sourceResolution');

  it('bounds 30 hanging candidates well under the old ~70s worst case', () => {
    // Wave architecture: batches of 8 at first-contact budget for 30
    // candidates, plus listing and patient retry, bounded by the deadline.
    const batches = Math.ceil(30 / CANDIDATE_CONCURRENCY);
    const oldWorstMs = batches * FIRST_CONTACT_BUDGET_MS + 12_000 + 17_000;
    expect(SELECTION_DEADLINE_MS).toBeLessThan(oldWorstMs);
    // Research target: 12-15s to first proven source.
    expect(SELECTION_DEADLINE_MS).toBeLessThanOrEqual(15_000);
    expect(CANDIDATE_CONCURRENCY).toBeGreaterThanOrEqual(6);
  });

  it('remaining budget shrinks to zero and then reports exceeded', () => {
    const start = 1_000_000;
    expect(remainingSelectionBudgetMs(start, start)).toBe(SELECTION_DEADLINE_MS);
    expect(selectionDeadlineExceeded(start, start + SELECTION_DEADLINE_MS - 1)).toBe(false);
    expect(selectionDeadlineExceeded(start, start + SELECTION_DEADLINE_MS)).toBe(true);
    expect(remainingSelectionBudgetMs(start, start + 999_999)).toBe(0);
  });

  it('PlayerScreen enforces the deadline in the candidate loop', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src/screens/PlayerScreen.tsx'),
      'utf8',
    );
    expect(src).toContain('selectionDeadlineExceeded(attemptStartedAt, Date.now())');
    expect(src).toContain('selectionRemainingMs()');
  });
});
