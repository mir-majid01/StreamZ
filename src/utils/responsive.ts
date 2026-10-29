import { Dimensions, ScaledSize } from 'react-native';

/**
 * Tablet detection. Uses Android's smallest-width rule: a device is "large"
 * when its SHORTER logical edge (dp) is >= 600dp (sw600dp). That is the same
 * threshold Google uses to decide a window can show tablet layouts, and unlike
 * a physical-pixel check it is density-independent and orientation-independent:
 * a phone stays a phone whether it is held portrait or rotated to landscape,
 * because its short edge is ~360-420dp either way.
 *
 * The previous version also treated any edge >= 1000 *physical* px as a tablet,
 * which mis-classified nearly every modern phone (a 1224px-wide panel clears it)
 * as a tablet — which in turn unlocked the player's orientation on exit and
 * widened the poster grid from 3 to 4 columns, corrupting the layout.
 */
const TABLET_SMALLEST_WIDTH_DP = 600;

export const isTablet = (
  width?: number,
  height?: number,
): boolean => {
  // Read live when called without an explicit size, so this never reports a
  // stale orientation captured at module load.
  if (width === undefined || height === undefined) {
    const w = Dimensions.get('window');
    width = w.width;
    height = w.height;
  }
  return Math.min(width, height) >= TABLET_SMALLEST_WIDTH_DP;
};

export type DeviceKind = 'phone' | 'tablet' | 'tv';

export const getDeviceKind = (
  size: Pick<ScaledSize, 'width' | 'height'>,
  tv: boolean,
): DeviceKind => {
  if (tv) return 'tv';
  return isTablet(size.width, size.height) ? 'tablet' : 'phone';
};

/**
 * The box a screen should actually lay itself out in, given the live window.
 *
 * Phones are locked to portrait everywhere except the player (`AppNavigator`'s
 * `orientation` contract), but the window metrics outlive the player by a moment:
 * measured on an Infinix X6876 leaving playback, the tab shell was caught laid
 * out for 906dp x 408dp while the surface was already 408dp wide — one poster
 * card drawn 979px instead of 441px, the hero collapsed to `408 * 0.6`, and the
 * header sitting under the status bar. Every consumer of
 * `useWindowDimensions()` in the shell re-rendered with those transient numbers
 * and snapped back when the real metrics arrived, which is the reported "the
 * footer jumps and the posters look wrong after Back".
 *
 * For a portrait-locked phone the layout box therefore stays the portrait box,
 * and the short edge is the width no matter which way the window is currently
 * pretending. A tablet is left alone: it is free to rotate, so its long edge
 * genuinely is its width in landscape.
 */
export const getLayoutSize = (
  width: number,
  height: number,
): { width: number; height: number } =>
  isTablet(width, height)
    ? { width, height }
    : { width: Math.min(width, height), height: Math.max(width, height) };

/** Number of poster columns to render in a grid for the given device. */
export const getGridColumns = (kind: DeviceKind): number => {
  switch (kind) {
    case 'tv':
      return 6;
    case 'tablet':
      return 4;
    default:
      return 3;
  }
};

/** Poster card width (px) for horizontal rows. */
export const getCardWidth = (kind: DeviceKind, screenWidth: number): number => {
  switch (kind) {
    case 'tv':
      return 200;
    case 'tablet':
      return screenWidth * 0.24;
    default:
      return screenWidth * 0.36;
  }
};

export const POSTER_ASPECT_RATIO = 1.5; // height / width for TMDB posters/** Poster card width (px) for ranked Top 10 rows — slightly larger than standard. */
export const getTopTenCardWidth = (
  kind: DeviceKind,
  screenWidth: number,
): number => Math.round(getCardWidth(kind, screenWidth) * 1.15);

export const getHorizontalPadding = (kind: DeviceKind): number => {
  switch (kind) {
    case 'tv':
      return 48;
    case 'tablet':
      return 16;
    default:
      return 16;
  }
};
