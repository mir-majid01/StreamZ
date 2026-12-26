/**
 * Phase 3 performance instrumentation and probe-hardening tests.
 *
 * Telemetry is verified as a pure state machine (fake clock, captured logs) so
 * the timing numbers documented in PLAYBACK_PERFORMANCE_BASELINE are produced
 * by deterministic tests. Probe tests pin the responses that used to pass as
 * `ok` without any evidence the media could actually be fetched.
 */
import {
  PlaybackTelemetry,
  describePlaybackError,
  formatPlaybackSummary,
  sanitizePlaybackDetail,
} from '@/src/utils/playbackTelemetry';
import { StreamflixService } from '@/src/services/StreamflixService';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('PlaybackTelemetry', () => {
  let now = 1_000;
  const clock = () => {
    now += 10;
    return now;
  };
  const make = (id = 'pb_test') => {
    const lines: string[] = [];
    const telemetry = new PlaybackTelemetry({
      now: clock,
      log: (line) => lines.push(line),
      idFactory: () => id,
    });
    return { telemetry, lines };
  };

  it('starts a uniquely identified session and logs marks relative to its start', () => {
    let counter = 0;
    const lines: string[] = [];
    const t = new PlaybackTelemetry({
      now: () => 5_000,
      log: (line) => lines.push(line),
      idFactory: () => `pb_${++counter}`,
    });
    const first = t.start({ mode: 'stream', mediaType: 'tv' });
    t.end('one');
    const second = t.start({ mode: 'stream', mediaType: 'tv' });
    expect(first).toBe('pb_1');
    expect(second).toBe('pb_2');
    expect(first).not.toBe(second);
    expect(lines[0]).toBe('[playback] session_start id=pb_1 mode=stream type=tv');
  });

  it('records each mark once and never invents a zero for an unobserved stage', () => {
    const { telemetry, lines } = make();
    telemetry.start({ mode: 'stream' });
    telemetry.mark('screen_mount');
    telemetry.mark('screen_mount');
    telemetry.mark('config_ready');
    telemetry.mark('listing_start');
    telemetry.mark('listing_done');
    telemetry.mark('first_candidate');
    telemetry.mark('ranking_done');
    telemetry.mark('resolution_start');
    telemetry.mark('resolution_done');
    telemetry.mark('probe_done');
    telemetry.mark('player_mount');
    telemetry.mark('manifest');
    telemetry.mark('native_load_start');
    telemetry.mark('native_load');
    telemetry.mark('ready');
    telemetry.mark('first_frame');
    const snap = telemetry.snapshot();
    expect(snap.marks.screen_mount).toBeDefined();
    // A second mark of the same name never overwrites the first timestamp.
    const firstMark = snap.marks.screen_mount!;
    telemetry.mark('screen_mount');
    expect(telemetry.snapshot().marks.screen_mount).toBe(firstMark);

    const line = formatPlaybackSummary(snap);
    expect(line).toContain('stage=ready');
    expect(line).toContain('listing=10');
    expect(line).toContain('ranking=20');
    expect(line).toMatch(/total_ms=\d+/);
    // first_progress was never observed, so it is not reported as 0 ms.
    expect(line).toMatch(/first_progress=-/);
    expect(line).toContain('failovers=0');
    expect(lines.filter((l) => l.includes('mark=screen_mount'))).toHaveLength(1);
  });

  it('formats stages only from observed events', () => {
    const { telemetry } = make();
    telemetry.start();
    expect(formatPlaybackSummary(telemetry.snapshot())).toContain('stage=preparing');
    telemetry.mark('native_load');
    expect(formatPlaybackSummary(telemetry.snapshot())).toContain('stage=loaded');
    telemetry.mark('ready');
    expect(formatPlaybackSummary(telemetry.snapshot())).toContain('stage=ready');
    telemetry.mark('first_progress');
    expect(formatPlaybackSummary(telemetry.snapshot())).toContain('stage=playing');
  });

  it('counts failovers and errors, keeping only sanitized structured error codes', () => {
    const { telemetry, lines } = make();
    telemetry.start();
    telemetry.recordFailover('timed_out');
    telemetry.recordFailover();
    telemetry.recordError({
      error: {
        errorCode: '22001',
        errorString: 'https://cdn.example/movie.m3u8?token=secret123 failed',
      },
    });
    telemetry.recordError({ error: { localizedDescription: 'boom' } });
    const snap = telemetry.snapshot();
    expect(snap.failovers).toBe(2);
    expect(snap.errorCount).toBe(2);
    expect(snap.errorCodes[0]).toBe('errorCode:22001');
    expect(snap.errorCodes.join(' ')).not.toContain('secret123');
    expect(lines.join('\n')).not.toMatch(/https?:\/\//);
    expect(lines.join('\n')).not.toContain('secret123');
  });

  it('sanitizes URLs and credential-shaped query fields', () => {
    expect(
      sanitizePlaybackDetail('GET https://cdn.example/x.m3u8?key=abc&sig=def failed'),
    ).toBe('GET [url] failed');
    expect(describePlaybackError(new Error('token=abcd'))).toBe('message:token=[hidden]');
    expect(describePlaybackError(null)).toBe('unknown');
  });

  it('counts mid-playback rebuffers only after progress has started', () => {
    const { telemetry } = make();
    telemetry.start();
    telemetry.recordBufferState(true);
    // Startup buffering is not a rebuffer.
    expect(telemetry.snapshot().rebuffers).toBe(0);
    telemetry.recordBufferState(false);
    telemetry.mark('first_progress');
    telemetry.recordBufferState(true);
    telemetry.recordBufferState(true); // duplicate start ignored
    expect(telemetry.snapshot().rebuffers).toBe(1);
    telemetry.recordBufferState(false);
    const snap = telemetry.snapshot();
    expect(snap.rebufferTotalMs).toBeGreaterThanOrEqual(0);
    expect(snap.rebuffers).toBe(1);
  });

  it('closes an in-flight rebuffer on end and removes the active session', () => {
    const { telemetry, lines } = make();
    telemetry.start();
    telemetry.mark('first_progress');
    telemetry.recordBufferState(true);
    telemetry.mark('first_frame'); // snapshot summary of ongoing state
    const ended = telemetry.end('unmount');
    expect(ended?.endedReason).toBe('unmount');
    expect(lines[lines.length - 1]).toContain('ended=unmount');
    const endedAgain = telemetry.end('again');
    expect(endedAgain).toBeNull();
    // Public methods are no-ops without a session.
    expect(() => telemetry.mark('ready')).not.toThrow();
  });

  it('turns unknown thrown values into safe codes', () => {
    expect(describePlaybackError(undefined)).toBe('unknown');
    expect(describePlaybackError(42)).toBe('unknown');
    expect(describePlaybackError('Error at file:///data/app/x.js')).toContain('[url]');
  });
});

describe('StreamflixService.probeStreamUrl evidence checks', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    StreamflixService.resetTransientCaches();
  });

  it('treats a header-only/truncated 206 HLS manifest without a complete URI as uncertain, not ok', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 206,
      headers: { get: (): string => 'application/vnd.apple.mpegurl' },
      text: async () => '#EXTM3U\n#EXTINF:6.0,\nseg0.ts',
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/truncated.m3u8', {}),
    ).resolves.toMatchObject({ status: 'uncertain' });
  });

  it('treats a 204 response with no content as dead', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 204,
      headers: { get: (): string => 'video/mp4' },
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/empty.mp4', {}),
    ).resolves.toMatchObject({ status: 'dead' });
  });

  it('treats a JSON error page served as 200 as dead', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: (): string => 'application/json' },
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/api.mp4', {}),
    ).resolves.toMatchObject({ status: 'dead' });
  });

  it('rejects an HTML child response even when the playlist itself looked valid', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('.m3u8')) {
        return {
          ok: true,
          status: 200,
          headers: { get: (): string => 'application/vnd.apple.mpegurl' },
          text: async () => '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n',
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (): string => 'text/html' },
        body: { cancel: async () => {} },
      };
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/html-child.m3u8', {}),
    ).resolves.toMatchObject({ status: 'dead' });
  });

  it('treats a 403 child segment as uncertain, not dead (Range/fingerprint rejection)', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('.m3u8')) {
        return {
          ok: true,
          status: 200,
          headers: { get: (): string => 'application/vnd.apple.mpegurl' },
          text: async () => '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n',
        };
      }
      return { ok: false, status: 403, body: { cancel: async () => {} } };
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/forbidden-child.m3u8', {}),
    ).resolves.toMatchObject({ status: 'uncertain', stage: 'segment', httpStatus: 403, host: 'cdn.example' });
  });

  it('keeps 416 on a child segment as uncertain', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://cdn.example/range416.m3u8') {
        return {
          ok: true,
          status: 200,
          headers: { get: (): string => 'application/vnd.apple.mpegurl' },
          text: async () => '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n',
        };
      }
      if (url === 'https://cdn.example/seg0.ts') {
        return { ok: false, status: 416, body: { cancel: async () => {} } };
      }
      return { ok: false, status: 404, body: { cancel: async () => {} } };
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/range416.m3u8', {}),
    ).resolves.toMatchObject({ status: 'uncertain' });
  });

  it('marks a child variant playlist without #EXTM3U as dead', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://cdn.example/master.m3u8') {
        return {
          ok: true,
          status: 200,
          headers: { get: (): string => 'application/vnd.apple.mpegurl' },
          text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nchunk.m3u8\n',
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (): string => 'application/vnd.apple.mpegurl' },
        text: async () => '{"message":"token expired"}',
      };
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/master.m3u8', {}),
    ).resolves.toMatchObject({ status: 'dead' });
  });
});


describe('performance instrumentation wiring', () => {
  const ROOT = resolve(__dirname, '..');
  const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');
  const screen = read('src/screens/PlayerScreen.tsx');
  const core = read('src/components/player/PlayerCore.tsx');

  it('waits a bounded time for the IMDb id before listing without re-running mid-flight', () => {
    const resolver = screen.slice(
      screen.indexOf('    const run = async () => {'),
      screen.indexOf('    void run();', screen.indexOf('    const run = async () => {')),
    );
    expect(resolver).toContain('await imdbReadyPromiseRef.current;');
    expect(resolver.indexOf('await imdbReadyPromiseRef.current;')).toBeLessThan(
      resolver.indexOf('listed = await listOnce('),
    );
    // The wait is on a promise, not an effect dependency that would tear down
    // the listing when the late IMDb answer lands.
    const deps = screen.slice(
      screen.lastIndexOf('  }, [\n    gateAuthorized,\n    playingDownloaded,', screen.indexOf('    void run();')),
      screen.indexOf('preferredStreamflixSourceId,\n  ]);', screen.indexOf('    void run();')),
    );
    expect(deps).not.toContain('imdbSettled');
    expect(deps).not.toContain('imdbId');
    expect(screen).toContain('}, IMDB_LOOKUP_BUDGET_MS);');
  });

  it('emits lifecycle marks from the screen, resolver and native player events', () => {
    expect(screen).toContain("markPlayback('screen_mount')");
    expect(screen).toContain("markPlayback('config_ready')");
    expect(screen).toContain("markPlayback('listing_start')");
    expect(screen).toContain("markPlayback('listing_done')");
    expect(screen).toContain("markPlayback('ranking_done')");
    expect(screen).toContain("markPlayback('first_candidate')");
    expect(screen).toContain("markPlayback('resolution_start')");
    expect(screen).toContain("markPlayback('probe_done')");
    expect(screen).toContain("markPlayback('resolution_done')");
    expect(screen).toContain('recordPlaybackFailover(reason)');
    expect(screen).toContain("recordPlaybackFailover('audio_mismatch')");
    expect(screen).toContain('recordPlaybackError(error)');
    expect(core).toContain('recordPlayerMount()');
    expect(core).toContain("markPlayback('manifest')");
    expect(core).toContain("markPlayback('native_load_start')");
    expect(core).toContain("markPlayback('native_load')");
    expect(core).toContain("markPlayback('ready')");
    expect(core).toContain("markPlayback('first_frame')");
    expect(core).toContain("markPlayback('first_progress')");
    expect(core).toContain('recordPlaybackBufferState(buffering)');
    expect(core).toContain('recordPlaybackError(e)');
  });
});
