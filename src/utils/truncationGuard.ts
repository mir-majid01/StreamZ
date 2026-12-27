/**
 * Pure decision logic for the truncated-stream guard.
 *
 * Everything that decides "is this stream truncated?" lives here, free of
 * React and native modules, so the rules can be unit-tested directly instead
 * of being asserted by reading component source. `PlayerCore` only wires the
 * inputs in and acts on the result.
 *
 * Two invariants the component must preserve:
 *   1. A `pending` evaluation is NOT a decision — the one-shot check must not
 *      be consumed while the manifest classification, the player duration or
 *      the expected runtime is still outstanding. Consuming it early is what
 *      made the guard silently dead: the first render (duration 0, type
 *      UNKNOWN) used to finalise the check before any evidence existed.
 *   2. A decision belongs to one playback identity only. A previous title's
 *      verdict must never suppress the next one.
 */

import type { HlsPlaylistType } from '@/src/utils/hlsVariants';

/** Machine-readable reason a truncation check produced. */
export type TruncationReason =
  /** The stream is at least as long as the expected runtime. */
  | 'valid-duration'
  /** The expected runtime could not be obtained, so no comparison was made. */
  | 'missing-expected'
  /** The player reported a broken (NaN/Infinite) duration. */
  | 'invalid-actual'
  /** The playlist is still growing — its duration is a sliding window. */
  | 'live-stream'
  /** The playlist could not be classified confidently. */
  | 'unknown-playlist'
  /** Shorter than expected, but within the conservative tolerance. */
  | 'short-cut'
  /** Dramatically shorter than expected — treated as a partial upload. */
  | 'truncated'
  /** Dramatically LONGER than expected — likely the wrong title/episode
   *  (Batch12 sweep: a 65-minute stream mounted for a 24-minute One Piece
   *  episode). A longer cut is legitimate; 1.8x+ is a different work. */
  | 'wrong-content';

/** A stream shorter than this fraction of the expected runtime is suspicious. */
export const TRUNCATION_MIN_RATIO = 0.5;
/** ...and only when it is at least this many minutes short. */
export const TRUNCATION_MIN_SHORT_MINUTES = 20;
/** A stream at least this multiple of the expected runtime is suspicious. */
export const WRONG_CONTENT_MAX_RATIO = 1.8;
/** ...and only when it is at least this many minutes longer, so a long
 *  special episode against a series-average runtime is not flagged. */
export const WRONG_CONTENT_MIN_EXCESS_MINUTES = 25;

export type DurationSanity = 'ok' | 'too-short' | 'too-long' | 'unknown';

/**
 * Pure duration sanity for probe/ranking callers that learn a candidate's
 * playlist duration before mounting: same thresholds as the guard, so a
 * pre-mount demotion and the post-mount failover can never disagree.
 * 'unknown' when either side is missing/invalid — never guess.
 */
export const assessDurationSanity = (
  actualSeconds: number | null | undefined,
  expectedRuntimeMinutes: number | null | undefined,
): DurationSanity => {
  if (
    actualSeconds == null || !Number.isFinite(actualSeconds) || actualSeconds <= 0 ||
    expectedRuntimeMinutes == null || !Number.isFinite(expectedRuntimeMinutes) ||
    expectedRuntimeMinutes <= 0
  ) return 'unknown';
  const expectedSeconds = expectedRuntimeMinutes * 60;
  if (
    actualSeconds < expectedSeconds * TRUNCATION_MIN_RATIO &&
    expectedSeconds - actualSeconds >= TRUNCATION_MIN_SHORT_MINUTES * 60
  ) return 'too-short';
  if (
    actualSeconds >= expectedSeconds * WRONG_CONTENT_MAX_RATIO &&
    actualSeconds - expectedSeconds >= WRONG_CONTENT_MIN_EXCESS_MINUTES * 60
  ) return 'too-long';
  return 'ok';
};

export interface TruncationEvaluationInput {
  /**
   * Playlist classification. `null` means "not resolved yet" — the guard must
   * wait instead of deciding, so a pending manifest probe can never consume
   * the one-shot check.
   */
  playlistType: HlsPlaylistType | null;
  /** Duration reported by the native player, in seconds. */
  durationSeconds: number | null | undefined;
  /** Expected runtime from TMDB (minutes), or null/undefined when unknown. */
  expectedRuntimeMinutes: number | null | undefined;
  /**
   * True once the expected-runtime lookup has settled — either it returned a
   * runtime or it failed. While false the guard waits, so a late TMDB answer
   * is never mistaken for "runtime unavailable".
   */
  expectedRuntimeSettled: boolean;
  /**
   * Sum of `#EXTINF` durations from the media playlist, when the caller
   * probed it. `undefined` = not provided (legacy callers); `null` =
   * probed but unknown. When provided, a native-duration truncation
   * verdict requires the playlist sum to corroborate the shortness: the
   * native duration is provisional early (partial manifest load) and a
   * playlist that sums to ~expected must not be rejected on it.
   */
  playlistDurationSeconds?: number | null;
}

export type TruncationEvaluation =
  /** Not enough evidence yet — do NOT consume the one-shot check. */
  | { status: 'pending' }
  /** A definitive non-truncation outcome. */
  | { status: 'skipped'; reason: TruncationReason }
  /** A comparison against the expected runtime was made. */
  | {
      status: 'checked';
      reason: 'valid-duration' | 'short-cut' | 'truncated' | 'wrong-content';
    };

/**
 * Decide whether the loaded stream is truncated.
 *
 * Conservative by construction:
 *   * A live (growing) playlist is never compared — its duration is a
 *     sliding window, not the title's runtime.
 *   * An unclassified playlist is never compared.
 *   * A missing expected runtime disables the comparison instead of guessing.
 *   * Only a stream that is under half the expected runtime AND at least 20
 *     minutes short is called truncated, so legitimate shorter cuts and
 *     inaccurate metadata do not trigger a failover.
 */
export const evaluateTruncation = (
  input: TruncationEvaluationInput,
): TruncationEvaluation => {
  const {
    playlistType,
    durationSeconds,
    expectedRuntimeMinutes,
    expectedRuntimeSettled,
    playlistDurationSeconds,
  } = input;

  // The manifest has not been classified yet — wait for it.
  if (playlistType == null) return { status: 'pending' };

  // Live / growing playlists report a sliding-window duration that is not the
  // title's runtime. Never compare them.
  if (playlistType === 'LIVE') return { status: 'skipped', reason: 'live-stream' };
  if (playlistType === 'UNKNOWN') {
    return { status: 'skipped', reason: 'unknown-playlist' };
  }

  // VOD: we need a real duration and a real expected runtime.
  if (durationSeconds == null) return { status: 'pending' };
  if (!Number.isFinite(durationSeconds)) {
    return { status: 'skipped', reason: 'invalid-actual' };
  }
  if (durationSeconds <= 0) return { status: 'pending' };

  if (
    expectedRuntimeMinutes == null ||
    !Number.isFinite(expectedRuntimeMinutes) ||
    expectedRuntimeMinutes <= 0
  ) {
    // The runtime lookup has not settled yet — wait, it may still arrive.
    if (!expectedRuntimeSettled) return { status: 'pending' };
    return { status: 'skipped', reason: 'missing-expected' };
  }

  const expectedSeconds = expectedRuntimeMinutes * 60;
  const isHalfOrMore =
    durationSeconds >= expectedSeconds * TRUNCATION_MIN_RATIO;
  const isWithinTolerance =
    expectedSeconds - durationSeconds < TRUNCATION_MIN_SHORT_MINUTES * 60;

  // Under half the expected runtime AND at least 20 minutes short.
  if (!isHalfOrMore && !isWithinTolerance) {
    if (playlistDurationSeconds !== undefined) {
      const playlistKnown =
        playlistDurationSeconds != null &&
        Number.isFinite(playlistDurationSeconds) &&
        playlistDurationSeconds > 0;
      // No corroboration available yet — wait rather than reject on a
      // provisional native duration alone.
      if (!playlistKnown) return { status: 'pending' };
      const playlistAlsoShort =
        playlistDurationSeconds <
          expectedSeconds * TRUNCATION_MIN_RATIO &&
        expectedSeconds - playlistDurationSeconds >=
          TRUNCATION_MIN_SHORT_MINUTES * 60;
      // Playlist sums to ~expected while native reports short: the native
      // duration is provisional; wait for it to settle instead of switching.
      if (!playlistAlsoShort) return { status: 'pending' };
    }
    return { status: 'checked', reason: 'truncated' };
  }
  // Dramatically longer than expected: wrong title/episode mounted. Same
  // playlist corroboration as truncation — a playlist summing to ~expected
  // while the native duration claims far longer is a disagreement to wait
  // out, not a failover trigger.
  if (assessDurationSanity(durationSeconds, expectedRuntimeMinutes) === 'too-long') {
    if (playlistDurationSeconds !== undefined) {
      const playlistKnown =
        playlistDurationSeconds != null &&
        Number.isFinite(playlistDurationSeconds) &&
        playlistDurationSeconds > 0;
      if (!playlistKnown) return { status: 'pending' };
      if (
        assessDurationSanity(playlistDurationSeconds, expectedRuntimeMinutes) !==
        'too-long'
      ) {
        return { status: 'pending' };
      }
    }
    return { status: 'checked', reason: 'wrong-content' };
  }
  if (durationSeconds >= expectedSeconds) {
    return { status: 'checked', reason: 'valid-duration' };
  }
  return { status: 'checked', reason: 'short-cut' };
};

/**
 * Last-resort truncation verdict for the cases the manifest pipeline
 * cannot classify (child playlist fetch failed → UNKNOWN, or the
 * expected-runtime lookup never resolved evidence). If playback ran to
 * its natural end at a position far short of the expected runtime, the
 * stream really did end early — no playlist metadata can argue with
 * that. Same thresholds as the duration comparison: under half the
 * expected runtime AND at least 20 minutes short.
 */
export const evaluateEndedEarly = (
  input: {
    /** Position (seconds) playback had reached when the stream ended. */
    endedAtSeconds: number | null | undefined;
    /** Expected runtime from TMDB (minutes), or null/undefined. */
    expectedRuntimeMinutes: number | null | undefined;
  },
): TruncationEvaluation => {
  const { endedAtSeconds, expectedRuntimeMinutes } = input;
  if (
    endedAtSeconds == null ||
    !Number.isFinite(endedAtSeconds) ||
    endedAtSeconds <= 0 ||
    expectedRuntimeMinutes == null ||
    !Number.isFinite(expectedRuntimeMinutes) ||
    expectedRuntimeMinutes <= 0
  ) {
    return { status: 'pending' };
  }
  const expectedSeconds = expectedRuntimeMinutes * 60;
  if (
    endedAtSeconds < expectedSeconds * TRUNCATION_MIN_RATIO &&
    expectedSeconds - endedAtSeconds >= TRUNCATION_MIN_SHORT_MINUTES * 60
  ) {
    return { status: 'checked', reason: 'truncated' };
  }
  return { status: 'skipped', reason: 'valid-duration' };
};

export interface PlaybackIdentityInput {
  itemId?: string | number | null;
  mediaType?: string | null;
  title?: string | null;
  season?: number | null;
  episode?: number | null;
  imdbId?: string | null;
  masterUri?: string | null;
  sourceUri?: string | null;
  headersFingerprint?: string | null;
}

/**
 * Stable key describing *which playback* the guard is currently looking at.
 *
 * Any change invalidates the one-shot decision, so a previous title's VOD
 * classification (or truncation verdict) can never leak into the next one.
 * `masterUri` alone is not enough: the same master URL can be reused across
 * episodes, titles and playback sessions.
 */
export const buildPlaybackIdentityKey = (
  input: PlaybackIdentityInput,
): string =>
  [
    input.itemId ?? '',
    input.mediaType ?? '',
    input.title ?? '',
    input.season ?? '',
    input.episode ?? '',
    input.imdbId ?? '',
    input.masterUri ?? '',
    input.sourceUri ?? '',
    input.headersFingerprint ?? '',
  ]
    .map((part) => String(part))
    .join('');

/**
 * True when the guard still owes a decision for `identityKey`.
 *
 * A decision made for a previous identity never suppresses the next one, so
 * a new title / episode / source / session is always re-checked.
 */
export const isTruncationDecisionPending = (
  decidedIdentity: string | null,
  identityKey: string,
): boolean => decidedIdentity !== identityKey;
