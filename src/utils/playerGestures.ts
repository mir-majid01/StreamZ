/**
 * Pure helpers for player touch gestures (hold-to-2x speed, double-tap seek).
 * Kept framework-free so Jest unit tests can exercise zone & state rules
 * without booting native gesture handlers.
 */

export const HOLD_TO_2X_RATE = 2;
export const HOLD_TO_2X_MIN_DURATION_MS = 260;
export const DOUBLE_TAP_SEEK_SECONDS = 10;
export const DOUBLE_TAP_ACCUMULATE_WINDOW_MS = 850;

export type DoubleTapZone = 'backward' | 'forward' | 'toggle';

/**
 * Split the video viewport horizontally for double-tap gestures:
 * left 43% rewinds 10s, right 43% forwards 10s, center 14% toggles play/pause.
 */
export const resolveDoubleTapZone = (
  tapX: number,
  containerWidth: number,
): DoubleTapZone | null => {
  if (!Number.isFinite(tapX) || !Number.isFinite(containerWidth) || containerWidth <= 0) {
    return null;
  }
  const ratio = Math.max(0, Math.min(1, tapX / containerWidth));
  if (ratio < 0.43) return 'backward';
  if (ratio > 0.57) return 'forward';
  return 'toggle';
};

/**
 * Resolve effective `<Video rate>` when long-press 2x speed is engaged,
 * automatically restoring `baseRate` as soon as the finger lifts.
 */
export const resolveEffectivePlaybackRate = (
  baseRate: number,
  holding2x: boolean,
): number => {
  if (!holding2x) return baseRate;
  return baseRate > HOLD_TO_2X_RATE ? baseRate : HOLD_TO_2X_RATE;
};

export interface SeekFeedbackState {
  direction: 'backward' | 'forward';
  totalSeconds: number;
  nonce: number;
  timestampMs: number;
}

/**
 * Accumulate consecutive double-tap seeks in the same direction within
 * `DOUBLE_TAP_ACCUMULATE_WINDOW_MS` so feedback displays `-20s`, `+30s`, etc.
 */
export const nextSeekFeedbackState = (
  prev: SeekFeedbackState | null,
  direction: 'backward' | 'forward',
  nowMs: number = Date.now(),
): SeekFeedbackState => {
  const withinWindow =
    prev != null &&
    prev.direction === direction &&
    nowMs - prev.timestampMs <= DOUBLE_TAP_ACCUMULATE_WINDOW_MS;
  return {
    direction,
    totalSeconds: withinWindow
      ? prev.totalSeconds + DOUBLE_TAP_SEEK_SECONDS
      : DOUBLE_TAP_SEEK_SECONDS,
    nonce: (prev?.nonce ?? 0) + 1,
    timestampMs: nowMs,
  };
};
