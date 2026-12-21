/**
 * Byte-level integrity checks for offline downloads.
 *
 * Lives apart from `DownloadService` so the predicates stay pure and testable:
 * the service pulls in native storage, the background downloader and notifee,
 * none of which belong in a unit test of a byte comparison.
 *
 * Why this exists: `expo-file-system`'s `File.downloadFileAsync` streams the
 * response straight into the destination on Android and, per its own docs,
 * "leaves a partially written file behind when a request fails". Before this
 * module, a resume pass treated any existing segment that was >= 32 bytes and
 * did not start with HTML as finished — so a pause mid-segment could record a
 * truncated segment as complete and silently corrupt the offline copy.
 */

const asciiHead = (bytes: Uint8Array, max = 32): string => {
  const n = Math.min(bytes.length, max);
  let s = '';
  for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[i]);
  return s;
};

/** CDN 403/JSON bodies that File.downloadFileAsync still writes to disk. */
export const looksLikeErrorBody = (bytes: Uint8Array): boolean => {
  if (!bytes.length) return true;
  let i = 0;
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    i = 3;
  }
  while (
    i < bytes.length &&
    (bytes[i] === 0x20 ||
      bytes[i] === 0x09 ||
      bytes[i] === 0x0a ||
      bytes[i] === 0x0d)
  ) {
    i += 1;
  }
  if (i >= bytes.length) return true;
  const head = asciiHead(bytes.subarray(i)).toLowerCase();
  return (
    head.startsWith('<') ||
    head.startsWith('{') ||
    head.startsWith('[') ||
    head.startsWith('error')
  );
};

/**
 * MPEG-TS packets start with the 0x47 sync byte at a fixed 188-byte stride.
 * A truncated or mis-served body almost never satisfies that across several
 * packets, so this is a cheap structural check rather than a size guess.
 *
 * The start offset is searched across one packet span instead of assuming 0:
 * a segment may carry a short leading prefix (an ID3 tag or a cut packet) and
 * still be perfectly playable.
 */
export const looksLikeMpegTs = (bytes: Uint8Array): boolean => {
  const TS_PACKET = 188;
  const SPAN = 4;
  if (bytes.length < TS_PACKET * SPAN) return false;
  for (let start = 0; start < TS_PACKET; start += 1) {
    let ok = true;
    for (let i = 0; i < SPAN; i += 1) {
      if (bytes[start + i * TS_PACKET] !== 0x47) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
};

/**
 * ISO-BMFF (MP4/fMP4) begins with a box whose type sits at bytes 4..8.
 * Accepts the boxes a media segment can legitimately start with.
 */
export const looksLikeIsoBmff = (bytes: Uint8Array): boolean => {
  if (bytes.length < 16) return false;
  const type = asciiHead(bytes.subarray(4, 8));
  return /^(ftyp|styp|moof|moov|sidx|emsg|free|skip)$/.test(type);
};

/**
 * True only for a body that structurally is a media segment.
 *
 * Being larger than 32 bytes and not looking like HTML is NOT proof that a
 * segment arrived in full — an aborted transfer leaves a valid-looking
 * prefix. Requiring a container signature rejects those, at the cost of
 * re-downloading one segment.
 */
export const isCompleteMediaSegment = (bytes: Uint8Array): boolean => {
  if (looksLikeErrorBody(bytes)) return false;
  return looksLikeMpegTs(bytes) || looksLikeIsoBmff(bytes);
};

export type DownloadedKind = 'segment' | 'sidecar' | 'file';

/** Legacy size-floor check, still used for sidecars and plain files. */
export const isPlausibleDownload = (
  bytes: Uint8Array,
  kind: DownloadedKind,
): boolean => {
  if (looksLikeErrorBody(bytes)) return false;
  if (kind === 'sidecar') return bytes.length >= 16;
  if (kind === 'file') return bytes.length >= 1024;
  return bytes.length >= 32;
};
