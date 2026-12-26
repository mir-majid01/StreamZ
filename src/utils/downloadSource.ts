/**
 * Pure helpers for offline-download source identity.
 *
 * extForUrl: extension from the last path segment only, allowlisted per
 * kind. The old version took the last dot in the whole URL, so
 * `https://cdn.example.io/v` yielded `io/v` (a path, not an extension)
 * and downloads failed writing into a nonexistent subdirectory.
 *
 * Fingerprint: binds on-disk segments to the exact encode/dub they came
 * from. Resume used to trust positional segment files from any previous
 * stream, silently splicing two encodes/dubs into one corrupt file.
 * Signed query strings and headers are excluded so token rotation does
 * not purge; path-token CDNs false-mismatch into a safe re-download.
 */

export type DownloadExtKind = 'segment' | 'init' | 'file';

const EXT_ALLOWLIST: Record<DownloadExtKind, Set<string>> = {
  segment: new Set(['ts', 'm4s', 'mp4', 'm4a', 'aac', 'ac3', 'ec3']),
  init: new Set(['mp4', 'm4s']),
  file: new Set(['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'ts']),
};

const EXT_FALLBACK: Record<DownloadExtKind, string> = {
  segment: 'ts',
  init: 'mp4',
  file: 'mp4',
};

export const extForUrl = (url: string, kind: DownloadExtKind): string => {
  const path = url.split(/[?#]/)[0];
  const lastSegment = path.slice(path.lastIndexOf('/') + 1);
  const dot = lastSegment.lastIndexOf('.');
  if (dot <= 0 || dot === lastSegment.length - 1) return EXT_FALLBACK[kind];
  const ext = lastSegment.slice(dot + 1).toLowerCase();
  if (!/^[a-z0-9]{2,5}$/.test(ext)) return EXT_FALLBACK[kind];
  return EXT_ALLOWLIST[kind].has(ext) ? ext : EXT_FALLBACK[kind];
};

/** URI path with query/fragment stripped — signing tokens must not matter. */
export const uriPathOnly = (uri: string): string => {
  try {
    return new URL(uri).pathname;
  } catch {
    return uri.split(/[?#]/)[0];
  }
};

export interface FingerprintPlaylist {
  segments: Array<{ uri: string; duration: number }>;
  keys: Array<{ method: string; uri: string }>;
  mapInits: string[];
  targetDuration: number;
  totalDuration: number;
}

export interface DownloadFingerprintInput {
  qualityHeight: number;
  audioLanguage?: string | null;
  variant?: {
    width: number;
    height: number;
    bandwidth: number;
    codecs?: string;
    audioGroupId?: string;
  } | null;
  audio?: {
    groupId: string;
    name: string;
    language?: string;
    channels?: string;
  } | null;
  video: FingerprintPlaylist;
  audioPlaylist?: FingerprintPlaylist | null;
}

const playlistPart = (p: FingerprintPlaylist): string =>
  [
    `n=${p.segments.length}`,
    `td=${p.targetDuration}`,
    `tot=${p.totalDuration.toFixed(3)}`,
    `dur=${p.segments.map((s) => s.duration.toFixed(3)).join(',')}`,
    `seg=${p.segments.map((s) => uriPathOnly(s.uri)).join('|')}`,
    `key=${p.keys.map((k) => `${k.method}:${uriPathOnly(k.uri)}`).join('|')}`,
    `init=${p.mapInits.map(uriPathOnly).join('|')}`,
  ].join(';');

const hashString = (input: string): string => {
  // FNV-1a + djb2 combined, same pattern as nativeSubtitleCache.
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    fnv = Math.imul(fnv ^ c, 0x01000193);
    djb = Math.imul(djb, 33) ^ c;
  }
  return `${(fnv >>> 0).toString(16)}-${(djb >>> 0).toString(16)}`;
};

export const downloadSourceFingerprint = (
  input: DownloadFingerprintInput,
): string => {
  const canonical = [
    `q=${input.qualityHeight}`,
    `lang=${(input.audioLanguage ?? '').toLowerCase()}`,
    input.variant
      ? `v=${input.variant.width}x${input.variant.height}@${input.variant.bandwidth}:${input.variant.codecs ?? ''}:${input.variant.audioGroupId ?? ''}`
      : 'v=none',
    input.audio
      ? `a=${input.audio.groupId}:${input.audio.name}:${input.audio.language ?? ''}:${input.audio.channels ?? ''}`
      : 'a=none',
    `video[${playlistPart(input.video)}]`,
    input.audioPlaylist ? `audio[${playlistPart(input.audioPlaylist)}]` : 'audio[none]',
  ].join('\n');
  return hashString(canonical);
};

/**
 * Container sniff for single-file downloads. Returns the detected
 * extension or null when the head matches no known media container
 * (error pages, truncated-to-nothing, wrong content).
 */
export const sniffContainerExt = (bytes: Uint8Array): string | null => {
  if (bytes.length < 16) return null;
  const ascii = (from: number, to: number) =>
    String.fromCharCode(...bytes.subarray(from, to));
  // ISO-BMFF: box type at 4..8
  if (/^(ftyp|styp|moof|moov|sidx|free|skip)$/.test(ascii(4, 8))) return 'mp4';
  // EBML (mkv/webm)
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3)
    return 'mkv';
  // RIFF AVI
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'AVI ') return 'avi';
  // MPEG-TS sync cadence
  if (bytes.length >= 188 * 4) {
    for (let start = 0; start < 188; start += 1) {
      if (
        bytes[start] === 0x47 &&
        bytes[start + 188] === 0x47 &&
        bytes[start + 376] === 0x47 &&
        bytes[start + 564] === 0x47
      ) {
        return 'ts';
      }
    }
  }
  return null;
};
