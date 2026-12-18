/**
 * Per-title, per-track subtitle sync offsets.
 *
 * Some providers ship subtitle files whose cue timestamps do not line up with
 * the video they belong to — the captions run a second or two late for the
 * whole film. The player already has a manual sync control; this module makes
 * the correction *stick*, so the user tunes a title once instead of once per
 * episode and once per app launch.
 *
 * The offset is stored per (media identity, subtitle track) rather than
 * globally: a file that is 3 seconds late says nothing about the next title,
 * and a corrected offset must never be applied to a track that was never
 * measured.
 */

export const SUBTITLE_SYNC_STORAGE_KEY = 'streamz.subtitleSync.v1';

/** The player can look this far ahead/behind before the correction is absurd. */
export const SUBTITLE_SYNC_MIN = -600;
export const SUBTITLE_SYNC_MAX = 600;

/** Fine step: one frame at 24fps is ~0.042s, so 0.25s is already gentle. */
export const SUBTITLE_SYNC_STEP = 0.25;
/** Coarse step for a whole-second correction. */
export const SUBTITLE_SYNC_COARSE_STEP = 1;
/** Jump step for a badly offset file. */
export const SUBTITLE_SYNC_JUMP_STEP = 5;

/** Identity of one correction: the title/episode plus the subtitle track. */
export const subtitleSyncKey = (
  mediaKey: string,
  trackId: string,
): string => `${mediaKey}|${trackId}`;

/** Round to hundredths and clamp into the supported range. */
export const clampSubtitleSync = (seconds: number): number => {
  if (!Number.isFinite(seconds)) return 0;
  const rounded = Math.round(seconds * 100) / 100;
  return Math.min(SUBTITLE_SYNC_MAX, Math.max(SUBTITLE_SYNC_MIN, rounded));
};

/** Move the offset by `direction * step`, clamped and rounded. */
export const bumpSubtitleSync = (
  current: number,
  direction: 1 | -1,
  step: number = SUBTITLE_SYNC_STEP,
): number => clampSubtitleSync(current + direction * step);

/** Short value readout: `In sync`, `+2.5s`, `-1.25s`. */
export const formatSubtitleSync = (seconds: number): string => {
  const value = clampSubtitleSync(seconds);
  if (value === 0) return 'In sync';
  const sign = value > 0 ? '+' : '-';
  return `${sign}${Math.abs(value)}s`;
};

/**
 * Plain-language readout for the sync control.
 *
 * A positive offset delays the captions (they show later), which is what a
 * user sees when the provider's file runs behind the video.
 */
export const describeSubtitleSync = (seconds: number): string => {
  const value = clampSubtitleSync(seconds);
  if (value === 0) return 'In sync';
  return value > 0
    ? `${Math.abs(value)}s late`
    : `${Math.abs(value)}s early`;
};

/**
 * Read the stored corrections.
 *
 * Anything unreadable is treated as "no corrections" rather than an error:
 * a corrupt preference file must never stop the player from starting.
 */
export const parseSubtitleSyncStore = (
  raw: string | null | undefined,
): Record<string, number> => {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const store: Record<string, number> = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      store[key] = clampSubtitleSync(value);
    }
    return store;
  } catch {
    return {};
  }
};

export const serializeSubtitleSyncStore = (
  store: Record<string, number>,
): string => JSON.stringify(store);
