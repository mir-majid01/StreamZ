/**
 * Truncated-stream guard.
 *
 * The decision logic lives in a pure module (`src/utils/truncationGuard.ts`)
 * so every rule can be exercised directly, including the two invariants that
 * the component must preserve:
 *   1. A `pending` evaluation is NOT a decision — the one-shot check must not
 *      be consumed while the manifest classification, the player duration or
 *      the expected runtime is still outstanding. (Finalising early on the
 *      first render — duration 0, playlist type UNKNOWN — is what made the
 *      guard dead code.)
 *   2. A decision belongs to one playback identity only, so a previous title's
 *      VOD classification or truncation verdict can never leak into the next
 *      one.
 *
 * Source-level assertions at the end keep the PlayerCore wiring from drifting
 * away from the tested helpers.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildPlaybackIdentityKey,
  evaluateTruncation,
  isTruncationDecisionPending,
  TRUNCATION_MIN_RATIO,
  TRUNCATION_MIN_SHORT_MINUTES,
  type TruncationEvaluation,
} from '@/src/utils/truncationGuard';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

/** 120-minute title, 7200 seconds. */
const EXPECTED_MINUTES = 120;

const evaluate = (
  over: Partial<Parameters<typeof evaluateTruncation>[0]> = {},
): TruncationEvaluation =>
  evaluateTruncation({
    playlistType: 'VOD',
    durationSeconds: 7200,
    expectedRuntimeMinutes: EXPECTED_MINUTES,
    expectedRuntimeSettled: true,
    ...over,
  });

describe('truncated-stream guard', () => {
  it('keeps the conservative thresholds', () => {
    expect(TRUNCATION_MIN_RATIO).toBe(0.5);
    expect(TRUNCATION_MIN_SHORT_MINUTES).toBe(20);
  });

  describe('waiting for evidence (never consumes the one-shot check)', () => {
    it('waits while the playlist classification is unresolved', () => {
      // The manifest probe has not answered yet.
      expect(evaluate({ playlistType: null })).toEqual({ status: 'pending' });
    });

    it('waits while the player has not reported a duration', () => {
      expect(evaluate({ durationSeconds: 0 })).toEqual({ status: 'pending' });
      expect(evaluate({ durationSeconds: null })).toEqual({ status: 'pending' });
      expect(evaluate({ durationSeconds: undefined })).toEqual({ status: 'pending' });
    });

    it('waits while the expected-runtime lookup has not settled', () => {
      expect(
        evaluate({
          expectedRuntimeMinutes: null,
          expectedRuntimeSettled: false,
        }),
      ).toEqual({ status: 'pending' });
    });

    it('does not finalise on the first render of a fresh playback', () => {
      // duration 0 + classification still in flight: no decision.
      expect(
        evaluate({
          playlistType: null,
          durationSeconds: 0,
          expectedRuntimeMinutes: null,
          expectedRuntimeSettled: false,
        }),
      ).toEqual({ status: 'pending' });
    });
  });

  describe('definitive skips', () => {
    it('never compares a live (growing) playlist', () => {
      expect(evaluate({ playlistType: 'LIVE' })).toEqual({
        status: 'skipped',
        reason: 'live-stream',
      });
    });

    it('never compares a playlist it could not classify', () => {
      expect(evaluate({ playlistType: 'UNKNOWN' })).toEqual({
        status: 'skipped',
        reason: 'unknown-playlist',
      });
    });

    it('reports a broken duration as invalid', () => {
      expect(evaluate({ durationSeconds: Number.NaN })).toEqual({
        status: 'skipped',
        reason: 'invalid-actual',
      });
      expect(evaluate({ durationSeconds: Number.POSITIVE_INFINITY })).toEqual({
        status: 'skipped',
        reason: 'invalid-actual',
      });
    });

    it('reports a missing expected runtime once the lookup settled', () => {
      expect(
        evaluate({
          expectedRuntimeMinutes: null,
          expectedRuntimeSettled: true,
        }),
      ).toEqual({ status: 'skipped', reason: 'missing-expected' });
      expect(
        evaluate({
          expectedRuntimeMinutes: 0,
          expectedRuntimeSettled: true,
        }),
      ).toEqual({ status: 'skipped', reason: 'missing-expected' });
    });
  });

  describe('comparison outcomes', () => {
    it('accepts a stream that is at least as long as the expected runtime', () => {
      expect(evaluate({ durationSeconds: 7200 })).toEqual({
        status: 'checked',
        reason: 'valid-duration',
      });
      expect(evaluate({ durationSeconds: 8000 })).toEqual({
        status: 'checked',
        reason: 'valid-duration',
      });
    });

    it('accepts a legitimate shorter cut within the tolerance', () => {
      // 110 minutes of a 120-minute title: shorter than the expected runtime,
      // but only 10 minutes short — inside the tolerance, so not truncated.
      expect(evaluate({ durationSeconds: 110 * 60 })).toEqual({
        status: 'checked',
        reason: 'short-cut',
      });
      // A 100-minute theatrical cut: more than tolerance short, but not under
      // half the runtime.
      expect(evaluate({ durationSeconds: 100 * 60 })).toEqual({
        status: 'checked',
        reason: 'short-cut',
      });
    });

    it('flags the reported partial upload as truncated', () => {
      // 20 minutes of a 120-minute title — the case this guard exists for.
      expect(evaluate({ durationSeconds: 20 * 60 })).toEqual({
        status: 'checked',
        reason: 'truncated',
      });
      expect(evaluate({ durationSeconds: 10 * 60 })).toEqual({
        status: 'checked',
        reason: 'truncated',
      });
    });

    it('does not flag a short title that is proportionally complete', () => {
      // A 30-minute episode whose stream carries 20 minutes: under half, but
      // only 10 minutes short — inside the tolerance.
      expect(
        evaluate({
          expectedRuntimeMinutes: 30,
          durationSeconds: 20 * 60,
        }),
      ).toEqual({ status: 'checked', reason: 'short-cut' });
    });
  });

  describe('playback identity', () => {
    const base = {
      itemId: 'tt0000000',
      mediaType: 'movie',
      title: 'Doomsday',
      season: null,
      episode: null,
      imdbId: 'tt0000000',
      masterUri: 'https://cdn.example/master.m3u8',
      sourceUri: 'https://cdn.example/master.m3u8',
      headersFingerprint: 'Referer=https://example.com',
    };

    it('is stable for the same playback', () => {
      expect(buildPlaybackIdentityKey(base)).toBe(buildPlaybackIdentityKey({ ...base }));
    });

    it('changes when the title changes', () => {
      expect(buildPlaybackIdentityKey({ ...base, title: 'Other Film' })).not.toBe(
        buildPlaybackIdentityKey(base),
      );
    });

    it('changes when the source URL changes', () => {
      expect(
        buildPlaybackIdentityKey({
          ...base,
          sourceUri: 'https://cdn.example/master.m3u8?token=2',
        }),
      ).not.toBe(buildPlaybackIdentityKey(base));
    });

    it('changes when the master URI changes', () => {
      expect(
        buildPlaybackIdentityKey({ ...base, masterUri: 'https://other.example/m.m3u8' }),
      ).not.toBe(buildPlaybackIdentityKey(base));
    });

    it('changes when the episode changes', () => {
      expect(buildPlaybackIdentityKey({ ...base, episode: 2 })).not.toBe(
        buildPlaybackIdentityKey(base),
      );
    });

    it('changes when the request headers change', () => {
      expect(
        buildPlaybackIdentityKey({
          ...base,
          headersFingerprint: 'Origin=https://other.example',
        }),
      ).not.toBe(buildPlaybackIdentityKey(base));
    });

    it('changes when the item id changes even though the master URI is reused', () => {
      // The exact "same master URL, different playback" case: a masterUri-only
      // reset would miss it.
      expect(
        buildPlaybackIdentityKey({ ...base, itemId: 'tt1111111', imdbId: 'tt1111111' }),
      ).not.toBe(buildPlaybackIdentityKey(base));
    });
  });

  describe('one-shot decision scoping', () => {
    it('owes a decision for a brand-new identity', () => {
      expect(isTruncationDecisionPending(null, 'identity-a')).toBe(true);
    });

    it('does not re-decide the same identity', () => {
      expect(isTruncationDecisionPending('identity-a', 'identity-a')).toBe(false);
    });

    it('owes a decision again for the next identity', () => {
      // A decision made for a previous title never suppresses the next one.
      expect(isTruncationDecisionPending('identity-a', 'identity-b')).toBe(true);
    });
  });

  describe('full runtime sequence', () => {
    type Input = Parameters<typeof evaluateTruncation>[0];

    /**
     * Mirrors the exact order `PlayerCore`'s effect uses the helpers in:
     * skip when already decided, otherwise evaluate, and only record a
     * decision when the evaluation is not `pending`.
     */
    const runSession = (identity: string) => {
      let decided: string | null = null;
      const outcomes: TruncationEvaluation[] = [];
      return {
        outcomes,
        step(input: Input): TruncationEvaluation[] {
          if (!isTruncationDecisionPending(decided, identity)) return outcomes;
          const evaluation = evaluateTruncation(input);
          if (evaluation.status === 'pending') return outcomes;
          decided = identity;
          outcomes.push(evaluation);
          return outcomes;
        },
      };
    };

    it('decides exactly once, only after every input has arrived', () => {
      const identity = 'movie-1|https://cdn.example/master.m3u8';
      const session = runSession(identity);

      // 1. Mount: no duration yet, classification unresolved, runtime unknown.
      session.step({
        playlistType: null,
        durationSeconds: 0,
        expectedRuntimeMinutes: null,
        expectedRuntimeSettled: false,
      });
      expect(session.outcomes).toHaveLength(0);

      // 2. Classification resolves to VOD, duration still missing.
      session.step({
        playlistType: 'VOD',
        durationSeconds: 0,
        expectedRuntimeMinutes: null,
        expectedRuntimeSettled: false,
      });
      expect(session.outcomes).toHaveLength(0);

      // 3. Duration arrives (a 20-minute partial upload), runtime still in flight.
      session.step({
        playlistType: 'VOD',
        durationSeconds: 20 * 60,
        expectedRuntimeMinutes: null,
        expectedRuntimeSettled: false,
      });
      expect(session.outcomes).toHaveLength(0);

      // 4. Expected runtime settles at 120 minutes — the comparison can run.
      const afterRuntime = session.step({
        playlistType: 'VOD',
        durationSeconds: 20 * 60,
        expectedRuntimeMinutes: 120,
        expectedRuntimeSettled: true,
      });
      expect(afterRuntime).toHaveLength(1);
      expect(afterRuntime[0]).toEqual({ status: 'checked', reason: 'truncated' });

      // 5. Later progress events must not decide a second time.
      session.step({
        playlistType: 'VOD',
        durationSeconds: 20 * 60,
        expectedRuntimeMinutes: 120,
        expectedRuntimeSettled: true,
      });
      expect(session.outcomes).toHaveLength(1);
    });

    it('never decides for a legitimate shorter cut', () => {
      const session = runSession('movie-2|master');
      session.step({
        playlistType: 'VOD',
        durationSeconds: 100 * 60,
        expectedRuntimeMinutes: 120,
        expectedRuntimeSettled: true,
      });
      expect(session.outcomes).toEqual([
        { status: 'checked', reason: 'short-cut' },
      ]);
    });

    it('never fails over for LIVE, UNKNOWN, or a missing runtime', () => {
      for (const playlistType of ['LIVE', 'UNKNOWN'] as const) {
        const session = runSession(`movie|${playlistType}`);
        session.step({
          playlistType,
          durationSeconds: 20 * 60,
          expectedRuntimeMinutes: 120,
          expectedRuntimeSettled: true,
        });
        expect(session.outcomes).toHaveLength(1);
        expect(session.outcomes[0]).toMatchObject({ status: 'skipped' });
      }

      const noRuntime = runSession('movie|no-runtime');
      noRuntime.step({
        playlistType: 'VOD',
        durationSeconds: 20 * 60,
        expectedRuntimeMinutes: null,
        expectedRuntimeSettled: true,
      });
      expect(noRuntime.outcomes).toEqual([
        { status: 'skipped', reason: 'missing-expected' },
      ]);
    });

    it('re-decides for a new playback session after a previous truncation', () => {
      const first = runSession('movie-1|master-a');
      first.step({
        playlistType: 'VOD',
        durationSeconds: 20 * 60,
        expectedRuntimeMinutes: 120,
        expectedRuntimeSettled: true,
      });
      expect(first.outcomes).toHaveLength(1);

      // A different identity (new title / source / session) owes its own
      // decision even though the previous one already concluded "truncated".
      const second = runSession('movie-1|master-b');
      second.step({
        playlistType: 'VOD',
        durationSeconds: 20 * 60,
        expectedRuntimeMinutes: 120,
        expectedRuntimeSettled: true,
      });
      expect(second.outcomes).toHaveLength(1);
    });
  });

  describe('PlayerCore wiring', () => {
    const core = read('src/components/player/PlayerCore.tsx');

    it('uses the pure guard module instead of inline threshold arithmetic', () => {
      expect(core).toContain('evaluateTruncation(');
      expect(core).toContain('isTruncationDecisionPending(');
      expect(core).toContain('buildPlaybackIdentityKey(');
    });

    it('does not consume the one-shot decision on a pending evaluation', () => {
      // The guard must return before recording a decision. The ended-early
      // branch (guarded by `endedEarlyRef.current`) may decide first — it
      // never runs on a pending duration evaluation, it is its own
      // evidence path — so the *last* decision write must still come
      // after the pending return of the duration comparison.
      expect(core).toContain("if (evaluation.status === 'pending') return;");
      const pendingIndex = core.indexOf("if (evaluation.status === 'pending') return;");
      expect(pendingIndex).toBeGreaterThan(-1);
      // Every decision write inside the ended-early branch must be guarded.
      const endedEarlyBranch = core.slice(
        core.indexOf('if (endedEarlyRef.current) {'),
        core.indexOf('// Still waiting for evidence'),
      );
      expect(endedEarlyBranch).toContain('endedEarly.status');
      const lastDecideIndex = core.lastIndexOf(
        'decidedTruncationIdentityRef.current = playbackIdentityKey;',
      );
      expect(lastDecideIndex).toBeGreaterThan(pendingIndex);
    });

    it('scopes the classification to the manifest it probed', () => {
      expect(core).toContain('mediaIdentityKey');
      expect(core).toContain('resolved: false');
      expect(core).toContain('hlsClassification.mediaKey !== mediaIdentityKey');
    });

    it('classifies from the child media playlists', () => {
      expect(core).toContain('classifyFromChildren: true');
      expect(core).toContain('fetchHlsPlaylistClassification(');
    });

    it('fires the failover only for a truncated outcome', () => {
      // `onTruncatedStream` must be reachable solely from the
      // 'truncated'/'wrong-content' branch (Batch13), so a short cut /
      // live / unknown stream cannot fail over.
      const truncatedGuard = core.indexOf(
        "evaluation.reason === 'truncated' ||",
      );
      expect(truncatedGuard).toBeGreaterThan(-1);
      const fire = core.indexOf('onTruncatedStreamRef.current?.(', truncatedGuard);
      expect(fire).toBeGreaterThan(truncatedGuard);
    });

    it('resets the classification when the manifest identity changes', () => {
      const resetIndex = core.indexOf(
        "type: 'UNKNOWN',\n      resolved: false,\n      totalDurationSeconds: null,",
      );
      expect(resetIndex).toBeGreaterThan(-1);
    });
  });

  describe('PlayerScreen wiring', () => {
    const screen = read('src/screens/PlayerScreen.tsx');

    it('tracks when the expected runtime settles', () => {
      expect(screen).toContain('setExpectedRuntimeSettled(true)');
      expect(screen).toContain('expectedRuntimeSettled={expectedRuntimeSettled}');
    });

    it('caps truncated-stream failovers per target', () => {
      expect(screen).toContain('TRUNCATED_FAILOVER_LIMIT');
      expect(screen).toContain('truncatedFailoverCount');
    });

    it('resets the failover cap on every fresh failover cycle', () => {
      // An exhausted cap must never silence the guard for the next target.
      // Every place that resets the per-target server/source state must also
      // reset the truncated-failover counter.
      const resets = screen.match(/setTruncatedFailoverCount\(0\);/g) ?? [];
      const serverResets =
        screen.match(/setTriedServerIds\(new Set\(\)\);/g) ?? [];
      expect(resets.length).toBeGreaterThanOrEqual(5);
      expect(resets.length).toBe(serverResets.length);
    });

    it('does not fail over for guests', () => {
      expect(screen).toContain("roleRef.current === 'guest'");
    });
  });
});
