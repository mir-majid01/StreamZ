import { cbc, gcm } from '@noble/ciphers/aes.js';
import { bytesToUtf8, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { isPartyStreamUri, partySourceKind } from '@/src/party/protocol';
import { rankSources } from '@/src/utils/sourceRanking';
import {
  CANDIDATE_CONCURRENCY,
  raceCandidateBatch,
} from '@/src/utils/sourceResolution';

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
const STREAM_KEY = hexToBytes(
  '7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f',
);
const REQUEST_TIMEOUT_MS = 10000;
const VIDROCK_LIST_TIMEOUT_MS = 8000;
const VIDZEE_KEY_TIMEOUT_MS = 6000;
const VIDZEE_KEY_NEGATIVE_TTL_MS = 60000;
const PROBE_TIMEOUT_MS = 4000;
const USER_AGENT =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';

const VIDEASY_API = 'https://api.videasy.net';
const VIDEASY_DEC = 'https://enc-dec.app/api/dec-videasy';
const VIDZEE_PLAYER = 'https://player.vidzee.wtf';
const VIDZEE_CORE = 'https://core.vidzee.wtf';
const VIDZEE_PASS = '4f2a9c7d1e8b3a6f0d5c2e9a7b1f4d8c';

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
}

export interface StreamflixSubtitle {
  label: string;
  file: string;
}

export interface StreamflixSource {
  id: string;
  name: string;
  language?: string;
  kind: 'hls' | 'file';
  uri: string;
  headers: Record<string, string>;
  subtitles: StreamflixSubtitle[];
  extractor: 'vidrock' | 'videasy' | 'vidzee' | 'flixquest';
  extractUrl?: string;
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
  if (String(type).toLowerCase() === 'hls' || /\.m3u8(\?|#|$)/i.test(url)) {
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
    return await fetch(url, {
      ...init,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...init.headers,
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
};

export type StreamProbeStatus = 'ok' | 'uncertain' | 'dead' | 'timeout';

/**
 * Fast header-only GET probe so Smart Play can skip a 502 or black-holed CDN
 * before mounting ExoPlayer, without downloading the media body.
 */
const probeStreamUrl = async (
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<StreamProbeStatus> => {
  if (signal?.aborted) return 'timeout';
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: '*/*',
        Range: 'bytes=0-1023',
        ...headers,
      },
      signal: controller.signal,
    });
    // Headers received — stop reading the body right away.
    void res.body?.cancel?.().catch(() => {});
    controller.abort();
    if (res.ok) return 'ok';
    if (res.status === 403 || res.status === 405 || res.status === 416) {
      return 'uncertain';
    }
    return 'dead';
  } catch (error) {
    if (isAbortError(error)) return 'timeout';
    return 'dead';
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
};

const pickAtlasMp4 = async (
  listUrl: string,
  signal?: AbortSignal,
): Promise<string | null> => {
  try {
    log('atlas: fetch', shortUrl(listUrl));
    const res = await streamflixFetch(
      listUrl,
      { headers: { Referer: `${MAIN_URL}/`, Origin: MAIN_URL } },
      VIDROCK_LIST_TIMEOUT_MS,
      signal,
    );
    if (!res.ok) {
      log('atlas: http', res.status);
      return null;
    }
    const qualities = (await res.json()) as AtlasQuality[];
    if (!Array.isArray(qualities)) return null;
    const highest = qualities
      .filter((q) => typeof q.url === 'string' && q.url)
      .sort((a, b) => (b.resolution ?? 0) - (a.resolution ?? 0))[0];
    if (!highest?.url || !/^https?:\/\//i.test(highest.url)) return null;
    log('atlas: pick', highest.resolution, shortUrl(highest.url));
    return highest.url;
  } catch (error) {
    log('atlas: error', error instanceof Error ? error.message : error);
    return null;
  }
};

const slugId = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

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
      if (!isPartyStreamUri(url) && !/\.m3u8(\?|#|$)/i.test(url)) {
        const mp4 = await pickAtlasMp4(url, signal);
        if (mp4) {
          url = mp4;
          kind = partySourceKind(mp4);
        } else if (name.toLowerCase() === 'atlas') {
          return null;
        }
      }
      const language = data.language || undefined;
      log('vidrock: source', name, language, kind, shortUrl(url));
      return {
        id: `vidrock-${slugId(name)}`,
        name: `${name} (Vidrock)`,
        language,
        kind,
        uri: url,
        headers: { ...STREAMFLIX_PLAYBACK_HEADERS },
        subtitles: [],
        extractor: 'vidrock',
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
  return VIDEASY_SERVERS.filter(
    (s) => !('movieOnly' in s && s.movieOnly && req.mediaType !== 'movie'),
  ).map((s) => {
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

const extractVideasy = async (
  source: StreamflixSource,
  signal?: AbortSignal,
  fallbackImdbId?: string | null,
): Promise<StreamflixSource | null> => {
  if (!source.extractUrl) return null;
  const requestUrl = withFallbackImdb(source.extractUrl, fallbackImdbId);
  log('videasy: GET', source.name);
  const encRes = await streamflixFetch(requestUrl, {}, REQUEST_TIMEOUT_MS, signal);
  if (!encRes.ok) {
    log('videasy: http', encRes.status);
    return null;
  }
  const encData = await encRes.text();
  const tmdbId =
    new URL(requestUrl).searchParams.get('tmdbId') || '';
  const decRes = await streamflixFetch(
    VIDEASY_DEC,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: encData, id: tmdbId }),
    },
    REQUEST_TIMEOUT_MS,
    signal,
  );
  if (!decRes.ok) {
    log('videasy: dec http', decRes.status);
    return null;
  }
  const decJson = (await decRes.json()) as { result?: string | object };
  const result =
    typeof decJson.result === 'string'
      ? (JSON.parse(decJson.result) as {
          sources?: { url?: string }[];
          subtitles?: { lang?: string; url?: string }[];
        })
      : (decJson.result as {
          sources?: { url?: string }[];
          subtitles?: { lang?: string; url?: string }[];
        });
  const url = result?.sources?.[0]?.url;
  if (!url || !/^https?:\/\//i.test(url)) {
    log('videasy: no source', source.name);
    return null;
  }
  const subtitles = (result.subtitles ?? [])
    .filter((t) => t.url)
    .map((t) => ({ label: t.lang || 'Unknown', file: t.url as string }));
  log('videasy: ok', source.name, shortUrl(url), 'subs', subtitles.length);
  return {
    ...source,
    uri: url,
    // Re-derive from the actual media URL. The list-time guess ("Cypher→file,
    // else hls") is wrong for the many servers that hand back a direct .mp4,
    // and a wrong 'hls' makes the downloader fetch a playlist, find no segments,
    // and fail. The URL extension is authoritative.
    kind: partySourceKind(url),
    subtitles,
  };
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

let vidzeeMasterKey = '';
let vidzeeKeyFailedUntil = 0;
let vidzeeKeyInFlight: Promise<string | null> | null = null;

const resetTransientCaches = () => {
  vidzeeMasterKey = '';
  vidzeeKeyFailedUntil = 0;
  vidzeeKeyInFlight = null;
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
): Promise<string | null> => {
  if (vidzeeMasterKey) return vidzeeMasterKey;
  if (Date.now() < vidzeeKeyFailedUntil) return null;
  if (!vidzeeKeyInFlight) {
    vidzeeKeyInFlight = (async (): Promise<string | null> => {
      try {
        const res = await streamflixFetch(
          `${VIDZEE_CORE}/api-key`,
          { headers: { Origin: VIDZEE_PLAYER, Referer: `${VIDZEE_PLAYER}/` } },
          VIDZEE_KEY_TIMEOUT_MS,
        );
        if (!res.ok) {
          vidzeeKeyFailedUntil = Date.now() + VIDZEE_KEY_NEGATIVE_TTL_MS;
          return null;
        }
        const b64 = (await res.text()).trim();
        const data = base64ToBytes(b64);
        if (data.length < 28) {
          vidzeeKeyFailedUntil = Date.now() + VIDZEE_KEY_NEGATIVE_TTL_MS;
          return null;
        }
        const iv = data.subarray(0, 12);
        const tag = data.subarray(12, 28);
        const ciphertext = data.subarray(28);
        const key = sha256(utf8ToBytes(VIDZEE_PASS));
        const combined = new Uint8Array(ciphertext.length + tag.length);
        combined.set(ciphertext);
        combined.set(tag, ciphertext.length);
        vidzeeMasterKey = bytesToUtf8(gcm(key, iv).decrypt(combined));
        vidzeeKeyFailedUntil = 0;
        return vidzeeMasterKey;
      } catch (error) {
        log('vidzee: master key fail', error instanceof Error ? error.message : error);
        vidzeeKeyFailedUntil = Date.now() + VIDZEE_KEY_NEGATIVE_TTL_MS;
        return null;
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
): Promise<StreamflixSource | null> => {
  if (!source.extractUrl) return null;
  const masterKey = await getVidzeeMasterKey(signal);
  if (!masterKey) return null;
  log('vidzee: GET', source.name);
  const res = await streamflixFetch(
    source.extractUrl,
    { headers: { Origin: VIDZEE_PLAYER, Referer: `${VIDZEE_PLAYER}/` } },
    REQUEST_TIMEOUT_MS,
    signal,
  );
  if (!res.ok) {
    log('vidzee: http', res.status);
    return null;
  }
  const json = (await res.json()) as {
    url?: { link?: string }[];
    tracks?: { url?: string; lang?: string }[];
  };
  const encrypted = json.url?.[0]?.link;
  if (!encrypted) return null;
  const url = decryptVidzeeLink(encrypted, masterKey);
  if (!url) return null;
  const subtitles = (json.tracks ?? [])
    .filter((t) => t.url)
    .map((t) => ({ label: t.lang || 'Unknown', file: t.url as string }));
  log('vidzee: ok', source.name, shortUrl(url), 'subs', subtitles.length);
  // kind re-derived from the resolved URL — see extractVideasy for why the
  // list-time guess can't be trusted.
  return { ...source, uri: url, kind: partySourceKind(url), subtitles };
};

const listSources = async (
  req: StreamflixResolveRequest,
  signal?: AbortSignal,
): Promise<StreamflixSource[]> => {
  log(
    'list:',
    req.mediaType,
    req.tmdbId,
    req.mediaType === 'tv' ? `${req.season}x${req.episode}` : 'movie',
  );
  let vidrock: StreamflixSource[] = [];
  try {
    vidrock = await listVidrock(req, signal);
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw error;
    log('vidrock: error', error instanceof Error ? error.message : error);
  }
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
  const videasy = listVideasy(req);
  const vidzee = listVidzee(req);
  const sources = [...vidrock, ...videasy, ...vidzee];
  log(
    'list: ok',
    sources.length,
    sources.map((s) => s.name).join(', ') || '(none)',
  );
  return sources;
};

const resolveSource = async (
  source: StreamflixSource,
  signal?: AbortSignal,
  fallbackImdbId?: string | null,
): Promise<StreamflixSource | null> => {
  if (source.uri) return source;
  try {
    if (source.extractor === 'videasy') {
      return await extractVideasy(source, signal, fallbackImdbId);
    }
    if (source.extractor === 'vidzee') return await extractVidzee(source, signal);
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw error;
    log('resolveSource: error', source.name, error instanceof Error ? error.message : error);
  }
  return null;
};

const resolve = async (
  req: StreamflixResolveRequest,
  signal?: AbortSignal,
): Promise<StreamflixResolvedStream | null> => {
  const sources = await listSources(req, signal);
  const ordered = rankSources(sources).map((entry) => entry.source);
  for (let i = 0; i < ordered.length; i += CANDIDATE_CONCURRENCY) {
    if (signal?.aborted) return null;
    const batch = ordered.slice(i, i + CANDIDATE_CONCURRENCY);
    const result = await raceCandidateBatch<StreamflixSource, StreamflixSource>(
      batch,
      async (candidate, batchSignal) => {
        if (candidate.uri) {
          const status = await probeStreamUrl(
            candidate.uri,
            candidate.headers,
            batchSignal,
          );
          return status === 'ok' || status === 'uncertain'
            ? { status: 'ok', value: candidate }
            : { status: 'miss' };
        }
        const resolved = await resolveSource(candidate, batchSignal, req.imdbId);
        return resolved?.uri
          ? { status: 'ok', value: resolved }
          : { status: 'miss' };
      },
      { parentSignal: signal },
    );
    if (result.winner?.value.uri) {
      const winner = result.winner.value;
      return {
        uri: winner.uri,
        kind: winner.kind,
        id: winner.id,
        name: winner.name,
        headers: winner.headers,
        subtitles: winner.subtitles,
      };
    }
  }
  const directFallback = ordered.find((s) => Boolean(s.uri));
  if (directFallback) {
    return {
      uri: directFallback.uri,
      kind: directFallback.kind,
      id: directFallback.id,
      name: directFallback.name,
      headers: directFallback.headers,
      subtitles: directFallback.subtitles,
    };
  }
  return null;
};

export const isStreamflixServer = (server: {
  resolver?: string;
  id?: string;
}): boolean =>
  server.resolver === 'streamflix' || server.id === STREAMFLIX_SERVER_ID;

export const StreamflixService = {
  listSources,
  resolveSource,
  resolve,
  probeStreamUrl,
  resetTransientCaches,
};
