/**
 * HLS master-playlist parsing utilities.
 *
 * Quality selection stays on the master playlist. Android pins a rendition
 * with `selectedVideoTrack` (RESOLUTION / AUTO); iOS uses `maxBitRate`.
 * Swapping `source.uri` to a variant child playlist drops demuxed AUDIO
 * groups (`#EXT-X-MEDIA:TYPE=AUDIO`) — Auto has sound, 1080p does not.
 * Do not rewrite or locally host a filtered master (iOS cannot play
 * `file://` HLS).
 *
 * A master playlist looks like:
 *
 *   #EXTM3U
 *   #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",URI="audio.m3u8"
 *   #EXT-X-STREAM-INF:BANDWIDTH=4200000,RESOLUTION=1920x1080,AUDIO="aac"
 *   1080p/index.m3u8
 *   #EXT-X-STREAM-INF:BANDWIDTH=2100000,RESOLUTION=1280x720,AUDIO="aac"
 *   720p/index.m3u8
 *   ...
 *
 * A media playlist (single-quality) will not contain any `#EXT-X-STREAM-INF`
 * lines, in which case there is nothing to pick between and callers should
 * hide the quality control.
 */

export interface Variant {
  /** Absolute URI of the child playlist for this variant. */
  uri: string;
  /** Native pixel width. */
  width: number;
  /** Native pixel height. */
  height: number;
  /** Peak bandwidth in bits-per-second (from `BANDWIDTH=`). 0 if unknown. */
  bandwidth: number;
  /** Human-readable label, e.g. `"1080p"`, `"720p"`, `"480p"`. */
  label: string;
  /** Raw `CODECS=` list from `#EXT-X-STREAM-INF`, if present. */
  codecs?: string;
  /** `AUDIO=` group id referenced by `#EXT-X-STREAM-INF`, if any. */
  audioGroupId?: string;
}

export interface HlsAudioRendition {
  groupId: string;
  name: string;
  language?: string;
  uri?: string;
  isDefault: boolean;
  autoselect: boolean;
  /**
   * `CHANNELS` from `#EXT-X-MEDIA`, e.g. `"2"` (stereo) or `"6"` (5.1).
   *
   * This is the one piece of *audio quality* the manifest actually states.
   * Two dubs of the same film are routinely not the same quality — one is a
   * stereo copy, the other a 5.1 master — and the channel count is what the
   * user needs to see to tell them apart.
   */
  channels?: string;
}

/**
 * How a playlist behaves over time.
 *
 *   * `VOD`    — finite. The playlist is complete (`#EXT-X-ENDLIST`) or
 *                explicitly declares `#EXT-X-PLAYLIST-TYPE:VOD`.
 *   * `LIVE`   — still growing (`#EXT-X-PLAYLIST-TYPE:EVENT` without an end
 *                list). Its reported duration is a sliding window, not the
 *                runtime of the title.
 *   * `UNKNOWN`— not enough evidence. Failed fetches, missing markers and
 *                ambiguous manifests all land here so callers stay
 *                conservative instead of guessing.
 */
export type HlsPlaylistType = 'VOD' | 'LIVE' | 'UNKNOWN';

export interface HlsMasterInfo {
  ok: boolean;
  isMaster: boolean;
  variants: Variant[];
  audioRenditions: HlsAudioRendition[];
  /**
   * Playlist type classification derived from manifest metadata.
   *
   * A *master* playlist is never classified from its own text — the VOD/LIVE
   * markers live on the child media playlists — so it stays `UNKNOWN` unless
   * the caller asked for child-driven classification
   * (`FetchHlsMasterInfoOptions.classifyFromChildren`).
   */
  playlistType: HlsPlaylistType;
  /**
   * Sum of `#EXTINF` durations of the (median) child media playlist, or of
   * the media playlist itself when the URI served one directly. Null when
   * not probed/unknown. Used to corroborate truncated-stream verdicts.
   */
  playlistDurationSeconds: number | null;
}

/**
 * Score a variant for decode/quality preference. Higher is better.
 *
 * Design principles:
 *   * Resolution band dominates: a 1080p HEVC rendition still beats a 480p
 *     AVC one. Codec adjustments only reorder WITHIN a band.
 *   * Within a band, prefer what cheap Android boxes and mid-range phones
 *     actually decode: AVC over HEVC, and AAC (`mp4a`) audio over
 *     AC-3/E-AC-3/DTS. Dolby Vision and HEVC Main10 (10-bit) used to earn
 *     BONUSES here; on hardware without those decoders that steered ABR
 *     pinning at renditions that error or fall back to software decode, so
 *     they are now gated with penalties instead.
 *   * Account for codec profile hints from the codec string where parseable
 *     (e.g. avc1.640028 = AVC High; hev1.2.4.L153 = HEVC Main10).
 *   * Use resolution and bitrate as the dominant tiebreakers — these correlate
 *     with perceived quality more than codec family alone.
 *
 * Because the app runs in React Native JS without access to the device's
 * MediaCodec capabilities list, this is a heuristic, not a device query.
 * Callers that can probe actual decoder support should override this ordering.
 */
export const variantScore = (variant: Variant): number => {
  const c = (variant.codecs ?? '').toLowerCase();
  let score = 0;

  // --- Resolution band (dominant factor) ---
  if (variant.height >= 2160) score += 4000;
  else if (variant.height >= 1440) score += 3000;
  else if (variant.height >= 1080) score += 2000;
  else if (variant.height >= 720) score += 1000;
  else if (variant.height >= 480) score += 500;
  else if (variant.height >= 360) score += 300;
  else if (variant.height > 0) score += 100;

  // --- Bitrate (secondary tiebreak within same resolution) ---
  // Scale down so a small bitrate difference never overrides a resolution band.
  score += Math.round(variant.bandwidth / 20_000);

  // --- Codec family (decodeability within the resolution band) ---
  const isAvc = /avc1|avc3/.test(c);
  const isHevc = /hev1|hvc1/.test(c);
  const isDolbyVision = /dvh1|dvhe|dvav/.test(c);

  if (isDolbyVision) score -= 150; // DV decoders are rare; do not steer pins at it
  else if (isAvc) score += 100;    // AVC is widely decodeable
  else if (isHevc) score += 25;    // HEVC: efficient, but decoder support varies
  // Unknown codecs get no codec bonus — fall through to resolution/bitrate.

  // --- Audio codec: AAC everywhere, surround codecs are the failure mode ---
  if (/mp4a/.test(c)) score += 60;
  else if (/ac-3|ec-3/.test(c)) score -= 40;
  else if (/dtsc|dtse|dtsh|dtsl/.test(c)) score -= 60;

  // --- Codec profile hints from the codec string ---
  // AVC: avc1.PPPLLLL where PPP is hex profile (64=High, 4d=Main, 42=Baseline)
  // HEVC: hev1.P.LLL.TTT where P is profile (1=Main, 2=Main10)
  const avcProfileMatch = c.match(/avc1\.([0-9a-f]{2})/);
  if (avcProfileMatch) {
    const profile = parseInt(avcProfileMatch[1], 16);
    if (profile >= 0x64) score += 50;   // High profile
    else if (profile >= 0x4d) score += 25; // Main profile
    // Baseline and below get no bonus
  }
  const hevcProfileMatch = c.match(/(?:hev1|hvc1)\.([0-9]+)\./);
  if (hevcProfileMatch) {
    const profile = parseInt(hevcProfileMatch[1], 10);
    // Main10 / 10-bit needs a 10-bit decoder path many devices lack; gate
    // it below 8-bit HEVC instead of bonusing the HDR fidelity.
    if (profile >= 2) score -= 40;
    else if (profile === 1) score += 25; // Main profile
  }

  return score;
};

/**
 * Pick the better of two variants. Higher score wins; equal scores keep the
 * existing variant (stable, no flip-flopping).
 */
export const isPreferredVariant = (
  candidate: Variant,
  existing: Variant,
): boolean => {
  return variantScore(candidate) > variantScore(existing);
};

/** Extract a key/value from a `#EXT-X-STREAM-INF` attribute list. */
const attr = (line: string, key: string): string | undefined => {
  // Attributes look like KEY=VALUE where VALUE is either a quoted string or an
  // unquoted token (including WxH resolutions with `x` separator).
  const re = new RegExp(`${key}=("[^"]*"|[^,]+)`, 'i');
  const match = re.exec(line);
  if (!match) return undefined;
  return match[1].replace(/^"|"$/g, '');
};

/**
 * Classify a playlist as VOD, LIVE, or UNKNOWN based on manifest metadata.
 *
 * Classification rules (HLS spec):
 *   * `#EXT-X-ENDLIST` present → the playlist is complete → VOD.
 *     This wins over `#EXT-X-PLAYLIST-TYPE:EVENT`: an EVENT playlist that has
 *     an end list is finished, and only a *growing* playlist lacks one.
 *   * `#EXT-X-PLAYLIST-TYPE:VOD` → the playlist is complete → VOD.
 *   * `#EXT-X-PLAYLIST-TYPE:EVENT` without an end list → still growing →
 *     LIVE. Never confirmed VOD.
 *   * No end list and no playlist-type → insufficient evidence → UNKNOWN.
 *
 * Note: master playlists typically point to variant playlists and never
 * carry these markers themselves. When the master lacks explicit markers,
 * UNKNOWN is the safe result — truncated-stream detection stays off rather
 * than risking a false positive on a live stream.
 */
export const classifyPlaylistType = (text: string): HlsPlaylistType => {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('#EXTM3U')) return 'UNKNOWN';

  // `#EXT-X-ENDLIST` is the strongest signal: the playlist is complete, so it
  // is finite regardless of the declared playlist type.
  if (/#EXT-X-ENDLIST/.test(trimmed)) return 'VOD';

  const playlistTypeMatch = /#EXT-X-PLAYLIST-TYPE:\s*(\S+)/i.exec(trimmed);
  if (playlistTypeMatch) {
    const type = playlistTypeMatch[1].toUpperCase();
    if (type === 'VOD') return 'VOD';
    if (type === 'EVENT') return 'LIVE';
  }

  return 'UNKNOWN';
};

/**
 * Parse the text of an HLS master playlist into a normalized `Variant[]`.
 *
 * Returns an empty array if the text does not contain any variant streams
 * (e.g. it is already a media playlist), so callers can treat "no variants"
 * as "hide the picker".
 */
export const formatResolutionLabel = (
  width: number,
  height: number,
  bandwidth: number,
): string => {
  if (height >= 2000 || width >= 3600) return '2160p';
  if (height >= 1350 || width >= 2450) return '1440p';
  if (height >= 1000 || width >= 1860) return '1080p';
  if (height >= 680 || width >= 1220) return '720p';
  if (height >= 450 || width >= 800) return '480p';
  if (height >= 340 || width >= 580) return '360p';
  if (height > 0) return `${height}p`;
  return bandwidth > 0 ? `${Math.round(bandwidth / 1000)}kbps` : 'Auto';
};

export const parseMasterPlaylist = (
  text: string,
  masterUri: string,
): Variant[] => {
  if (!text.startsWith('#EXTM3U')) return [];
  if (!text.includes('#EXT-X-STREAM-INF')) return [];

  const lines = text.split(/\r?\n/);
  const variants: Variant[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;

    // The URI is the next non-comment, non-empty line.
    let uriLine: string | undefined;
    for (let j = i + 1; j < lines.length; j++) {
      const candidate = lines[j].trim();
      if (!candidate) continue;
      if (candidate.startsWith('#')) continue;
      uriLine = candidate;
      break;
    }
    if (!uriLine) continue;

    const resolution = attr(line, 'RESOLUTION');
    const bandwidth = Number(attr(line, 'BANDWIDTH') ?? '0') || 0;
    let width = 0;
    let height = 0;
    if (resolution) {
      const [w, h] = resolution.toLowerCase().split('x');
      width = Number(w) || 0;
      height = Number(h) || 0;
    }

    let absoluteUri = uriLine;
    try {
      absoluteUri = new URL(uriLine, masterUri).toString();
    } catch {
      // If the master URI isn't parseable (rare), fall back to the raw string.
    }

    const codecs = attr(line, 'CODECS');
    const audioGroupId = attr(line, 'AUDIO');
    const label = formatResolutionLabel(width, height, bandwidth);

    variants.push({
      uri: absoluteUri,
      width,
      height,
      bandwidth,
      label,
      codecs,
      audioGroupId,
    });
  }

  // Dedupe by canonical tier/height: prefer AVC over HEVC/DV so Android offline
  // playback does not pick a 10-bit HDR rendition the OEM decoder cannot handle,
  // while keeping distinct bitrate-only variants apart when height is 0.
  const byKey = new Map<string, Variant>();
  for (const v of variants) {
    const key = v.height > 0 ? `h:${v.height}` : `b:${v.bandwidth || v.uri}`;
    const existing = byKey.get(key);
    if (!existing || isPreferredVariant(v, existing)) {
      byKey.set(key, v);
    }
  }

  return Array.from(byKey.values()).sort(
    (a, b) => b.height - a.height || b.bandwidth - a.bandwidth,
  );
};

export const parseMasterAudioRenditions = (
  text: string,
  masterUri: string,
): HlsAudioRendition[] => {
  if (!text.startsWith('#EXTM3U')) return [];
  const renditions: HlsAudioRendition[] = [];
  const seen = new Set<string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    const attrs = line.slice(13);
    if ((attr(attrs, 'TYPE') ?? '').toUpperCase() !== 'AUDIO') continue;

    const groupId = attr(attrs, 'GROUP-ID') ?? 'default';
    const rawUri = attr(attrs, 'URI');
    let absUri: string | undefined;
    if (rawUri) {
      try {
        absUri = new URL(rawUri, masterUri).toString();
      } catch {
        absUri = rawUri;
      }
    }
    const language = attr(attrs, 'LANGUAGE')?.trim() || undefined;
    const channels = attr(attrs, 'CHANNELS')?.trim() || undefined;
    const name = attr(attrs, 'NAME')?.trim() || language || `Audio ${renditions.length + 1}`;
    const isDefault = (attr(attrs, 'DEFAULT') ?? '').toUpperCase() === 'YES';
    const autoselect = (attr(attrs, 'AUTOSELECT') ?? '').toUpperCase() === 'YES';

    const dedupeKey = `${groupId}|${(language ?? '').toLowerCase()}|${name.toLowerCase()}|${absUri ?? ''}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    renditions.push({
      groupId,
      name,
      language,
      uri: absUri,
      isDefault,
      autoselect,
      ...(channels ? { channels } : {}),
    });
  }

  return renditions;
};

export const parseMasterPlaylistFull = (
  text: string,
  masterUri: string,
): Omit<HlsMasterInfo, 'ok'> => {
  const variants = parseMasterPlaylist(text, masterUri);
  const audioRenditions = parseMasterAudioRenditions(text, masterUri);
  return {
    isMaster: variants.length > 0,
    variants,
    audioRenditions,
    playlistType: classifyPlaylistType(text),
    playlistDurationSeconds: null,
  };
};

/**
 * Wall-clock timeout for playlist fetches. React Native's `fetch` has no
 * default timeout, so we belt-and-brace with an `AbortController`.
 */
const PLAYLIST_PROBE_TIMEOUT_MS = 9_000;
const PLAYLIST_FETCH_TIMEOUT_MS = 20_000;

/**
 * How long a playlist response may be reused.
 *
 * The detail screen probes a stream's manifest and the player probes it again
 * moments later; without a cache the same master *and* the same child media
 * playlists are downloaded twice. 60s is short enough that a rotated live
 * window or a re-signed URL is picked up quickly, and long enough to cover
 * the detail → playback transition.
 */
const PLAYLIST_CACHE_TTL_MS = 60_000;
/** Bound on cached entries so a long session cannot grow the cache forever. */
const PLAYLIST_CACHE_MAX_ENTRIES = 32;

interface PlaylistTextCacheEntry {
  at: number;
  text: string;
}

const playlistTextCache = new Map<string, PlaylistTextCacheEntry>();
const inFlightPlaylistText = new Map<string, Promise<string | null>>();

/** Stable, non-cryptographic hash so auth headers never live in a map key. */
const hashString = (value: string): string => {
  let hash = 5381;
  for (let i = 0; i < value.length; i += 1) {
    hash = ((hash << 5) + hash + value.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
};

const playlistCacheKey = (uri: string, headers?: Record<string, string>): string => {
  if (!headers) return uri;
  const fingerprint = Object.keys(headers)
    .sort()
    .map((key) => `${key}=${headers[key]}`)
    .join('\n');
  return `${uri}\n#${hashString(fingerprint)}`;
};

const fetchWithTimeout = async (
  uri: string,
  init: RequestInit & { headers?: Record<string, string> } = {},
  timeoutMs: number = PLAYLIST_FETCH_TIMEOUT_MS,
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(uri, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Fetch a playlist body as text, optionally reusing a recent response.
 *
 * Returns `null` on network failure or a non-2xx response so callers can
 * distinguish "could not fetch" from "fetched but unparsable".
 */
const fetchPlaylistText = async (
  uri: string,
  headers?: Record<string, string>,
  timeoutMs: number = PLAYLIST_FETCH_TIMEOUT_MS,
  reuseCached: boolean = false,
): Promise<string | null> => {
  const key = playlistCacheKey(uri, headers);
  if (reuseCached) {
    const cached = playlistTextCache.get(key);
    if (cached && Date.now() - cached.at < PLAYLIST_CACHE_TTL_MS) {
      return cached.text;
    }
    const pending = inFlightPlaylistText.get(key);
    if (pending) return pending;
  }

  const request = (async () => {
    try {
      const res = await fetchWithTimeout(uri, { headers }, timeoutMs);
      if (!res.ok) return null;
      return await res.text();
    } catch {
      return null;
    }
  })();

  if (reuseCached) inFlightPlaylistText.set(key, request);
  try {
    const text = await request;
    if (reuseCached && text != null) {
      playlistTextCache.set(key, { at: Date.now(), text });
      while (playlistTextCache.size > PLAYLIST_CACHE_MAX_ENTRIES) {
        const oldest = playlistTextCache.keys().next();
        if (oldest.done) break;
        playlistTextCache.delete(oldest.value);
      }
    }
    return text;
  } finally {
    if (reuseCached) inFlightPlaylistText.delete(key);
  }
};

export interface FetchHlsMasterInfoOptions {
  /**
   * Classify the stream from its child media playlists instead of the master
   * text. Required to get a meaningful `playlistType` for a real master
   * playlist, because the VOD/LIVE markers live on the children.
   */
  classifyFromChildren?: boolean;
  /**
   * Classify from this variant's child playlist only — used when the player
   * has pinned a specific rendition, so the classification reflects the
   * stream that is actually being played rather than an arbitrary variant.
   */
  preferredVariantUri?: string;
  /** Reuse a recently fetched manifest instead of downloading it again. */
  reuseCached?: boolean;
}

/**
 * Classify a stream from the child media playlists of its variants.
 *
 * Rules (deliberately conservative):
 *   * A failed, empty or ambiguous child makes the whole classification
 *     `UNKNOWN`. The master's own metadata is NEVER used as a fallback.
 *   * Without a preferred variant, every variant's child is fetched and all
 *     of them must agree. Children that disagree are ambiguous — picking the
 *     first one would be an unverified assumption about the other renditions.
 *   * With a preferred variant, only that child's verdict is used.
 */
const classifyFromChildPlaylists = async ({
  variants,
  headers,
  preferredVariantUri,
  timeoutMs,
  reuseCached,
}: {
  variants: Variant[];
  headers?: Record<string, string>;
  preferredVariantUri?: string;
  timeoutMs: number;
  reuseCached: boolean;
}): Promise<{ type: HlsPlaylistType; totalDurationSeconds: number | null }> => {
  if (!variants.length) return { type: 'UNKNOWN', totalDurationSeconds: null };

  const preferred = preferredVariantUri
    ? variants.find((variant) => variant.uri === preferredVariantUri)
    : undefined;
  const targets = preferred ? [preferred] : variants;

  const results = await Promise.all(
    targets.map(async (variant) => {
      const media = await fetchMediaPlaylist(variant.uri, headers, {
        reuseCached,
        timeoutMs,
      });
      return {
        uri: variant.uri,
        // A child that could not be parsed into segments is not evidence.
        usable: media.segments.length > 0,
        type: media.playlistType,
        totalDuration: media.totalDuration,
      };
    }),
  );

  if (results.some((result) => !result.usable)) {
    return { type: 'UNKNOWN', totalDurationSeconds: null };
  }

  const types = new Set(results.map((result) => result.type));
  if (types.size !== 1) return { type: 'UNKNOWN', totalDurationSeconds: null };
  const [only] = Array.from(types);
  // Median child duration: renditions of one title sum to ~the same total;
  // median ignores a single truncated/odd rendition.
  const durations = results
    .map((r) => r.totalDuration)
    .filter((d) => Number.isFinite(d) && d > 0)
    .sort((a, b) => a - b);
  const totalDurationSeconds = durations.length
    ? durations[Math.floor(durations.length / 2)]
    : null;
  return { type: only, totalDurationSeconds };
};

export const fetchHlsMasterInfo = async (
  masterUri: string,
  headers?: Record<string, string>,
  timeoutMs: number = PLAYLIST_PROBE_TIMEOUT_MS,
  options: FetchHlsMasterInfoOptions = {},
): Promise<HlsMasterInfo> => {
  const empty: HlsMasterInfo = {
    ok: false,
    isMaster: false,
    variants: [],
    audioRenditions: [],
    playlistType: 'UNKNOWN',
    playlistDurationSeconds: null,
  };
  try {
    const text = await fetchPlaylistText(
      masterUri,
      headers,
      timeoutMs,
      options.reuseCached === true,
    );
    if (text == null) return empty;
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('#EXTM3U')) return empty;

    const masterInfo = parseMasterPlaylistFull(trimmed, masterUri);

    let playlistType: HlsPlaylistType = 'UNKNOWN';
    let playlistDurationSeconds: number | null = null;
    if (!masterInfo.isMaster) {
      // The URI served a media playlist directly — its own markers decide.
      playlistType = masterInfo.playlistType;
      const media = parseMediaPlaylist(trimmed, masterUri);
      playlistDurationSeconds =
        media.totalDuration > 0 ? media.totalDuration : null;
    } else if (options.classifyFromChildren) {
      // A master playlist is never classified from its own text: the markers
      // live on the child media playlists, and a failed child fetch must not
      // silently fall back to master metadata.
      const classified = await classifyFromChildPlaylists({
        variants: masterInfo.variants,
        headers,
        preferredVariantUri: options.preferredVariantUri,
        timeoutMs,
        reuseCached: options.reuseCached === true,
      });
      playlistType = classified.type;
      playlistDurationSeconds = classified.totalDurationSeconds;
    }

    return {
      ok: true,
      ...masterInfo,
      playlistType,
      playlistDurationSeconds,
    };
  } catch {
    return empty;
  }
};

/**
 * Fetch the given master playlist URI and return the parsed variant list.
 * Returns an empty array on network errors, non-2xx responses, or if the
 * payload is not a master playlist.
 */
export const fetchHlsVariants = async (
  masterUri: string,
  headers?: Record<string, string>,
): Promise<Variant[]> => {
  const info = await fetchHlsMasterInfo(masterUri, headers);
  return info.variants;
};

// -----------------------------------------------------------------------------
// Media playlist (single variant) parsing — used by the downloader to walk
// every `#EXTINF` segment and any `#EXT-X-KEY` / `#EXT-X-MAP` sidecars, then
// rewrite the URIs so we can play the whole thing back from local disk.
// -----------------------------------------------------------------------------

export interface HlsSegment {
  /** Absolute URI of the segment. */
  uri: string;
  /** Duration in seconds (from `#EXTINF`). 0 if unknown. */
  duration: number;
}

export interface HlsKey {
  /** Encryption method (typically `AES-128`). */
  method: string;
  /** Absolute URI of the key file. */
  uri: string;
  /** Optional IV as a hex string starting with `0x…`. */
  iv?: string;
}

export interface MediaPlaylist {
  segments: HlsSegment[];
  /** Last `#EXT-X-KEY` seen (compat). Prefer `keys` for downloads. */
  key?: HlsKey;
  /** Last `#EXT-X-MAP` seen (compat). Prefer `mapInits` for downloads. */
  mapInit?: string;
  /** Every encryption key in playlist order (key rotation). */
  keys: HlsKey[];
  /** Every fMP4 init URI in playlist order. */
  mapInits: string[];
  targetDuration: number;
  totalDuration: number;
  /**
   * Playlist type classification derived from manifest metadata.
   * `VOD` when EXT-X-ENDLIST or EXT-X-PLAYLIST-TYPE:VOD is present.
   * `LIVE` when EXT-X-PLAYLIST-TYPE:EVENT is present.
   * `UNKNOWN` when neither marker is available to make a determination.
   */
  playlistType: 'VOD' | 'LIVE' | 'UNKNOWN';
}

/**
 * `MediaPlaylist` plus the raw text the parser was given. The downloader
 * needs the original text to rewrite URIs into local paths after every
 * segment lands on disk, and we cache it here so it never has to refetch
 * the playlist (which can hang if the CDN goes cold — the root cause of
 * downloads getting stuck at 100%).
 */
export interface FetchedMediaPlaylist extends MediaPlaylist {
  rawText: string;
}

const resolveUri = (raw: string, baseUri: string): string => {
  try {
    return new URL(raw, baseUri).toString();
  } catch {
    return raw;
  }
};

/**
 * Parse a single-variant media playlist. Absolute URIs are returned for every
 * segment / key / init reference so the downloader doesn't need the original
 * base again. Returns an empty playlist on any parse issue.
 */
export const parseMediaPlaylist = (
  text: string,
  playlistUri: string,
): MediaPlaylist => {
  const segments: HlsSegment[] = [];
  const keys: HlsKey[] = [];
  const mapInits: string[] = [];
  let key: HlsKey | undefined;
  let mapInit: string | undefined;
  let targetDuration = 0;
  let totalDuration = 0;

  if (!text.startsWith('#EXTM3U')) {
    return {
      segments,
      key,
      mapInit,
      keys,
      mapInits,
      targetDuration,
      totalDuration,
      playlistType: 'UNKNOWN',
    };
  }

  const playlistType = classifyPlaylistType(text);

  const lines = text.split(/\r?\n/);
  let pendingDuration = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-TARGETDURATION')) {
      const raw = line.split(':')[1];
      targetDuration = Number(raw) || targetDuration;
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      const raw = line.slice(8).split(',')[0];
      pendingDuration = Number(raw) || 0;
      continue;
    }

    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = line.slice(11);
      const method = attr(attrs, 'METHOD') ?? 'NONE';
      const uriAttr = attr(attrs, 'URI');
      if (method !== 'NONE' && uriAttr) {
        key = {
          method,
          uri: resolveUri(uriAttr, playlistUri),
          iv: attr(attrs, 'IV'),
        };
        if (!keys.some((k) => k.uri === key!.uri && k.method === key!.method)) {
          keys.push(key);
        }
      } else {
        key = undefined;
      }
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      const uriAttr = attr(line.slice(11), 'URI');
      if (uriAttr) {
        mapInit = resolveUri(uriAttr, playlistUri);
        if (!mapInits.includes(mapInit)) mapInits.push(mapInit);
      }
      continue;
    }

    if (line.startsWith('#')) continue;

    // Non-comment, non-empty line => segment URI.
    const absoluteUri = resolveUri(line, playlistUri);
    segments.push({ uri: absoluteUri, duration: pendingDuration });
    totalDuration += pendingDuration;
    pendingDuration = 0;
  }

  return {
    segments,
    key,
    mapInit,
    keys,
    mapInits,
    targetDuration,
    totalDuration,
    playlistType,
  };
};

export interface FetchMediaPlaylistOptions {
  /** Reuse a recently fetched response for the same URI + headers. */
  reuseCached?: boolean;
  /** Wall-clock timeout for the fetch. Defaults to 20s. */
  timeoutMs?: number;
}

const mediaPlaylistCache = new Map<
  string,
  { at: number; data: FetchedMediaPlaylist }
>();
const inFlightMediaPlaylists = new Map<
  string,
  Promise<FetchedMediaPlaylist>
>();

/**
 * Fetch a media playlist URI, parse it, and return the parsed data plus the
 * raw text.  The raw text lets callers (specifically `DownloadService`)
 * rewrite the playlist to local paths without a second network round trip.
 *
 * Returns an empty playlist on any network / parse error so callers can
 * treat "no segments" as "abort job".
 *
 * With `reuseCached` the response is memoised for `PLAYLIST_CACHE_TTL_MS`
 * (keyed by URI + auth fingerprint) and concurrent requests for the same URI
 * share one in-flight promise. The downloader leaves caching off so it always
 * walks a fresh manifest.
 */
export const fetchMediaPlaylist = async (
  playlistUri: string,
  headers?: Record<string, string>,
  options: FetchMediaPlaylistOptions = {},
): Promise<FetchedMediaPlaylist> => {
  const empty: FetchedMediaPlaylist = {
    segments: [],
    keys: [],
    mapInits: [],
    targetDuration: 0,
    totalDuration: 0,
    rawText: '',
    playlistType: 'UNKNOWN',
  };
  const reuseCached = options.reuseCached === true;
  const key = playlistCacheKey(playlistUri, headers);
  if (reuseCached) {
    const cached = mediaPlaylistCache.get(key);
    if (cached && Date.now() - cached.at < PLAYLIST_CACHE_TTL_MS) {
      return cached.data;
    }
    const pending = inFlightMediaPlaylists.get(key);
    if (pending) return pending;
  }

  const request = (async () => {
    try {
      const res = await fetchWithTimeout(
        playlistUri,
        { headers },
        options.timeoutMs ?? PLAYLIST_FETCH_TIMEOUT_MS,
      );
      if (!res.ok) return empty;
      const text = await res.text();
      return { ...parseMediaPlaylist(text, playlistUri), rawText: text };
    } catch {
      return empty;
    }
  })();

  if (reuseCached) inFlightMediaPlaylists.set(key, request);
  try {
    const data = await request;
    if (reuseCached && data.segments.length > 0) {
      // Only successful responses are cached — a transient failure must not
      // poison the cache for the whole TTL.
      mediaPlaylistCache.set(key, { at: Date.now(), data });
      while (mediaPlaylistCache.size > PLAYLIST_CACHE_MAX_ENTRIES) {
        const oldest = mediaPlaylistCache.keys().next();
        if (oldest.done) break;
        mediaPlaylistCache.delete(oldest.value);
      }
    }
    return data;
  } finally {
    if (reuseCached) inFlightMediaPlaylists.delete(key);
  }
};

/**
 * Classify a single child media playlist (the one the player is actually
 * using). Reuses a cached response when one is available, so pinning a
 * quality after the manifest was probed costs no extra request.
 */
export interface HlsPlaylistClassification {
  type: HlsPlaylistType;
  totalDurationSeconds: number | null;
}

export const fetchHlsPlaylistClassification = async (
  childUri: string,
  headers?: Record<string, string>,
  timeoutMs: number = PLAYLIST_PROBE_TIMEOUT_MS,
  options: { reuseCached?: boolean } = {},
): Promise<HlsPlaylistClassification> => {
  const media = await fetchMediaPlaylist(childUri, headers, {
    reuseCached: options.reuseCached === true,
    timeoutMs,
  });
  if (!media.segments.length) {
    return { type: 'UNKNOWN', totalDurationSeconds: null };
  }
  return {
    type: media.playlistType,
    totalDurationSeconds: media.totalDuration > 0 ? media.totalDuration : null,
  };
};

export const fetchHlsPlaylistType = async (
  childUri: string,
  headers?: Record<string, string>,
  timeoutMs: number = PLAYLIST_PROBE_TIMEOUT_MS,
  options: { reuseCached?: boolean } = {},
): Promise<HlsPlaylistType> =>
  (await fetchHlsPlaylistClassification(childUri, headers, timeoutMs, options))
    .type;

/** Drop every cached playlist response (tests + explicit refreshes). */
export const clearPlaylistCache = (): void => {
  playlistTextCache.clear();
  inFlightPlaylistText.clear();
  mediaPlaylistCache.clear();
  inFlightMediaPlaylists.clear();
};

const isRemoteHttpUri = (uri: string): boolean =>
  /^https?:\/\//i.test(uri.trim());

export interface RewriteMediaPlaylistResult {
  playlist: string;
  leftoverRemoteUris: string[];
}

/**
 * Rewrite a media playlist's remote URIs to **relative** local paths
 * (`segments/00000.ts`) so a loopback HTTP server (iOS) and file:// HLS
 * (Android) can both resolve them next to `local.m3u8`.
 *
 * Quoted and unquoted `URI=` attributes on `#EXT-X-KEY` / `#EXT-X-MAP`
 * are rewritten. Any remote URL that is not in `uriMap` is recorded in
 * `leftoverRemoteUris` so the downloader can fail the job instead of
 * marking a still-online playlist as complete.
 *
 * Appends `#EXT-X-ENDLIST` when missing so AVPlayer treats the file as VOD
 * rather than waiting on a live window.
 *
 * @param text        Original playlist text.
 * @param playlistUri Absolute URI the playlist was fetched from.
 * @param uriMap      Map from absolute remote URI -> relative local path
 *                    (e.g. `"segments/00000.ts"`).
 */
export const rewriteMediaPlaylist = (
  text: string,
  playlistUri: string,
  uriMap: Map<string, string>,
): RewriteMediaPlaylistResult => {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  const leftoverRemoteUris: string[] = [];
  let hasEndList = false;

  const rememberLeftover = (uri: string) => {
    if (isRemoteHttpUri(uri) && !leftoverRemoteUris.includes(uri)) {
      leftoverRemoteUris.push(uri);
    }
  };

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed === '#EXT-X-ENDLIST') hasEndList = true;

    if (trimmed.startsWith('#EXT-X-KEY:') || trimmed.startsWith('#EXT-X-MAP:')) {
      const rewritten = raw.replace(
        /URI=("([^"]*)"|([^,"\s]+))/i,
        (_m, _all: string, quoted?: string, unquoted?: string) => {
          const original = quoted ?? unquoted ?? '';
          const abs = resolveUri(original, playlistUri);
          const local = uriMap.get(abs);
          if (local) return `URI="${local}"`;
          rememberLeftover(abs);
          rememberLeftover(original);
          return `URI="${original}"`;
        },
      );
      out.push(rewritten);
      continue;
    }

    if (!trimmed || trimmed.startsWith('#')) {
      out.push(raw);
      continue;
    }

    const abs = resolveUri(trimmed, playlistUri);
    const local = uriMap.get(abs);
    if (local) {
      out.push(local);
    } else {
      rememberLeftover(abs);
      rememberLeftover(trimmed);
      out.push(raw);
    }
  }

  if (!hasEndList) out.push('#EXT-X-ENDLIST');

  return { playlist: out.join('\n'), leftoverRemoteUris };
};

export const buildLocalMasterPlaylist = (opts: {
  videoRelUri: string;
  width?: number;
  height?: number;
  bandwidth?: number;
  codecs?: string;
  audioTracks: { relUri: string; name: string; language?: string; isDefault?: boolean }[];
}): string => {
  const groupId = 'aud';
  const lines = ['#EXTM3U', '#EXT-X-VERSION:4'];
  opts.audioTracks.forEach((audio, index) => {
    const safeName = audio.name.replace(/"/g, '');
    const langAttr = audio.language
      ? `,LANGUAGE="${audio.language.replace(/"/g, '')}"`
      : '';
    const isDefault = audio.isDefault ?? index === 0;
    lines.push(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="${groupId}",NAME="${safeName}"${langAttr},DEFAULT=${isDefault ? 'YES' : 'NO'},AUTOSELECT=${isDefault ? 'YES' : 'NO'},URI="${audio.relUri}"`,
    );
  });
  const streamAttrs: string[] = [
    `BANDWIDTH=${Math.max(1000, Math.round(opts.bandwidth ?? 2_000_000))}`,
  ];
  if (opts.width && opts.height) {
    streamAttrs.push(`RESOLUTION=${opts.width}x${opts.height}`);
  }
  if (opts.codecs) {
    streamAttrs.push(`CODECS="${opts.codecs.replace(/"/g, '')}"`);
  }
  if (opts.audioTracks.length > 0) {
    streamAttrs.push(`AUDIO="${groupId}"`);
  }
  lines.push(`#EXT-X-STREAM-INF:${streamAttrs.join(',')}`);
  lines.push(opts.videoRelUri);
  return lines.join('\n');
};

/**
 * Rewrite relative HLS paths (`segments/00000.ts`, `URI="segments/key-0.bin"`)
 * to absolute `file://` URIs next to `playlistFileUri`. ExoPlayer's
 * FileDataSource + AES-128 is unreliable with relative paths. Already-absolute
 * `file:` / `http:` URIs are left alone.
 */
export const toAbsoluteFilePlaylist = (
  text: string,
  playlistFileUri: string,
): string => {
  const dir = playlistFileUri.replace(/\/[^/]*$/, '');
  const abs = (rel: string): string => {
    const trimmed = rel.trim();
    if (/^(file|https?):/i.test(trimmed)) return trimmed;
    const cleaned = trimmed.replace(/^\.\//, '');
    return `${dir}/${cleaned}`;
  };

  return text
    .split(/\r?\n/)
    .map((raw) => {
      const trimmed = raw.trim();
      if (
        trimmed.startsWith('#EXT-X-KEY:') ||
        trimmed.startsWith('#EXT-X-MAP:') ||
        trimmed.startsWith('#EXT-X-MEDIA:')
      ) {
        return raw.replace(
          /URI=("([^"]*)"|([^,"\s]+))/i,
          (_m, _all: string, quoted?: string, unquoted?: string) => {
            const original = quoted ?? unquoted ?? '';
            return `URI="${abs(original)}"`;
          },
        );
      }
      if (!trimmed || trimmed.startsWith('#')) return raw;
      return abs(trimmed);
    })
    .join('\n');
};

