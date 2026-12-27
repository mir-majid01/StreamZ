/**
 * Regression tests for three QA fixes:
 *  1. ASS parser: drawing-mode (\p1) payloads are not caption text,
 *     Dialogue lines parse without an [Events] header, and Format field
 *     names are case-insensitive.
 *  2. Native subtitle cache filenames hash the full track id, so ids that
 *     share an 80-char prefix no longer collide.
 *  3. Download job ids include the normalized audio language, so Hindi and
 *     English downloads of the same title/quality are separate jobs, while
 *     jobs persisted under the old language-less id are still recognised.
 */

jest.mock('expo-file-system', () => {
  class MockDirectory {
    uri: string;
    exists = true;
    constructor(...parts: unknown[]) {
      this.uri = parts
        .map((p) =>
          typeof p === 'string' ? p : ((p as { uri: string }).uri ?? ''),
        )
        .join('/');
    }
    create(): void {}
  }
  class MockFile {
    uri: string;
    exists = false;
    constructor(...parts: unknown[]) {
      this.uri = parts
        .map((p) =>
          typeof p === 'string' ? p : ((p as { uri: string }).uri ?? ''),
        )
        .join('/');
    }
    create(): void {}
    delete(): void {}
    write(): void {}
  }
  return {
    Directory: MockDirectory,
    File: MockFile,
    Paths: { cache: 'file:///cache', document: { uri: 'file:///docs/' } },
  };
});

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
    removeItem: jest.fn(async () => undefined),
  },
}));

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

jest.mock('@kesha-antonov/react-native-background-downloader', () => ({
  getExistingDownloadTasks: jest.fn(async () => []),
}));

jest.mock('@/src/types', () => ({ getTitle: () => '' }));
jest.mock('@/src/utils/streamUrl', () => ({
  originOf: () => 'https://example.invalid',
}));
jest.mock('@/src/services/playbackHeaders', () => ({
  WEBVIEW_USER_AGENT: 'test-agent',
}));
jest.mock('@/src/services/StreamflixService', () => ({
  STREAMFLIX_PLAYBACK_HEADERS: {},
}));
jest.mock('@/src/utils/hlsVariants', () => ({
  buildLocalMasterPlaylist: jest.fn(),
  fetchHlsMasterInfo: jest.fn(),
  fetchMediaPlaylist: jest.fn(),
  isPreferredVariant: () => false,
  rewriteMediaPlaylist: jest.fn(),
  toAbsoluteFilePlaylist: jest.fn(),
}));
jest.mock('@/src/services/DownloadNotifier', () => ({
  clearJobNotificationDedupe: jest.fn(),
  computeDownloadPct: () => 0,
  dismissJobNotification: jest.fn(),
  ensureChannel: jest.fn(async () => undefined),
  publishJobNotification: jest.fn(),
}));
jest.mock('@/src/utils/apkIntegrity', () => ({
  startNativeDownloadKeepAlive: jest.fn(async () => false),
  stopNativeDownloadKeepAlive: jest.fn(async () => undefined),
}));
jest.mock('@/src/services/LocalDownloadServer', () => ({
  serveLocalHls: jest.fn(async () => ''),
  stopLocalHlsServer: jest.fn(async () => undefined),
}));
jest.mock('@/src/utils/downloadIntegrity', () => ({
  isCompleteMediaSegment: () => true,
  isPlausibleDownload: () => true,
  looksLikeErrorBody: () => false,
}));
jest.mock('@/src/services/WyzieService', () => ({ WyzieService: {} }));

import { parseSubtitleText, toWebVtt } from '@/src/utils/subtitles';
import { writeNativeVttCache } from '@/src/utils/nativeSubtitleCache';
import { DownloadService, jobIdFor } from '@/src/services/DownloadService';

const ASS_FORMAT =
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text';

describe('ASS drawing mode', () => {
  it('drops \\p1 drawing payloads instead of showing them as captions', () => {
    const ass = `[Events]\n${ASS_FORMAT}\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\p1}m 0 0 l 100 0 100 100 0 100{\\p0}\nDialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,{\\pos(10,10)\\p2}m 0 0 l 50 50{\\p0}Hello\nDialogue: 0,0:00:07.00,0:00:09.00,Default,,0,0,0,,Before {\\p1}m 0 0 l 10 10{\\p0} after\n`;
    expect(parseSubtitleText(ass)).toEqual([
      { start: 4, end: 6, text: 'Hello' },
      { start: 7, end: 9, text: 'Before after' },
    ]);
    expect(toWebVtt(ass)).not.toContain('m 0 0');
  });

  it('does not treat \\pbo (baseline offset) as drawing mode', () => {
    const ass = `[Events]\n${ASS_FORMAT}\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\pbo-10}Visible\n`;
    expect(parseSubtitleText(ass)).toEqual([
      { start: 1, end: 2, text: 'Visible' },
    ]);
  });
});

describe('ASS without [Events] and case-insensitive Format', () => {
  it('parses Dialogue lines with no section header at all', () => {
    const ass = `${ASS_FORMAT}\nDialogue: 0,0:00:01.50,0:00:02.50,Default,,0,0,0,,No header\n`;
    expect(parseSubtitleText(ass)).toEqual([
      { start: 1.5, end: 2.5, text: 'No header' },
    ]);
  });

  it('parses Dialogue after [Script Info] using the default layout', () => {
    const ass = `[Script Info]\nScriptType: v4.00+\n\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Default layout\n`;
    expect(parseSubtitleText(ass)).toEqual([
      { start: 1, end: 2, text: 'Default layout' },
    ]);
  });

  it('matches Format field names case-insensitively, in any order', () => {
    const ass = `[events]\nformat: layer, style, START, End, tExT\nDialogue: 0,Default,0:00:01.00,0:00:02.00,Hi, there\n`;
    expect(parseSubtitleText(ass)).toEqual([
      { start: 1, end: 2, text: 'Hi, there' },
    ]);
  });

  it('does not let the styles Format line clobber the event layout', () => {
    const ass = `[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour\nStyle: Default,Arial,20,&H00FFFFFF\n\n${ASS_FORMAT}\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Still parsed\n`;
    expect(parseSubtitleText(ass)).toEqual([
      { start: 1, end: 2, text: 'Still parsed' },
    ]);
  });
});

describe('native subtitle cache filenames', () => {
  const srt = '1\n00:00:01,000 --> 00:00:02,000\nHello\n';

  it('separates track ids that share an 80-char prefix', async () => {
    const prefix = 'a'.repeat(80);
    const hindi = await writeNativeVttCache(`${prefix}-hindi`, srt);
    const english = await writeNativeVttCache(`${prefix}-english`, srt);
    expect(hindi).not.toBe(english);
    expect(hindi.endsWith('.vtt')).toBe(true);
  });

  it('is deterministic for the same track id', async () => {
    const id = `${'b'.repeat(90)}-track`;
    await expect(writeNativeVttCache(id, srt)).resolves.toBe(
      await writeNativeVttCache(id, srt),
    );
  });

  it('separates ids differing only in sanitized-away characters', async () => {
    const slash = await writeNativeVttCache('track/a', srt);
    const colon = await writeNativeVttCache('track:a', srt);
    expect(slash).not.toBe(colon);
  });

  it('keeps the offset suffix distinct', async () => {
    const plain = await writeNativeVttCache('track-1', srt);
    const shifted = await writeNativeVttCache('track-1', srt, 1.5);
    expect(shifted).not.toBe(plain);
    expect(shifted).toContain('_op1500.vtt');
  });
});

describe('download job ids include the audio language', () => {
  const movie = { id: 42, media_type: 'movie' as const };

  it('gives Hindi and English jobs different ids', () => {
    expect(jobIdFor(movie, undefined, undefined, 720, 'hi')).toBe(
      'movie-42-q720-ahi',
    );
    expect(jobIdFor(movie, undefined, undefined, 720, 'en')).toBe(
      'movie-42-q720-aen',
    );
  });

  it('normalizes language labels so the same dub de-dupes', () => {
    const hindi = jobIdFor(movie, undefined, undefined, 720, 'hi');
    expect(jobIdFor(movie, undefined, undefined, 720, 'Hindi')).toBe(hindi);
    expect(jobIdFor(movie, undefined, undefined, 720, 'hin')).toBe(hindi);
    expect(jobIdFor(movie, undefined, undefined, 720, 'English')).toBe(
      jobIdFor(movie, undefined, undefined, 720, 'eng'),
    );
  });

  it('keeps the legacy id when no language is chosen', () => {
    expect(jobIdFor(movie, undefined, undefined, 720)).toBe('movie-42-q720');
    expect(jobIdFor(movie, undefined, undefined, 720, '')).toBe(
      'movie-42-q720',
    );
    expect(jobIdFor(movie, undefined, undefined, 720, 'und')).toBe(
      'movie-42-q720',
    );
  });

  it('separates languages the normalizer does not know', () => {
    const bengali = jobIdFor(movie, undefined, undefined, 720, 'Bengali');
    const punjabi = jobIdFor(movie, undefined, undefined, 720, 'Punjabi');
    expect(bengali).not.toBe(punjabi);
    expect(bengali).not.toBe('movie-42-q720');
  });

  it('keeps season/episode in TV job ids', () => {
    expect(
      jobIdFor({ id: 7, media_type: 'tv' }, 1, 3, 1080, 'hi'),
    ).toBe('tv-7-s1e3-q1080-ahi');
  });
});

describe('DownloadService language-aware lookup and enqueue', () => {
  const item = { id: 42, media_type: 'movie' } as never;
  const service = DownloadService as unknown as {
    jobs: Map<string, Record<string, unknown>>;
    cancelled: Set<string>;
    process: jest.Mock;
  };

  const seedJob = (overrides: Record<string, unknown>): void => {
    const job = {
      id: 'movie-42-q720',
      item: { id: 42, media_type: 'movie' },
      title: 'Movie',
      qualityHeight: 720,
      qualityLabel: '720p',
      status: 'completed',
      kind: 'hls',
      totalSegments: 0,
      completedSegments: 0,
      completedSegmentIndices: [],
      bytesWritten: 0,
      totalBytes: 0,
      localDir: 'file:///docs/downloads/movie-42-q720',
      headers: {},
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    };
    service.jobs.set(job.id as string, job);
  };

  const enqueue = (audioLanguage?: string) =>
    DownloadService.enqueue(item, {
      server: {
        id: 's1',
        name: 'Server',
        url: 'https://example.invalid',
      } as never,
      qualityHeight: 720,
      qualityLabel: '720p',
      title: 'Movie',
      audioLanguage,
    });

  beforeEach(() => {
    service.jobs.clear();
    service.cancelled.clear();
    service.process = jest.fn(async () => undefined);
    DownloadService.setResolver(
      jest.fn(async () => ({ videoUrl: 'https://example.invalid/v', isWebM: false })),
    );
  });

  it('getJobFor only matches the requested dub', () => {
    seedJob({ id: 'movie-42-q720-ahi', audioLanguage: 'Hindi' });
    seedJob({ id: 'movie-42-q720-aen', audioLanguage: 'en' });
    expect(
      DownloadService.getJobFor(item, undefined, undefined, 'hi')?.id,
    ).toBe('movie-42-q720-ahi');
    expect(
      DownloadService.getJobFor(item, undefined, undefined, 'English')?.id,
    ).toBe('movie-42-q720-aen');
    expect(
      DownloadService.getJobFor(item, undefined, undefined, 'fr'),
    ).toBeUndefined();
    // No language named: legacy any-language behaviour for existing callers.
    expect(DownloadService.getJobFor(item)?.id).toBe('movie-42-q720-ahi');
  });

  it('getJobFor does not claim a language-less job is Hindi', () => {
    seedJob({});
    expect(
      DownloadService.getJobFor(item, undefined, undefined, 'hi'),
    ).toBeUndefined();
    expect(DownloadService.getJobFor(item)?.id).toBe('movie-42-q720');
  });

  it('enqueues Hindi and English as separate jobs, de-duping repeats', async () => {
    const hindi = await enqueue('hi');
    const english = await enqueue('en');
    expect(hindi.id).toBe('movie-42-q720-ahi');
    expect(english.id).toBe('movie-42-q720-aen');
    expect(hindi.localDir).not.toBe(english.localDir);
    expect(service.jobs.size).toBe(2);

    const hindiAgain = await enqueue('Hindi');
    expect(hindiAgain.id).toBe(hindi.id);
    expect(service.jobs.size).toBe(2);
  });

  it('adopts a legacy language-less job for the same dub', async () => {
    seedJob({ audioLanguage: 'Hindi' });
    const job = await enqueue('hi');
    expect(job.id).toBe('movie-42-q720');
    expect(service.jobs.size).toBe(1);
  });

  it('does not adopt a legacy job for a different dub', async () => {
    seedJob({ audioLanguage: 'Hindi' });
    const job = await enqueue('en');
    expect(job.id).toBe('movie-42-q720-aen');
    expect(service.jobs.size).toBe(2);
  });

  it('does not adopt a legacy job with no recorded language', async () => {
    seedJob({});
    const job = await enqueue('hi');
    expect(job.id).toBe('movie-42-q720-ahi');
    expect(service.jobs.size).toBe(2);
  });
});
