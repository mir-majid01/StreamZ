/**
 * Pure stall-escalation policy for mid-playback rebuffering.
 *
 * Existing behaviour owned elsewhere: a user-pinned rendition that stalls
 * for `LONG_BUFFERING_REBUFFER_MS` drops back to Auto. This policy covers
 * the Auto case that previously did nothing but spin:
 *
 *   - stall >= 10s: cap one quality tier below the current rendition
 *     (via the normal pin mechanism), once per stall-cap episode;
 *   - stall >= 30s: fail over to another source once.
 *
 * Framework-free so Jest can pin the thresholds and skip conditions.
 */

export const STALL_CAP_DOWN_MS = 10_000;
export const STALL_FAILOVER_MS = 30_000;

export type StallAction =
  | { type: 'none' }
  | { type: 'cap-down'; targetHeight: number }
  | { type: 'failover' };

export interface StallPolicyInput {
  /** How long the current continuous buffering episode has lasted. */
  stallMs: number;
  paused: boolean;
  /** Any watch-party role (host or guest) disables escalation. */
  inParty: boolean;
  isLocalDownload: boolean;
  /** Playback has loaded at least once (not the startup spinner). */
  ready: boolean;
  /**
   * A user-chosen quality pin was active when this stall began. Pinned
   * stalls are owned by the existing drop-to-Auto path, so this policy
   * stays out of the way. A pin applied by a previous cap-down does NOT
   * count here — the caller reports that via `capDownApplied` instead.
   */
  pinnedByUserAtStallStart: boolean;
  capDownApplied: boolean;
  failoverFired: boolean;
  /** Height of the rendition currently playing, if known. */
  currentHeight: number | null;
  /** Heights of the renditions on offer (any order, may repeat). */
  availableHeights: readonly number[];
}

/**
 * One tier below `currentHeight`. When the current height is unknown, ABR
 * is assumed to be near the top, so the tier below the maximum is used.
 * Returns `null` when there is nothing lower to cap to.
 */
export const nextLowerTierHeight = (
  currentHeight: number | null,
  availableHeights: readonly number[],
): number | null => {
  const tiers = [...new Set(availableHeights.filter((h) => Number.isFinite(h) && h > 0))].sort(
    (a, b) => b - a,
  );
  if (tiers.length < 2) return null;
  if (currentHeight == null || !Number.isFinite(currentHeight) || currentHeight <= 0) {
    return tiers[1] ?? null;
  }
  return tiers.find((h) => h < currentHeight) ?? null;
};

export const decideStallAction = (input: StallPolicyInput): StallAction => {
  if (
    !Number.isFinite(input.stallMs) ||
    input.paused ||
    input.inParty ||
    input.isLocalDownload ||
    !input.ready ||
    input.pinnedByUserAtStallStart
  ) {
    return { type: 'none' };
  }
  if (input.stallMs >= STALL_FAILOVER_MS) {
    return input.failoverFired ? { type: 'none' } : { type: 'failover' };
  }
  if (input.stallMs >= STALL_CAP_DOWN_MS && !input.capDownApplied) {
    const targetHeight = nextLowerTierHeight(
      input.currentHeight,
      input.availableHeights,
    );
    if (targetHeight != null) return { type: 'cap-down', targetHeight };
  }
  return { type: 'none' };
};
