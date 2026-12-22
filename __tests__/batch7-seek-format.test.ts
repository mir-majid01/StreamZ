/**
 * Batch 7 part 1 regressions:
 *  A) a seek-shaped native error recovers in place instead of killing a
 *     playing stream and failing over;
 *  C) extensionless VOD URLs are no longer force-typed `m3u8` — probe
 *     content-type/container is threaded through, typing is
 *     probe > extension > kind > unknown-as-progressive, parsing errors
 *     are split from decoder errors and earn one alternate-type retry,
 *     ranking is codec-aware, and the last-successful extractor/host for
 *     a series is remembered for the next episode.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  decideSeekErrorRecovery,
  isRecoveryDuplicateError,
  seekRecoveryDiagnosticDetail,
  seekRecoveryWatchdogExpired,
  SEEK_ERROR_RECOVERY_WINDOW_MS,
  SEEK_RECOVERY_WATCHDOG_MS,
} from '@/src/utils/seekErrorRecovery';
import {
  alternateSourceType,
  codecSignalForSource,
  isHlsPathname,
  onDemandSourceType,
  sourceContainerOf,
} from '@/src/utils/sourceFormat';
import { rankSources, type RankableSource } from '@/src/utils/sourceRanking';
import { variantScore, type Variant } from '@/src/utils/hlsVariants';
import {
  getTitleSourceMemory,
  parseSourceMemoryStore,
  serializeSourceMemoryStore,
  setTitleSourceMemory,
} from '@/src/utils/sourceMemory';
import {
  createPlaybackAttemptLog,
  formatPlaybackDiagnostics,
} from '@/src/utils/playbackDiagnostics';
import { StreamflixService } from '@/src/services/StreamflixService';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('seek error recovery policy', () => {
  const seek = { targetSeconds: 600, atMs: 10_000, hadPriorProgress: true };
  const base = {
    nowMs: 12_000,
    lastSeek: seek,
    paused: false,
    isLocalDownload: false,
    partyRole: null,
    alreadyRecovering: false,
  };

  it('recovers an error inside the window after a seek with prior progress', () => {
    expect(decideSeekErrorRecovery(base)).toEqual({
      recover: true,
      reason: 'recover',
      targetSeconds: 600,
    });
    expect(
      decideSeekErrorRecovery({
        ...base,
        nowMs: 10_000 + SEEK_ERROR_RECOVERY_WINDOW_MS,
      }).recover,
    ).toBe(true);
  });

  it('does not recover a stale seek, a startup seek, or no seek', () => {
    expect(
      decideSeekErrorRecovery({
        ...base,
        nowMs: 10_000 + SEEK_ERROR_RECOVERY_WINDOW_MS + 1,
      }).reason,
    ).toBe('seek-stale');
    expect(
      decideSeekErrorRecovery({
        ...base,
        lastSeek: { ...seek, hadPriorProgress: false },
      }).reason,
    ).toBe('no-prior-progress');
    expect(decideSeekErrorRecovery({ ...base, lastSeek: null }).reason).toBe(
      'no-seek',
    );
  });

  it('excludes paused, local download, watch party, and double recovery', () => {
    expect(decideSeekErrorRecovery({ ...base, paused: true }).reason).toBe(
      'paused',
    );
    expect(
      decideSeekErrorRecovery({ ...base, isLocalDownload: true }).reason,
    ).toBe('local');
    expect(
      decideSeekErrorRecovery({ ...base, partyRole: 'host' }).reason,
    ).toBe('party');
    expect(
      decideSeekErrorRecovery({ ...base, partyRole: 'guest' }).reason,
    ).toBe('party');
    expect(
      decideSeekErrorRecovery({ ...base, alreadyRecovering: true }).reason,
    ).toBe('already-recovering');
  });

  it('watchdog expires only after the window with zero progress, unpaused', () => {
    const start = 50_000;
    expect(
      seekRecoveryWatchdogExpired({
        recoveryStartedAtMs: start,
        nowMs: start + SEEK_RECOVERY_WATCHDOG_MS,
        sawProgress: false,
        paused: false,
      }),
    ).toBe(true);
    expect(
      seekRecoveryWatchdogExpired({
        recoveryStartedAtMs: start,
        nowMs: start + SEEK_RECOVERY_WATCHDOG_MS,
        sawProgress: true,
        paused: false,
      }),
    ).toBe(false);
    expect(
      seekRecoveryWatchdogExpired({
        recoveryStartedAtMs: start,
        nowMs: start + SEEK_RECOVERY_WATCHDOG_MS,
        sawProgress: false,
        paused: true,
      }),
    ).toBe(false);
    expect(
      seekRecoveryWatchdogExpired({
        recoveryStartedAtMs: start,
        nowMs: start + SEEK_RECOVERY_WATCHDOG_MS - 1,
        sawProgress: false,
        paused: false,
      }),
    ).toBe(false);
  });

  it('duplicate emissions inside the grace are not a second failure', () => {
    expect(isRecoveryDuplicateError(1_000, 1_500)).toBe(true);
    expect(isRecoveryDuplicateError(1_000, 5_000)).toBe(false);
  });

  it('diagnostics detail carries kind and target only', () => {
    expect(seekRecoveryDiagnosticDetail('io', 600.4)).toBe(
      'seek-recovery kind=io target=600s',
    );
  });

  it('PlayerCore wires lastSeekRef, setSource rebuild, and no error status', () => {
    const core = read('src/components/player/PlayerCore.tsx');
    expect(core).toContain('lastSeekRef.current = {');
    expect(core).toContain('decideSeekErrorRecovery({');
    expect(core).toContain('videoRef.current?.setSource(');
    expect(core).toContain('buildSource(');
    expect(core).toContain('SEEK_RECOVERY_WATCHDOG_MS');
    // The recovery path must not surface the error card/toast: it sets
    // loading and clears the message before rebuilding.
    const retryBlock = core.slice(
      core.indexOf('const startInPlaceRetry'),
      core.indexOf("if (kind === 'seek-recovery')"),
    );
    expect(retryBlock).toContain("setStatus('loading')");
    expect(retryBlock).not.toContain("setStatus('error')");
    expect(retryBlock).not.toContain('toast.show');
  });
});

describe('VOD source typing (probe > extension > kind > unknown)', () => {
  it('extensionless unknown is progressive, never forced m3u8', () => {
    expect(onDemandSourceType('https://cdn.example/play/abc123')).toBeUndefined();
    expect(
      onDemandSourceType('https://cdn.example/play/abc123', { kind: 'file' }),
    ).toBeUndefined();
    expect(sourceContainerOf('https://cdn.example/play/abc123')).toBe('unknown');
  });

  it('probe content-type beats extension and kind', () => {
    // The audit case: probe saw a file, extractor claimed hls, URL has no
    // extension — this used to reach the player as m3u8.
    expect(
      onDemandSourceType('https://cdn.example/play/abc123', {
        contentType: 'video/mp4',
        kind: 'hls',
      }),
    ).toBeUndefined();
    expect(
      onDemandSourceType('https://cdn.example/movie.mp4', {
        contentType: 'application/vnd.apple.mpegurl',
        kind: 'file',
      }),
    ).toBe('m3u8');
    expect(
      onDemandSourceType('https://cdn.example/play/abc123', {
        container: 'hls',
        contentType: 'application/octet-stream',
        kind: 'file',
      }),
    ).toBe('m3u8');
    expect(
      onDemandSourceType('https://cdn.example/play/abc123', {
        contentType: 'application/dash+xml',
      }),
    ).toBe('mpd');
  });

  it('extension beats kind; kind is the weakest claim', () => {
    expect(
      onDemandSourceType('https://cdn.example/manifest.mpd', { kind: 'hls' }),
    ).toBe('mpd');
    expect(
      onDemandSourceType('https://cdn.example/movie.mkv', { kind: 'hls' }),
    ).toBeUndefined();
    expect(
      onDemandSourceType('https://cdn.example/play/abc123', { kind: 'hls' }),
    ).toBe('m3u8');
  });

  it('reads the pathname, not host/query substrings', () => {
    expect(isHlsPathname('https://h.example/render?path=/a/b.m3u8')).toBe(false);
    expect(isHlsPathname('https://m3u8.example/play/abc')).toBe(false);
    expect(isHlsPathname('https://h.example/a/master.m3u8?token=x')).toBe(true);
    expect(onDemandSourceType('https://h.example/render?path=/a/b.mp4')).toBeUndefined();
    const core = read('src/components/player/PlayerCore.tsx');
    const screen = read('src/screens/PlayerScreen.tsx');
    expect(core).not.toContain("includes('.m3u8')");
    expect(screen).not.toContain("includes('.m3u8')");
  });

  it('direct playback and extracted sources are typed', () => {
    const screen = read('src/screens/PlayerScreen.tsx');
    expect(screen).toContain('type: onDemandSourceType(directVideoUrl)');
    expect(screen).toContain('type: extractedSourceType(candidate.url, candidate)');
  });

  it('alternate type flips hls/progressive once, never for dash', () => {
    expect(alternateSourceType('m3u8')).toEqual({ type: undefined });
    expect(alternateSourceType(undefined)).toEqual({ type: 'm3u8' });
    expect(alternateSourceType('mpd')).toBeNull();
  });
});

describe('probe threads content-type/container', () => {
  afterEach(() => {
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  it('extensionless file probe reports video/mp4 + progressive', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 206,
      headers: { get: () => 'video/mp4' },
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/play/abc123', {}),
    ).resolves.toMatchObject({
      status: 'ok',
      stage: 'file',
      contentType: 'video/mp4',
      container: 'progressive',
    });
  });

  it('verified playlist body reports hls even as octet-stream', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/seg0.ts')) {
        return { ok: true, status: 206, body: { cancel: async () => {} } };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/octet-stream' },
        text: async () => '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n',
      };
    }) as unknown as typeof fetch;
    // Extensionless URL serving a playlist: content-type says nothing, so
    // the probe treats it as a file — container stays honestly null.
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/play/abc123', {}),
    ).resolves.toMatchObject({ status: 'ok', container: null });
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/master.m3u8', {}),
    ).resolves.toMatchObject({
      status: 'ok',
      contentType: 'application/octet-stream',
      container: 'hls',
    });
  });
});

const make = (
  over: Partial<RankableSource> & Pick<RankableSource, 'id' | 'extractor'>,
): RankableSource => ({ kind: 'hls', uri: '', subtitles: [], ...over });

describe('codec-aware ranking', () => {
  it('extensionless unknown ranks below known HLS on format', () => {
    const known = make({
      id: 'known',
      extractor: 'vidrock',
      uri: 'https://a.example/master.m3u8',
    });
    const unknown = make({
      id: 'unknown',
      extractor: 'vidrock',
      uri: 'https://a.example/play/abc123',
      kind: 'file',
    });
    const ranked = rankSources([unknown, known]);
    expect(ranked[0].source.id).toBe('known');
    expect(ranked.find((r) => r.source.id === 'unknown')!.score.format.container).toBe(
      'unknown',
    );
  });

  it('mkv earns extra caution versus mp4', () => {
    const mp4 = make({
      id: 'mp4',
      extractor: 'vidrock',
      kind: 'file',
      uri: 'https://a.example/movie.mp4',
    });
    const mkv = make({
      id: 'mkv',
      extractor: 'vidrock',
      kind: 'file',
      uri: 'https://a.example/movie.mkv',
    });
    const ranked = rankSources([mkv, mp4]);
    expect(ranked[0].source.id).toBe('mp4');
    expect(ranked[0].score.format.points).toBeGreaterThan(
      ranked[1].score.format.points,
    );
  });

  it('x265/10bit/DTS claims are penalised, x264/AAC bonused, bounded', () => {
    const heavy = codecSignalForSource({ name: '1080p x265 10bit DTS' });
    expect(heavy.tags).toEqual(expect.arrayContaining(['x265', '10bit', 'dts']));
    expect(heavy.points).toBe(-25);
    const light = codecSignalForSource({ quality: '720p x264 AAC' });
    expect(light.points).toBe(12);
    const ac3 = codecSignalForSource({ name: 'HEVC AC3' });
    expect(ac3.points).toBeLessThan(0);

    const x264 = make({
      id: 'x264',
      extractor: 'vidrock',
      name: '1080p x264 AAC',
      uri: 'https://a.example/a.m3u8',
    });
    const x265 = make({
      id: 'x265',
      extractor: 'vidrock',
      name: '1080p x265 10bit DTS',
      uri: 'https://a.example/b.m3u8',
    });
    expect(rankSources([x265, x264])[0].source.id).toBe('x264');
  });

  it('last-successful extractor/host boosts, wrong host does not', () => {
    const worked = make({
      id: 'worked',
      extractor: 'vidrock',
      uri: 'https://good.example/master.m3u8',
    });
    const other = make({
      id: 'other',
      extractor: 'flixquest',
      uri: 'https://other.example/master.m3u8',
    });
    const ranked = rankSources([other, worked], {
      lastSuccessful: { extractor: 'vidrock', host: 'good.example' },
    });
    expect(ranked[0].source.id).toBe('worked');
    expect(ranked[0].score.history.points).toBeGreaterThan(0);

    const wrongHost = rankSources([worked], {
      lastSuccessful: { extractor: 'vidrock', host: 'elsewhere.example' },
    });
    expect(wrongHost[0].score.history.points).toBe(0);
  });

  it('history boost stays below a verified preferred language', () => {
    const hindi = make({
      id: 'hindi',
      extractor: 'tooniboy',
      language: 'Hindi',
      extractUrl: 'https://tooniboy.example/search',
    });
    const englishWorked = make({
      id: 'english',
      extractor: 'vidrock',
      language: 'English',
      uri: 'https://good.example/master.m3u8',
      subtitles: [{ label: 'English', file: 'https://good.example/en.vtt' }],
    });
    const ranked = rankSources([englishWorked, hindi], {
      preferredAudioLanguages: ['hi', 'en'],
      verifiedSourceIds: ['hindi'],
      lastSuccessful: { extractor: 'vidrock', host: 'good.example' },
    });
    expect(ranked[0].source.id).toBe('hindi');
  });
});

describe('variantScore codec gating', () => {
  const variant = (over: Partial<Variant>): Variant => ({
    uri: 'https://a.example/v.m3u8',
    width: 1920,
    height: 1080,
    bandwidth: 4_000_000,
    label: '1080p',
    ...over,
  });

  it('AVC+AAC beats HEVC Main10 and Dolby Vision within a band', () => {
    const avc = variantScore(variant({ codecs: 'avc1.640028,mp4a.40.2' }));
    const main10 = variantScore(variant({ codecs: 'hev1.2.4.L153,mp4a.40.2' }));
    const dv = variantScore(variant({ codecs: 'dvh1.05.06,mp4a.40.2' }));
    expect(avc).toBeGreaterThan(main10);
    expect(avc).toBeGreaterThan(dv);
    expect(main10).toBeGreaterThan(dv);
  });

  it('mp4a audio is preferred over ac-3/ec-3/dts', () => {
    const aac = variantScore(variant({ codecs: 'avc1.640028,mp4a.40.2' }));
    const ac3 = variantScore(variant({ codecs: 'avc1.640028,ac-3' }));
    const dts = variantScore(variant({ codecs: 'avc1.640028,dtsc' }));
    expect(aac).toBeGreaterThan(ac3);
    expect(ac3).toBeGreaterThan(dts);
  });

  it('resolution band still dominates codec', () => {
    const hevc1080 = variantScore(variant({ codecs: 'hev1.2.4.L153,mp4a.40.2' }));
    const avc480 = variantScore(
      variant({ height: 480, width: 854, codecs: 'avc1.640028,mp4a.40.2' }),
    );
    expect(hevc1080).toBeGreaterThan(avc480);
  });
});

describe('source memory (same-series last success)', () => {
  it('round-trips, sanitises host, and keys by series not episode', () => {
    let store = setTitleSourceMemory({}, 'tv', 1399, {
      serverId: 'streamflix',
      extractor: 'vidrock',
      host: 'Good.Example',
    }, 1_000);
    store = parseSourceMemoryStore(serializeSourceMemoryStore(store));
    expect(getTitleSourceMemory(store, 'tv', 1399)).toMatchObject({
      serverId: 'streamflix',
      extractor: 'vidrock',
      host: 'good.example',
    });
    // A host with a path/port/token shape is dropped, not stored.
    const dirty = setTitleSourceMemory({}, 'tv', 1, {
      serverId: 'streamflix',
      extractor: 'vidrock',
      host: 'evil.example/path?token=x',
    });
    expect(getTitleSourceMemory(dirty, 'tv', 1)?.host).toBeNull();
    expect(parseSourceMemoryStore('not json')).toEqual({});
    expect(
      setTitleSourceMemory({}, 'tv', 1, { serverId: '' }),
    ).toEqual({});
  });

  it('PlayerScreen starts next episode on remembered server unless explicit pick', () => {
    const screen = read('src/screens/PlayerScreen.tsx');
    expect(screen).toContain('explicitServerPickRef.current = true');
    expect(screen).toContain('getTitleSourceMemory(');
    expect(screen).toContain('setTitleSourceMemory(');
    expect(screen).toContain('lastSuccessful: getTitleSourceMemory(');
  });
});

describe('diagnostics include format/codec/source-type, redacted', () => {
  it('formats the new fields and never leaks the URI', () => {
    const log = createPlaybackAttemptLog(0);
    log.record(
      {
        server: 'Streamflix',
        extractor: 'vidrock',
        uri: 'https://cdn.example/play/abc?token=secret',
        probeStatus: 'ok',
        probeStage: 'file',
        format: 'progressive',
        codec: 'x265+10bit',
        sourceType: 'progressive',
        outcome: 'mount',
        detail: 'seek-recovery kind=io target=600s',
      },
      1_000,
    );
    const text = formatPlaybackDiagnostics({ title: 'Test' }, log.entries());
    expect(text).toContain('host=cdn.example');
    expect(text).toContain('format=progressive');
    expect(text).toContain('codec=x265+10bit');
    expect(text).toContain('type=progressive');
    expect(text).toContain('seek-recovery kind=io');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('/play/abc');
  });
});
