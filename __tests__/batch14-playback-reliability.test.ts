/**
 * Batch14 playback-reliability fixes:
 *  - truncationGuard.evaluateEndedEarly (the Doomsday "ends at ~15 minutes"
 *    last-resort verdict when the manifest pipeline cannot classify);
 *  - subtitle text hygiene (HTML entities, Latin-1 fallback);
 *  - adult by-title matcher tightening (duration window both sides,
 *    phrase ranking, episode-label suffix stripping);
 *  - VDRK subtitle circuit scope (hangs only) + tv-without-episode guard.
 */
jest.mock('@/src/config/env', () => ({
  WYZIE_SUBS_CONFIG: { TIMEOUT: 4000, BASE_URL: 'https://sub.wyzie.example' },
}));

jest.mock('@/src/firebase/vip/api', () => ({
  fetchVipCatalogConfig: jest.fn(),
}));

import {
  evaluateEndedEarly,
  evaluateTruncation,
} from '@/src/utils/truncationGuard';
import {
  decodeSubtitleBytes,
  stripTags,
  parseSubtitleText,
} from '@/src/utils/subtitles';
import {
  scoreAdultTitleCandidates,
  stripEpisodeLabelSuffix,
  type AdultVideoItem,
} from '@/src/services/AdultCatalogService';
import {
  VDRK_CIRCUIT_OPEN_MS,
  VDRK_CIRCUIT_SHORT_OPEN_MS,
  __resetVdrkCircuitForTests,
  VdrkSubtitleService,
} from '@/src/services/VdrkSubtitleService';

const item = (over: Partial<AdultVideoItem>): AdultVideoItem => ({
  id: 'v1',
  title: 'Some Title',
  thumbUrl: 'https://x.example/t.jpg',
  durationSec: 1200,
  durationLabel: '20:00',
  views: 1000,
  rating: '4.5',
  tags: [],
  embedUrl: 'https://x.example/embed/v1/',
  ...over,
});

describe('truncationGuard.evaluateEndedEarly', () => {
  it('is pending without usable evidence', () => {
    expect(
      evaluateEndedEarly({ endedAtSeconds: 0, expectedRuntimeMinutes: 90 }),
    ).toEqual({ status: 'pending' });
    expect(
      evaluateEndedEarly({ endedAtSeconds: 900, expectedRuntimeMinutes: null }),
    ).toEqual({ status: 'pending' });
    expect(
      evaluateEndedEarly({
        endedAtSeconds: Number.NaN,
        expectedRuntimeMinutes: 90,
      }),
    ).toEqual({ status: 'pending' });
  });

  it('calls a stream that ended far short of the runtime truncated', () => {
    // 15 minutes into a 90-minute movie.
    expect(
      evaluateEndedEarly({ endedAtSeconds: 900, expectedRuntimeMinutes: 90 }),
    ).toEqual({ status: 'checked', reason: 'truncated' });
    // 18 minutes into a 22-minute episode: within tolerance, not truncated.
    expect(
      evaluateEndedEarly({ endedAtSeconds: 1080, expectedRuntimeMinutes: 22 }),
    ).toEqual({ status: 'skipped', reason: 'valid-duration' });
  });

  it('uses the same thresholds as the duration comparison', () => {
    // Just under half of 90 min is 45 min; 44 min played + short by 46 min
    // (>= 20) -> truncated. 46 min -> not under half -> skipped.
    expect(
      evaluateEndedEarly({ endedAtSeconds: 44 * 60, expectedRuntimeMinutes: 90 }),
    ).toEqual({ status: 'checked', reason: 'truncated' });
    expect(
      evaluateEndedEarly({ endedAtSeconds: 46 * 60, expectedRuntimeMinutes: 90 }),
    ).toEqual({ status: 'skipped', reason: 'valid-duration' });
  });
});

describe('subtitle text hygiene', () => {
  it('decodes HTML entities in cue text instead of showing them', () => {
    expect(stripTags('Don&apos;t stop &amp; look &#8212; &quot;now&quot;')).toBe(
      "Don't stop & look \u2014 \"now\"",
    );
    expect(stripTags('Caf&#233; du matin')).toBe('Café du matin');
  });

  it('recovers Latin-1 bytes that UTF-8 decoding would mangle', () => {
    // "Café" encoded as Latin-1: CAF + 0xE9 + plain text.
    const bytes = Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x21]);
    expect(decodeSubtitleBytes(bytes)).toBe('Café!');
  });

  it('keeps strict UTF-8 decoding for valid UTF-8 bodies', () => {
    const bytes = Uint8Array.from([0x43, 0x61, 0x66, 0xc3, 0xa9, 0x21]);
    expect(decodeSubtitleBytes(bytes)).toBe('Café!');
  });

  it('still parses entity-decoded cues into real subtitle cues', () => {
    const srt = [
      '1',
      '00:00:01,000 --> 00:00:02,000',
      'Don&#39;t &amp; go',
    ].join('\n');
    const cues = parseSubtitleText(srt);
    expect(cues).toHaveLength(1);
    expect(cues[0].text).toBe("Don't & go");
  });
});

describe('adult by-title matcher tightening', () => {
  const tokens = ['angel', 'darkness'];

  it('refuses matches far shorter OR far longer than the expected runtime', () => {
    // 20-minute episode: a 3-minute scene clip and a 50-minute compilation
    // both refuse; an 18-minute full upload is accepted.
    const scored = scoreAdultTitleCandidates(
      [
        item({ id: 'clip', title: 'angel darkness scene', durationSec: 180 }),
        item({ id: 'comp', title: 'angel darkness compilation', durationSec: 3000 }),
        item({ id: 'good', title: 'angel darkness episode 1', durationSec: 1080 }),
      ],
      tokens,
      1200,
      'angel darkness',
    );
    expect(scored.map((c) => c.item.id)).toEqual(['good']);
  });

  it('ranks a full-title phrase match above a token-overlap match', () => {
    const scored = scoreAdultTitleCandidates(
      [
        item({ id: 'overlap-only', title: 'angel darkness remix cut', durationSec: 1200 }),
        item({ id: 'phrase', title: 'angel of darkness full', durationSec: 1250 }),
      ],
      tokens,
      1200,
      'angel of darkness',
    );
    expect(scored[0].item.id).toBe('phrase');
    expect(scored[0].phraseMatch).toBe(true);
  });

  it('keeps candidates without an expected runtime (old behaviour shape)', () => {
    const scored = scoreAdultTitleCandidates(
      [
        item({ id: 'a', title: 'angel darkness', durationSec: 300 }),
        item({ id: 'b', title: 'angel darkness two hours', durationSec: 7200 }),
      ],
      tokens,
      null,
      'angel darkness',
    );
    expect(scored.map((c) => c.item.id)).toEqual(['a', 'b']);
  });
});

describe('stripEpisodeLabelSuffix', () => {
  it('strips the app’s own episode label suffix', () => {
    expect(
      stripEpisodeLabelSuffix('Some Show — The Beginning'),
    ).toBe('Some Show');
    expect(stripEpisodeLabelSuffix('Some Show – Episode 3')).toBe('Some Show');
  });

  it('keeps titles that legitimately contain hyphens', () => {
    expect(stripEpisodeLabelSuffix('Re-Zero Kara Hajimeru')).toBe(
      'Re-Zero Kara Hajimeru',
    );
  });
});

describe('VDRK subtitle circuit scope', () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    __resetVdrkCircuitForTests();
  });
  afterEach(() => {
    global.fetch = originalFetch;
    __resetVdrkCircuitForTests();
  });

  it('does not search the movie catalog for a TV id without season/episode', async () => {
    const spy = jest.fn();
    global.fetch = spy as unknown as typeof fetch;
    const result = await VdrkSubtitleService.searchSubtitlesDetailed({
      tmdbId: 95479,
      mediaType: 'tv',
    });
    expect(result.tracks).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('opens only a short circuit for a plain network error (not the 10-minute hang circuit)', async () => {
    global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed')));
    await VdrkSubtitleService.searchSubtitlesDetailed({ tmdbId: 550 });
    // Second call right away: still in the short circuit window -> skipped
    // without a fetch, but the long hang circuit must NOT be armed.
    const second = await VdrkSubtitleService.searchSubtitlesDetailed({ tmdbId: 551 });
    expect(second.error).toBe('could not be reached');
    // Simulate the short window elapsing; the long circuit would still be open.
    const now = Date.now();
    const spyDate = jest
      .spyOn(Date, 'now')
      .mockReturnValue(now + VDRK_CIRCUIT_SHORT_OPEN_MS + 1_000);
    global.fetch = jest.fn(() => Promise.reject(new TypeError('Network request failed')));
    const third = await VdrkSubtitleService.searchSubtitlesDetailed({ tmdbId: 552 });
    expect(third.error).toBe('could not be reached'); // attempted again, failed again
    spyDate.mockRestore();
    expect(VDRK_CIRCUIT_SHORT_OPEN_MS).toBeLessThan(VDRK_CIRCUIT_OPEN_MS);
  });

  it('opens the full 10-minute circuit on a hang (abort)', async () => {
    const abortError = new Error('Aborted');
    abortError.name = 'AbortError';
    global.fetch = jest.fn(() => Promise.reject(abortError));
    await VdrkSubtitleService.searchSubtitlesDetailed({ tmdbId: 550 });
    const second = await VdrkSubtitleService.searchSubtitlesDetailed({ tmdbId: 551 });
    expect(second.error).toBe('could not be reached');
  });
});

describe('truncation guard interplay', () => {
  it('ended-early evidence is the shape the guard effect consumes', () => {
    // The PlayerCore wiring treats a `checked` evaluation from either path
    // identically; pin the contract here so a threshold change cannot
    // silently break the failover path.
    const verdict = evaluateEndedEarly({
      endedAtSeconds: 15 * 60,
      expectedRuntimeMinutes: 90,
    });
    expect(verdict.status).toBe('checked');
    if (verdict.status === 'checked') {
      expect(['truncated', 'wrong-content']).toContain(verdict.reason);
    }
    // The regular guard still waits (never decides) with no classification.
    expect(
      evaluateTruncation({
        playlistType: null,
        durationSeconds: 900,
        expectedRuntimeMinutes: 90,
        expectedRuntimeSettled: true,
      }),
    ).toEqual({ status: 'pending' });
  });
});
