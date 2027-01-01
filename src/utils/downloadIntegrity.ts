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

// ---------------------------------------------------------------------------
// Post-download container integrity (P0-B: DEF-03, DEF-37).
//
// A single-file transfer cut before its moov atom can pass the head sniff
// (ftyp is at byte 0) and the size floor, then fail (or play corrupt) in the
// player. Fixed head/tail byte scans fail on large non-fast-start MP4s
// (moov > 16 KB), 32-bit sizes >= 16 MB (bytes[0] !== 0), and collide with
// fake "moov" bytes inside mdat payloads. `hasTopLevelIsoBmffBox` walks
// top-level ISO-BMFF box headers (32-bit, 64-bit largesize when size === 1,
// and EOF-spanning size === 0) via bounded 16-byte range reads — never
// reading media payloads or multi-GB files into JS memory.
// ---------------------------------------------------------------------------

export const MAX_ISO_BMFF_BOXES = 4096;
export const MPEG_TS_PACKET_SIZE = 188;

export type RangeReader = (
  offset: number,
  length: number,
) => Promise<Uint8Array> | Uint8Array;

export interface IsoBmffWalkOptions {
  /** Hard cap on inspected top-level boxes so pathological files terminate. */
  maxBoxes?: number;
  /** Optional abort signal checked before every box-header read. */
  signal?: { aborted: boolean };
}

export type IsoBmffWalkReason =
  | 'found'
  | 'not_found'
  | 'empty_or_short'
  | 'invalid_size'
  | 'truncated_box'
  | 'invalid_type'
  | 'max_boxes_exceeded'
  | 'aborted';

export interface IsoBmffWalkResult {
  found: boolean;
  boxesInspected: number;
  reason: IsoBmffWalkReason;
}

const isPrintableFourCC = (bytes: Uint8Array, start: number): boolean => {
  for (let i = 0; i < 4; i += 1) {
    const b = bytes[start + i];
    if (b < 0x20 || b > 0x7e) return false;
  }
  return true;
};

/**
 * Bounded top-level ISO-BMFF box-header walker per ISO/IEC 14496-12.
 *
 * Handles:
 *   - standard 32-bit big-endian sizes (>= 8)
 *   - extended 64-bit `largesize` headers when `size === 1`
 *   - EOF-spanning boxes when `size === 0`
 *
 * Rejects malformed sizes (`2..7`, `largesize < 16`), non-printable 4CCs,
 * truncated boxes extending past `fileSize`, zero-payload `targetType` boxes,
 * and files exceeding `maxBoxes`. Reads at most 16 bytes per box header.
 */
export const hasTopLevelIsoBmffBox = async (
  fileSize: number,
  readRange: RangeReader,
  targetType: string,
  options: IsoBmffWalkOptions = {},
): Promise<IsoBmffWalkResult> => {
  if (targetType.length !== 4) {
    return { found: false, boxesInspected: 0, reason: 'invalid_type' };
  }
  if (!Number.isFinite(fileSize) || fileSize < 8) {
    return { found: false, boxesInspected: 0, reason: 'empty_or_short' };
  }

  const maxBoxes = options.maxBoxes ?? MAX_ISO_BMFF_BOXES;
  let offset = 0;
  let boxesInspected = 0;

  while (offset + 8 <= fileSize) {
    if (options.signal?.aborted) {
      return { found: false, boxesInspected, reason: 'aborted' };
    }
    if (boxesInspected >= maxBoxes) {
      return { found: false, boxesInspected, reason: 'max_boxes_exceeded' };
    }

    const toRead = Math.min(16, fileSize - offset);
    const header = await readRange(offset, toRead);
    if (header.length < 8) {
      return { found: false, boxesInspected, reason: 'truncated_box' };
    }
    if (!isPrintableFourCC(header, 4)) {
      return { found: false, boxesInspected, reason: 'invalid_type' };
    }

    const view = new DataView(
      header.buffer,
      header.byteOffset,
      header.byteLength,
    );
    const size32 = view.getUint32(0, false);
    const boxType = asciiHead(header.subarray(4, 8), 4);
    const remaining = fileSize - offset;

    let headerLen = 8;
    let boxSize = 0;
    if (size32 === 0) {
      boxSize = remaining;
    } else if (size32 === 1) {
      if (header.length < 16) {
        return { found: false, boxesInspected, reason: 'truncated_box' };
      }
      const large = view.getBigUint64(8, false);
      if (large < 16n) {
        return { found: false, boxesInspected, reason: 'invalid_size' };
      }
      if (large > BigInt(remaining)) {
        return { found: false, boxesInspected, reason: 'truncated_box' };
      }
      headerLen = 16;
      boxSize = Number(large);
    } else if (size32 < 8) {
      return { found: false, boxesInspected, reason: 'invalid_size' };
    } else {
      if (size32 > remaining) {
        return { found: false, boxesInspected, reason: 'truncated_box' };
      }
      boxSize = size32;
    }

    boxesInspected += 1;
    if (boxType === targetType) {
      if (boxSize <= headerLen) {
        return { found: false, boxesInspected, reason: 'truncated_box' };
      }
      return { found: true, boxesInspected, reason: 'found' };
    }

    offset += boxSize;
  }

  return {
    found: false,
    boxesInspected,
    reason: offset < fileSize ? 'truncated_box' : 'not_found',
  };
};

/**
 * Legacy fixed-window byte scan. Kept only for compatibility with callers
 * that do not have seekable file access; production downloaders must use
 * `hasTopLevelIsoBmffBox` via `validateMediaFileWithHandle`.
 * @deprecated Use `hasTopLevelIsoBmffBox`.
 */
export const windowHasBox = (bytes: Uint8Array, type: string): boolean => {
  if (type.length !== 4) return false;
  for (let i = 0; i + 8 <= bytes.length; i += 1) {
    if (
      bytes[i] === 0 &&
      bytes[i + 4] === type.charCodeAt(0) &&
      bytes[i + 5] === type.charCodeAt(1) &&
      bytes[i + 6] === type.charCodeAt(2) &&
      bytes[i + 7] === type.charCodeAt(3)
    ) {
      return true;
    }
  }
  return false;
};

const MP4_SNIF_F_EXTS = new Set(['mp4', 'm4v', 'mov', 'm4a']);

/** Extensions whose containers carry a moov box and so need the trailer check. */
export const needsMoovTrailerCheck = (ext: string): boolean =>
  MP4_SNIF_F_EXTS.has(ext.replace(/^\./, '').toLowerCase());

/**
 * Legacy fixed-window MP4 check. Cannot handle moov boxes > 16 KB, 32-bit
 * sizes >= 16 MB, or `mdat` byte collisions; production code uses
 * `hasTopLevelIsoBmffBox`.
 * @deprecated Use `hasTopLevelIsoBmffBox`.
 */
export const validateIsoBmffTransfer = (
  head: Uint8Array,
  tail: Uint8Array,
): boolean => windowHasBox(head, 'moov') || windowHasBox(tail, 'moov');

/**
 * MPEG-TS tail validation: requires packet-aligned length (multiple of 188
 * bytes when `totalSize > 0`) AND actual `0x47` sync bytes at 188-byte
 * packet intervals counting back from EOF. Rejects empty, truncated, and
 * garbage tails — including garbage whose length happens to be `188 * N`.
 */
export const validateTsTransfer = (
  tail: Uint8Array,
  totalSize: number,
): boolean => {
  if (!tail.length || tail.length < MPEG_TS_PACKET_SIZE) return false;

  if (totalSize > 0) {
    if (totalSize < MPEG_TS_PACKET_SIZE) return false;
    if (totalSize % MPEG_TS_PACKET_SIZE !== 0) return false;
    const fullPackets = Math.floor(tail.length / MPEG_TS_PACKET_SIZE);
    const checkCount = Math.min(fullPackets, 8);
    if (checkCount < 1) return false;
    for (let k = 1; k <= checkCount; k += 1) {
      if (tail[tail.length - k * MPEG_TS_PACKET_SIZE] !== 0x47) return false;
    }
    return true;
  }

  // Unknown totalSize (0): require at least 4 contiguous EOF-aligned packets
  // with 0x47 sync bytes at every 188-byte boundary.
  const MIN_SYNC_PACKETS = 4;
  if (tail.length < MPEG_TS_PACKET_SIZE * MIN_SYNC_PACKETS) return false;
  for (let k = 1; k <= MIN_SYNC_PACKETS; k += 1) {
    if (tail[tail.length - k * MPEG_TS_PACKET_SIZE] !== 0x47) return false;
  }
  return true;
};
