/**
 * Batch13 worker B: wrong-content duration sanity + subtitle provider
 * resilience (VDRK hang circuit breaker, Wyzie base-URL default).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assessDurationSanity,
  evaluateTruncation,
  WRONG_CONTENT_MAX_RATIO,
  WRONG_CONTENT_MIN_EXCESS_MINUTES,
} from '@/src/utils/truncationGuard';
import {
  __resetVdrkCircuitForTests,
  VdrkSubtitleService,
  VDRK_TIMEOUT_MS,
} from '@/src/services/VdrkSubtitleService';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('wrong-content duration sanity', () => {
  it('flags the Batch12 One Piece case: 65m stream, 24m episode', () => {
    expect(
      evaluateTruncation({
        playlistType: 'VOD',
        durationSeconds: 65 * 60,
        expectedRuntimeMinutes: 24,
        expectedRuntimeSettled: true,
        playlistDurationSeconds: 65 * 60,
      }),
    ).toEqual({ status: 'checked', reason: 'wrong-content' });
    expect(assessDurationSanity(65 * 60, 24)).toBe('too-long');
  });

  it('does not flag legitimate longer cuts or long specials', () => {
    // Extended cut: 150m of a 120m title.
    expect(assessDurationSanity(150 * 60, 120)).toBe('ok');
    // 45m special against a 24m series-average runtime: ratio high but
    // excess (21m) under the floor.
    expect(assessDurationSanity(45 * 60, 24)).toBe('ok');
    expect(
      evaluateTruncation({
        playlistType: 'VOD',
        durationSeconds: 150 * 60,
        expectedRuntimeMinutes: 120,
        expectedRuntimeSettled: true,
      }),
    ).toEqual({ status: 'checked', reason: 'valid-duration' });
  });

  it('waits when the playlist does not corroborate the long native duration', () => {
    const base = {
      playlistType: 'VOD' as const,
      durationSeconds: 65 * 60,
      expectedRuntimeMinutes: 24,
      expectedRuntimeSettled: true,
    };
    expect(evaluateTruncation({ ...base, playlistDurationSeconds: null })).toEqual({
      status: 'pending',
    });
    expect(
      evaluateTruncation({ ...base, playlistDurationSeconds: 24 * 60 }),
    ).toEqual({ status: 'pending' });
    // Legacy caller without playlist evidence still gets the verdict.
    expect(evaluateTruncation(base)).toEqual({
      status: 'checked',
      reason: 'wrong-content',
    });
  });

  it('never flags live/unknown/missing-runtime, and sanity is unknown-safe', () => {
    for (const playlistType of ['LIVE', 'UNKNOWN'] as const) {
      expect(
        evaluateTruncation({
          playlistType,
          durationSeconds: 65 * 60,
          expectedRuntimeMinutes: 24,
          expectedRuntimeSettled: true,
        }).status,
      ).toBe('skipped');
    }
    expect(assessDurationSanity(null, 24)).toBe('unknown');
    expect(assessDurationSanity(3600, null)).toBe('unknown');
    expect(assessDurationSanity(20 * 60, 120)).toBe('too-short');
    expect(WRONG_CONTENT_MAX_RATIO).toBe(1.8);
    expect(WRONG_CONTENT_MIN_EXCESS_MINUTES).toBe(25);
  });

  it('PlayerCore fails over for wrong-content with the reason attached', () => {
    const core = read('src/components/player/PlayerCore.tsx');
    expect(core).toContain("evaluation.reason === 'wrong-content'");
    const screen = read('src/screens/PlayerScreen.tsx');
    expect(screen).toContain('wrong title');
  });
});

describe('VDRK hang resilience', () => {
  afterEach(() => {
    __resetVdrkCircuitForTests();
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  it('uses a 4s timeout, not 10s', () => {
    expect(VDRK_TIMEOUT_MS).toBe(4000);
  });

  it('opens the circuit after a network failure and skips the next call', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new TypeError('Network request failed');
    }) as typeof fetch;
    await expect(
      VdrkSubtitleService.searchSubtitlesDetailed({ tmdbId: 550 }),
    ).resolves.toEqual({ tracks: [], error: 'could not be reached' });
    await expect(
      VdrkSubtitleService.searchSubtitlesDetailed({ tmdbId: 551 }),
    ).resolves.toEqual({ tracks: [], error: 'could not be reached' });
    expect(calls).toBe(1);
  });

  it('does not trip the circuit on an HTTP answer', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return { ok: false, status: 503, json: async () => ({}) };
    }) as unknown as typeof fetch;
    await VdrkSubtitleService.searchSubtitlesDetailed({ tmdbId: 550 });
    await VdrkSubtitleService.searchSubtitlesDetailed({ tmdbId: 551 });
    expect(calls).toBe(2);
  });
});

describe('subtitle pipeline wiring', () => {
  it('publishes provider results progressively, not behind allSettled', () => {
    const hook = read('src/hooks/useSubtitles.ts');
    expect(hook).not.toContain('await Promise.allSettled');
    expect(hook).toContain('Progressive merge');
  });

  it('Wyzie base URL defaults to the documented endpoint', () => {
    const env = read('src/config/env.ts');
    expect(env).toContain("'https://sub.wyzie.io'");
  });
});
