const BYTES_PER_GB = 1024 ** 3;

/** Clamp range for the "forward buffer" (how many seconds of media the
 * player reads ahead of the playhead) exposed to the user in Settings. */
export const MIN_FORWARD_BUFFER_SECONDS = 10;
export const MAX_FORWARD_BUFFER_SECONDS = 600;
export const FORWARD_BUFFER_STEP_SECONDS = 10;

/** Fallback used whenever the device's RAM can't be determined (e.g. web). */
const DEFAULT_FORWARD_BUFFER_SECONDS = 30;

/**
 * Recommends a forward-buffer window (seconds of media to buffer ahead of
 * the playhead — fed into react-native-video as `preferredForwardBufferDuration`
 * on iOS and `source.bufferConfig` on Android) based on the device's total
 * RAM.
 *
 * A larger read-ahead window means fewer stalls on flaky connections, but
 * costs more resident memory per player instance (buffered segments are kept
 * decoded/queued in RAM). Low-RAM devices — common on budget Android
 * handsets and older Android TV boxes — risk the OS killing the app under
 * memory pressure if the window is too generous, so they get a conservative
 * value; higher-RAM devices can comfortably afford a much larger one.
 */
export const getRecommendedForwardBufferSeconds = (
  totalMemoryBytes: number | null,
): number => {
  if (!totalMemoryBytes || totalMemoryBytes <= 0) {
    return DEFAULT_FORWARD_BUFFER_SECONDS;
  }
  const gb = totalMemoryBytes / BYTES_PER_GB;
  if (gb < 2) return 15;
  if (gb < 3) return 20;
  if (gb < 4) return 30;
  if (gb < 6) return 60;
  if (gb < 8) return 120;
  return 300;
};

/** Human-friendly "X GB" label for the live-preview text in Settings. */
export const formatMemoryGb = (totalMemoryBytes: number | null): string => {
  if (!totalMemoryBytes || totalMemoryBytes <= 0) return 'unknown';
  const gb = totalMemoryBytes / BYTES_PER_GB;
  return `${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB`;
};

/**
 * Hard ceiling on ExoPlayer's in-memory read-ahead, by device RAM.
 *
 * `minBufferMs`/`maxBufferMs` are *resident* buffers: everything ExoPlayer has
 * read ahead sits in RAM until it is played and evicted. The forward-buffer
 * setting is expressed in seconds, which says nothing about how much memory
 * those seconds cost — 300 s of a 8 Mbps title is ~300 MB, and the old code
 * turned a 300 s setting into `maxBufferMs: 600000` with no ceiling at all.
 * On a 2 GB handset that is a straightforward route to the OS killing the app
 * mid-film (audit finding B1).
 *
 * These ceilings still leave a generous window (<2 GB: 60 s; 2-3 GB: 120 s;
 * 3-6 GB: 240 s; 6 GB+: 480 s) while bounding the resident cost. Note this
 * caps buffer *duration*, not bytes: resident memory still scales with the
 * stream bitrate (react-native-video does not expose targetBufferBytes).
 */
export const maxBufferMsForDevice = (totalMemoryBytes: number | null): number => {
  if (!totalMemoryBytes || totalMemoryBytes <= 0) return 120_000;
  const gb = totalMemoryBytes / BYTES_PER_GB;
  if (gb < 2) return 60_000;
  if (gb < 3) return 120_000;
  if (gb < 6) return 240_000;
  return 480_000;
};

export interface AndroidBufferConfigValues {
  minBufferMs: number;
  maxBufferMs: number;
  bufferForPlaybackMs: number;
  bufferForPlaybackAfterRebufferMs: number;
  cacheSizeMB: number;
}

/**
 * Map the forward-buffer window (seconds) onto ExoPlayer's `bufferConfig`.
 *
 * Both bounds are clamped to a RAM-derived ceiling so a large user setting
 * cannot ask for more resident media than the device can hold, and
 * `maxBufferMs` is always >= `minBufferMs` because ExoPlayer rejects the
 * inverse. `cacheSizeMB` is the on-disk media cache, so it is sized by storage
 * expectations rather than RAM, and scaled down on small devices to keep the
 * download/streaming budget predictable.
 */
export const getAndroidBufferConfigValues = (
  forwardBufferSeconds: number,
  totalMemoryBytes: number | null,
): AndroidBufferConfigValues => {
  const ceiling = maxBufferMsForDevice(totalMemoryBytes);
  const requested = Math.round(Math.max(1, forwardBufferSeconds) * 1000);
  // Preserve the existing 2x hysteresis under the cap: when the request
  // exceeds the ceiling, min must stay below max or DefaultLoadControl
  // loads near-continuously instead of burst-then-coast.
  const maxBufferMs = Math.min(Math.max(requested * 2, 50_000), ceiling);
  const minBufferMs = Math.min(requested, Math.floor(maxBufferMs / 2));
  const gb =
    totalMemoryBytes && totalMemoryBytes > 0
      ? totalMemoryBytes / BYTES_PER_GB
      : null;
  const cacheSizeMB = gb == null ? 120 : gb < 2 ? 80 : gb < 4 ? 150 : 200;
  return {
    minBufferMs,
    maxBufferMs,
    // A 1.2 s start threshold keeps the first frame quick; the rebuffer
    // threshold decides how big a hiccup must be to stall playback. Raised
    // from the measured 2.5 s default (B3) to 4 s: the device logs showed
    // stop-start storms (18 rebuffers in 30 s) on marginal sources where
    // 2.5 s let playback resume into an empty pipe every time.
    bufferForPlaybackMs: 1200,
    bufferForPlaybackAfterRebufferMs: 4000,
    cacheSizeMB,
  };
};
