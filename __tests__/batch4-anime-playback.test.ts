import * as fs from 'fs';
import * as path from 'path';
import { StreamflixService } from '@/src/services/StreamflixService';
import {
  mergePlaybackHeaders,
  playbackHeadersFor,
  hostOfUri,
} from '@/src/services/playbackHeaders';
import { budgetForExtractor } from '@/src/utils/sourceResolution';

describe('batch4 anime playback', () => {
  it('merges headers case-insensitively and always sets UA', () => {
    const merged = mergePlaybackHeaders(
      { Referer: 'https://a.example/', 'user-agent': 'UA1' },
      { referer: 'https://b.example/' },
    );
    expect(merged).toEqual({
      Referer: 'https://b.example/',
      'User-Agent': 'UA1',
    });
    expect(mergePlaybackHeaders({})['User-Agent']).toBeTruthy();
    expect(
      playbackHeadersFor({ resolver: 'flixquest', url: 'https://x.example' })[
        'User-Agent'
      ],
    ).toBeTruthy();
  });

  it('hostOfUri + tooniboy budget', () => {
    expect(hostOfUri('https://CDN.Example/a.m3u8')).toBe('cdn.example');
    expect(hostOfUri('')).toBeNull();
    // Batch14: Tooniboy's four sequential hops (3.2+3.6+3.6+3.6s) can
    // never finish inside the 5s first-contact budget, so it gets the
    // patient budget up front.
    expect(budgetForExtractor('tooniboy', 0, 12000)).toBe(12000);
    expect(budgetForExtractor('vidzee', 0, 12000)).toBe(5000);
  });

  it('probe is segment-deep: master+variant ok, segment dead => dead', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const playlist = (body: string) => ({
        ok: true,
        status: 200,
        url,
        headers: { get: () => 'application/vnd.apple.mpegurl' },
        text: async () => body,
        body: { cancel: async () => {} },
      });
      if (url.endsWith('/master.m3u8'))
        return playlist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nvariant.m3u8\n');
      if (url.endsWith('/variant.m3u8'))
        return playlist('#EXTM3U\n#EXTINF:6,\nhttps://dead.example/seg0.ts\n');
      // 404 on the segment hop: the variant points at a deleted segment —
      // definitive evidence, stays `dead`. (A 502/503 gateway blip is
      // `uncertain` since Batch14: a busy CDN must not be written off.)
      return { ok: false, status: 404, body: { cancel: async () => {} } };
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/master.m3u8', {}),
    ).resolves.toMatchObject({ status: 'dead' });
  });

  it('probe gateway blip (502) on the segment hop is uncertain, not dead', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const playlist = (body: string) => ({
        ok: true,
        status: 200,
        url,
        headers: { get: () => 'application/vnd.apple.mpegurl' },
        text: async () => body,
        body: { cancel: async () => {} },
      });
      if (url.endsWith('/master.m3u8'))
        return playlist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nvariant.m3u8\n');
      if (url.endsWith('/variant.m3u8'))
        return playlist('#EXTM3U\n#EXTINF:6,\nhttps://flaky.example/seg0.ts\n');
      return { ok: false, status: 502, body: { cancel: async () => {} } };
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/master.m3u8', {}),
    ).resolves.toMatchObject({ status: 'uncertain' });
  });

  it('probe segment-deep ok path still ok (movie regression)', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('.m3u8')) {
        const body = url.includes('master')
          ? '#EXTM3U\nvariant.m3u8\n'
          : '#EXTM3U\n#EXTINF:6,\nseg0.ts\n';
        return {
          ok: true,
          status: 200,
          url,
          headers: { get: () => 'application/vnd.apple.mpegurl' },
          text: async () => body,
          body: { cancel: async () => {} },
        };
      }
      return { ok: true, status: 206, body: { cancel: async () => {} } };
    }) as unknown as typeof fetch;
    await expect(
      StreamflixService.probeStreamUrl('https://cdn.example/master.m3u8', {}),
    ).resolves.toMatchObject({ status: 'ok' });
  });

  it('PlayerScreen guards: failover clears failed source, probes resolved', () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), 'src/screens/PlayerScreen.tsx'),
      'utf8',
    );
    // Batch 11B: seek-origin failover preserves the playing source.
    expect(src).toContain('clearSource: !preservePlayingFallback');
    expect(src).toContain('retainPlaying: opts?.clearSource ? false');
    expect(src).toContain('mergePlaybackHeaders(');
    // patient retry runs before uncertain-direct fallback
    expect(src.indexOf('owedAPatientTurn.slice')).toBeLessThan(
      src.indexOf('const directFallback = selectProbeFallback('),
    );
  });
});
