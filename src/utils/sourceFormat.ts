/**
 * Container typing for on-demand (VOD) sources.
 *
 * react-native-video builds the ExoPlayer media source from the `type` hint
 * alone — media3 never sniffs the response — so the hint IS the parser
 * choice. The VOD path used to borrow the live path's rule
 * (`liveSourceType`), whose extensionless default is `'m3u8'` because live
 * catalogues almost always serve HLS at extensionless URLs. On-demand
 * extractors are the opposite: extensionless URLs are routinely progressive
 * files (signed CDN links), and force-typing those `m3u8` handed a file to
 * the HLS parser, which failed as a malformed playlist and burned the
 * candidate. Worse, the probe had often SEEN the file's `Content-Type` and
 * thrown it away.
 *
 * The VOD rule, strongest evidence first:
 *
 *   1. probe — what the server actually answered (`Content-Type`, or a
 *      container the probe verified by reading the body);
 *   2. extension — the pathname's own suffix (never a substring test: a
 *      `.m3u8` in the query or host says nothing about the container);
 *   3. kind — the extractor's `'hls' | 'file'` claim, weakest because
 *      providers fold DASH into `'hls'` and guess at list time;
 *   4. unknown — say nothing (`undefined`), which media3 reads as a
 *      progressive container. For VOD that is the honest default; the
 *      live path keeps its own HLS default in `liveSourceType`.
 */

export type SourceContainer = 'hls' | 'dash' | 'progressive' | 'unknown';

/** The player-facing `type` hint; `undefined` = progressive container. */
export type OnDemandSourceType = 'm3u8' | 'mpd' | undefined;

export interface SourceFormatHints {
  /** `Content-Type` the probe observed, when it observed one. */
  contentType?: string | null;
  /** Container the probe verified (e.g. it read `#EXTM3U`), when known. */
  container?: SourceContainer | null;
  /** Extractor's list-time claim. */
  kind?: 'hls' | 'file' | null;
}

/** Pathname of a URI, lowercased; raw string (query/fragment cut) if unparseable. */
export const pathnameOf = (uri: string): string => {
  try {
    return new URL(uri).pathname.toLowerCase();
  } catch {
    return uri.split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
  }
};

/** Host only (never path/query), lowercased; null when unparseable. */
export const hostOfSourceUri = (uri: string | null | undefined): string | null => {
  if (!uri) return null;
  try {
    return new URL(uri).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
};

/** True only when the PATHNAME ends in `.m3u8`/`.m3u` — not query/host text. */
export const isHlsPathname = (uri: string): boolean =>
  /\.m3u8?$/.test(pathnameOf(uri));

const PROGRESSIVE_EXT_RE =
  /\.(mp4|m4v|mkv|webm|mov|ts|avi|flv|wmv|mpg|mpeg|3gp)$/;

/** Container named by the pathname extension alone; `unknown` if it names none. */
export const containerFromExtension = (uri: string): SourceContainer => {
  const path = pathnameOf(uri);
  if (/\.m3u8?$/.test(path)) return 'hls';
  if (/\.mpd$/.test(path)) return 'dash';
  if (PROGRESSIVE_EXT_RE.test(path)) return 'progressive';
  return 'unknown';
};

/**
 * Container a `Content-Type` supports, or null when it says nothing honest.
 * `application/octet-stream` is what many CDNs answer for everything,
 * playlists included, so it is not evidence either way.
 */
export const containerFromContentType = (
  contentType: string | null | undefined,
): SourceContainer | null => {
  const type = (contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (!type) return null;
  if (type.includes('mpegurl')) return 'hls';
  if (type.includes('dash+xml')) return 'dash';
  if (
    type.startsWith('video/') ||
    type.startsWith('audio/') ||
    type === 'application/mp4' ||
    type === 'application/x-matroska'
  ) {
    return 'progressive';
  }
  return null;
};

/**
 * Best-known container for a VOD source: probe > extension > kind > unknown.
 * A probe container of `'unknown'` is no evidence and falls through.
 */
export const sourceContainerOf = (
  uri: string,
  hints: SourceFormatHints = {},
): SourceContainer => {
  if (hints.container && hints.container !== 'unknown') return hints.container;
  const fromContentType = containerFromContentType(hints.contentType);
  if (fromContentType) return fromContentType;
  const fromExtension = containerFromExtension(uri);
  if (fromExtension !== 'unknown') return fromExtension;
  if (hints.kind === 'hls') return 'hls';
  if (hints.kind === 'file') return 'progressive';
  return 'unknown';
};

/**
 * The `type` hint to hand the player for a VOD source. Unknown is
 * `undefined` (progressive), never the live path's `'m3u8'` default.
 */
export const onDemandSourceType = (
  uri: string,
  hints: SourceFormatHints = {},
): OnDemandSourceType => {
  const container = sourceContainerOf(uri, hints);
  if (container === 'hls') return 'm3u8';
  if (container === 'dash') return 'mpd';
  return undefined;
};

/**
 * The other parser to try once when the first choice fails to PARSE.
 * A parsing error means the bytes are not what the hint claimed — the
 * classic case is an extensionless file typed as HLS (or an extensionless
 * playlist typed progressive) — so flipping the hint is a real second
 * chance for the same candidate instead of burning it. DASH gets no
 * alternate: a `.mpd` extension/probe is strong evidence, and neither
 * other parser reads a manifest. Returns `null` when there is no alternate
 * worth trying; the wrapper distinguishes "retry progressive"
 * (`{ type: undefined }`) from "no retry" (`null`).
 */
export const alternateSourceType = (
  current: OnDemandSourceType,
): { type: OnDemandSourceType } | null => {
  if (current === 'm3u8') return { type: undefined };
  if (current === undefined) return { type: 'm3u8' };
  return null;
};

/** Diagnostics label for a type hint (`undefined` reads as progressive). */
export const sourceTypeLabel = (type: OnDemandSourceType): string =>
  type ?? 'progressive';

// ---------------------------------------------------------------------------
// WebView-extracted typing (Batch 11B, QA115).
//
// An extracted URL carries evidence a REST candidate does not: the embed
// player's own declared MIME (video.js `src([{src, type}])` — ScreenScape
// sets an extensionless HLS URL with an mpegurl type, which the scraper
// used to read for its emit decision and then throw away). And two hosts
// kept arriving extensionless and dying `io progressive`: cineflix.tech
// (ScreenScape's HLS front, played in-page by video.js/VHS) and
// *.workers.dev playlist proxies. Typed progressive, an HLS playlist
// fails as an io error with no alternate-type retry; typed m3u8, a
// progressive file fails as a PARSING error, which PlayerCore already
// retries once with the alternate type. So for an ambiguous extracted
// URL on those hosts, HLS-first is the recoverable guess.
//
// Precedence: probe > extension > declared MIME > host hint > unknown.
// The host hint applies ONLY to extracted sources — a REST/direct
// extensionless workers.dev file keeps the honest progressive default.
// ---------------------------------------------------------------------------

export interface ExtractedFormatHints extends SourceFormatHints {
  /** MIME the embed player declared for this URL, when captured. */
  mimeType?: string | null;
}

const EXTRACTED_HLS_HOST_RE = /(^|\.)cineflix\.tech$|(^|\.)workers\.dev$/;

export const extractedHostHintContainer = (
  uri: string,
): SourceContainer | null => {
  const host = hostOfSourceUri(uri);
  return host && EXTRACTED_HLS_HOST_RE.test(host) ? 'hls' : null;
};

/** Best-known container for a WebView-extracted source. */
export const extractedContainerOf = (
  uri: string,
  hints: ExtractedFormatHints = {},
): SourceContainer => {
  const base = sourceContainerOf(uri, {
    contentType: hints.contentType,
    container: hints.container,
    // Declared MIME is stronger than an extractor kind claim but weaker
    // than probe/extension, both of which sourceContainerOf checks
    // before `kind` — so fold it in as the kind-equivalent evidence.
    kind:
      containerFromContentType(hints.mimeType) === 'hls'
        ? 'hls'
        : containerFromContentType(hints.mimeType) === 'progressive'
          ? 'file'
          : hints.kind,
  });
  if (base !== 'unknown') return base;
  // A declared DASH MIME names a container the kind fold cannot express.
  if (containerFromContentType(hints.mimeType) === 'dash') return 'dash';
  return extractedHostHintContainer(uri) ?? 'unknown';
};

/** The `type` hint to hand the player for a WebView-extracted source. */
export const extractedSourceType = (
  uri: string,
  hints: ExtractedFormatHints = {},
): OnDemandSourceType => {
  const container = extractedContainerOf(uri, hints);
  if (container === 'hls') return 'm3u8';
  if (container === 'dash') return 'mpd';
  return undefined;
};

// ---------------------------------------------------------------------------
// Codec signals from provider labels.
//
// At list time the only codec evidence is text: the source name and quality
// badge providers print ("1080p x265", "HEVC 10bit DTS", "x264 AAC") and
// occasionally the URI filename. That is a claim, not a probe — but it is
// the claim that predicts the commonest device failures: HEVC Main10 and
// DTS/AC3 audio are exactly what cheap Android boxes and many phones cannot
// decode, while x264/AAC plays everywhere. Points are bounded so a codec
// claim can reorder near-equals but never outvote language/readiness (see
// the weight contract in `sourceRanking`).
// ---------------------------------------------------------------------------

export interface CodecSignal {
  points: number;
  /** Short tags found, e.g. `['x265', '10bit', 'dts']` — diagnostics-safe. */
  tags: string[];
  reason: string;
}

const CODEC_RULES: ReadonlyArray<{
  tag: string;
  pattern: RegExp;
  points: number;
}> = [
  { tag: 'x265', pattern: /\b(x265|h\.?265|hevc)\b/, points: -15 },
  { tag: '10bit', pattern: /\b(10\s?-?bit|main\s?10|hdr10|dolby\s?vision|dovi)\b/, points: -8 },
  { tag: 'dts', pattern: /\b(dts|dts-?hd|truehd|atmos)\b/, points: -10 },
  { tag: 'ac3', pattern: /\b(ac-?3|e-?ac-?3|ddp?5\.1|5\.1)\b/, points: -6 },
  { tag: 'x264', pattern: /\b(x264|h\.?264|avc)\b/, points: 8 },
  { tag: 'aac', pattern: /\baac\b/, points: 5 },
];

export const CODEC_POINTS_MIN = -25;
export const CODEC_POINTS_MAX = 12;

/**
 * Codec compatibility signal from a candidate's name/quality/URI text.
 * The URI is read for its pathname only and never echoed into the reason.
 */
export const codecSignalForSource = (input: {
  name?: string | null;
  quality?: string | null;
  uri?: string | null;
}): CodecSignal => {
  const text = `${input.name ?? ''} ${input.quality ?? ''} ${pathnameOf(
    input.uri ?? '',
  )}`.toLowerCase();
  const tags: string[] = [];
  let points = 0;
  for (const rule of CODEC_RULES) {
    if (rule.pattern.test(text)) {
      tags.push(rule.tag);
      points += rule.points;
    }
  }
  points = Math.max(CODEC_POINTS_MIN, Math.min(CODEC_POINTS_MAX, points));
  return {
    points,
    tags,
    reason: tags.length
      ? `codec claim ${tags.join('+')} (${points >= 0 ? '+' : ''}${points})`
      : 'no codec claim in provider label',
  };
};
