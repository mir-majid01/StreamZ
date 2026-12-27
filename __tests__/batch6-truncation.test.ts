import * as fs from 'fs';
import * as path from 'path';
import { evaluateTruncation } from '@/src/utils/truncationGuard';
import {
  clearPlaylistCache,
  fetchHlsMasterInfo,
} from '@/src/utils/hlsVariants';

const base = {
  playlistType: 'VOD' as const,
  durationSeconds: 20 * 60, // native says 20 min
  expectedRuntimeMinutes: 152, // title is ~152 min (Doomsday case)
  expectedRuntimeSettled: true,
};

describe('batch6 truncation corroboration', () => {
  it('playlist summing to ~expected refutes provisional native duration (pending, no switch)', () => {
    expect(
      evaluateTruncation({ ...base, playlistDurationSeconds: 150 * 60 }),
    ).toEqual({ status: 'pending' });
  });

  it('playlist corroborating shortness still rejects', () => {
    expect(
      evaluateTruncation({ ...base, playlistDurationSeconds: 21 * 60 }),
    ).toEqual({ status: 'checked', reason: 'truncated' });
  });

  it('unknown playlist duration waits instead of rejecting on native alone', () => {
    expect(evaluateTruncation({ ...base, playlistDurationSeconds: null })).toEqual(
      { status: 'pending' },
    );
    expect(evaluateTruncation({ ...base, playlistDurationSeconds: 0 })).toEqual({
      status: 'pending',
    });
  });

  it('legacy caller without playlist info keeps old verdict', () => {
    expect(evaluateTruncation(base)).toEqual({
      status: 'checked',
      reason: 'truncated',
    });
  });

  it('full-length native duration is valid regardless of playlist sum', () => {
    expect(
      evaluateTruncation({
        ...base,
        durationSeconds: 152 * 60,
        playlistDurationSeconds: 20 * 60,
      }),
    ).toEqual({ status: 'checked', reason: 'valid-duration' });
  });
});

describe('batch6 hls classification carries totalDuration', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    clearPlaylistCache();
  });

  it('master classification returns median child EXTINF sum', async () => {
    const media = (mins: number) =>
      `#EXTM3U\n#EXTINF:${mins * 60},\nseg.ts\n#EXT-X-ENDLIST\n`;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.endsWith('/master.m3u8')
        ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv720.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nv1080.m3u8\n'
        : url.includes('v720')
          ? media(20)
          : media(150);
      return {
        ok: true,
        status: 200,
        url,
        headers: { get: () => 'application/vnd.apple.mpegurl' },
        text: async () => body,
      };
    }) as unknown as typeof fetch;
    const info = await fetchHlsMasterInfo(
      'https://cdn.example/master.m3u8',
      undefined,
      5000,
      { classifyFromChildren: true },
    );
    expect(info.playlistType).toBe('VOD');
    // Median (upper) of [1200, 9000].
    expect(info.playlistDurationSeconds).toBe(9000);
  });

  it('PlayerCore does not consume one-shot on skipped; cap only on switch', () => {
    const core = fs.readFileSync(
      path.join(process.cwd(), 'src/components/player/PlayerCore.tsx'),
      'utf8',
    );
    const skippedAt = core.indexOf("if (evaluation.status === 'skipped')");
    const decidedAt = core.indexOf(
      'decidedTruncationIdentityRef.current = playbackIdentityKey;',
      skippedAt,
    );
    // The decided assignment sits after the skipped block (checked only).
    expect(core.slice(skippedAt, decidedAt)).toContain('reportedSkippedTruncationRef');
    // Playlist-less progressive media passes `undefined` (native container
    // duration is the whole story); playlist-backed media passes the probed
    // sum, and probed-but-unknown stays `null` (wait for corroboration).
    expect(core).toContain('playlistDurationSeconds: hlsClassification.hasPlaylist');
    expect(core).toContain(
      'hlsClassification.resolved\n          ? hlsClassification.totalDurationSeconds',
    );
    const screen = fs.readFileSync(
      path.join(process.cwd(), 'src/screens/PlayerScreen.tsx'),
      'utf8',
    );
    expect(screen).toContain('No switch happened, so the failover cap is not consumed');
    expect(screen).toContain('This copy looks incomplete');
  });
});
