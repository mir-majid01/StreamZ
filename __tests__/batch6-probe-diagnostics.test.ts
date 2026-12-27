import { StreamflixService } from '@/src/services/StreamflixService';
import {
  createPlaybackAttemptLog,
  formatPlaybackDiagnostics,
} from '@/src/utils/playbackDiagnostics';
import { selectProbeFallback } from '@/src/utils/sourceResolution';

const playlist = (url: string, body: string, status = 200) => ({
  ok: true,
  status,
  url,
  headers: { get: () => 'application/vnd.apple.mpegurl' },
  text: async () => body,
  body: { cancel: async () => {} },
});

describe('batch6 probe classification', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('segment 403/405 is uncertain with stage/http/host, never dead', async () => {
    for (const code of [403, 405]) {
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/master.m3u8'))
          return playlist(url, '#EXTM3U\nvariant.m3u8\n');
        if (url.endsWith('/variant.m3u8'))
          return playlist(url, '#EXTM3U\n#EXTINF:6,\nhttps://seg.example/s0.ts?token=secret\n');
        return { ok: false, status: code, body: { cancel: async () => {} } };
      }) as unknown as typeof fetch;
      await expect(
        StreamflixService.probeStreamUrl('https://cdn.example/master.m3u8', {}),
      ).resolves.toEqual({
        status: 'uncertain',
        stage: 'segment',
        httpStatus: code,
        host: 'seg.example',
        // Batch 7: probe-observed container evidence is threaded through
        // for player typing instead of being discarded.
        contentType: 'application/vnd.apple.mpegurl',
        container: 'hls',
        // Batch 13C: no segment body was read, so throughput is unknown.
        throughputKbps: null,
      });
    }
  });

  it('child playlist 403 is uncertain at child stage', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/master.m3u8'))
        return playlist(url, '#EXTM3U\nvariant.m3u8\n');
      return { ok: false, status: 403, body: { cancel: async () => {} } };
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/master.m3u8', {}),
    ).resolves.toMatchObject({ status: 'uncertain', stage: 'child', httpStatus: 403 });
  });

  it('segment timeout/abort is timeout, not dead', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/master.m3u8'))
        return playlist(url, '#EXTM3U\nvariant.m3u8\n');
      if (url.endsWith('/variant.m3u8'))
        return playlist(url, '#EXTM3U\n#EXTINF:6,\nseg0.ts\n');
      // Segment hangs until the probe deadline aborts it.
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/master.m3u8', {}, undefined, 60),
    ).resolves.toMatchObject({ status: 'timeout', stage: 'segment', httpStatus: null });
  });

  it('truncated child playlist (206, segment line cut) is uncertain and playlists use 64KB Range', async () => {
    const ranges: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      ranges.push(String((init?.headers as Record<string, string>)?.Range));
      if (url.endsWith('/master.m3u8'))
        return playlist(url, '#EXTM3U\nvariant.m3u8\n', 206);
      // Child body cut mid signed-URL: no trailing newline on the segment line.
      return playlist(
        url,
        '#EXTM3U\n#EXTINF:6,\nhttps://seg.example/s0.ts?sig=abcdef',
        206,
      );
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/master.m3u8', {}),
    ).resolves.toMatchObject({ status: 'uncertain', stage: 'child' });
    expect(ranges).toEqual(['bytes=0-65535', 'bytes=0-65535']);
  });

  it('child playlist with no segment line is uncertain, not ok', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/master.m3u8'))
        return playlist(url, '#EXTM3U\nvariant.m3u8\n');
      return playlist(url, '#EXTM3U\n#EXT-X-TARGETDURATION:6\n');
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/master.m3u8', {}),
    ).resolves.toMatchObject({ status: 'uncertain', stage: 'child' });
  });
});

describe('batch6 all-dead fallback selection', () => {
  it('mounts best-ranked dead when nothing better exists; uncertain/timeout by rank, not completion', () => {
    const ranked = ['a', 'b', 'c', 'd'];
    const statuses: Record<string, 'uncertain' | 'timeout' | 'dead'> = {
      a: 'dead',
      b: 'dead',
      c: 'dead',
      d: 'dead',
    };
    expect(selectProbeFallback(ranked, (id) => statuses[id])).toBe('a');
    statuses.d = 'uncertain';
    statuses.c = 'timeout';
    expect(selectProbeFallback(ranked, (id) => statuses[id])).toBe('d');
    statuses.b = 'uncertain';
    expect(selectProbeFallback(ranked, (id) => statuses[id])).toBe('b');
    expect(selectProbeFallback(ranked, () => undefined)).toBeNull();
  });
});

describe('batch6 playback diagnostics redaction', () => {
  it('never leaks uri path/query, headers or tokens; host only', () => {
    const log = createPlaybackAttemptLog(1000);
    log.record(
      {
        server: 'Streamflix',
        extractor: 'tooniboy',
        sourceName: 'Hindi https://evil.example/x?token=abc',
        uri: 'https://cdn.example/path/master.m3u8?sig=SUPERSECRET&token=abc',
        probeStatus: 'uncertain',
        probeStage: 'segment',
        httpStatus: 403,
        outcome: 'probe',
        durationMs: 123,
        detail: 'Authorization: Bearer abc.def.ghi cookie=session123',
      },
      2500,
    );
    const text = formatPlaybackDiagnostics(
      { title: 'Doraemon', mediaType: 'tv', season: 2, episode: 5, isAnime: true },
      log.entries(),
    );
    expect(text).toContain('host=cdn.example');
    expect(text).toContain('probe=uncertain@segment http=403');
    expect(text).toContain('#1 +1.5s');
    expect(text).not.toContain('SUPERSECRET');
    expect(text).not.toContain('master.m3u8');
    expect(text).not.toContain('/path/');
    expect(text).not.toContain('abc.def.ghi');
    expect(text).not.toContain('session123');
    expect(text).not.toContain('evil.example');
    expect(text.split('\n').length).toBeGreaterThan(3);
  });
});
