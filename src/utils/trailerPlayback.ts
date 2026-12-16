/**
 * Trailer embeds are real WebViews.
 *
 * `TrailerWebView` is backed by `react-native-youtube-iframe`, so every mounted
 * trailer is a full Chromium renderer: its own JS heap, GPU textures, native
 * view tree and network stack. The movie detail screen used to render one
 * WebView per trailer — up to six at once — and it is also the screen the app
 * opens *by default* for a movie (`DetailScreen` defaults to the `trailers`
 * tab on phones). Six Chromium renderers mounting inside the detail
 * `ScrollView` is what pushed the process into the native-heap exhaustion and
 * the UI-thread draw stall recorded in `docs/qa/QA_REPORT.md`:
 *
 * - `dumpsys meminfo` on the device: opening one movie detail went from
 *   0 -> 6 WebViews, 1225 -> 2476 native views, +46 MB Graphics and +79 MB
 *   native heap, and most of that stayed resident after leaving the screen.
 * - `dumpsys dropbox data_app_anr` (2026-12-16 16:27:19, v2.3.25): the main
 *   thread was in `ViewGroup.getAndVerifyPreorderedIndex` ->
 *   `ViewGroup.dispatchDraw` -> `ReactViewGroup.dispatchDraw` under a
 *   `ReactScrollView`, i.e. the per-child draw loop, while the process took
 *   19,150 major page faults in the 137 s before the timeout.
 *
 * The rule this module encodes: **at most one trailer WebView may exist at a
 * time, and only after the user asks for it.** Everything else is a thumbnail.
 */

/** How many trailers the tab may offer. Matches the previous visual limit. */
export const MAX_TRAILER_EMBEDS = 6;

/** YouTube's own thumbnail for a video id — a plain https image, not a WebView. */
export const YOUTUBE_THUMBNAIL_BASE = 'https://img.youtube.com/vi';

export interface TrailerCandidate {
  id: string | number;
  /** YouTube video id. A trailer without one can never be embedded. */
  key?: string | null;
}

/**
 * Thumbnail for a YouTube video id.
 *
 * Returns `null` for a blank id so callers can skip the image request instead
 * of asking the CDN for a broken URL.
 */
export function trailerThumbnailUrl(youtubeKey: string | null | undefined): string | null {
  if (!youtubeKey) return null;
  return `${YOUTUBE_THUMBNAIL_BASE}/${encodeURIComponent(youtubeKey)}/hqdefault.jpg`;
}

/** The trailers the tab may offer, in the order the catalogue returned them. */
export function visibleTrailers<T extends TrailerCandidate>(videos: T[]): T[] {
  return videos.slice(0, MAX_TRAILER_EMBEDS);
}

/**
 * The single trailer that may be embedded right now, or `null` when nothing is
 * selected. A trailer without a YouTube key is never embedded, because the
 * embed would be a WebView with nothing to show.
 */
export function trailerToEmbed<T extends TrailerCandidate>(
  videos: T[],
  selectedId: string | number | null,
): T | null {
  if (selectedId === null || selectedId === undefined) return null;
  const match = visibleTrailers(videos).find((v) => v.id === selectedId);
  if (!match || !match.key) return null;
  return match;
}
