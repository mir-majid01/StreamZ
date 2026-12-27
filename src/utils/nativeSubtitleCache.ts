import { Directory, File, Paths } from 'expo-file-system';
import {
  cuesToWebVtt,
  parseSubtitleText,
  shiftSubtitleCues,
  toWebVtt,
} from '@/src/utils/subtitles';

const CACHE_DIR_NAME = 'flick-native-subs';

/**
 * Deterministic hash of the *full* track id (FNV-1a + djb2, 32 bits each,
 * hex). No new dependency and stable across launches, so the same track
 * always maps to the same cache file.
 */
const hashTrackId = (trackId: string): string => {
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < trackId.length; i += 1) {
    const code = trackId.charCodeAt(i);
    fnv = Math.imul(fnv ^ code, 0x01000193);
    djb = Math.imul(djb, 33) ^ code;
  }
  const hex = (n: number): string =>
    (n >>> 0).toString(16).padStart(8, '0');
  return `${hex(fnv)}${hex(djb)}`;
};

/**
 * Sanitize a track id so it is safe as a single path segment.
 *
 * The readable prefix is truncated to 80 chars, so ids that only differ
 * after that point (long CDN URLs used as ids) used to collide onto one
 * cache file and serve each other's captions. Appending a hash of the
 * full, unsanitized id keeps those apart — including ids that differ only
 * in characters sanitization would erase (`a/b` vs `a:b`).
 */
const safeTrackFileName = (trackId: string): string => {
  const cleaned = trackId.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80);
  return `${cleaned || 'track'}_${hashTrackId(trackId)}`;
};

/** Encode offset into the filename so a new URI forces ExoPlayer to reload. */
const offsetFileSuffix = (offsetSeconds: number): string => {
  const offsetMs = Math.round(offsetSeconds * 1000);
  if (offsetMs === 0) return '';
  const sign = offsetMs < 0 ? 'm' : 'p';
  return `_o${sign}${Math.abs(offsetMs)}`;
};

/**
 * Convert SRT (or already-VTT) subtitle text to WebVTT and persist it under
 * the cache directory so react-native-video can load it as a local sidecar
 * (`TextTrackType.VTT` + file URI) — the pattern that works reliably with
 * the Android MergingMediaSource patch.
 *
 * Optional `offsetSeconds` shifts cue times (positive = captions later) and
 * writes a distinct filename so the player picks up the new track without a
 * full `<Video>` remount.
 */
export const writeNativeVttCache = async (
  trackId: string,
  rawText: string,
  offsetSeconds = 0,
): Promise<string> => {
  const vtt =
    offsetSeconds === 0
      ? toWebVtt(rawText)
      : cuesToWebVtt(
          shiftSubtitleCues(parseSubtitleText(rawText), offsetSeconds),
        );
  const dir = new Directory(Paths.cache, CACHE_DIR_NAME);
  if (!dir.exists) {
    dir.create({ intermediates: true });
  }
  const file = new File(
    dir,
    `${safeTrackFileName(trackId)}${offsetFileSuffix(offsetSeconds)}.vtt`,
  );
  if (file.exists) file.delete();
  file.create();
  file.write(vtt);
  return file.uri;
};
