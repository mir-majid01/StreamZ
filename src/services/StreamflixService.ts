import type { CatalogExtractor } from '@/src/services/catalog/providers';
import {
  extractCatalogSource,
  isCatalogExtractor,
  listCatalogSources,
  warmCatalogDomains,
} from '@/src/services/catalog/CatalogSourcesService';
import { cbc, gcm } from '@noble/ciphers/aes.js';
import { bytesToUtf8, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { isPartyStreamUri, partySourceKind } from '@/src/party/protocol';
import {
  languageLabelFor,
  normalizeLanguageTag,
  rankSources,
  type DubRenditionOption,
} from '@/src/utils/sourceRanking';
import {
  evidenceForProbedSource,
  selectDubDiscoveryCandidates,
} from '@/src/utils/dubEvidence';
import { fetchHlsMasterInfo, parseMasterAudioRenditions } from '@/src/utils/hlsVariants';
import {
  CANDIDATE_CONCURRENCY,
  capCatalogCandidates,
  dedupeCandidates,
  raceCandidateBatch,
} from '@/src/utils/sourceResolution';
import {
  containerFromContentType,
  extractedHostHintContainer,
  isHlsPathname,
  type SourceContainer,
} from '@/src/utils/sourceFormat';

const TAG = '[Streamflix]';
// eslint-disable-next-line no-console
const log = (...args: unknown[]) => console.log(TAG, ...args);

const shortUrl = (url: string): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.slice(0, 120);
  }
};

const MAIN_URL = 'https://vidrock.net';
const ENC_DEC_API = 'https://enc-dec.app/api';
const STREAM_KEY = hexToBytes(
  '7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f',
);
const REQUEST_TIMEOUT_MS = 6500;
const VIDROCK_LIST_TIMEOUT_MS = 5000;
const PICK_ATLAS_TIMEOUT_MS = 3500;
const HEXA_TIMEOUT_MS = 4000;
const VIDLINK_TIMEOUT_MS = 4500;
const MEOWTV_TIMEOUT_MS = 3500;
const VIDEASY_REQUEST_TIMEOUT_MS = 2000;
const VIDZEE_KEY_TIMEOUT_MS = 2500;
const VIDZEE_KEY_NEGATIVE_TTL_MS = 120000;
const VIDEASY_NEGATIVE_TTL_MS = 300000; // 5min (Batch 11A)
const HEXA_TOKEN_TTL_MS = 8 * 60 * 1000;
const HEXA_TOKEN_MAX_USES = 18;
const HEXA_NEGATIVE_TTL_MS = 45000;
// Batch 11A: MeowTV tickets are single-use — never cached/reused.
const MEOWTV_NEGATIVE_TTL_MS = 60000;
/**
 * Per-probe budget covering master -> child -> segment. 1500ms could not
 * complete three sequential TLS+TTFB hops on cellular (600-900ms each),
 * so healthy sources were classified `timeout` and dropped — the "some
 * titles play, some don't" intermittency. 3000ms keeps the TTFF tax
 * bounded (probes run concurrently in waves) without discarding the
 * first wave on marginal networks.
 */
const PROBE_TIMEOUT_MS = 3000;
/**
 * Batch 13C probe throughput: segment/file hops request a 64KB window
 * and read it (capped, soft 400ms read budget) to measure sustained
 * download speed, not just reachability. Sweep-b12 hosts probed ok at
 * 2.65 Mbps while carrying 5000 kbps 1080p rungs — probe-ok alone
 * cannot tell a rebuffer loop from a winner. The read budget caps the
 * TTFF tax: a slow host is measured from the bytes that arrived inside
 * the budget, then cancelled; a fast host finishes the window first.
 */
const PROBE_THROUGHPUT_WINDOW_BYTES = 65_536;
const PROBE_THROUGHPUT_READ_BUDGET_MS = 400;
const PROBE_THROUGHPUT_MIN_BYTES = 8_192;
const USER_AGENT =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';
const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

const HEXA_CAP = 'https://cap.hexa.su/15d2cf0395';
const HEXA_API = 'https://theemoviedb.hexa.su/api/tmdb';
const VIDLINK_ORIGIN = 'https://vidlink.pro';
const MEOWTV_ORIGIN = 'https://meowtv.ru';
const MEOWTV_API = 'https://api.meowtv.ru';
const VIDEASY_API = 'https://api.videasy.net';
const VIDEASY_DEC = `${ENC_DEC_API}/dec-videasy`;
const VIDZEE_PLAYER = 'https://player.vidzee.wtf';
const VIDZEE_CORE = 'https://core.vidzee.wtf';
const VIDZEE_PASS = '4f2a9c7d1e8b3a6f0d5c2e9a7b1f4d8c';
const TOONIBOY_ORIGIN = 'https://tooniboy.xyz';
const TOONIBOY_SEARCH_TIMEOUT_MS = 3200;
const TOONIBOY_PAGE_TIMEOUT_MS = 3600;
const TOONIBOY_NEGATIVE_TTL_MS = 600000; // 10min, title/slug+SxE

// Vidrock's rotating free proxies. They are slower/less reliable than the
// other listers and answer the manifest itself with 403 when they are spent.
const WEAK_PRIMARY_HOST_RE = /planetaryodyssey\.xyz|ngcloud\.app/i;

export const STREAMFLIX_SERVER_ID = 'streamflix';

export const STREAMFLIX_PLAYBACK_HEADERS: Record<string, string> = {
  Referer: `${MAIN_URL}/`,
  Origin: MAIN_URL,
  'User-Agent': USER_AGENT,
};

export interface StreamflixResolveRequest {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  season?: number;
  episode?: number;
  title?: string;
  year?: string;
  imdbId?: string | null;
  /** True only for anime catalogue items; gates the Hindi dub provider. */
  isAnime?: boolean;
  /** Continuous episode number across seasons (anime 1x{absolute} fallback). */
  absoluteEpisode?: number;
}

export interface StreamflixSubtitle {
  label: string;
  file: string;
}

export interface StreamflixSource {
  id: string;
  name: string;
  language?: string;
  /** Quality badge reported by the upstream API (e.g. `"1080p"`, `"720p"`). */
  quality?: string;
  /** Numeric pixel height reported by the upstream API, if known. */
  resolution?: number;
  kind: 'hls' | 'file';
  uri: string;
  headers: Record<string, string>;
  subtitles: StreamflixSubtitle[];
  extractor:
    | 'vidrock'
    | 'hexa'
    | 'vidlink'
    | 'meowtv'
    | 'videasy'
    | 'vidzee'
    | 'tooniboy'
    | 'flixquest'
    | CatalogExtractor;
  extractUrl?: string;
  /** Provider content tag (FlixQuest `content`), preserved for ranking. */
  content?: string;
  /**
   * Claim-only multi-hop extractors (catalog providers) are not resolved
   * by the background dub-discovery sweep: their files do not declare HLS
   * renditions, and probing every provider there would burn the whole budget.
   */
  skipDubProbe?: boolean;
  /**
   * Dub evidence (see `dubEvidence`): `alive` = probe ok/uncertain;
   * `languageProven`/`provenLanguageCodes`/`dubOptions` = languages the
   * stream itself declared. Alive never implies the claim is true.
   */
  alive?: boolean;
  languageProven?: boolean;
  provenLanguageCodes?: string[];
  dubOptions?: DubRenditionOption[];
  languageContradicted?: boolean;
  /** Additional dub/quality candidates discovered when extracting this entry. */
  alternateSources?: StreamflixSource[];
}

export type ExtractReason =
  | 'no_extract_url'
  | 'unknown_extractor'
  | 'negative_cache'
  | 'key_unavailable'
  | 'ticket_unavailable'
  | 'upstream_http'
  | 'dec_http'
  | 'dec_parse'
  | 'empty_sources'
  | 'empty_url_list'
  | 'decrypt_all_failed'
  | 'search_http'
  | 'search_parse'
  | 'no_title_match'
  | 'ambiguous_title'
  | 'episode_not_found'
  | 'no_embed'
  | 'unsupported_embed'
  | 'embed_failed'
  | 'manifest_no_hindi'
  | 'network'
  | 'timeout'
  | 'exception';

export interface ExtractOutcome {
  source: StreamflixSource | null;
  reason: string | null;
  httpStatus: number | null;
}

export interface StreamflixResolvedStream {
  uri: string;
  kind: 'file' | 'hls';
  id?: string;
  name?: string;
  headers?: Record<string, string>;
  subtitles?: StreamflixSubtitle[];
}

interface VidrockSource {
  url?: string | null;
  type?: string | null;
  language?: string | null;
  flag?: string | null;
}

interface AtlasQuality {
  resolution?: number;
  url?: string;
}

const base64ToBytes = (payload: string, urlSafe = false): Uint8Array => {
  const normalized = urlSafe
    ? payload.replace(/-/g, '+').replace(/_/g, '/')
    : payload;
  const padded =
    normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = globalThis.atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};

const decryptVidrockUrl = (payload: string): string | null => {
  try {
    const packed = base64ToBytes(payload, true);
    if (packed.length < 28) return null;
    const nonce = packed.subarray(0, 12);
    const ciphertextAndTag = packed.subarray(12);
    const url = bytesToUtf8(gcm(STREAM_KEY, nonce).decrypt(ciphertextAndTag)).trim();
    return /^https?:\/\//i.test(url) ? url : null;
  } catch (error) {
    log('decrypt: fail', error instanceof Error ? error.message : error);
    return null;
  }
};

const kindOf = (type: string | null | undefined, url: string): 'hls' | 'file' => {
  if (String(type).toLowerCase() === 'hls' || isHlsPathname(url)) {
    return 'hls';
  }
  return partySourceKind(url);
};

const isEnglish = (language?: string | null, flag?: string | null): boolean => {
  const lang = String(language || '').toLowerCase();
  const fl = String(flag || '').toLowerCase();
  return lang === 'english' || fl === 'us';
};

const isAbortError = (error: unknown): boolean =>
  error instanceof Error && error.name === 'AbortError';

type InternalExtractOutcome = ExtractOutcome & {
  /** True when MeowTV/Vidzee already used their one internal retry. */
  retriedInternally?: boolean;
};

const extractSuccess = (
  source: StreamflixSource,
  retriedInternally = false,
): InternalExtractOutcome => ({
  source,
  reason: null,
  httpStatus: null,
  ...(retriedInternally ? { retriedInternally: true } : {}),
});

const extractMiss = (
  reason: ExtractReason,
  httpStatus: number | null = null,
  retriedInternally = false,
): InternalExtractOutcome => ({
  source: null,
  reason,
  httpStatus,
  ...(retriedInternally ? { retriedInternally: true } : {}),
});

const publicExtractOutcome = (
  outcome: InternalExtractOutcome,
): ExtractOutcome => ({
  source: outcome.source,
  reason: outcome.reason,
  httpStatus: outcome.httpStatus,
});

/**
 * Classify a fetch/body-read rejection. An AbortError raised by
 * streamflixFetch's own deadline is a timeout miss; only a parent-signal
 * abort propagates, so callers can still cancel resolution outright.
 */
const fetchFailureOutcome = (
  error: unknown,
  signal?: AbortSignal,
  retriedInternally = false,
): InternalExtractOutcome => {
  if (signal?.aborted) throw error;
  return extractMiss(
    isAbortError(error) ? 'timeout' : 'network',
    null,
    retriedInternally,
  );
};

const bodyFailureOutcome = (
  error: unknown,
  signal: AbortSignal | undefined,
  parseReason: ExtractReason,
  retriedInternally = false,
): InternalExtractOutcome => {
  if (signal?.aborted) throw error;
  if (isAbortError(error)) {
    return extractMiss('timeout', null, retriedInternally);
  }
  if (error instanceof SyntaxError) {
    return extractMiss(parseReason, null, retriedInternally);
  }
  if (error instanceof TypeError) {
    return extractMiss('network', null, retriedInternally);
  }
  return extractMiss('exception', null, retriedInternally);
};

const streamflixFetch = async (
  url: string,
  init: RequestInit = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<Response> => {
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...init.headers,
      },
      signal: controller.signal,
    });
    // Keep the deadline armed until the body is consumed: clearing it at
    // headers left every caller's res.json()/res.text() unbounded, so a
    // host that sends headers then stalls hung resolution indefinitely.
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const wrap = <T>(read: () => Promise<T>) => async (): Promise<T> => {
      try {
        return await read();
      } finally {
        done();
      }
    };
    if (typeof res.text === 'function') {
      res.text = wrap(res.text.bind(res));
    }
    if (typeof res.json === 'function') {
      res.json = wrap(res.json.bind(res));
    }
    return res;
  } catch (err) {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    throw err;
  }
};

export type StreamProbeStatus = 'ok' | 'uncertain' | 'dead' | 'timeout';
export type StreamProbeStage = 'master' | 'child' | 'segment' | 'file';

export interface StreamProbeResult {
  status: StreamProbeStatus;
  /** Which hop decided the verdict. */
  stage: StreamProbeStage;
  /** HTTP status of the deciding response, or null on network/timeout. */
  httpStatus: number | null;
  /** Host only (never path/query) of the deciding URL, for diagnostics. */
  host: string | null;
  /**
   * `Content-Type` of the first response, lowercased, or null when the
   * probe never got one. This used to be read for the verdict and then
   * discarded, so an extensionless file the probe KNEW was `video/mp4`
   * still reached the player force-typed as HLS.
   */
  contentType: string | null;
  /**
   * Container the probe can honestly name: `'hls'` once a playlist body
   * verified, otherwise what the first response's `Content-Type` supports.
   * Null when the probe observed nothing that names a container.
   */
  container: SourceContainer | null;
  /**
   * Measured segment/file download throughput (kbps), or null when the
   * deciding hop was a playlist, the body could not be read as a stream,
   * or too few bytes arrived to measure honestly. Null is "unknown",
   * never zero-speed evidence.
   */
  throughputKbps: number | null;
}

const probeHost = (url: string): string | null => {
  try {
    return new URL(url).host.toLowerCase() || null;
  } catch {
    return null;
  }
};

const isErrorDocumentType = (contentType: string): boolean =>
  contentType.includes('text/html') ||
  contentType.includes('application/xhtml') ||
  contentType.includes('application/json') ||
  contentType.includes('text/xml') ||
  contentType.includes('application/xml');

/**
 * First non-comment playlist line that is provably complete. A 206 Range
 * response can cut the last line mid-URL (signed segment URLs are long), and
 * probing that truncated URL manufactures a false "dead". A line is complete
 * when a newline follows it, or the response was not a partial (206) body.
 */
export const firstCompletePlaylistEntry = (
  text: string,
  httpStatus: number,
): string | null => {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const complete =
      httpStatus !== 206 || i < lines.length - 1 || /\r?\n$/.test(text);
    return complete ? trimmed : null;
  }
  return null;
};


type ProbeBodyReader = {
  read: () => Promise<{ done: boolean; value?: { byteLength: number } }>;
  cancel: () => Promise<void> | void;
};

/**
 * Read up to the throughput window from a segment/file response and
 * convert bytes-over-time (fetch start → read end, TTFB included) to
 * kbps. Returns null when streaming reads are unavailable (some RN
 * fetch bodies), the window arrived too small to measure, or the read
 * failed — the probe verdict never depends on this measurement.
 */
const measureProbeThroughputKbps = async (
  res: Response,
  fetchStartedAt: number,
): Promise<number | null> => {
  const body = res.body as
    | { getReader?: () => ProbeBodyReader; cancel?: () => Promise<void> }
    | null
    | undefined;
  if (!body || typeof body.getReader !== 'function') {
    void body?.cancel?.().catch(() => {});
    return null;
  }
  let reader: ProbeBodyReader;
  try {
    reader = body.getReader();
  } catch {
    return null;
  }
  let bytes = 0;
  const readDeadline = Date.now() + PROBE_THROUGHPUT_READ_BUDGET_MS;
  try {
    while (bytes < PROBE_THROUGHPUT_WINDOW_BYTES) {
      const remainingMs = readDeadline - Date.now();
      if (remainingMs <= 0) break;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), remainingMs),
        ),
      ]);
      if (chunk === null || chunk.done) break;
      bytes += chunk.value?.byteLength ?? 0;
    }
  } catch {
    // A mid-read failure still leaves the bytes that did arrive; the
    // verdict was already decided by the response headers/status.
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Already closed/errored — nothing to release.
    }
  }
  if (bytes < PROBE_THROUGHPUT_MIN_BYTES) return null;
  const durationMs = Math.max(20, Date.now() - fetchStartedAt);
  return Math.min(50_000, Math.round((bytes * 8) / durationMs));
};

/**
 * Fast probe so Smart Play can skip a 502 or black-holed CDN before mounting
 * ExoPlayer. Every hop is fetched with a 64KB Range (a 1KB window truncated
 * signed child/segment URLs, and segment/file bodies are read capped to
 * measure throughput). A 403/405/416
 * at ANY hop is only "uncertain": CDNs routinely reject the probe's Range or
 * fingerprint while the native player succeeds, so it must never be treated
 * as proof of death. (Known weak Vidrock proxies are the one exception: they
 * 403 the manifest itself with playback headers and never recover.)
 */
const probeStreamUrl = async (
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<StreamProbeResult> => {
  // What the probe observed about the container, threaded into every
  // result so the player typing can use it (probe > extension > kind).
  let observedContentType: string | null = null;
  let observedContainer: SourceContainer | null = null;
  let observedThroughputKbps: number | null = null;
  const result = (
    status: StreamProbeStatus,
    stage: StreamProbeStage,
    httpStatus: number | null,
    atUrl: string = url,
  ): StreamProbeResult => ({
    status,
    stage,
    httpStatus,
    host: probeHost(atUrl),
    contentType: observedContentType,
    container: observedContainer,
    throughputKbps: observedThroughputKbps,
  });
  if (signal?.aborted) return result('timeout', 'master', null);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let stage: StreamProbeStage = isHlsPathname(url) ? 'master' : 'file';
  let stageUrl = url;
  const fetchProbe = (target: string, range: string) =>
    fetch(target, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: '*/*',
        ...headers,
        Range: range,
      },
      signal: controller.signal,
    });
  try {
    // Every hop requests the 64KB window: playlists need it so a signed
    // child/segment line is never truncated mid-URL (QA115), and
    // segment/file hops read it to measure throughput (Batch 13C).
    const firstFetchStartedAt = Date.now();
    const res = await fetchProbe(url, 'bytes=0-65535');
    if (!res.ok) {
      void res.body?.cancel?.().catch(() => {});
      if (res.status === 403 && WEAK_PRIMARY_HOST_RE.test(url)) {
        return result('dead', stage, res.status);
      }
      if (res.status === 403 || res.status === 405 || res.status === 416) {
        return result('uncertain', stage, res.status);
      }
      // Rate limits, auth challenges, Range rejections and upstream blips
      // are NOT evidence the stream is dead: recording them as `dead`
      // fed the health breaker, which escalated a busy CDN's 429 into a
      // multi-day ban of a working extractor (the "some titles play,
      // some don't" intermittency). Only a definite rejection is dead.
      if (
        res.status === 404 ||
        res.status === 410 ||
        (res.status >= 500 && res.status !== 502 && res.status !== 503)
      ) {
        return result('dead', stage, res.status);
      }
      return result('uncertain', stage, res.status);
    }
    const contentType = res.headers?.get?.('content-type')?.toLowerCase() ?? '';
    observedContentType = contentType || null;
    observedContainer = containerFromContentType(contentType);
    if (isErrorDocumentType(contentType)) {
      void res.body?.cancel?.().catch(() => {});
      return result('dead', stage, res.status);
    }
    if (res.status === 204) {
      void res.body?.cancel?.().catch(() => {});
      return result('dead', stage, res.status);
    }
    // Body sniff for the ambiguous case (Batch 11B): extensionless URL,
    // Content-Type names no container (octet-stream / absent — the
    // cineflix.tech and workers.dev shape). Only a 206 is read: the
    // Range was honoured, so the body is bounded by the window we asked
    // for; a 200 could be a whole movie file and is never read. A
    // playlist body verified here types the mount m3u8 instead of the
    // progressive guess that died `io` on QA115.
    let sniffedManifest: string | null = null;
    if (
      !contentType.includes('mpegurl') &&
      !isHlsPathname(url) &&
      !observedContainer &&
      res.status === 206 &&
      typeof res.text === 'function'
    ) {
      const head = await res.text().catch(() => '');
      if (head.includes('#EXTM3U')) {
        observedContainer = 'hls';
        sniffedManifest = head;
      } else if (/<MPD[\s>]/i.test(head.slice(0, 400))) {
        observedContainer = 'dash';
        return result('ok', 'file', res.status);
      } else {
        // MP4/MOV box signature (`ftyp` at offset 4) names progressive;
        // anything else stays honestly unnamed.
        if (head.slice(4, 8) === 'ftyp') observedContainer = 'progressive';
        return result('ok', 'file', res.status);
      }
    }
    const isHlsProbe =
      contentType.includes('mpegurl') ||
      isHlsPathname(url) ||
      sniffedManifest != null;
    if (!isHlsProbe || typeof res.text !== 'function') {
      observedThroughputKbps = await measureProbeThroughputKbps(
        res,
        firstFetchStartedAt,
      );
      return result('ok', 'file', res.status);
    }
    stage = 'master';
    const manifest = sniffedManifest ?? (await res.text());
    if (!manifest.includes('#EXTM3U')) return result('dead', 'master', res.status);
    // Body verified: this IS a playlist whatever the Content-Type claimed
    // (octet-stream included), and the player typing should hear so.
    observedContainer = 'hls';
    const firstEntry = firstCompletePlaylistEntry(manifest, res.status);
    if (!firstEntry) return result('uncertain', 'master', res.status);
    let childUrl: string | null = null;
    try {
      childUrl = new URL(firstEntry, res.url || url).toString();
    } catch {
      childUrl = null;
    }
    if (!childUrl || !/^https?:\/\//i.test(childUrl)) {
      return result('uncertain', 'master', res.status);
    }
    // Child hop: a variant playlist or (media playlist) the first segment.
    const childIsPlaylistUrl = isHlsPathname(childUrl);
    stage = childIsPlaylistUrl ? 'child' : 'segment';
    stageUrl = childUrl;
    const childFetchStartedAt = Date.now();
    const childRes = await fetchProbe(childUrl, 'bytes=0-65535');
    if (!childRes.ok) {
      void childRes.body?.cancel?.().catch(() => {});
      if (
        childRes.status === 403 ||
        childRes.status === 405 ||
        childRes.status === 416
      ) {
        return result('uncertain', stage, childRes.status, childUrl);
      }
      if (
        childRes.status === 404 ||
        childRes.status === 410 ||
        (childRes.status >= 500 && childRes.status !== 502 && childRes.status !== 503)
      ) {
        return result('dead', stage, childRes.status, childUrl);
      }
      return result('uncertain', stage, childRes.status, childUrl);
    }
    if (childRes.status === 204) {
      void childRes.body?.cancel?.().catch(() => {});
      return result('dead', stage, childRes.status, childUrl);
    }
    let childContentType = '';
    try {
      childContentType =
        childRes.headers?.get?.('content-type')?.toLowerCase() ?? '';
    } catch {
      childContentType = '';
    }
    if (isErrorDocumentType(childContentType)) {
      void childRes.body?.cancel?.().catch(() => {});
      return result('dead', stage, childRes.status, childUrl);
    }
    const childLooksLikePlaylist =
      childContentType.includes('mpegurl') || childIsPlaylistUrl;
    if (!childLooksLikePlaylist || typeof childRes.text !== 'function') {
      observedThroughputKbps = await measureProbeThroughputKbps(
        childRes,
        childFetchStartedAt,
      );
      return result('ok', stage, childRes.status, childUrl);
    }
    stage = 'child';
    const childText = await childRes.text();
    if (!childText.includes('#EXTM3U')) {
      return result('dead', 'child', childRes.status, childUrl);
    }
    // Segment-deep: master+variant answering is not proof of playback (anime
    // CDNs often serve manifests from a live host and segments from a dead
    // one). Probe the variant's first complete segment line too; a truncated
    // or missing segment line is uncertain, never a false ok/dead.
    const segLine = firstCompletePlaylistEntry(childText, childRes.status);
    if (!segLine) return result('uncertain', 'child', childRes.status, childUrl);
    let segUrl: string | null = null;
    try {
      segUrl = new URL(segLine, childRes.url || childUrl).toString();
    } catch {
      segUrl = null;
    }
    if (!segUrl || !/^https?:\/\//i.test(segUrl)) {
      return result('uncertain', 'child', childRes.status, childUrl);
    }
    stage = 'segment';
    stageUrl = segUrl;
    const segFetchStartedAt = Date.now();
    const segRes = await fetchProbe(segUrl, 'bytes=0-65535');
    if (segRes.ok && segRes.status !== 204) {
      observedThroughputKbps = await measureProbeThroughputKbps(
        segRes,
        segFetchStartedAt,
      );
      return result('ok', 'segment', segRes.status, segUrl);
    }
    void segRes.body?.cancel?.().catch(() => {});
    if (segRes.status === 403 || segRes.status === 405 || segRes.status === 416) {
      return result('uncertain', 'segment', segRes.status, segUrl);
    }
    if (
      segRes.status === 404 ||
      segRes.status === 410 ||
      (segRes.status >= 500 && segRes.status !== 502 && segRes.status !== 503)
    ) {
      return result('dead', 'segment', segRes.status, segUrl);
    }
    return result('uncertain', 'segment', segRes.status, segUrl);
  } catch (error) {
    // A timeout/abort at any hop (segment included) is "timeout", not proof
    // the stream is dead; other network failures are dead at that hop.
    if (controller.signal.aborted || isAbortError(error)) {
      return result('timeout', stage, null, stageUrl);
    }
    return result('dead', stage, null, stageUrl);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
};

const listAtlasQualities = async (
  listUrl: string,
  signal?: AbortSignal,
): Promise<{ resolution?: number; url: string }[]> => {
  try {
    log('atlas: fetch', shortUrl(listUrl));
    const res = await streamflixFetch(
      listUrl,
      { headers: { Referer: `${MAIN_URL}/`, Origin: MAIN_URL } },
      PICK_ATLAS_TIMEOUT_MS,
      signal,
    );
    if (!res.ok) {
      log('atlas: http', res.status);
      return [];
    }
    const qualities = (await res.json()) as AtlasQuality[];
    if (!Array.isArray(qualities)) return [];
    const sorted = qualities
      .filter(
        (q): q is { resolution?: number; url: string } =>
          typeof q.url === 'string' &&
          q.url.trim().length > 0 &&
          /^https?:\/\//i.test(q.url.trim()),
      )
      .map((q) => ({
        resolution:
          typeof q.resolution === 'number' && Number.isFinite(q.resolution)
            ? q.resolution
            : undefined,
        url: q.url.trim(),
      }))
      .sort((a, b) => (b.resolution ?? 0) - (a.resolution ?? 0));
    if (sorted[0]) {
      log('atlas: pick', sorted[0].resolution, shortUrl(sorted[0].url), 'variants', sorted.length);
    }
    return sorted;
  } catch (error) {
    log('atlas: error', error instanceof Error ? error.message : error);
    return [];
  }
};

const slugId = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const inferLanguageClaim = (raw?: string | null): string | undefined => {
  const code = normalizeLanguageTag(raw);
  return code ? (languageLabelFor(code) ?? raw?.trim() ?? undefined) : undefined;
};

const listVidrock = async (
  req: StreamflixResolveRequest,
  signal?: AbortSignal,
): Promise<StreamflixSource[]> => {
  const tmdbId = Number(req.tmdbId);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return [];
  const isTv =
    req.mediaType === 'tv' && req.season != null && req.episode != null;
  const apiUrl = isTv
    ? `${MAIN_URL}/api/tv/${tmdbId}/${req.season}/${req.episode}`
    : `${MAIN_URL}/api/movie/${tmdbId}`;
  log('vidrock: GET', apiUrl);
  const res = await streamflixFetch(
    apiUrl,
    { headers: { Referer: `${MAIN_URL}/`, Origin: MAIN_URL } },
    VIDROCK_LIST_TIMEOUT_MS,
    signal,
  );
  if (!res.ok) {
    log('vidrock: http', res.status);
    return [];
  }
  const body = (await res.json()) as Record<string, VidrockSource>;
  if (!body || typeof body !== 'object') return [];

  const entries = Object.entries(body).sort(([aName, a], [bName, b]) => {
    const aEn = isEnglish(a.language, a.flag) ? 1 : 0;
    const bEn = isEnglish(b.language, b.flag) ? 1 : 0;
    if (aEn !== bEn) return bEn - aEn;
    if (aName.toLowerCase() === 'atlas') return 1;
    if (bName.toLowerCase() === 'atlas') return -1;
    return 0;
  });

  const resolved = await Promise.all(
    entries.map(async ([name, data]): Promise<StreamflixSource | null> => {
      const packed = typeof data?.url === 'string' ? data.url.trim() : '';
      if (!packed) return null;
      let url = decryptVidrockUrl(packed);
      if (!url) return null;
      let kind = kindOf(data.type, url);
      let primaryResolution: number | undefined;
      let atlasAlternates: StreamflixSource[] | undefined;
      const language = data.language?.trim() || inferLanguageClaim(name);
      if (!isPartyStreamUri(url) && !isHlsPathname(url)) {
        const atlasQualities = await listAtlasQualities(url, signal);
        if (atlasQualities.length > 0) {
          const [bestQuality, ...otherQualities] = atlasQualities;
          url = bestQuality.url;
          kind = partySourceKind(bestQuality.url);
          primaryResolution = bestQuality.resolution;
          if (otherQualities.length > 0) {
            atlasAlternates = otherQualities.map((q, qIdx) => ({
              id: `vidrock-${slugId(name)}-${q.resolution ? `${q.resolution}p` : qIdx + 1}`,
              name: `${name}${q.resolution ? ` ${q.resolution}p` : ''} (Vidrock)`,
              language,
              quality: q.resolution ? `${q.resolution}p` : undefined,
              resolution: q.resolution,
              kind: partySourceKind(q.url),
              uri: q.url,
              headers: { ...STREAMFLIX_PLAYBACK_HEADERS },
              subtitles: [],
              extractor: 'vidrock',
            }));
          }
        } else if (name.toLowerCase() === 'atlas') {
          return null;
        }
      } else {
        const resMatch = /(?:\/|_|-)(2160|1440|1080|720|480|360)(?:\/|\.)/i.exec(url);
        if (resMatch) primaryResolution = Number(resMatch[1]);
      }
      log('vidrock: source', name, language, kind, shortUrl(url));
      return {
        id: `vidrock-${slugId(name)}`,
        name: `${name} (Vidrock)`,
        language,
        quality: primaryResolution ? `${primaryResolution}p` : undefined,
        resolution: primaryResolution,
        kind,
        uri: url,
        headers: { ...STREAMFLIX_PLAYBACK_HEADERS },
        subtitles: [],
        extractor: 'vidrock',
        ...(atlasAlternates?.length ? { alternateSources: atlasAlternates } : {}),
      };
    }),
  );
  return resolved.filter((s): s is StreamflixSource => s != null);
};

const VIDEASY_SERVERS = [
  { name: 'Neon', endpoint: 'mb-flix' },
  { name: 'Yoru', endpoint: 'cdn', movieOnly: true },
  { name: 'Cypher', endpoint: 'downloader2' },
  { name: 'Sage', endpoint: '1movies' },
  { name: 'Breach', endpoint: 'm4uhd' },
  { name: 'Vyse', endpoint: 'hdmovie' },
] as const;
const listVideasy = (req: StreamflixResolveRequest): StreamflixSource[] => {
  const tmdbId = Number(req.tmdbId);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return [];
  const title = encodeURIComponent(req.title || '');
  const year = req.year || '';
  const imdb = req.imdbId || '';
  // Batch 11A cap 2, Batch 13C cap 1: zero probe-ok in sweep-b12, so a
  // single fallback stub is all that is listed (wave cap enforces it too).
  return VIDEASY_SERVERS.filter(
    (s) => !('movieOnly' in s && s.movieOnly && req.mediaType !== 'movie'),
  )
    .slice(0, 1)
    .map((s) => {
    const url =
      req.mediaType === 'tv' && req.season != null && req.episode != null
        ? `${VIDEASY_API}/${s.endpoint}/sources-with-title?title=${title}&mediaType=tv&year=${year}&tmdbId=${tmdbId}&imdbId=${imdb}&episodeId=${req.episode}&seasonId=${req.season}`
        : `${VIDEASY_API}/${s.endpoint}/sources-with-title?title=${title}&mediaType=movie&year=${year}&tmdbId=${tmdbId}&imdbId=${imdb}`;
    return {
      id: `videasy-${slugId(s.name)}`,
      name: `${s.name} (Videasy)`,
      // No language is claimed: Videasy's sources endpoint does not say what
      // audio language a server serves, so inventing 'English' here would be a
      // promise the app cannot keep.
      kind: s.name === 'Cypher' ? 'file' : 'hls',
      uri: '',
      headers: {
        Referer: 'https://player.videasy.net/',
        Origin: 'https://player.videasy.net',
        // The media CDN is the same one the browser hits; without a UA OkHttp's
        // download request is rejected (non-2xx) even though playback through the
        // WebView succeeded — the WebView supplies its own UA. Match it here so
        // the offline download presents identical headers.
        'User-Agent': USER_AGENT,
      },
      subtitles: [],
      extractor: 'videasy' as const,
      extractUrl: url,
    };
  });
};

const withFallbackImdb = (
  extractUrl: string,
  fallbackImdbId?: string | null,
): string => {
  if (!fallbackImdbId) return extractUrl;
  try {
    const parsed = new URL(extractUrl);
    if (!parsed.searchParams.get('imdbId')) {
      parsed.searchParams.set('imdbId', fallbackImdbId);
    }
    return parsed.toString();
  } catch {
    return extractUrl;
  }
};

let videasyFailedUntil = 0;

const extractVideasy = async (
  source: StreamflixSource,
  signal?: AbortSignal,
  fallbackImdbId?: string | null,
): Promise<InternalExtractOutcome> => {
  if (!source.extractUrl) return extractMiss('no_extract_url');
  if (Date.now() < videasyFailedUntil) {
    return extractMiss('negative_cache');
  }
  const requestUrl = withFallbackImdb(source.extractUrl, fallbackImdbId);
  log('videasy: GET', source.name);
  let encRes: Response;
  try {
    encRes = await streamflixFetch(
      requestUrl,
      {},
      VIDEASY_REQUEST_TIMEOUT_MS,
      signal,
    );
  } catch (error) {
    const outcome = fetchFailureOutcome(error, signal);
    videasyFailedUntil = Date.now() + VIDEASY_NEGATIVE_TTL_MS;
    log('videasy: fetch fail', error instanceof Error ? error.message : error);
    return outcome;
  }
  if (!encRes.ok) {
    videasyFailedUntil = Date.now() + VIDEASY_NEGATIVE_TTL_MS;
    log('videasy: http', encRes.status);
    return extractMiss('upstream_http', encRes.status);
  }
  let encData: string;
  try {
    encData = await encRes.text();
  } catch (error) {
    const outcome = fetchFailureOutcome(error, signal);
    videasyFailedUntil = Date.now() + VIDEASY_NEGATIVE_TTL_MS;
    log('videasy: body fail', error instanceof Error ? error.message : error);
    return outcome;
  }
  let tmdbId = '';
  try {
    tmdbId = new URL(requestUrl).searchParams.get('tmdbId') || '';
  } catch {
    return extractMiss('no_extract_url');
  }
  let decRes: Response;
  try {
    decRes = await streamflixFetch(
      VIDEASY_DEC,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: encData, id: tmdbId }),
      },
      REQUEST_TIMEOUT_MS,
      signal,
    );
  } catch (error) {
    return fetchFailureOutcome(error, signal);
  }
  if (!decRes.ok) {
    videasyFailedUntil = Date.now() + VIDEASY_NEGATIVE_TTL_MS;
    log('videasy: dec http', decRes.status);
    return extractMiss('dec_http', decRes.status);
  }
  type VideasyDecoded = {
    sources?: {
      url?: string;
      quality?: string;
      lang?: string;
      language?: string;
      label?: string;
    }[];
    subtitles?: { lang?: string; url?: string }[];
  };
  let decJson: { result?: string | object };
  try {
    decJson = (await decRes.json()) as { result?: string | object };
  } catch (error) {
    return bodyFailureOutcome(error, signal, 'dec_parse');
  }
  let result: VideasyDecoded | null;
  try {
    result =
      typeof decJson.result === 'string'
        ? (JSON.parse(decJson.result) as VideasyDecoded)
        : ((decJson.result as VideasyDecoded | undefined) ?? null);
  } catch {
    return extractMiss('dec_parse');
  }
  if (!result || typeof result !== 'object') {
    return extractMiss('dec_parse');
  }
  const validSources = (result?.sources ?? []).filter(
    (item): item is { url: string; quality?: string; lang?: string; language?: string; label?: string } =>
      typeof item?.url === 'string' && /^https?:\/\//i.test(item.url.trim()),
  );
  if (!validSources.length) {
    log('videasy: no source', source.name);
    return extractMiss('empty_sources');
  }
  const subtitles = (result.subtitles ?? [])
    .filter((t) => t.url)
    .map((t) => ({ label: t.lang || 'Unknown', file: t.url as string }));
  const built: StreamflixSource[] = validSources.map((entry, idx) => {
    const uri = entry.url.trim();
    const rawLang =
      entry.language?.trim() ||
      entry.lang?.trim() ||
      inferLanguageClaim(entry.label) ||
      inferLanguageClaim(entry.quality);
    const suffix = entry.label || entry.language || entry.lang || entry.quality;
    return {
      ...source,
      id: idx === 0 ? source.id : `${source.id}-${idx}`,
      name:
        idx === 0
          ? source.name
          : `${source.name.replace(/\s+\(Videasy\)$/, '')}${suffix ? ` ${suffix}` : ` #${idx + 1}`} (Videasy)`,
      language: source.language || rawLang || undefined,
      uri,
      kind: partySourceKind(uri),
      subtitles,
    };
  });
  const primary = built[0];
  log('videasy: ok', primary.name, shortUrl(primary.uri), 'variants', built.length, 'subs', subtitles.length);
  return extractSuccess(
    built.length > 1
      ? { ...primary, alternateSources: built.slice(1) }
      : primary,
  );
};

/**
 * Vidzee's own server numbering. `language` is carried only where the provider
 * names a language for that index, and it stays the provider's claim: nothing
 * here verifies the audio, so the pickers show it as a hint and never promise a
 * language a title may not actually have. Index 8 is not in this table; no
 * evidence in the repo or upstream says what it serves, so it is left unmapped
 * rather than guessed at.
 */
const VIDZEE_SERVERS = [
  { name: 'Nflix', index: 0 },
  { name: 'Duke', index: 1 },
  { name: 'Glory', index: 2 },
  { name: 'Nazy', index: 3 },
  { name: 'Atlas', index: 4 },
  { name: 'Drag', index: 5 },
  { name: 'Achilles', index: 6 },
  { name: 'Viet', index: 7 },
  { name: 'Hindi', index: 9, language: 'Hindi' },
  { name: 'Bengali', index: 10, language: 'Bengali' },
  { name: 'Tamil', index: 11, language: 'Tamil' },
  { name: 'Telugu', index: 12, language: 'Telugu' },
  { name: 'Malayalam', index: 13, language: 'Malayalam' },
] as const;

/**
 * Batch 14 census (live probe, 2026-12-22): these API listers are dead or
 * blocked from the networks this app runs on, so listing them only spends
 * the first-contact budget walking corpses. Evidence per id:
 *   meowtv  — api.meowtv.ru connection-reset; meowtv.wtf DNS-gone
 *   videasy — api.videasy.net 404 on every endpoint shape
 *   vidzee  — core/player.vidzee.wtf endpoints 404
 *   hexa    — cap.hexa.su challenge answers 403 Blocked
 *   vidlink — vidlink.pro/api 403 Cloudflare (the WebView VidLink server
 *             stays listed; only the JSON extractor is dead)
 * Delisted like the catalog canary: extractor code and priors stay so legacy
 * stubs still resolve, and re-listing is removing the id from this set.
 */
export const DELISTED_EXTRACTORS: ReadonlySet<string> = new Set([
  'meowtv',
  'videasy',
  'vidzee',
  'hexa',
  'vidlink',
]);

const VIDZEE_DELISTED = DELISTED_EXTRACTORS.has('vidzee');
const listVidzee = (req: StreamflixResolveRequest): StreamflixSource[] => {
  const tmdbId = Number(req.tmdbId);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return [];
  const base =
    req.mediaType === 'tv' && req.season != null && req.episode != null
      ? `${VIDZEE_PLAYER}/api/server?id=${tmdbId}&ss=${req.season}&ep=${req.episode}`
      : `${VIDZEE_PLAYER}/api/server?id=${tmdbId}`;
  return VIDZEE_SERVERS.map((s) => ({
    id: `vidzee-${slugId(s.name)}`,
    name: `${s.name} (Vidzee)`,
    language: 'language' in s ? s.language : undefined,
    kind: s.name === 'Duke' ? 'file' : 'hls',
    uri: '',
    headers: {
      Referer: VIDZEE_PLAYER,
      Origin: VIDZEE_PLAYER,
      'User-Agent': USER_AGENT,
    },
    subtitles: [],
    extractor: 'vidzee' as const,
    extractUrl: `${base}&sr=${s.index}`,
  }));
};

interface VidzeeKeyOutcome {
  key: string | null;
  reason: ExtractReason | null;
  httpStatus: number | null;
}

let vidzeeMasterKey = '';
let vidzeeKeyFailedUntil = 0;
let vidzeeKeyInFlight: Promise<VidzeeKeyOutcome> | null = null;

let hexaToken = '';
let hexaTokenExpiresAt = 0;
let hexaTokenUsesLeft = 0;
let hexaTokenFailedUntil = 0;
let hexaTokenInFlight: Promise<string | null> | null = null;

interface MeowTicketOutcome {
  ticket: string | null;
  reason: ExtractReason | null;
  httpStatus: number | null;
  /** True when the one network retry was already spent fetching it. */
  retried?: boolean;
}

// Single-use tickets (Batch 11A): no cached ticket, no shared in-flight
// ticket — every extract mints its own. Only the failure back-off is shared.
let meowTicketFailedUntil = 0;
// Batch 12B: definitive Tooniboy misses (episode not carried, no/unsupported
// embed, no title match) negative-cached 10min keyed by title+SxE and
// slug+SxE, checked BEFORE the search hop. Previously only no_embed was
// cached, inside tryCandidate after search — so a dead episode (Rantaro
// S1: Tooniboy carries only season 23) re-ran search + deterministic 404 +
// season/series lookups on every attempt/server failover. The original
// reason is preserved so diagnostics stay honest (not generic
// 'negative_cache'). Transient reasons are never cached here.
interface TooniboyNegativeEntry {
  until: number;
  reason: ExtractReason;
  httpStatus: number | null;
}
const tooniboyNegativeUntil = new Map<string, TooniboyNegativeEntry>();
const TOONIBOY_DEFINITIVE_REASONS: ReadonlySet<string> = new Set([
  'episode_not_found',
  'no_embed',
  'unsupported_embed',
  'no_title_match',
]);
const tooniboyTitleKey = (
  title: string,
  mediaType: string,
  season?: number | null,
  episode?: number | null,
  absoluteEpisode?: number | null,
): string =>
  // Canonical: S1 absolute==episode carries no extra information, and
  // callers differ on whether they pass it — it must not split the cache.
  `q:${title.trim().toLowerCase().replace(/\s+/g, ' ')}|${mediaType}|${season ?? ''}x${episode ?? ''}|abs${
    absoluteEpisode != null &&
    !(season === 1 && absoluteEpisode === episode)
      ? absoluteEpisode
      : ''
  }`;
const tooniboyNegativeHit = (key: string): TooniboyNegativeEntry | null => {
  const entry = tooniboyNegativeUntil.get(key);
  if (!entry) return null;
  if (entry.until <= Date.now()) {
    tooniboyNegativeUntil.delete(key);
    return null;
  }
  return entry;
};
const noteTooniboyNegative = (
  key: string,
  reason: ExtractReason,
  httpStatus: number | null,
): void => {
  if (!TOONIBOY_DEFINITIVE_REASONS.has(reason)) return;
  // A 429/5xx dressed as episode_not_found is an upstream blip, not proof
  // the episode is not carried — never negative-cache it.
  if (httpStatus === 429 || (httpStatus != null && httpStatus >= 500)) return;
  tooniboyNegativeUntil.set(key, {
    until: Date.now() + TOONIBOY_NEGATIVE_TTL_MS,
    reason,
    httpStatus,
  });
};

const resetTransientCaches = () => {
  videasyFailedUntil = 0;
  vidzeeMasterKey = '';
  vidzeeKeyFailedUntil = 0;
  vidzeeKeyInFlight = null;
  hexaToken = '';
  hexaTokenExpiresAt = 0;
  hexaTokenUsesLeft = 0;
  hexaTokenFailedUntil = 0;
  hexaTokenInFlight = null;
  meowTicketFailedUntil = 0;
  tooniboyNegativeUntil.clear();
  catalogProviderMisses.clear();
  catalogProviderFailedUntil.clear();
};

/**
 * Dead-provider back-off for the catalog extractors — the same idea as the per-extractor
 * `failedUntil` stamps above, but per provider, because a catalog miss is also the common
 * answer for a title the site simply does not carry. Only several consecutive misses with
 * no success in between are treated as the provider being down; one clean miss (a niche
 * title, a hole in the catalogue) never starts the back-off on its own. While backed off
 * the provider's stub is not even listed, so the racing loop never spends its selection
 * deadline re-walking dead domains. The negative TTL keeps the back-off self-healing: a
 * provider that rotated domains comes back after five minutes with a fresh miss budget.
 */
const CATALOG_PROVIDER_NEGATIVE_TTL_MS = 300_000;
const CATALOG_PROVIDER_MISS_BACKOFF_THRESHOLD = 3;
const catalogProviderMisses = new Map<string, number>();
const catalogProviderFailedUntil = new Map<string, number>();

const isCatalogProviderBackedOff = (providerId: string): boolean =>
  (catalogProviderFailedUntil.get(providerId) ?? 0) > Date.now();

const noteCatalogOutcome = (providerId: string, resolved: boolean): void => {
  if (resolved) {
    catalogProviderMisses.delete(providerId);
    catalogProviderFailedUntil.delete(providerId);
    return;
  }
  const misses = (catalogProviderMisses.get(providerId) ?? 0) + 1;
  catalogProviderMisses.set(providerId, misses);
  if (misses >= CATALOG_PROVIDER_MISS_BACKOFF_THRESHOLD) {
    catalogProviderFailedUntil.set(
      providerId,
      Date.now() + CATALOG_PROVIDER_NEGATIVE_TTL_MS,
    );
    // Fresh budget after the TTL, so recovery is a real retry, not an instant re-back-off.
    catalogProviderMisses.set(providerId, 0);
  }
};

/**
 * Clear an extractor's negative-cache deadline so one transient retry can
 * re-attempt it. Shared-credential back-offs (Vidzee master key, MeowTV
 * ticket, Hexa token) are NEVER cleared here (Batch 11A): one candidate's
 * retry must not re-hammer a credential endpoint every sibling just failed.
 */
export const clearExtractorNegativeCache = (
  extractor: StreamflixSource['extractor'],
): void => {
  if (extractor === 'videasy') videasyFailedUntil = 0;
};

const raceSignal = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return Promise.reject(err);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
};

const getVidzeeMasterKey = async (
  signal?: AbortSignal,
): Promise<VidzeeKeyOutcome> => {
  if (vidzeeMasterKey) {
    return { key: vidzeeMasterKey, reason: null, httpStatus: null };
  }
  if (Date.now() < vidzeeKeyFailedUntil) {
    return { key: null, reason: 'negative_cache', httpStatus: null };
  }
  if (!vidzeeKeyInFlight) {
    vidzeeKeyInFlight = (async (): Promise<VidzeeKeyOutcome> => {
      const fail = (
        reason: ExtractReason,
        httpStatus: number | null = null,
      ): VidzeeKeyOutcome => {
        vidzeeKeyFailedUntil = Date.now() + VIDZEE_KEY_NEGATIVE_TTL_MS;
        return { key: null, reason, httpStatus };
      };
      try {
        let res: Response;
        try {
          res = await streamflixFetch(
            `${VIDZEE_CORE}/api-key`,
            { headers: { Origin: VIDZEE_PLAYER, Referer: `${VIDZEE_PLAYER}/` } },
            VIDZEE_KEY_TIMEOUT_MS,
          );
        } catch (error) {
          log(
            'vidzee: master key fetch fail',
            error instanceof Error ? error.message : error,
          );
          return fail(isAbortError(error) ? 'timeout' : 'network');
        }
        if (!res.ok) return fail('key_unavailable', res.status);
        let b64: string;
        try {
          b64 = (await res.text()).trim();
        } catch (error) {
          return fail(isAbortError(error) ? 'timeout' : 'network');
        }
        try {
          const data = base64ToBytes(b64);
          if (data.length < 28) return fail('key_unavailable');
          const iv = data.subarray(0, 12);
          const tag = data.subarray(12, 28);
          const ciphertext = data.subarray(28);
          const key = sha256(utf8ToBytes(VIDZEE_PASS));
          const combined = new Uint8Array(ciphertext.length + tag.length);
          combined.set(ciphertext);
          combined.set(tag, ciphertext.length);
          vidzeeMasterKey = bytesToUtf8(gcm(key, iv).decrypt(combined));
        } catch (error) {
          log(
            'vidzee: master key decode fail',
            error instanceof Error ? error.message : error,
          );
          return fail('key_unavailable');
        }
        vidzeeKeyFailedUntil = 0;
        return { key: vidzeeMasterKey, reason: null, httpStatus: null };
      } finally {
        vidzeeKeyInFlight = null;
      }
    })();
  }
  return raceSignal(vidzeeKeyInFlight, signal);
};

const decryptVidzeeLink = (encLink: string, masterKey: string): string | null => {
  try {
    const decoded = bytesToUtf8(base64ToBytes(encLink));
    const [ivB64, ctB64] = decoded.split(':');
    if (!ivB64 || !ctB64) return null;
    const iv = base64ToBytes(ivB64);
    const ciphertext = base64ToBytes(ctB64);
    const keyBytes = utf8ToBytes(masterKey);
    const paddedKey = new Uint8Array(32);
    paddedKey.set(keyBytes.subarray(0, 32));
    const url = bytesToUtf8(cbc(paddedKey, iv).decrypt(ciphertext)).trim();
    return /^https?:\/\//i.test(url) ? url : null;
  } catch (error) {
    log('vidzee: link decrypt fail', error instanceof Error ? error.message : error);
    return null;
  }
};

const extractVidzee = async (
  source: StreamflixSource,
  signal?: AbortSignal,
  allowInternalRetry = true,
  retriedInternally = false,
): Promise<InternalExtractOutcome> => {
  if (!source.extractUrl) return extractMiss('no_extract_url');
  const keyOutcome = await getVidzeeMasterKey(signal);
  const masterKey = keyOutcome.key;
  if (!masterKey) {
    return extractMiss(
      keyOutcome.reason ?? 'key_unavailable',
      keyOutcome.httpStatus,
      retriedInternally,
    );
  }
  log('vidzee: GET', source.name);
  let res: Response;
  try {
    res = await streamflixFetch(
      source.extractUrl,
      { headers: { Origin: VIDZEE_PLAYER, Referer: `${VIDZEE_PLAYER}/` } },
      REQUEST_TIMEOUT_MS,
      signal,
    );
  } catch (error) {
    return fetchFailureOutcome(error, signal, retriedInternally);
  }
  if (!res.ok) {
    log('vidzee: http', res.status);
    return extractMiss('upstream_http', res.status, retriedInternally);
  }
  let json: {
    url?: { link?: string; lang?: string; language?: string; name?: string }[];
    tracks?: { url?: string; lang?: string }[];
  };
  try {
    json = (await res.json()) as typeof json;
  } catch (error) {
    return bodyFailureOutcome(error, signal, 'exception', retriedInternally);
  }
  const linkEntries = (Array.isArray(json.url) ? json.url : []).filter(
    (entry) => typeof entry?.link === 'string' && entry.link.trim().length > 0,
  );
  if (!linkEntries.length) {
    return extractMiss('empty_url_list', null, retriedInternally);
  }
  const validEntries = linkEntries
    .map((entry) => {
      if (!entry?.link) return null;
      const decrypted = decryptVidzeeLink(entry.link, masterKey);
      if (!decrypted) return null;
      return {
        uri: decrypted,
        language:
          entry.language?.trim() ||
          entry.lang?.trim() ||
          inferLanguageClaim(entry.name) ||
          undefined,
        label: entry.name?.trim() || undefined,
      };
    })
    .filter((e): e is { uri: string; language: string | undefined; label: string | undefined } => e != null);
  if (!validEntries.length) {
    // Every link failed under this master key: it may have rotated after
    // being cached. Drop it (only if it is still the cached key — a
    // concurrent candidate may already have fetched a fresh one), refetch,
    // and retry the extract exactly once.
    if (allowInternalRetry && !signal?.aborted) {
      if (vidzeeMasterKey === masterKey) vidzeeMasterKey = '';
      vidzeeKeyFailedUntil = 0;
      log('vidzee: decrypt all failed, refreshing master key');
      return extractVidzee(source, signal, false, true);
    }
    return extractMiss('decrypt_all_failed', null, retriedInternally);
  }
  const subtitles = (json.tracks ?? [])
    .filter((t) => t.url)
    .map((t) => ({ label: t.lang || 'Unknown', file: t.url as string }));
  const built: StreamflixSource[] = validEntries.map((entry, idx) => ({
    ...source,
    id: idx === 0 ? source.id : `${source.id}-${idx}`,
    name:
      idx === 0
        ? source.name
        : `${source.name.replace(/\s+\(Vidzee\)$/, '')}${entry.label || entry.language ? ` · ${entry.label || entry.language}` : ` #${idx + 1}`} (Vidzee)`,
    language: source.language || entry.language,
    uri: entry.uri,
    kind: partySourceKind(entry.uri),
    subtitles,
  }));
  const primary = built[0];
  log('vidzee: ok', primary.name, shortUrl(primary.uri), 'entries', built.length, 'subs', subtitles.length);
  return extractSuccess(
    built.length > 1
      ? { ...primary, alternateSources: built.slice(1) }
      : primary,
    retriedInternally,
  );
};

const capitalize = (text: string): string =>
  text ? text.charAt(0).toUpperCase() + text.slice(1) : text;

const randomHexBytes = (byteCount: number): string => {
  const bytes = new Uint8Array(byteCount);
  const cryptoObj = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteCount; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

const getHexaToken = async (signal?: AbortSignal): Promise<string | null> => {
  if (
    hexaToken &&
    hexaTokenUsesLeft > 0 &&
    Date.now() < hexaTokenExpiresAt
  ) {
    return hexaToken;
  }
  if (Date.now() < hexaTokenFailedUntil) return null;
  if (!hexaTokenInFlight) {
    hexaTokenInFlight = (async (): Promise<string | null> => {
      try {
        const capHeaders = {
          Origin: 'https://hexa.su',
          Referer: 'https://hexa.su/',
          'Accept-Language': 'en-US,en;q=0.9',
          'User-Agent': DESKTOP_USER_AGENT,
        };
        const chRes = await streamflixFetch(
          `${HEXA_CAP}/challenge`,
          { method: 'POST', headers: capHeaders, body: '' },
          HEXA_TIMEOUT_MS,
        );
        if (!chRes.ok) {
          hexaTokenFailedUntil = Date.now() + HEXA_NEGATIVE_TTL_MS;
          return null;
        }
        const challenge = (await chRes.json()) as unknown;
        const encRes = await streamflixFetch(
          `${ENC_DEC_API}/enc-hexa`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ challenge_data: challenge }),
          },
          HEXA_TIMEOUT_MS,
        );
        if (!encRes.ok) {
          hexaTokenFailedUntil = Date.now() + HEXA_NEGATIVE_TTL_MS;
          return null;
        }
        const encJson = (await encRes.json()) as {
          status?: number;
          result?: unknown;
        };
        if (!encJson.result) {
          hexaTokenFailedUntil = Date.now() + HEXA_NEGATIVE_TTL_MS;
          return null;
        }
        const redeemRes = await streamflixFetch(
          `${HEXA_CAP}/redeem`,
          {
            method: 'POST',
            headers: {
              ...capHeaders,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(encJson.result),
          },
          HEXA_TIMEOUT_MS,
        );
        if (!redeemRes.ok) {
          hexaTokenFailedUntil = Date.now() + HEXA_NEGATIVE_TTL_MS;
          return null;
        }
        const redeemJson = (await redeemRes.json()) as { token?: string };
        if (!redeemJson.token) {
          hexaTokenFailedUntil = Date.now() + HEXA_NEGATIVE_TTL_MS;
          return null;
        }
        hexaToken = redeemJson.token;
        hexaTokenExpiresAt = Date.now() + HEXA_TOKEN_TTL_MS;
        hexaTokenUsesLeft = HEXA_TOKEN_MAX_USES;
        hexaTokenFailedUntil = 0;
        return hexaToken;
      } catch (error) {
        log('hexa: token fail', error instanceof Error ? error.message : error);
        hexaTokenFailedUntil = Date.now() + HEXA_NEGATIVE_TTL_MS;
        return null;
      } finally {
        hexaTokenInFlight = null;
      }
    })();
  }
  return raceSignal(hexaTokenInFlight, signal);
};

const listHexa = async (
  req: StreamflixResolveRequest,
  signal?: AbortSignal,
): Promise<StreamflixSource[]> => {
  const tmdbId = Number(req.tmdbId);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return [];
  const token = await getHexaToken(signal);
  if (!token) return [];
  hexaTokenUsesLeft = Math.max(0, hexaTokenUsesLeft - 1);

  const path =
    req.mediaType === 'tv' && req.season != null && req.episode != null
      ? `tv/${tmdbId}/season/${req.season}/episode/${req.episode}`
      : `movie/${tmdbId}`;
  const apiKey = randomHexBytes(32);
  log('hexa: GET', path);
  const res = await streamflixFetch(
    `${HEXA_API}/${path}/images`,
    {
      headers: {
        'User-Agent': DESKTOP_USER_AGENT,
        Origin: 'https://hexa.su',
        Referer: 'https://hexa.su/',
        Accept: 'text/plain',
        'X-Fingerprint-Lite': 'e9136c41504646444',
        'X-Cap-Token': token,
        'X-Api-Key': apiKey,
      },
    },
    HEXA_TIMEOUT_MS,
    signal,
  );
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      hexaToken = '';
      hexaTokenUsesLeft = 0;
    }
    log('hexa: http', res.status);
    return [];
  }
  const encrypted = (await res.text()).trim();
  if (!encrypted) return [];
  const decRes = await streamflixFetch(
    `${ENC_DEC_API}/dec-hexa`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: encrypted, key: apiKey }),
    },
    HEXA_TIMEOUT_MS,
    signal,
  );
  if (!decRes.ok) {
    log('hexa: dec http', decRes.status);
    return [];
  }
  const decJson = (await decRes.json()) as {
    status?: number;
    result?: {
      sources?: { server?: string; url?: string; language?: string }[];
      subtitles?: { url?: string; label?: string; lang?: string }[];
    };
  };
  const rawSources = decJson.result?.sources;
  if (!Array.isArray(rawSources)) return [];
  const subtitles: StreamflixSubtitle[] = (decJson.result?.subtitles ?? [])
    .filter((t): t is { url: string; label?: string; lang?: string } => Boolean(t?.url))
    .map((t) => ({ label: t.label || t.lang || 'Unknown', file: t.url }));

  const out: StreamflixSource[] = [];
  for (const s of rawSources) {
    const url = typeof s?.url === 'string' ? s.url.trim() : '';
    const server = typeof s?.server === 'string' ? s.server.trim() : '';
    if (!url || !/^https?:\/\//i.test(url) || !server) continue;
    log('hexa: source', server, shortUrl(url));
    out.push({
      id: `hexa-${slugId(server)}`,
      name: `${capitalize(server)} (Hexa)`,
      language: s.language?.trim() || inferLanguageClaim(server),
      kind: /\.(mp4|mkv|webm|mov)(\?|#|$)/i.test(url) ? 'file' : 'hls',
      uri: url,
      headers: {
        Referer: 'https://hexa.su/',
        Origin: 'https://hexa.su',
        'User-Agent': USER_AGENT,
      },
      subtitles,
      extractor: 'hexa',
    });
  }
  return out;
};

const listVidlinkApi = async (
  req: StreamflixResolveRequest,
  signal?: AbortSignal,
): Promise<StreamflixSource[]> => {
  const tmdbId = Number(req.tmdbId);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return [];
  log('vidlink: GET', req.mediaType, tmdbId);
  const encRes = await streamflixFetch(
    `${ENC_DEC_API}/enc-vidlink?text=${tmdbId}`,
    {},
    VIDLINK_TIMEOUT_MS,
    signal,
  );
  if (!encRes.ok) {
    log('vidlink: enc http', encRes.status);
    return [];
  }
  const encJson = (await encRes.json()) as { status?: number; result?: string };
  const encryptedId = encJson.result;
  if (!encryptedId) return [];

  const apiPath =
    req.mediaType === 'tv' && req.season != null && req.episode != null
      ? `tv/${encryptedId}/${req.season}/${req.episode}`
      : `movie/${encryptedId}`;
  const dataRes = await streamflixFetch(
    `${VIDLINK_ORIGIN}/api/b/${apiPath}`,
    {
      headers: {
        'User-Agent': DESKTOP_USER_AGENT,
        Origin: VIDLINK_ORIGIN,
        Referer: `${VIDLINK_ORIGIN}/`,
      },
    },
    VIDLINK_TIMEOUT_MS,
    signal,
  );
  if (!dataRes.ok) {
    log('vidlink: api http', dataRes.status);
    return [];
  }
  const body = (await dataRes.json()) as {
    sourceId?: string;
    stream?: {
      playlist?: string;
      requiresProxy?: boolean;
      qualities?: Record<string, { url?: string; type?: string }>;
      captions?: { url?: string; language?: string; label?: string }[];
    };
  };
  const stream = body?.stream;
  if (!stream) return [];

  const subtitles: StreamflixSubtitle[] = (stream.captions ?? [])
    .filter((c): c is { url: string; language?: string; label?: string } => Boolean(c?.url))
    .map((c) => ({ label: c.language || c.label || 'Unknown', file: c.url }));
  const headers = {
    Referer: `${VIDLINK_ORIGIN}/`,
    Origin: VIDLINK_ORIGIN,
    'User-Agent': DESKTOP_USER_AGENT,
  };
  const out: StreamflixSource[] = [];
  const playlistUrl =
    typeof stream.playlist === 'string' ? stream.playlist.trim() : '';
  if (playlistUrl && /^https?:\/\//i.test(playlistUrl) && stream.requiresProxy !== true) {
    log('vidlink: playlist', shortUrl(playlistUrl));
    out.push({
      id: `vidlink-${slugId(body.sourceId || 'hls')}`,
      name: `${body.sourceId ? capitalize(body.sourceId) : 'HLS'} (VidLink)`,
      language: inferLanguageClaim(body.sourceId),
      kind: 'hls',
      uri: playlistUrl,
      headers,
      subtitles,
      extractor: 'vidlink',
    });
  }

  const qualities = stream.qualities ?? {};
  const sortedQualities = Object.entries(qualities)
    .filter(([, q]) => typeof q?.url === 'string' && /^https?:\/\//i.test(q.url.trim()))
    .sort(([a], [b]) => (Number(b) || 0) - (Number(a) || 0));
  const builtFiles: StreamflixSource[] = [];
  for (const [quality, info] of sortedQualities) {
    const rawUrl = info.url!.trim().replace(/ /g, '%20');
    // fzmovies/*.htm paths are HTML pages, not direct media streams.
    if (/fzmovies\.[^/]+\/.*\.html?(?:$|\/)/i.test(rawUrl)) continue;
    const numericRes = Number(String(quality).replace(/\D/g, '')) || undefined;
    const label = numericRes ? `${numericRes}p` : quality;
    log('vidlink: file', label, shortUrl(rawUrl));
    builtFiles.push({
      id: `vidlink-${slugId(body.sourceId || 'direct')}-${quality}`,
      name: `${body.sourceId ? capitalize(body.sourceId) : 'Direct'} ${label} (VidLink)`,
      language: inferLanguageClaim(body.sourceId),
      quality: label,
      resolution: numericRes,
      kind: partySourceKind(rawUrl),
      uri: rawUrl,
      headers,
      subtitles,
      extractor: 'vidlink',
    });
  }
  if (builtFiles.length > 0) {
    const [leadFile, ...restFiles] = builtFiles;
    out.push(
      restFiles.length > 0
        ? { ...leadFile, alternateSources: restFiles }
        : leadFile,
    );
  }
  return out;
};

const isExtractorUnavailable = (
  extractor: StreamflixSource['extractor'],
): boolean => {
  const now = Date.now();
  if (extractor === 'videasy') return now < videasyFailedUntil;
  if (extractor === 'vidzee') return now < vidzeeKeyFailedUntil;
  if (extractor === 'hexa') return now < hexaTokenFailedUntil;
  if (extractor === 'meowtv') return now < meowTicketFailedUntil;
  return false;
};

const MEOWTV_SERVERS = [
  { id: 'english', name: 'English', language: 'English' },
  { id: 'hindi', name: 'Hindi', language: 'Hindi' },
  { id: 'acme', name: 'Acme' },
  { id: 'dcloud', name: 'Dcloud' },
  { id: 'tik', name: 'TCloud' },
] as const;

const getMeowTicket = async (
  signal?: AbortSignal,
): Promise<MeowTicketOutcome> => {
  if (Date.now() < meowTicketFailedUntil) {
    return { ticket: null, reason: 'negative_cache', httpStatus: null };
  }
  const fail = (
    reason: ExtractReason,
    httpStatus: number | null = null,
    retried = false,
  ): MeowTicketOutcome => {
    meowTicketFailedUntil = Date.now() + MEOWTV_NEGATIVE_TTL_MS;
    return { ticket: null, reason, httpStatus, retried };
  };
  // Fresh single-use ticket per extract; one retry on a network failure
  // only (a timeout already spent the full deadline). POST {} as JSON —
  // a bodyless POST is rejected by the ticket endpoint.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let res: Response;
    try {
      res = await streamflixFetch(
        `${MEOWTV_API}/streams/ticket`,
        {
          method: 'POST',
          headers: {
            'User-Agent': DESKTOP_USER_AGENT,
            Origin: MEOWTV_ORIGIN,
            Referer: `${MEOWTV_ORIGIN}/`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
        },
        MEOWTV_TIMEOUT_MS,
        signal,
      );
    } catch (error) {
      if (signal?.aborted) throw error;
      log(
        'meowtv: ticket fetch fail',
        error instanceof Error ? error.message : error,
      );
      if (!isAbortError(error) && attempt === 0) continue;
      return fail(
        isAbortError(error) ? 'timeout' : 'network',
        null,
        attempt > 0,
      );
    }
    if (!res.ok) return fail('ticket_unavailable', res.status, attempt > 0);
    let json: { ticket?: string };
    try {
      json = (await res.json()) as { ticket?: string };
    } catch (error) {
      if (signal?.aborted) throw error;
      return fail(
        isAbortError(error)
          ? 'timeout'
          : error instanceof SyntaxError
            ? 'ticket_unavailable'
            : 'network',
        null,
        attempt > 0,
      );
    }
    if (!json.ticket) return fail('ticket_unavailable', null, attempt > 0);
    meowTicketFailedUntil = 0;
    return {
      ticket: json.ticket,
      reason: null,
      httpStatus: null,
      retried: attempt > 0,
    };
  }
  return fail('network', null, true);
};

const listMeowTv = (req: StreamflixResolveRequest): StreamflixSource[] => {
  const tmdbId = Number(req.tmdbId);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return [];
  const basePath =
    req.mediaType === 'tv' && req.season != null && req.episode != null
      ? `${MEOWTV_API}/streams/tv/${tmdbId}/${req.season}/${req.episode}`
      : `${MEOWTV_API}/streams/movie/${tmdbId}`;
  return MEOWTV_SERVERS.map((s) => ({
    id: `meowtv-${s.id}`,
    name: `${s.name} (MeowTV)`,
    language: 'language' in s ? s.language : undefined,
    kind: 'hls',
    uri: '',
    headers: {
      Referer: `${MEOWTV_ORIGIN}/`,
      Origin: MEOWTV_ORIGIN,
      'User-Agent': USER_AGENT,
    },
    subtitles: [],
    extractor: 'meowtv' as const,
    extractUrl: `${basePath}?s=${encodeURIComponent(s.id)}`,
  }));
};

const extractMeowTv = async (
  source: StreamflixSource,
  signal?: AbortSignal,
  allowInternalRetry = true,
  retriedInternally = false,
): Promise<InternalExtractOutcome> => {
  if (!source.extractUrl) return extractMiss('no_extract_url');
  const ticketOutcome = await getMeowTicket(signal);
  const ticket = ticketOutcome.ticket;
  if (!ticket) {
    return extractMiss(
      ticketOutcome.reason ?? 'ticket_unavailable',
      ticketOutcome.httpStatus,
      retriedInternally || Boolean(ticketOutcome.retried),
    );
  }
  log('meowtv: GET', source.name);
  let res: Response;
  try {
    res = await streamflixFetch(
      source.extractUrl,
      {
        headers: {
          'User-Agent': DESKTOP_USER_AGENT,
          Origin: MEOWTV_ORIGIN,
          Referer: `${MEOWTV_ORIGIN}/`,
          'X-Stream-Ticket': ticket,
        },
      },
      MEOWTV_TIMEOUT_MS,
      signal,
    );
  } catch (error) {
    return fetchFailureOutcome(error, signal, retriedInternally);
  }
  if (!res.ok) {
    log('meowtv: http', res.status, source.name);
    // 410 = the single-use ticket was already consumed/expired: mint a
    // fresh one and retry exactly once. Other statuses are definitive
    // for this candidate (401/403 with a fresh ticket will not heal).
    if (res.status === 410 && allowInternalRetry && !signal?.aborted) {
      return extractMeowTv(source, signal, false, true);
    }
    return extractMiss('upstream_http', res.status, retriedInternally);
  }
  let encrypted: unknown;
  try {
    encrypted = (await res.json()) as unknown;
  } catch (error) {
    return bodyFailureOutcome(error, signal, 'dec_parse', retriedInternally);
  }
  let decRes: Response;
  try {
    decRes = await streamflixFetch(
      `${ENC_DEC_API}/dec-meowtv`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: encrypted }),
      },
      MEOWTV_TIMEOUT_MS,
      signal,
    );
  } catch (error) {
    return fetchFailureOutcome(error, signal, retriedInternally);
  }
  if (!decRes.ok) {
    log('meowtv: dec http', decRes.status);
    return extractMiss('dec_http', decRes.status, retriedInternally);
  }
  let decJson: {
    status?: number;
    result?: {
      url?: string;
      language?: string;
      headers?: Record<string, string>;
      subtitles?: { url?: string; label?: string; lang?: string }[];
    };
  };
  try {
    decJson = (await decRes.json()) as typeof decJson;
  } catch (error) {
    return bodyFailureOutcome(error, signal, 'dec_parse', retriedInternally);
  }
  const url = decJson.result?.url?.trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    return extractMiss('empty_sources', null, retriedInternally);
  }
  const subtitles = (decJson.result?.subtitles ?? [])
    .filter((t): t is { url: string; label?: string; lang?: string } => Boolean(t?.url))
    .map((t) => ({ label: t.label || t.lang || 'Unknown', file: t.url }));
  const resultHeaders = {
    ...(source.headers ?? {}),
    'User-Agent': USER_AGENT,
    ...(decJson.result?.headers ?? {}),
  };
  log('meowtv: ok', source.name, shortUrl(url));
  return extractSuccess(
    {
      ...source,
      uri: url,
      headers: resultHeaders,
      language: source.language || decJson.result?.language || undefined,
      kind: /\.(mp4|mkv|webm|mov)(\?|#|$)/i.test(url) ? 'file' : 'hls',
      subtitles,
    },
    retriedInternally,
  );
};

const TOONIBOY_TITLE_NOISE =
  /\b(?:hindi|dub|dubbed|fan|720p|1080p|480p|360p)\b/g;

/** Four-digit year (1900-2099), used to distinguish remakes from originals. */
const YEAR_TOKEN = /\b(19|20)\d{2}\b/;

const extractYear = (title: string): number | null => {
  const match = YEAR_TOKEN.exec(title);
  return match ? Number(match[0]) : null;
};

const normalizeTitleWords = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const stripTitleDecoration = (normalized: string): string =>
  normalized
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(TOONIBOY_TITLE_NOISE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const tooniboyTitleScore = (wanted: string, candidate: string): number => {
  const wantedYear = extractYear(wanted);
  const candidateYear = extractYear(candidate);

  // Strip year tokens before normalization so 'Naruto' and 'Naruto (2002)'
  // reduce to the same base title 'naruto' for comparison.
  const withoutYear = (t: string) => t.replace(YEAR_TOKEN, ' ');
  const a = normalizeTitleWords(withoutYear(wanted));
  const b = normalizeTitleWords(withoutYear(candidate));
  if (!a || !b) return 0;

  // If both titles carry a year and they differ, this is a remake or a
  // different title entirely — reject rather than playing the wrong movie.
  if (wantedYear != null && candidateYear != null && wantedYear !== candidateYear) return 0;

  if (a === b) {
    // Same base title: same year → exact match; one side has a year →
    // ambiguous (can't confirm it's the same title); neither → exact.
    if (wantedYear != null && candidateYear != null) return 100;
    if ((wantedYear != null) !== (candidateYear != null)) return 60;
    return 100;
  }
  const strippedA = stripTitleDecoration(a);
  const strippedB = stripTitleDecoration(b);
  if (strippedA && strippedB && strippedA === strippedB) {
    // Stripped match: when only one side has a year the match is ambiguous —
    // we can't confirm it's the same title. Score low so it never beats an
    // exact match, and the caller can detect ambiguity.
    if ((wantedYear != null) !== (candidateYear != null)) return 60;
    return 85;
  }
  return 0;
};

const originOfUrl = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

const listTooniboy = (req: StreamflixResolveRequest): StreamflixSource[] => {
  if (req.isAnime === false) return [];
  const title = req.title?.trim();
  if (!title) return [];
  if (
    req.mediaType === 'tv' &&
    (req.season == null || req.episode == null)
  ) {
    return [];
  }
  // Definitive miss already proven for this exact title/episode: don't
  // even list the stub, so it cannot consume a wave slot on re-entry.
  if (
    tooniboyNegativeHit(
      tooniboyTitleKey(
        title,
        req.mediaType,
        req.season,
        req.episode,
        req.absoluteEpisode,
      ),
    )
  ) {
    return [];
  }
  const params = new URLSearchParams();
  params.set('q', title);
  params.set('mediaType', req.mediaType);
  if (req.season != null) params.set('season', String(req.season));
  if (req.episode != null) params.set('episode', String(req.episode));
  if (req.year) params.set('year', String(req.year));
  if (req.absoluteEpisode != null) {
    params.set('absoluteEpisode', String(req.absoluteEpisode));
  }
  return [
    {
      id: 'tooniboy-hindi',
      name: 'Hindi (Tooniboy)',
      language: 'Hindi',
      kind: 'hls',
      uri: '',
      headers: {
        Referer: `${TOONIBOY_ORIGIN}/`,
        'User-Agent': USER_AGENT,
      },
      subtitles: [],
      extractor: 'tooniboy',
      extractUrl: `${TOONIBOY_ORIGIN}/search/all?${params.toString()}`,
    },
  ];
};

type TooniboyTextOutcome =
  | {
      ok: true;
      text: string;
      finalUrl: string;
      origin: string;
      httpStatus: number;
    }
  | { ok: false; reason: ExtractReason; httpStatus: number | null };

const fetchTooniboyText = async (
  url: string,
  referer: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<TooniboyTextOutcome> => {
  let res: Response;
  try {
    res = await streamflixFetch(
      url,
      {
        headers: {
          Accept:
            'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          Referer: referer,
        },
      },
      timeoutMs,
      signal,
    );
  } catch (error) {
    const outcome = fetchFailureOutcome(error, signal);
    return {
      ok: false,
      reason: (outcome.reason as ExtractReason) ?? 'network',
      httpStatus: outcome.httpStatus,
    };
  }
  if (!res.ok) {
    return { ok: false, reason: 'upstream_http', httpStatus: res.status };
  }
  let text: string;
  try {
    text = await res.text();
  } catch (error) {
    const outcome = fetchFailureOutcome(error, signal);
    return {
      ok: false,
      reason: (outcome.reason as ExtractReason) ?? 'network',
      httpStatus: outcome.httpStatus,
    };
  }
  const finalUrl = res.url || url;
  return {
    ok: true,
    text,
    finalUrl,
    origin: originOfUrl(finalUrl) || originOfUrl(url),
    httpStatus: res.status,
  };
};

const findTooniboyEpisodeUrl = (
  html: string,
  season: number,
  episode: number,
): string => {
  const suffixes = [`-${season}x${episode}/`, `-season-${season}-episode-${episode}/`];
  const re = /href="(\/episode\/[^"#?]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    if (suffixes.some((suffix) => match![1].endsWith(suffix))) {
      return `${TOONIBOY_ORIGIN}${match[1]}`;
    }
  }
  return '';
};

const tooniboyManifestHasHindiDefault = (manifest: string): boolean => {
  const audioLines = manifest
    .split(/\r?\n/)
    .filter((line) => /^#EXT-X-MEDIA:TYPE=AUDIO/i.test(line));
  if (!audioLines.length) return false;
  const isHindi = (line: string) =>
    /LANGUAGE\s*=\s*"(?:hi|hin)(?:[-_][^"]*)?"/i.test(line) ||
    /NAME\s*=\s*"[^"]*(?:हिन्दी|हिंदी|hindi)/i.test(line);
  const hindi = audioLines.find(isHindi);
  // The dub's EXISTENCE is what gates extraction here — many muxes tag
  // the Hindi rendition without DEFAULT=YES (Japanese stays default),
  // and the old DEFAULT/AUTOSELECT requirement turned that into a
  // `manifest_no_hindi` miss that burned Tooniboy's whole multi-hop
  // chain for anime that does have the dub. The player can still switch
  // renditions at runtime; `language: 'Hindi'` below stays accurate
  // because the rendition is declared.
  return hindi != null;
};

const parseTooniboySubtitles = (html: string): StreamflixSubtitle[] => {
  const out: StreamflixSubtitle[] = [];
  const objects =
    html.match(/\{[^{}]*kind\s*:\s*["']captions["'][^{}]*\}/g) ?? [];
  for (const obj of objects) {
    const file = /file\s*:\s*["']([^"']+)["']/.exec(obj)?.[1]?.trim();
    if (!file || !/^https?:\/\//i.test(file)) continue;
    const label =
      /label\s*:\s*["']([^"']+)["']/.exec(obj)?.[1]?.trim() || 'Subtitles';
    out.push({ label, file });
  }
  return out;
};

const extractTooniboyUncached = async (
  source: StreamflixSource,
  signal?: AbortSignal,
): Promise<InternalExtractOutcome> => {
  if (!source.extractUrl) return extractMiss('no_extract_url');
  let params: URLSearchParams;
  try {
    params = new URL(source.extractUrl).searchParams;
  } catch {
    return extractMiss('no_extract_url');
  }
  const query = params.get('q')?.trim() || '';
  const mediaType = params.get('mediaType') === 'movie' ? 'movie' : 'tv';
  const season = Number(params.get('season') ?? 1);
  const episode = Number(params.get('episode') ?? 1);
  const year = params.get('year')?.trim() || '';
  const absoluteEpisode = Number(params.get('absoluteEpisode') ?? NaN);
  if (!query) return extractMiss('no_extract_url');
  if (
    mediaType === 'tv' &&
    (!Number.isFinite(season) || !Number.isFinite(episode))
  ) {
    return extractMiss('no_extract_url');
  }
  // Year disambiguates remakes/same-title series in scoring: a candidate
  // carrying the same year scores 100, no year 60, a different year 0.
  const wantedTitle = year ? `${query} (${year})` : query;
  // TMDB SxE first, then continuous numbering 1x{absolute} — long anime are
  // often catalogued as one season with absolute episode numbers.
  const episodeTargets: Array<{ season: number; episode: number }> = [
    { season, episode },
  ];
  if (
    mediaType === 'tv' &&
    Number.isFinite(absoluteEpisode) &&
    absoluteEpisode > 0 &&
    (season !== 1 || absoluteEpisode !== episode)
  ) {
    episodeTargets.push({ season: 1, episode: absoluteEpisode });
  }

  log('tooniboy: search', query, mediaType, season, episode);
  const searchParams = new URLSearchParams();
  searchParams.set('q', query);
  const search = await fetchTooniboyText(
    `${TOONIBOY_ORIGIN}/search/all?${searchParams.toString()}`,
    `${TOONIBOY_ORIGIN}/`,
    TOONIBOY_SEARCH_TIMEOUT_MS,
    signal,
  );
  // A search HTTP/parse/ambiguous/no-match miss is not terminal for TV:
  // the deterministic title slug (e.g. Doraemon) often exists even when
  // search lists only movies or errors, so record the reason and fall
  // through to the slug candidate below. Network/timeout stays terminal
  // here so the outer transient retry can repeat the whole extract.
  let searchFailure: InternalExtractOutcome | null = null;
  let rows: Array<{ title?: string; type?: string; url?: string }> = [];
  if (!search.ok) {
    if (search.reason === 'network' || search.reason === 'timeout') {
      return extractMiss(search.reason, search.httpStatus);
    }
    searchFailure = extractMiss('search_http', search.httpStatus);
  } else {
    try {
      const parsed = JSON.parse(search.text) as {
        data?: Array<{ title?: string; type?: string; url?: string }>;
      };
      if (Array.isArray(parsed.data)) {
        rows = parsed.data;
      } else {
        searchFailure = extractMiss('search_parse');
      }
    } catch {
      searchFailure = extractMiss('search_parse');
    }
  }
  const wantedType = mediaType === 'movie' ? 'movie' : 'series';
  type Candidate = {
    row: { title?: string; type?: string; url?: string };
    index: number;
    score: number;
  };
  const candidates: Candidate[] = rows
    .map((row, index) => ({
      row,
      index,
      score: tooniboyTitleScore(wantedTitle, row.title || ''),
    }))
    .filter(
      (entry) =>
        entry.score > 0 &&
        entry.row.type === wantedType &&
        typeof entry.row.url === 'string' &&
        entry.row.url.length > 0,
    )
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aHindi = /hindi/i.test(a.row.url || '') ? 1 : 0;
      const bHindi = /hindi/i.test(b.row.url || '') ? 1 : 0;
      if (bHindi !== aHindi) return bHindi - aHindi;
      return a.index - b.index;
    })
    .slice(0, 2);

  // Content identity: multiple >=85 candidates is ambiguous — refuse the
  // search candidates rather than substitute a remake, but still fall
  // through to the deterministic title slug below. (Year scoring above
  // already resolves the common same-title-different-year case.)
  const highScored = candidates.filter((c) => c.score >= 85);
  let candidatesToTry = candidates;
  if (highScored.length > 1) {
    log('tooniboy: ambiguous title match', candidates.map((c) => c.row.title));
    searchFailure = extractMiss('ambiguous_title');
    candidatesToTry = [];
  } else if (!candidates.length && !searchFailure) {
    searchFailure = extractMiss('no_title_match');
  }

  const slugCandidate = (): Candidate | null => {
    if (mediaType !== 'tv') return null;
    const fallbackSlug = query
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .trim();
    if (!fallbackSlug) return null;
    return {
      row: { title: query, type: 'series', url: `/episode/${fallbackSlug}/` },
      index: 0,
      score: 85,
    };
  };

  const extractRuby = async (
    rubyUrl: string,
    episodeUrl: string,
  ): Promise<InternalExtractOutcome> => {
    let rubyRes: Response;
    try {
      rubyRes = await streamflixFetch(
        rubyUrl,
        {
          headers: {
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            Referer: episodeUrl,
          },
        },
        TOONIBOY_PAGE_TIMEOUT_MS,
        signal,
      );
    } catch (error) {
      return fetchFailureOutcome(error, signal);
    }
    if (!rubyRes.ok) return extractMiss('embed_failed', rubyRes.status);
    await rubyRes.text().catch(() => '');
    const rubyFinal = rubyRes.url || rubyUrl;
    const rubyOrigin = originOfUrl(rubyFinal) || originOfUrl(rubyUrl);
    if (!rubyOrigin) return extractMiss('embed_failed');
    const code =
      /\/e\/([A-Za-z0-9]+)\.html?/i.exec(rubyFinal)?.[1] ??
      /\/e\/([A-Za-z0-9]+)\.html?/i.exec(rubyUrl)?.[1] ??
      '';
    if (!code) return extractMiss('embed_failed');
    let dlRes: Response;
    try {
      dlRes = await streamflixFetch(
        `${rubyOrigin}/dl`,
        {
          method: 'POST',
          headers: {
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Content-Type': 'application/x-www-form-urlencoded',
            Origin: rubyOrigin,
            Referer: rubyFinal,
          },
          body: `op=embed&file_code=${encodeURIComponent(code)}&auto=1&referer=${encodeURIComponent(`${TOONIBOY_ORIGIN}/`)}`,
        },
        TOONIBOY_PAGE_TIMEOUT_MS,
        signal,
      );
    } catch (error) {
      return fetchFailureOutcome(error, signal);
    }
    if (!dlRes.ok) return extractMiss('embed_failed', dlRes.status);
    let dlHtml: string;
    try {
      dlHtml = (await dlRes.text()).replace(/\\\//g, '/');
    } catch (error) {
      return fetchFailureOutcome(error, signal);
    }
    const fileMatch =
      /sources\s*:\s*\[\s*\{\s*file\s*:\s*["']([^"']+)["']/.exec(dlHtml);
    const masterUrl =
      fileMatch?.[1]?.trim() ||
      /https?:\/\/[^"'\s<>]+master\.m3u8[^"'\s<>]*/.exec(dlHtml)?.[0] ||
      '';
    if (!masterUrl || !/^https?:\/\//i.test(masterUrl)) {
      return extractMiss('embed_failed');
    }
    const streamHeaders: Record<string, string> = {
      Referer: `${rubyOrigin}/`,
      Origin: rubyOrigin,
      'User-Agent': USER_AGENT,
    };
    let masterRes: Response;
    try {
      masterRes = await streamflixFetch(
        masterUrl,
        {
          headers: {
            Accept: 'application/vnd.apple.mpegurl,*/*',
            ...streamHeaders,
          },
        },
        TOONIBOY_PAGE_TIMEOUT_MS,
        signal,
      );
    } catch (error) {
      return fetchFailureOutcome(error, signal);
    }
    if (!masterRes.ok) return extractMiss('embed_failed', masterRes.status);
    let manifest: string;
    try {
      manifest = await masterRes.text();
    } catch (error) {
      return fetchFailureOutcome(error, signal);
    }
    if (!manifest.includes('#EXTM3U')) return extractMiss('embed_failed');
    if (!tooniboyManifestHasHindiDefault(manifest)) {
      log('tooniboy: no default Hindi audio', shortUrl(masterUrl));
      return extractMiss('manifest_no_hindi');
    }
    let resolution: number | undefined;
    const resRe = /RESOLUTION=(\d+)x(\d+)/g;
    let resMatch: RegExpExecArray | null;
    while ((resMatch = resRe.exec(manifest))) {
      const height = Number(resMatch[2]);
      if (
        Number.isFinite(height) &&
        height > 0 &&
        (resolution == null || height > resolution)
      ) {
        resolution = height;
      }
    }
    const rubyDubOptions = parseMasterAudioRenditions(manifest, masterUrl)
      .map((r) => {
        const code = normalizeLanguageTag(r.language) || normalizeLanguageTag(r.name);
        if (!code) return null;
        return {
          languageCode: code,
          label: r.name?.trim() || languageLabelFor(code) || code,
          ...(r.isDefault ? { isDefault: true } : {}),
        };
      })
      .filter((o): o is NonNullable<typeof o> => o != null);
    const rubyProvenCodes = Array.from(
      new Set(['hi', ...rubyDubOptions.map((o) => o.languageCode)]),
    );
    log('tooniboy: ok', query, `${season}x${episode}`, shortUrl(masterUrl));
    return extractSuccess({
      ...source,
      uri: masterUrl,
      kind: 'hls',
      language: 'Hindi',
      languageProven: true,
      provenLanguageCodes: rubyProvenCodes,
      dubOptions: rubyDubOptions.length
        ? rubyDubOptions
        : [{ languageCode: 'hi', label: 'Hindi', isDefault: true }],
      headers: streamHeaders,
      subtitles: parseTooniboySubtitles(dlHtml),
      ...(resolution ? { resolution, quality: `${resolution}p` } : {}),
    });
  };

  const extractVidmoly = async (
    vidmolyUrl: string,
    episodeUrl: string,
  ): Promise<InternalExtractOutcome> => {
    let vmRes: Response;
    try {
      vmRes = await streamflixFetch(
        vidmolyUrl,
        {
          headers: {
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            Referer: episodeUrl,
          },
        },
        TOONIBOY_PAGE_TIMEOUT_MS,
        signal,
      );
    } catch (error) {
      return fetchFailureOutcome(error, signal);
    }
    if (!vmRes.ok) return extractMiss('embed_failed', vmRes.status);
    let vmHtml: string;
    try {
      vmHtml = (await vmRes.text()).replace(/\\\//g, '/');
    } catch (error) {
      return fetchFailureOutcome(error, signal);
    }
    const vmFile =
      /sources\s*:\s*\[\s*\{\s*file\s*:\s*["']([^"']+)["']/.exec(vmHtml)?.[1]?.trim() ||
      /https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/.exec(vmHtml)?.[0] ||
      '';
    if (!vmFile || !/^https?:\/\//i.test(vmFile)) {
      return extractMiss('embed_failed');
    }
    const vmOrigin = originOfUrl(vmRes.url || vidmolyUrl) || 'https://vidmoly.net';
    const vmHeaders: Record<string, string> = {
      Referer: vidmolyUrl,
      Origin: vmOrigin,
      'User-Agent': USER_AGENT,
    };
    let vmMasterRes: Response;
    try {
      vmMasterRes = await streamflixFetch(
        vmFile,
        {
          headers: {
            Accept: 'application/vnd.apple.mpegurl,*/*',
            ...vmHeaders,
          },
        },
        TOONIBOY_PAGE_TIMEOUT_MS,
        signal,
      );
    } catch (error) {
      return fetchFailureOutcome(error, signal);
    }
    if (!vmMasterRes.ok) {
      return extractMiss('embed_failed', vmMasterRes.status);
    }
    let vmManifest: string;
    try {
      vmManifest = await vmMasterRes.text();
    } catch (error) {
      return fetchFailureOutcome(error, signal);
    }
    if (!vmManifest.includes('#EXTM3U')) return extractMiss('embed_failed');
    // Vidmoly muxes one untagged audio track; only claim Hindi when the
    // manifest proves a default Hindi track, else strip the claim/name.
    const provenHindi = tooniboyManifestHasHindiDefault(vmManifest);
    let vmResolution: number | undefined;
    const vmResRe = /RESOLUTION=(\d+)x(\d+)/g;
    let vmMatch: RegExpExecArray | null;
    while ((vmMatch = vmResRe.exec(vmManifest))) {
      const height = Number(vmMatch[2]);
      if (
        Number.isFinite(height) &&
        height > 0 &&
        (vmResolution == null || height > vmResolution)
      ) {
        vmResolution = height;
      }
    }
    log(
      'tooniboy: vidmoly',
      provenHindi ? 'verified Hindi' : 'no Hindi track (labelled as non-Hindi)',
      shortUrl(vmFile),
    );
    return extractSuccess({
      ...source,
      uri: vmFile,
      kind: 'hls',
      headers: vmHeaders,
      subtitles: parseTooniboySubtitles(vmHtml),
      ...(provenHindi
        ? {
            language: 'Hindi',
            languageProven: true,
            provenLanguageCodes: ['hi'],
            dubOptions: [{ languageCode: 'hi', label: 'Hindi', isDefault: true }],
          }
        : {
            name: 'Tooniboy (unverified audio)',
            language: undefined,
            languageProven: false,
            provenLanguageCodes: [],
            dubOptions: [],
          }),
      ...(vmResolution
        ? { resolution: vmResolution, quality: `${vmResolution}p` }
        : {}),
    });
  };

  const firstSuccess = async (
    urls: string[],
    fn: (
      url: string,
      episodeUrl: string,
    ) => Promise<InternalExtractOutcome>,
    episodeUrl: string,
  ): Promise<InternalExtractOutcome> => {
    let lastOutcome = extractMiss('embed_failed');
    for (const u of urls) {
      const outcome = await fn(u, episodeUrl);
      if (outcome.source) return outcome;
      lastOutcome = outcome;
    }
    return lastOutcome;
  };

  // When several targets/candidates/embeds miss, keep the most actionable
  // reason: transient network/timeout (outer retry can help) first, then a
  // proven manifest_no_hindi, then the structural episode/embed misses.
  const failureRank = (outcome: InternalExtractOutcome): number => {
    if (outcome.reason === 'network' || outcome.reason === 'timeout') return 3;
    if (outcome.reason === 'manifest_no_hindi') return 2;
    return 1;
  };
  const preferFailure = (
    current: InternalExtractOutcome | null,
    next: InternalExtractOutcome,
  ): InternalExtractOutcome =>
    !current || failureRank(next) > failureRank(current) ? next : current;

  const tryCandidate = async (
    candidate: Candidate,
  ): Promise<InternalExtractOutcome> => {
    const relativeUrl = candidate.row.url || '';
    const slug = relativeUrl
      .replace(/^\/?(?:series|movies|episode)\//, '')
      .replace(/\/+$/, '')
      .split(/[?#]/)[0];
    if (!slug) return extractMiss('episode_not_found');
    let lastOutcome: InternalExtractOutcome | null = null;
    for (const target of episodeTargets) {
      const baseSlug = slug
        .replace(/-hindi-dub$/i, '')
        .replace(/-\d+x\d+$/i, '');
      const noEmbedKey =
        mediaType === 'tv'
          ? `${baseSlug}-${target.season}x${target.episode}`
          : null;
      // Batch 11A: an episode page with no embeds is negative-cached
      // 10min (slug+SxE) — re-walking it every attempt burns the wave.
      const slugNegative = noEmbedKey
        ? tooniboyNegativeHit(noEmbedKey)
        : null;
      if (slugNegative) {
        lastOutcome = preferFailure(
          lastOutcome,
          extractMiss(slugNegative.reason, slugNegative.httpStatus),
        );
        continue;
      }
      // State object, not bare lets: TS narrowing does not track
      // assignments made inside the fetchEpisode closure.
      const epState: {
        url: string;
        page: Extract<TooniboyTextOutcome, { ok: true }> | null;
        failure: Extract<TooniboyTextOutcome, { ok: false }> | null;
      } = { url: '', page: null, failure: null };
      const fetchEpisode = async (url: string): Promise<boolean> => {
        epState.url = url;
        const page = await fetchTooniboyText(
          url,
          `${TOONIBOY_ORIGIN}/`,
          TOONIBOY_PAGE_TIMEOUT_MS,
          signal,
        );
        if (page.ok) epState.page = page;
        else epState.failure = page;
        return page.ok;
      };
      if (mediaType === 'movie') {
        await fetchEpisode(
          /^https?:\/\//i.test(relativeUrl)
            ? relativeUrl
            : `${TOONIBOY_ORIGIN}${relativeUrl.startsWith('/') ? '' : '/'}${relativeUrl}`,
        );
      } else {
        // Batch 11A: deterministic episode URL first — season/series
        // page scraping is only the fallback when it 404s, not two
        // wasted hops before the URL we could already construct.
        const deterministicUrl = `${TOONIBOY_ORIGIN}/episode/${baseSlug}-${target.season}x${target.episode}/`;
        const found = await fetchEpisode(deterministicUrl);
        if (!found && epState.failure?.reason === 'timeout') {
          return extractMiss('timeout', epState.failure.httpStatus);
        }
        if (!found && epState.failure?.reason !== 'network') {
          let alternateUrl = '';
          for (const lookupUrl of [
            `${TOONIBOY_ORIGIN}/series/${slug}/season/${target.season}`,
            `${TOONIBOY_ORIGIN}/series/${slug}`,
          ]) {
            const lookup = await fetchTooniboyText(
              lookupUrl,
              `${TOONIBOY_ORIGIN}/`,
              TOONIBOY_PAGE_TIMEOUT_MS,
              signal,
            );
            if (lookup.ok) {
              alternateUrl = findTooniboyEpisodeUrl(
                lookup.text,
                target.season,
                target.episode,
              );
              if (alternateUrl) break;
            } else if (lookup.reason === 'timeout') {
              return extractMiss('timeout', lookup.httpStatus);
            }
          }
          if (alternateUrl && alternateUrl !== deterministicUrl) {
            const altFound = await fetchEpisode(alternateUrl);
            if (!altFound && epState.failure?.reason === 'timeout') {
              return extractMiss('timeout', epState.failure.httpStatus);
            }
          }
        }
      }
      if (!epState.page) {
        if (
          noEmbedKey &&
          epState.failure?.reason !== 'network' &&
          epState.failure?.reason !== 'timeout'
        ) {
          noteTooniboyNegative(
            noEmbedKey,
            'episode_not_found',
            epState.failure?.httpStatus ?? null,
          );
        }
        lastOutcome = preferFailure(
          lastOutcome,
          epState.failure?.reason === 'network'
            ? extractMiss('network', epState.failure.httpStatus)
            : extractMiss(
                'episode_not_found',
                epState.failure?.httpStatus ?? null,
              ),
        );
        continue;
      }
      const episodeUrl = epState.url;
      const pageHtml = epState.page.text.replace(/\\\//g, '/');
      const rubyUrls = Array.from(
        new Set(
          pageHtml.match(
            /https?:\/\/(?:www\.)?(?:rubystm\.com|nuvorel\.top)\/e\/[A-Za-z0-9]+\.html/g,
          ) ?? [],
        ),
      ).slice(0, 2);
      const vidmolyUrls = Array.from(
        new Set(
          pageHtml.match(
            /https?:\/\/(?:www\.)?vidmoly\.(?:to|net|me)\/embed-[A-Za-z0-9]+\.html/g,
          ) ?? [],
        ),
      ).slice(0, 2);
      if (!rubyUrls.length && !vidmolyUrls.length) {
        // Honest classification (Batch 12B, live Doraemon 1x1/1x2): the
        // episode page exists and carries iframe embeds, just none on a
        // host this extractor supports — that is unsupported_embed, not
        // no_embed. Either way it is definitive for this episode.
        const reason: ExtractReason = /<iframe[^>]+src=/i.test(pageHtml)
          ? 'unsupported_embed'
          : 'no_embed';
        if (noEmbedKey) noteTooniboyNegative(noEmbedKey, reason, null);
        lastOutcome = preferFailure(lastOutcome, extractMiss(reason));
        continue;
      }
      // Extract both embeds concurrently: the second becomes an
      // alternateSource so a probe-dead primary falls through to its sibling
      // instead of discarding it (Ruby dead => Vidmoly never tried before).
      const [ruby, vidmoly] = await Promise.all([
        firstSuccess(rubyUrls, extractRuby, episodeUrl),
        firstSuccess(vidmolyUrls, extractVidmoly, episodeUrl),
      ]);
      const found = [ruby, vidmoly]
        .map((outcome) => outcome.source)
        .filter((x): x is StreamflixSource => x != null);
      if (!found.length) {
        const failures = [
          ...(rubyUrls.length ? [ruby] : []),
          ...(vidmolyUrls.length ? [vidmoly] : []),
        ];
        for (const failure of failures) {
          lastOutcome = preferFailure(lastOutcome, failure);
        }
        continue;
      }
      const [primary, ...rest] = found;
      if (!rest.length) return extractSuccess(primary);
      return extractSuccess({
        ...primary,
        alternateSources: rest.map((alt, i) => ({
          ...alt,
          id: `${source.id}-alt${i + 1}`,
          alternateSources: undefined,
        })),
      });
    }
    return lastOutcome ?? extractMiss('episode_not_found');
  };

  let lastCandidateOutcome: InternalExtractOutcome | null = null;
  for (const candidate of candidatesToTry) {
    const outcome = await tryCandidate(candidate);
    if (outcome.source) return outcome;
    lastCandidateOutcome = preferFailure(lastCandidateOutcome, outcome);
  }
  // Search lists only movies for some series (e.g. Doraemon), search can
  // error/parse-fail/be ambiguous/find nothing, and episode lookup can miss
  // on a listed candidate: fall back to the deterministic title slug. A
  // search failure forces the slug attempt even when it names the same
  // slug as an ambiguous candidate.
  const slug = slugCandidate();
  const slugOf = (url?: string) =>
    (url || '')
      .replace(/^\/?(?:series|movies|episode)\//, '')
      .replace(/\/+$/, '')
      .replace(/-hindi-dub$/i, '');
  if (
    slug &&
    (searchFailure ||
      !candidatesToTry.some((c) => slugOf(c.row.url) === slugOf(slug.row.url)))
  ) {
    const slugOutcome = await tryCandidate(slug);
    if (slugOutcome.source || searchFailure) return slugOutcome;
    return preferFailure(lastCandidateOutcome, slugOutcome);
  }
  return (
    searchFailure ??
    lastCandidateOutcome ??
    extractMiss('no_title_match')
  );
};

/**
 * Batch 12B wrapper: definitive-miss negative cache checked before the
 * search hop (keyed by the stub's title/media/SxE/absolute), and populated
 * from the uncached outcome. A hit returns the original reason instantly —
 * a dead anime episode must not re-burn search + 404 + series lookups on
 * every retry/failover. Success clears any stale entry for the key.
 */
const extractTooniboy = async (
  source: StreamflixSource,
  signal?: AbortSignal,
): Promise<InternalExtractOutcome> => {
  let key: string | null = null;
  try {
    const params = new URL(source.extractUrl ?? '').searchParams;
    const query = params.get('q')?.trim() || '';
    if (query) {
      const num = (name: string): number | null => {
        const raw = params.get(name);
        const value = raw == null ? NaN : Number(raw);
        return Number.isFinite(value) ? value : null;
      };
      key = tooniboyTitleKey(
        query,
        params.get('mediaType') === 'movie' ? 'movie' : 'tv',
        num('season'),
        num('episode'),
        num('absoluteEpisode'),
      );
    }
  } catch {
    key = null;
  }
  if (key) {
    const hit = tooniboyNegativeHit(key);
    if (hit) {
      log('tooniboy: negative cache', hit.reason);
      return extractMiss(hit.reason, hit.httpStatus);
    }
  }
  const outcome = await extractTooniboyUncached(source, signal);
  if (key) {
    if (outcome.source) tooniboyNegativeUntil.delete(key);
    else if (outcome.reason) {
      noteTooniboyNegative(
        key,
        outcome.reason as ExtractReason,
        outcome.httpStatus,
      );
    }
  }
  return outcome;
};

const safeList = async (
  label: string,
  fn: () => Promise<StreamflixSource[]>,
  signal?: AbortSignal,
): Promise<StreamflixSource[]> => {
  try {
    return await fn();
  } catch (error) {
    if (signal?.aborted) throw error;
    if (!isAbortError(error)) {
      log(`${label}: error`, error instanceof Error ? error.message : error);
    }
    return [];
  }
};

const SECONDARY_LIST_GRACE_MS = 500;
const WEAK_PRIMARY_SECONDARY_GRACE_MS = 1600;

const settleWithin = <T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> =>
  new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, timeoutMs);
    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });

const listSources = async (
  req: StreamflixResolveRequest,
  signal?: AbortSignal,
): Promise<StreamflixSource[]> => {
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
  log(
    'list:',
    req.mediaType,
    req.tmdbId,
    req.mediaType === 'tv' ? `${req.season}x${req.episode}` : 'movie',
  );
  // Race all direct listers: first non-empty result wins, the rest get a
  // short grace, and listing is hard-capped. Previously Vidrock was awaited
  // unbounded — a slow Vidrock blew the 5s first-contact listing budget,
  // PlayerScreen retried the whole listing, and "listed" landed at ~10s
  // (qa-2 diagnostics) before any candidate was even tried.
  // Pre-warm rotating catalog domains in the background so explicit source
  // picks (HDHub4u, Movies4u, etc.) do not burn 3.5s of their extraction
  // budget fetching domains.json on first tap.
  void warmCatalogDomains(signal);
  const listers = [
    safeList('vidrock', () => listVidrock(req, signal), signal),
    safeList(
      'hexa',
      () =>
        DELISTED_EXTRACTORS.has('hexa')
          ? Promise.resolve([] as StreamflixSource[])
          : listHexa(req, signal),
      signal,
    ),
    safeList(
      'vidlink',
      () =>
        DELISTED_EXTRACTORS.has('vidlink')
          ? Promise.resolve([] as StreamflixSource[])
          : listVidlinkApi(req, signal),
      signal,
    ),
  ];
  const LISTING_HARD_CAP_MS = 4_500;
  const listingStartedAt = Date.now();
  const results: StreamflixSource[][] = [[], [], []];
  let settledCount = 0;
  let firstNonEmptyAt: number | null = null;
  await new Promise<void>((resolveWait) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        clearTimeout(capTimer);
        resolveWait();
      }
    };
    const capTimer = setTimeout(finish, LISTING_HARD_CAP_MS);
    listers.forEach((promise, index) => {
      void promise.then((sources) => {
        results[index] = sources;
        settledCount += 1;
        if (sources.length > 0 && firstNonEmptyAt === null) {
          firstNonEmptyAt = Date.now();
          const graceMs =
            sources.length >= 3 ||
            sources.some((s) => !WEAK_PRIMARY_HOST_RE.test(s.uri))
              ? SECONDARY_LIST_GRACE_MS
              : WEAK_PRIMARY_SECONDARY_GRACE_MS;
          const remainingCap =
            LISTING_HARD_CAP_MS - (Date.now() - listingStartedAt);
          setTimeout(finish, Math.max(0, Math.min(graceMs, remainingCap)));
        }
        if (settledCount === listers.length) finish();
      });
    });
  });
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
  const [vidrock, hexa, vidlink] = results;
  const meowtv =
    DELISTED_EXTRACTORS.has('meowtv') || isExtractorUnavailable('meowtv')
      ? []
      : listMeowTv(req);
  const videasy =
    DELISTED_EXTRACTORS.has('videasy') || isExtractorUnavailable('videasy')
      ? []
      : listVideasy(req);
  // Batch 11A: Vidzee delisted (key endpoint dead, 13 stubs flooded every
  // wave). Extractor code retained for a possible canary re-list.
  const vidzee: StreamflixSource[] = VIDZEE_DELISTED
    ? []
    : isExtractorUnavailable('vidzee')
      ? []
      : listVidzee(req);
  const tooniboy = listTooniboy(req);
  // Backed-off catalog providers are not listed at all: a stub the racing loop keeps
  // extracting against a dead domain only burns the selection deadline.
  const catalog = listCatalogSources(req).filter(
    (s) => !isCatalogProviderBackedOff(s.extractor),
  );
  const sources = [
    ...vidrock,
    ...hexa,
    ...vidlink,
    ...meowtv,
    ...videasy,
    ...vidzee,
    ...tooniboy,
    ...catalog,
  ];
  log(
    'list: ok',
    sources.length,
    sources.map((s) => s.name).join(', ') || '(none)',
  );
  return sources;
};

const flattenAlternates = (sources: StreamflixSource[]): StreamflixSource[] => {
  const seen = new Set<string>();
  const out: StreamflixSource[] = [];
  for (const s of sources) {
    if (!seen.has(s.id)) {
      seen.add(s.id);
      out.push(s);
    }
    if (s.alternateSources?.length) {
      for (const alt of s.alternateSources) {
        if (!seen.has(alt.id)) {
          seen.add(alt.id);
          out.push(alt);
        }
      }
    }
  }
  return out;
};

/**
 * Concurrently probes dub candidates and splits the evidence: every
 * returned entry is ALIVE (probe ok/uncertain), but its language is only
 * PROVEN when the stream itself declared it. Declared HLS masters are
 * inspected too (not only undeclared ones), and a Hindi+English master
 * returns per-rendition `dubOptions` for both languages instead of one
 * collapsed tag. Undeclared entries with no declared renditions are not
 * dubs and are dropped; claim-only entries return with
 * `languageProven: false` so pickers label them "(claimed)".
 */
const probeLanguageDubs = async (
  sources: StreamflixSource[],
  opts?: {
    signal?: AbortSignal;
    imdbId?: string | null;
    timeoutMs?: number;
    forceProbe?: boolean;
    prioritySourceId?: string | null;
    activeSourceId?: string | null;
  },
): Promise<StreamflixSource[]> => {
  const signal = opts?.signal;
  const timeoutMs = opts?.timeoutMs ?? 5500;
  const candidates = selectDubDiscoveryCandidates(sources, {
    forceProbe: opts?.forceProbe,
    prioritySourceId: opts?.prioritySourceId ?? opts?.activeSourceId,
  });
  if (!candidates.length || signal?.aborted) return [];

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const alive: StreamflixSource[] = [];
  try {
    const CONCURRENCY = 4;
    for (let i = 0; i < candidates.length; i += CONCURRENCY) {
      if (controller.signal.aborted) break;
      const batch = candidates.slice(i, i + CONCURRENCY);
      const settled = await Promise.allSettled(
        batch.map(async (candidate) => {
          const resolved = candidate.uri
            ? candidate
            : await resolveSource(candidate, controller.signal, opts?.imdbId);
          if (!resolved?.uri) return [] as StreamflixSource[];
          const allVariants = flattenAlternates([resolved]);
          const checked = await Promise.all(
            allVariants.map(async (entry): Promise<StreamflixSource | null> => {
              const isActiveSource = Boolean(
                opts?.activeSourceId && entry.id === opts.activeSourceId && entry.uri,
              );
              let probeOk = isActiveSource;
              if (!isActiveSource) {
                const { status } = await probeStreamUrl(
                  entry.uri,
                  entry.headers,
                  controller.signal,
                  2500,
                );
                probeOk = status === 'ok' || status === 'uncertain';
              }
              if (!probeOk) return null;

              // Inspect the HLS master for stream-declared audio
              // renditions whether or not the provider claimed a
              // language: a declared "English" master may carry Hindi
              // too, and may carry no English at all.
              let renditions: Awaited<
                ReturnType<typeof fetchHlsMasterInfo>
              >['audioRenditions'] = [];
              if (entry.kind === 'hls' || isHlsPathname(entry.uri)) {
                try {
                  const info = await fetchHlsMasterInfo(
                    entry.uri,
                    entry.headers,
                    2500,
                    isActiveSource ? { reuseCached: true } : undefined,
                  );
                  renditions = info.audioRenditions;
                } catch {
                  // Best-effort manifest inspection; claim stays a claim.
                }
              }
              const evidence = evidenceForProbedSource(entry, renditions);
              // Preserve extraction-time proof (Tooniboy's verified
              // default Hindi track) when the master fetch added none.
              if (!evidence.provenLanguageCodes.length && entry.languageProven) {
                evidence.languageProven = true;
                evidence.provenLanguageCodes =
                  entry.provenLanguageCodes ?? [];
                evidence.languageContradicted = false;
              }
              if (!entry.language?.trim() && !evidence.dubOptions.length) {
                return null;
              }
              return { ...entry, ...evidence };
            }),
          );
          return checked.filter((c): c is StreamflixSource => c != null);
        }),
      );
      for (const r of settled) {
        if (r.status === 'fulfilled' && r.value.length) {
          alive.push(...r.value);
        }
      }
    }
    return flattenAlternates(alive);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
};

const TRANSIENT_EXTRACT_REASONS: ReadonlySet<string> = new Set([
  'network',
  'timeout',
]);

/**
 * Batch 11A retry policy: transient = network/timeout, 429, or 5xx only.
 * Never definitive 404/410, and never credential/negative-cache reasons
 * (key_unavailable, ticket_unavailable, negative_cache) even when they
 * carry a 5xx — retrying those re-hammers a shared credential endpoint.
 */
export const isTransientExtractOutcome = (
  outcome: ExtractOutcome,
): boolean => {
  if (outcome.source) return false;
  if (
    outcome.reason === 'key_unavailable' ||
    outcome.reason === 'ticket_unavailable' ||
    outcome.reason === 'negative_cache'
  ) {
    return false;
  }
  if (outcome.httpStatus === 404 || outcome.httpStatus === 410) return false;
  return (
    (outcome.reason != null &&
      TRANSIENT_EXTRACT_REASONS.has(outcome.reason)) ||
    outcome.httpStatus === 429 ||
    (outcome.httpStatus != null && outcome.httpStatus >= 500)
  );
};

const abortableDelay = (
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const extractSourceOutcome = async (
  source: StreamflixSource,
  signal: AbortSignal | undefined,
  fallbackImdbId: string | null | undefined,
  allowInternalRetry: boolean,
): Promise<InternalExtractOutcome> => {
  if (source.uri) return extractSuccess(source);
  const knownExtractor =
    source.extractor === 'meowtv' ||
    source.extractor === 'videasy' ||
    source.extractor === 'vidzee' ||
    source.extractor === 'tooniboy' ||
    isCatalogExtractor(source.extractor);
  if (!knownExtractor) return extractMiss('unknown_extractor');
  if (!source.extractUrl) return extractMiss('no_extract_url');
  try {
    // A malformed extract URL is a listing bug, not a network failure.
    new URL(source.extractUrl);
  } catch {
    return extractMiss('no_extract_url');
  }
  try {
    if (source.extractor === 'meowtv') {
      return await extractMeowTv(source, signal, allowInternalRetry);
    }
    if (source.extractor === 'videasy') {
      return await extractVideasy(source, signal, fallbackImdbId);
    }
    if (source.extractor === 'vidzee') {
      return await extractVidzee(source, signal, allowInternalRetry);
    }
    if (source.extractor === 'tooniboy') {
      return await extractTooniboy(source, signal);
    }
    if (isCatalogProviderBackedOff(source.extractor)) {
      log('catalog: backing off', source.extractor);
      return extractMiss('negative_cache');
    }
    const resolved = (await extractCatalogSource(
      source as unknown as Parameters<typeof extractCatalogSource>[0],
      signal,
    )) as StreamflixSource | null;
    noteCatalogOutcome(source.extractor, resolved !== null);
    return resolved ? extractSuccess(resolved) : extractMiss('empty_sources');
  } catch (error) {
    // Parent abort propagates; an internal streamflixFetch deadline
    // (AbortError with the parent signal still live) is a timeout miss.
    if (signal?.aborted) throw error;
    if (isAbortError(error)) return extractMiss('timeout');
    log(
      'resolveSource: error',
      source.name,
      error instanceof Error ? error.message : error,
    );
    return extractMiss('exception');
  }
};

const resolveSourceOutcome = async (
  source: StreamflixSource,
  signal: AbortSignal | undefined,
  fallbackImdbId: string | null | undefined,
  allowTransientRetry: boolean,
): Promise<ExtractOutcome> => {
  const first = await extractSourceOutcome(
    source,
    signal,
    fallbackImdbId,
    true,
  );
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
  if (
    first.source ||
    !allowTransientRetry ||
    // MeowTV/Vidzee already spent their internal retry on this attempt;
    // stacking the transient retry on top would double-retry one miss.
    first.retriedInternally ||
    // Catalog fallback wave: one attempt only, no transient re-extraction.
    isCatalogExtractor(source.extractor) ||
    // Videasy: no transient retry (Batch 11A) — 2 stubs, 2s, 5min
    // negative cache on HTTP errors is its whole budget.
    source.extractor === 'videasy' ||
    !isTransientExtractOutcome(first)
  ) {
    return publicExtractOutcome(first);
  }
  clearExtractorNegativeCache(source.extractor);
  await abortableDelay(250, signal);
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
  // The internal-retry flag carries over: it is still available on this
  // attempt only because the first attempt did not spend it.
  const second = await extractSourceOutcome(
    source,
    signal,
    fallbackImdbId,
    !first.retriedInternally,
  );
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
  return publicExtractOutcome(second);
};

const resolveSourceWithReason = async (
  source: StreamflixSource,
  signal?: AbortSignal,
  imdbId?: string | null,
): Promise<ExtractOutcome> =>
  resolveSourceOutcome(source, signal, imdbId, true);

const resolveSource = async (
  source: StreamflixSource,
  signal?: AbortSignal,
  fallbackImdbId?: string | null,
): Promise<StreamflixSource | null> =>
  (await resolveSourceOutcome(source, signal, fallbackImdbId, false)).source;

const resolve = async (
  req: StreamflixResolveRequest,
  signal?: AbortSignal,
): Promise<StreamflixResolvedStream | null> => {
  const sources = await listSources(req, signal);
  const ordered = dedupeCandidates(
    capCatalogCandidates(
      rankSources(sources, { isAnime: req.isAnime === true }).map(
        (entry) => entry.source,
      ),
    ),
  );
  const toResolved = (winner: StreamflixSource): StreamflixResolvedStream => ({
    uri: winner.uri,
    kind: winner.kind,
    id: winner.id,
    name: winner.name,
    headers: winner.headers,
    subtitles: winner.subtitles,
  });
  // Best-ranked probe-dead candidate, mounted unverified only when nothing
  // better exists — a dead verdict can be a probe-only rejection.
  let deadFallback: StreamflixSource | null = null;
  for (let i = 0; i < ordered.length; i += CANDIDATE_CONCURRENCY) {
    if (signal?.aborted) return null;
    const batch = ordered.slice(i, i + CANDIDATE_CONCURRENCY);
    const result = await raceCandidateBatch<StreamflixSource, StreamflixSource>(
      batch,
      async (candidate, batchSignal) => {
        if (candidate.uri) {
          const { status } = await probeStreamUrl(
            candidate.uri,
            candidate.headers,
            batchSignal,
          );
          if (status === 'ok' || status === 'uncertain') {
            return { status: 'ok', value: candidate };
          }
          if (status === 'dead' && !deadFallback) deadFallback = candidate;
          return { status: 'miss' };
        }
        const resolved = await resolveSource(candidate, batchSignal, req.imdbId);
        if (!resolved?.uri) return { status: 'miss' };
        const variants = flattenAlternates([resolved]);
        for (const variant of variants) {
          const { status } = await probeStreamUrl(
            variant.uri,
            variant.headers,
            batchSignal,
          );
          if (status !== 'dead') return { status: 'ok', value: variant };
          if (!deadFallback) deadFallback = variant;
        }
        return { status: 'miss' };
      },
      { parentSignal: signal },
    );
    if (result.winner?.value.uri) return toResolved(result.winner.value);
  }
  if (deadFallback) return toResolved(deadFallback);
  const directFallback = ordered.find((s) => Boolean(s.uri));
  return directFallback ? toResolved(directFallback) : null;
};

export const isStreamflixServer = (server: {
  resolver?: string;
  id?: string;
}): boolean =>
  server.resolver === 'streamflix' || server.id === STREAMFLIX_SERVER_ID;

export const StreamflixService = {
  listSources,
  resolveSource,
  resolveSourceWithReason,
  resolve,
  probeStreamUrl,
  probeLanguageDubs,
  flattenAlternates,
  isExtractorUnavailable,
  resetTransientCaches,
  clearExtractorNegativeCache,
};
