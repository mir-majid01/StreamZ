/**
 * Pure helpers for player touch gestures (hold-to-2x speed, double-tap seek).
 * Kept framework-free so Jest unit tests can exercise zone & state rules
 * without booting native gesture handlers.
 */

export const HOLD_TO_2X_RATE = 2;
export const HOLD_TO_2X_MIN_DURATION_MS = 260;
export const DOUBLE_TAP_SEEK_SECONDS = 10;
export const DOUBLE_TAP_ACCUMULATE_WINDOW_MS = 850;
export const HORIZONTAL_DRAG_MIN_X = 14;
export const HORIZONTAL_DRAG_MAX_Y = 22;
export const HORIZONTAL_DRAG_SPAN_SECONDS = 150;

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

export interface HorizontalDragPreview {
  startSeconds: number;
  targetSeconds: number;
  deltaSeconds: number;
}

/**
 * Full-width drag span capped at `HORIZONTAL_DRAG_SPAN_SECONDS` (or `durationSeconds`
 * for shorter clips) so long movies scrub with single-second precision instead of
 * flying several minutes per centimeter.
 */
export const resolveHorizontalDragSpanSeconds = (durationSeconds: number): number => {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  return Math.min(durationSeconds, HORIZONTAL_DRAG_SPAN_SECONDS);
};

export const computeHorizontalDragTarget = (params: {
  startSeconds: number;
  deltaX: number;
  containerWidth: number;
  durationSeconds: number;
}): HorizontalDragPreview => {
  const { startSeconds, deltaX, containerWidth, durationSeconds } = params;
  if (
    !Number.isFinite(startSeconds) ||
    !Number.isFinite(deltaX) ||
    !Number.isFinite(containerWidth) ||
    containerWidth <= 0 ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0
  ) {
    const safe = Number.isFinite(startSeconds) ? Math.max(0, startSeconds) : 0;
    return { startSeconds: safe, targetSeconds: safe, deltaSeconds: 0 };
  }

  const clampedStart = Math.min(durationSeconds, Math.max(0, startSeconds));
  const span = resolveHorizontalDragSpanSeconds(durationSeconds);
  const rawDelta = (deltaX / containerWidth) * span;
  const targetSeconds = Math.min(durationSeconds, Math.max(0, clampedStart + rawDelta));
  return {
    startSeconds: clampedStart,
    targetSeconds,
    deltaSeconds: Math.round(targetSeconds - clampedStart),
  };
};

/** Fixed intro skip, matching the common ~85s TV title-sequence length. */
export const SKIP_INTRO_SECONDS = 85;
export const SKIP_INTRO_MIN_TIME_SECONDS = 5;
export const SKIP_INTRO_MAX_TIME_SECONDS = 180;
export const SKIP_INTRO_MIN_DURATION_SECONDS = 300;

/**
 * "Skip Intro" is a TV-episode affordance only: shown once the opening
 * moments have passed (so it never flashes over a cold open the viewer may
 * want), hidden once the intro window is over, and never for short clips
 * where an 85s jump would skip a meaningful share of the whole video.
 * Boundaries are exclusive: exactly 5s/180s/300s does not show it.
 */
export const shouldShowSkipIntro = (params: {
  currentTime: number;
  duration: number;
  isTVShow: boolean;
}): boolean => {
  const { currentTime, duration, isTVShow } = params;
  if (!isTVShow) return false;
  if (!Number.isFinite(currentTime) || !Number.isFinite(duration)) return false;
  return (
    currentTime > SKIP_INTRO_MIN_TIME_SECONDS &&
    currentTime < SKIP_INTRO_MAX_TIME_SECONDS &&
    duration > SKIP_INTRO_MIN_DURATION_SECONDS
  );
};

export const formatSignedSeekOffset = (deltaSeconds: number): string => {
  const rounded = Math.round(deltaSeconds);
  if (rounded === 0) return '0s';
  const sign = rounded > 0 ? '+' : '-';
  const abs = Math.abs(rounded);
  if (abs < 60) return `${sign}${abs}s`;
  const mins = Math.floor(abs / 60);
  const secs = abs % 60;
  return secs > 0 ? `${sign}${mins}m ${secs}s` : `${sign}${mins}m`;
};
