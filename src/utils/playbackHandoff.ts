/**
 * Playback handoff (audit finding A3).
 *
 * Every resolution path used to clear the mounted source the moment a new
 * attempt started (`setSource(null)` in `switchToServer`, source failover,
 * episode change, …). That unmounted `PlayerCore`, so a failover that could not
 * find a replacement left the user on a black screen with the "no video"
 * state — playback was destroyed *before* the replacement was known to exist.
 *
 * The rule this module encodes: a source that is playing is never torn down
 * until a replacement has been resolved and is ready to mount. A new attempt
 * is described as a *pending handoff*; the old source stays on screen while it
 * runs. When nothing replaces it, the pending handoff is discarded and the
 * previous source (and the server the user actually picked) is restored.
 *
 * Deliberately pure so the transition table can be tested without a player.
 */

export type HandoffStatus = 'idle' | 'pending' | 'committed' | 'abandoned';

export type HandoffReason =
  | 'user_server_switch'
  | 'user_source_switch'
  | 'automatic_failover'
  | 'episode_change'
  | 'party_sync'
  | 'quality_retry';

export interface HandoffState<TServerId extends string = string> {
  status: HandoffStatus;
  /**
   * The server that is actually playing. This is the user's preference unless
   * an automatic failover committed a replacement.
   */
  playingServerId: TServerId | null;
  /**
   * The server being attempted. While `status === 'pending'` this may differ
   * from `playingServerId`: the player keeps showing `playingServerId` until the
   * attempt produces something mountable.
   */
  attemptingServerId: TServerId | null;
  /** Why the pending attempt exists; surfaced in the diagnostic overlay. */
  reason: HandoffReason | null;
}

export const initialHandoff = <TServerId extends string>(
  serverId: TServerId | null = null,
): HandoffState<TServerId> => ({
  status: 'idle',
  playingServerId: serverId,
  attemptingServerId: serverId,
  reason: null,
});

/**
 * Starts an attempt against `serverId`.
 *
 * `playingServerId` is intentionally left untouched while something is
 * playing: that is the whole point of the fix. A caller that genuinely must
 * drop the old content (a different episode is now selected) passes
 * `retainPlaying: false`.
 */
export const beginHandoff = <TServerId extends string>(
  state: HandoffState<TServerId>,
  params: {
    serverId: TServerId;
    reason: HandoffReason;
    /** Set false when the old content is no longer meaningful (new episode). */
    retainPlaying?: boolean;
  },
): HandoffState<TServerId> => {
  const retain = params.retainPlaying !== false;
  const keepPlaying = retain && state.playingServerId != null;
  return {
    status: 'pending',
    playingServerId: keepPlaying ? state.playingServerId : null,
    attemptingServerId: params.serverId,
    reason: params.reason,
  };
};

/** The resolved replacement is mounted; the attempt becomes what is playing. */
export const commitHandoff = <TServerId extends string>(
  state: HandoffState<TServerId>,
  serverId: TServerId,
): HandoffState<TServerId> => ({
  status: 'committed',
  playingServerId: serverId,
  attemptingServerId: serverId,
  reason: state.reason,
});

/**
 * The attempt produced nothing.
 *
 * `recoverable` means the previous playback is still mounted and can keep
 * going — the caller must NOT show the no-source state in that case, and must
 * put the configured server back to the one that is playing so Settings no
 * longer claims a switch that never happened.
 */
export const abandonHandoff = <TServerId extends string>(
  state: HandoffState<TServerId>,
): HandoffState<TServerId> & { recoverable: boolean } => {
  const recoverable = state.playingServerId != null;
  return {
    status: recoverable ? 'abandoned' : 'idle',
    playingServerId: state.playingServerId,
    attemptingServerId: state.playingServerId,
    reason: state.reason,
    recoverable,
  };
};

/**
 * Whether the screen should currently show the failure ("no video") state.
 *
 * Never while a previous stream is still playing or still mounted awaiting a
 * replacement: the old picture is better than a black screen and a retry button.
 */
export const shouldShowNoSource = <TServerId extends string>(
  state: HandoffState<TServerId>,
): boolean => {
  if (state.status === 'pending' || state.status === 'abandoned') return false;
  return state.playingServerId == null;
};

/**
 * The server the Settings screen should report as selected.
 *
 * While an attempt is pending this stays the attempt target — that is what the
 * user asked for and what the screen is working towards. A committed switch
 * reports the server that actually plays.
 */
export const configuredServerId = <TServerId extends string>(
  state: HandoffState<TServerId>,
): TServerId | null =>
  state.status === 'pending' || state.status === 'abandoned'
    ? state.attemptingServerId
    : state.playingServerId;

/**
 * The four facts that the Phase 1.3 investigation needed and the app could not
 * state: which server the user *preferred*, which one is being *attempted*,
 * which one is actually *playing*, and *why* a fallback is happening.
 *
 * They are separate on purpose. Conflating "preferred" with "playing" is what
 * made a background failover look like a deliberate switch, and conflating
 * "attempted" with "playing" is what produced the black screen A3 fixed. A
 * diagnostics surface that showed only one of them could not have told the two
 * apart either.
 */
export interface PlaybackStatusInputs<TServerId extends string> {
  /** The server persisted as the user's preference (`useServers().activeServer`). */
  preferredServerId: TServerId | null;
  /** Session handoff state; null before the first attempt. */
  handoff: HandoffState<TServerId> | null;
  /** True while a player is mounted and has produced a first frame. */
  playing: boolean;
}

export interface PlaybackStatusRows {
  preferred: string;
  attempting: string;
  playing: string;
  reason: string;
}

const DASH = '—';

/**
 * Render the status surface as four labelled values.
 *
 * Deliberately never infers: "playing" is only named when the caller has
 * observed a mounted, playing player — a resolved URL is not playback. When
 * the preferred server and the playing server differ, the reason line says so,
 * so a fallback is visible rather than silent.
 */
export const describePlaybackStatus = <TServerId extends string>(
  inputs: PlaybackStatusInputs<TServerId>,
): PlaybackStatusRows => {
  const preferred = inputs.preferredServerId ?? null;
  const attempting = inputs.handoff?.attemptingServerId ?? preferred;
  const playingServer = inputs.playing
    ? (inputs.handoff?.playingServerId ?? preferred)
    : null;
  const reason = inputs.handoff?.reason ?? null;

  const fallback =
    playingServer != null &&
    preferred != null &&
    playingServer !== preferred;

  return {
    preferred: preferred ?? DASH,
    attempting: attempting ?? DASH,
    playing: playingServer ?? 'not playing',
    reason: fallback
      ? `${reason ?? 'fallback'}`
      : reason ?? (inputs.playing ? 'direct' : 'resolving'),
  };
};
