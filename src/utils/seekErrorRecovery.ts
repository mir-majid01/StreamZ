/**
 * In-place recovery policy for a native player error that lands right after
 * a seek.
 *
 * The bug this exists for: a stream that was playing fine dies the moment
 * the user seeks — ExoPlayer surfaces a source/IO error for the seek's
 * segment fetch, and the error handler, blind to context, immediately
 * failed over to another server (toast, new source, lost position quality).
 * A seek-shaped error on a stream that had already proven it can play is
 * usually transient: rebuilding the SAME source at the seek target
 * (`setSource` with a start position — a bare `seek()` does not recover an
 * ExoPlayer that has already errored) restarts the pipeline where the user
 * asked to be.
 *
 * This module is the pure decision; `PlayerCore` owns the refs, the timer
 * and the native calls. Recovery is deliberately narrow:
 *
 *   - only within {@link SEEK_ERROR_RECOVERY_WINDOW_MS} of a committed seek;
 *   - only when playback had produced real progress BEFORE that seek (a
 *     startup error is a source problem, not a seek problem);
 *   - never while paused (the user is not watching it fail; the existing
 *     error path owns that state), never for a local download (the file is
 *     the file — rebuilding it changes nothing), and never in a watch
 *     party (host/guest position sync owns recovery there, and a silent
 *     local rebuild would desync the room);
 *   - at most once per seek: a second error, or a watchdog window with zero
 *     progress after the rebuild, falls through to the existing failover.
 */

export const SEEK_ERROR_RECOVERY_WINDOW_MS = 8_000;

/** How long the rebuilt source gets to produce progress before failover. */
export const SEEK_RECOVERY_WATCHDOG_MS = 12_000;

/**
 * ExoPlayer can emit `onError` repeatedly for one failure. Emissions inside
 * this grace after a recovery rebuild are the same failure echoing, not a
 * second failure — treating them as one would fail over before the rebuild
 * had any chance to load.
 */
export const SEEK_RECOVERY_ERROR_GRACE_MS = 2_000;

export interface LastSeek {
  /** Clamped seek target, seconds. */
  targetSeconds: number;
  /** Wall-clock ms when the seek was committed. */
  atMs: number;
  /** Whether real progress had been observed before this seek. */
  hadPriorProgress: boolean;
}

export type SeekRecoveryReason =
  | 'recover'
  | 'no-seek'
  | 'seek-stale'
  | 'no-prior-progress'
  | 'paused'
  | 'local'
  | 'party'
  | 'already-recovering';

export interface SeekRecoveryDecision {
  recover: boolean;
  reason: SeekRecoveryReason;
  /** Seek target to rebuild at; only meaningful when `recover` is true. */
  targetSeconds: number;
}

export interface SeekRecoveryInput {
  nowMs: number;
  lastSeek: LastSeek | null | undefined;
  paused: boolean;
  isLocalDownload: boolean;
  /** Any watch-party role (`host`/`guest`); null/undefined when solo. */
  partyRole?: string | null;
  /** A recovery rebuild for this seek is already in flight. */
  alreadyRecovering: boolean;
}

export const decideSeekErrorRecovery = (
  input: SeekRecoveryInput,
): SeekRecoveryDecision => {
  const no = (reason: SeekRecoveryReason): SeekRecoveryDecision => ({
    recover: false,
    reason,
    targetSeconds: input.lastSeek?.targetSeconds ?? 0,
  });
  if (input.alreadyRecovering) return no('already-recovering');
  if (!input.lastSeek) return no('no-seek');
  if (input.isLocalDownload) return no('local');
  if (input.partyRole) return no('party');
  if (input.paused) return no('paused');
  if (!input.lastSeek.hadPriorProgress) return no('no-prior-progress');
  const ageMs = input.nowMs - input.lastSeek.atMs;
  // A negative age is a clock step, not evidence the error belongs to the
  // seek; treat it like a stale seek rather than recovering on a guess.
  if (!(ageMs >= 0 && ageMs <= SEEK_ERROR_RECOVERY_WINDOW_MS)) {
    return no('seek-stale');
  }
  return {
    recover: true,
    reason: 'recover',
    targetSeconds: Math.max(0, input.lastSeek.targetSeconds),
  };
};

/**
 * Whether an error arriving during a recovery rebuild is a duplicate
 * emission of the original failure (ignore it) or a genuine second failure
 * (fail over). See {@link SEEK_RECOVERY_ERROR_GRACE_MS}.
 */
export const isRecoveryDuplicateError = (
  recoveryStartedAtMs: number,
  nowMs: number,
): boolean =>
  nowMs - recoveryStartedAtMs >= 0 &&
  nowMs - recoveryStartedAtMs < SEEK_RECOVERY_ERROR_GRACE_MS;

/**
 * Watchdog verdict for a recovery rebuild: once the window has elapsed
 * with zero observed progress, the rebuild did not take and the existing
 * failover owns the stream. Progress (or a user pause — they stopped
 * watching it recover) cancels the watchdog instead.
 */
export const seekRecoveryWatchdogExpired = (input: {
  recoveryStartedAtMs: number;
  nowMs: number;
  sawProgress: boolean;
  paused: boolean;
}): boolean =>
  !input.sawProgress &&
  !input.paused &&
  input.nowMs - input.recoveryStartedAtMs >= SEEK_RECOVERY_WATCHDOG_MS;

/**
 * Redacted diagnostics detail for a recovery attempt. Error KIND only —
 * never the raw native text, host, or URL.
 */
export const seekRecoveryDiagnosticDetail = (
  errorKind: string,
  targetSeconds: number,
): string =>
  `seek-recovery kind=${errorKind} target=${Math.round(
    Math.max(0, targetSeconds),
  )}s`;
