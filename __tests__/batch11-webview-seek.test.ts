/**
 * Batch 11B regressions (QA115):
 *  1. WebView-extracted sources are probed before mount; dead rejects to
 *     the next candidate, uncertain mounts but keeps collecting, and an
 *     io error fails over to the NEXT extracted candidate — not a server
 *     restart. Typing is probe > extension > declared MIME >
 *     cineflix.tech/workers.dev host hint (HLS-first, recoverable via
 *     the alternate-type retry).
 *  2. Parallel hedge: WebView race starts ~2.5s after Streamflix
 *     listing if no proven candidate mounted, immediately when listed
 *     extractors are circuit-broken on anime/movie; losers cancel on a
 *     proven mount, hedge losers cancelled by a REST mount are not
 *     burned.
 *  3. Seek recovery: large-seek recovery timeout remounts the same URI
 *     at target, then re-extracts the same server, preserving the
 *     playing source as fallback before any full failover.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  decideExtractedMount,
  enqueueExtractedCandidate,
  extractorsCircuitBroken,
  selectNextExtractedCandidate,
  webviewHedgeDelayMs,
  WEBVIEW_HEDGE_DELAY_MS,
  type ExtractedCandidate,
} from '@/src/utils/webviewRace';
import {
  extractedContainerOf,
  extractedSourceType,
} from '@/src/utils/sourceFormat';
import {
  decideSeekTimeoutRecovery,
  isLargeSeek,
  isSeekRecoveryFailureDetail,
} from '@/src/utils/seekErrorRecovery';
import { StreamflixService } from '@/src/services/StreamflixService';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');
const player = read('src/screens/PlayerScreen.tsx');
const core = read('src/components/player/PlayerCore.tsx');
const scraper = read('src/components/player/WebViewScraper.tsx');

const cand = (
  over: Partial<ExtractedCandidate> & Pick<ExtractedCandidate, 'url'>,
): ExtractedCandidate => ({
  serverId: 'screenscape',
  serverName: 'ScreenScape',
  probeStatus: 'uncertain',
  extractedAtMs: 0,
  ...over,
});

describe('webview probe gate', () => {
  it('dead rejects, uncertain/timeout mounts, ok mounts proven, mounted queues', () => {
    expect(
      decideExtractedMount({ probeStatus: 'dead', alreadyMounted: false }),
    ).toBe('reject-dead');
    expect(
      decideExtractedMount({ probeStatus: 'uncertain', alreadyMounted: false }),
    ).toBe('mount-uncertain');
    expect(
      decideExtractedMount({ probeStatus: 'timeout', alreadyMounted: false }),
    ).toBe('mount-uncertain');
    expect(
      decideExtractedMount({ probeStatus: 'ok', alreadyMounted: false }),
    ).toBe('mount-proven');
    expect(
      decideExtractedMount({ probeStatus: 'ok', alreadyMounted: true }),
    ).toBe('queue');
  });

  it('next candidate is best verdict first, skips failed, dead is last resort only', () => {
    const queue = [
      cand({ url: 'https://a.example/1', probeStatus: 'dead', extractedAtMs: 1 }),
      cand({ url: 'https://b.example/2', probeStatus: 'timeout', extractedAtMs: 2 }),
      cand({ url: 'https://c.example/3', probeStatus: 'uncertain', extractedAtMs: 3 }),
      cand({ url: 'https://d.example/4', probeStatus: 'ok', extractedAtMs: 4 }),
    ];
    expect(selectNextExtractedCandidate(queue, new Set())?.url).toBe(
      'https://d.example/4',
    );
    expect(
      selectNextExtractedCandidate(queue, new Set(['https://d.example/4']))
        ?.url,
    ).toBe('https://c.example/3');
    // Only dead remains: no mount unless last resort is allowed.
    const deadOnly = [queue[0]];
    expect(selectNextExtractedCandidate(deadOnly, new Set())).toBeNull();
    expect(
      selectNextExtractedCandidate(deadOnly, new Set(), {
        allowDeadLastResort: true,
      })?.url,
    ).toBe('https://a.example/1');
  });

  it('enqueue dedupes by URL, first extraction wins', () => {
    const a = cand({ url: 'https://a.example/x', extractedAtMs: 1 });
    const b = cand({ url: 'https://a.example/x', extractedAtMs: 2 });
    expect(enqueueExtractedCandidate([a], b)).toEqual([a]);
    expect(enqueueExtractedCandidate([], a)).toEqual([a]);
  });
});

describe('extracted typing (probe > extension > mime > host hint)', () => {
  it('QA115 hosts: extensionless cineflix.tech / workers.dev type HLS', () => {
    expect(extractedSourceType('https://cineflix.tech/play/abc123')).toBe('m3u8');
    expect(
      extractedSourceType('https://mirror.example.workers.dev/play/abc123'),
    ).toBe('m3u8');
    expect(extractedContainerOf('https://cineflix.tech/play/abc')).toBe('hls');
  });

  it('probe and extension beat the host hint', () => {
    // Probe saw a progressive file on a hint host: progressive.
    expect(
      extractedSourceType('https://cineflix.tech/play/abc', {
        contentType: 'video/mp4',
        container: 'progressive',
      }),
    ).toBeUndefined();
    // .mp4 pathname on workers.dev: progressive.
    expect(
      extractedSourceType('https://x.workers.dev/movie.mp4'),
    ).toBeUndefined();
    // Verified playlist container anywhere: HLS.
    expect(
      extractedSourceType('https://cdn.example/play/abc', { container: 'hls' }),
    ).toBe('m3u8');
  });

  it('declared MIME beats host hint and names dash', () => {
    expect(
      extractedSourceType('https://cineflix.tech/play/abc', {
        mimeType: 'video/mp4',
      }),
    ).toBeUndefined();
    expect(
      extractedSourceType('https://cdn.example/play/abc', {
        mimeType: 'application/vnd.apple.mpegurl',
      }),
    ).toBe('m3u8');
    expect(
      extractedSourceType('https://cdn.example/play/abc', {
        mimeType: 'application/dash+xml',
      }),
    ).toBe('mpd');
  });

  it('unknown extracted host stays progressive, never forced HLS', () => {
    expect(extractedSourceType('https://cdn.example/play/abc')).toBeUndefined();
    expect(extractedContainerOf('https://cdn.example/play/abc')).toBe('unknown');
  });
});

describe('probe body sniff (extensionless playlist proxies)', () => {
  afterEach(() => {
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  it('206 octet-stream playlist body on cineflix.tech verifies HLS + segment', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/seg0.ts')) {
        return { ok: true, status: 206, body: { cancel: async () => {} } };
      }
      return {
        ok: true,
        status: 206,
        headers: { get: () => 'application/octet-stream' },
        text: async () => '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n',
      };
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cineflix.tech/play/abc', {}),
    ).resolves.toMatchObject({ status: 'ok', container: 'hls' });
  });

  it('206 ftyp body names progressive; 200 body is never read', async () => {
    let textRead = false;
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 206,
      headers: { get: () => 'application/octet-stream' },
      text: async () => '\x00\x00\x00\x18ftypmp42',
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://x.workers.dev/play/abc', {}),
    ).resolves.toMatchObject({ status: 'ok', container: 'progressive' });

    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/octet-stream' },
      text: async () => {
        textRead = true;
        return '#EXTM3U\nseg.ts\n';
      },
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;
    const res = await StreamflixService.probeStreamUrl(
      'https://cineflix.tech/play/abc',
      {},
    );
    expect(res.status).toBe('ok');
    expect(res.container).toBeNull();
    expect(textRead).toBe(false);
  });
});

describe('parallel hedge policy', () => {
  it('grace is 2.5s; circuit-broken anime/movie starts immediately', () => {
    expect(WEBVIEW_HEDGE_DELAY_MS).toBe(2_500);
    expect(webviewHedgeDelayMs({ circuitBroken: false, mediaType: 'movie' })).toBe(2_500);
    expect(webviewHedgeDelayMs({ circuitBroken: true, mediaType: 'movie' })).toBe(0);
    expect(webviewHedgeDelayMs({ circuitBroken: true, isAnime: true, mediaType: 'tv' })).toBe(0);
    // Circuit-broken non-anime TV keeps the grace.
    expect(webviewHedgeDelayMs({ circuitBroken: true, mediaType: 'tv' })).toBe(2_500);
  });

  it('circuit-broken means every candidate is an unavailable extractor stub', () => {
    const unavailable = (e: string) => e === 'videasy' || e === 'vidzee';
    expect(
      extractorsCircuitBroken(
        [
          { extractor: 'videasy', uri: '' },
          { extractor: 'vidzee', uri: '' },
        ],
        unavailable,
      ),
    ).toBe(true);
    // A direct-URI candidate can still probe-prove: not circuit-broken.
    expect(
      extractorsCircuitBroken(
        [
          { extractor: 'videasy', uri: '' },
          { extractor: 'vidrock', uri: 'https://cdn.example/a.m3u8' },
        ],
        unavailable,
      ),
    ).toBe(false);
    expect(extractorsCircuitBroken([], unavailable)).toBe(false);
    expect(
      extractorsCircuitBroken([{ extractor: 'tooniboy', uri: '' }], unavailable),
    ).toBe(false);
  });
});

describe('seek timeout escalation', () => {
  const base = {
    detail: 'seek_recovery_timeout',
    hadConfirmedPlayback: true,
    hasPlayingSource: true,
    attempts: 0,
    fromSeconds: 120,
    targetSeconds: 526,
  };

  it('large seek: remount-same, then reextract, then failover (bounded)', () => {
    expect(isLargeSeek(120, 526)).toBe(true);
    expect(isLargeSeek(500, 526)).toBe(false);
    expect(decideSeekTimeoutRecovery(base)).toBe('remount-same');
    expect(decideSeekTimeoutRecovery({ ...base, attempts: 1 })).toBe(
      'reextract-same-server',
    );
    expect(decideSeekTimeoutRecovery({ ...base, attempts: 2 })).toBe('failover');
    expect(decideSeekTimeoutRecovery({ ...base, attempts: 5 })).toBe('failover');
  });

  it('small seek, unconfirmed, or no playing source fails over as before', () => {
    expect(
      decideSeekTimeoutRecovery({ ...base, fromSeconds: 500 }),
    ).toBe('failover');
    expect(
      decideSeekTimeoutRecovery({ ...base, hadConfirmedPlayback: false }),
    ).toBe('failover');
    expect(
      decideSeekTimeoutRecovery({ ...base, hasPlayingSource: false }),
    ).toBe('failover');
  });

  it('unknown delta + explicit seek-recovery timeout is eligible', () => {
    expect(
      decideSeekTimeoutRecovery({ ...base, fromSeconds: undefined }),
    ).toBe('remount-same');
    expect(isSeekRecoveryFailureDetail('seek-recovery-watchdog kind=io')).toBe(true);
    expect(isSeekRecoveryFailureDetail('player-error kind=io type=progressive')).toBe(false);
  });

  it('stall failover shortly after seek recovery escalates; stale does not', () => {
    expect(
      decideSeekTimeoutRecovery({
        ...base,
        detail: undefined,
        msSinceSeekRecovery: 30_000,
      }),
    ).toBe('remount-same');
    expect(
      decideSeekTimeoutRecovery({
        ...base,
        detail: undefined,
        msSinceSeekRecovery: 120_000,
      }),
    ).toBe('failover');
  });
});

describe('batch11 PlayerScreen wiring', () => {
  it('extracted URLs are probed before mount, never unprobed', () => {
    expect(player).toContain('StreamflixService.probeStreamUrl(\n          url,');
    expect(player).toContain('decideExtractedMount({');
    expect(player).not.toContain("detail: 'unprobed'");
    expect(player).toContain("outcome: 'webview-probe-dead'");
    expect(player).toContain("outcome: 'webview-extracted-queued'");
    expect(player).toContain('type: extractedSourceType(candidate.url, candidate)');
  });

  it('uncertain mount keeps collecting; io fails over to next extracted', () => {
    expect(player).toContain("outcome: 'webview-next-extracted'");
    expect(player).toContain("outcome: 'webview-await-next-extracted'");
    expect(player).toContain('selectNextExtractedCandidate(');
    // Scrapers render alongside PlayerCore as well as on the loader.
    expect(player.match(/\{webviewScrapers\}/g)).toHaveLength(2);
  });

  it('hedge starts after listing, cancels losers on proven mount only', () => {
    expect(player).toContain('webviewHedgeDelayMs({');
    expect(player).toContain("startWebviewRaceRef.current('hedge')");
    expect(player).toContain("outcome: 'webview-hedge-start'");
    expect(player).toContain("outcome: 'hedge-awaited'");
    // REST mount cancels hedge without burning its servers.
    expect(player).toContain('endWebviewRace(false)');
    // Proven extracted mount cancels losers as raced.
    expect(player).toContain('endWebviewRace(true)');
  });

  it('seek escalation remounts same, re-extracts same server, preserves fallback', () => {
    expect(player).toContain('decideSeekTimeoutRecovery({');
    expect(player).toContain("outcome: 'seek-remount-same'");
    expect(player).toContain("outcome: 'seek-reextract-same-server'");
    expect(player).toContain('preservePlayingFallback');
    expect(player).toContain("startWebviewRace('reextract', playing.serverId)");
    expect(core).toContain('fromSeconds: currentTimeRef.current');
    expect(core).toContain('onPlaybackRetry?.(detail, targetSeconds, fromSeconds)');
  });

  it('scraper threads declared MIME through ExtractedStream', () => {
    expect(scraper).toContain('mimeType?: string | null');
    expect(scraper).toContain("emitVideo(String(url), 'videojs.src', mime)");
    expect(scraper).toContain('mimeType: mimeType ?? null');
  });
});
