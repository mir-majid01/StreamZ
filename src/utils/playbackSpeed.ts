/**
 * Pure helpers for persisted playback speed.
 *
 * Framework-free so Jest can exercise parse/serialize rules without booting
 * the settings drawer UI. `PLAYBACK_SPEED_OPTIONS` mirrors the list the
 * drawer renders (`PlayerSettingsDrawer`); a source-level test guards the
 * two lists against drifting apart, since the drawer owns the UI copy and
 * this module owns persistence validation.
 */

export const PLAYBACK_SPEED_STORAGE_KEY = 'flick.playbackSpeed';

export const PLAYBACK_SPEED_OPTIONS = [
  0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
] as const;

export type PlaybackSpeedValue = (typeof PLAYBACK_SPEED_OPTIONS)[number];

export const DEFAULT_PLAYBACK_SPEED: PlaybackSpeedValue = 1;

export const isPlaybackSpeed = (value: unknown): value is PlaybackSpeedValue =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  (PLAYBACK_SPEED_OPTIONS as readonly number[]).includes(value);

/**
 * Parse a stored speed. Returns `null` for missing/garbage/off-menu values
 * (e.g. a hand-edited or future-version value like `3`) so the caller keeps
 * Normal instead of applying a rate the drawer cannot display or undo.
 * Accepts the plain string form `serializePlaybackSpeed` writes; a raw
 * number is tolerated for robustness.
 */
export const parseStoredSpeed = (
  raw: string | number | null | undefined,
): PlaybackSpeedValue | null => {
  if (raw == null) return null;
  const value = typeof raw === 'number' ? raw : Number(raw.trim());
  return isPlaybackSpeed(value) ? value : null;
};

/** Serialize for AsyncStorage; `null` when the value is not a menu speed. */
export const serializePlaybackSpeed = (speed: unknown): string | null =>
  isPlaybackSpeed(speed) ? String(speed) : null;
