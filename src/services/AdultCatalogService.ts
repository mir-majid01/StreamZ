import { fetchVipCatalogConfig } from '@/src/firebase/vip/api';
import { vipDebugHost, vipDebugLog } from '@/src/utils/vipDebug';
import {
  looksLikePlaylist,
  parsePlaylist,
  type PlaylistSource,
} from '@/src/services/liveTv/playlistParser';

export interface VipStreamEntry {
  id: string;
  title: string;
  streamUrl: string;
  posterUrl?: string;
  category?: string;
  headers?: Record<string, string>;
  isLive: boolean;
}

export interface VipPlaylistFeed {
  configured: boolean;
  title: string;
  items: VipStreamEntry[];
}

const VIP_SOURCE: PlaylistSource = {
  id: 'vip-custom',
  label: 'VIP Streams',
  url: 'https://vip.local/playlist.m3u',
  homepage: '',
  license: 'private',
};

const safeHttpsUrl = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return /^https:\/\//i.test(trimmed) ? trimmed : null;
};

/**
 * Parses either an M3U playlist (via the shared Live TV parser) or a JSON feed
 * (`[{ id?, title, streamUrl|url, posterUrl|poster?, category?, headers?, isLive? }]`)
 * returned from the admin-configured `vipConfig/catalog.playlistUrl`.
 */
export function parseVipPlaylistPayload(rawText: string): VipStreamEntry[] {
  const text = rawText.trim();
  if (!text) return [];

  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === 'object' &&
            Array.isArray((parsed as { items?: unknown }).items)
          ? (parsed as { items: unknown[] }).items
          : [];

      const entries: VipStreamEntry[] = [];
      for (let i = 0; i < list.length; i += 1) {
        const row = list[i];
        if (!row || typeof row !== 'object') continue;
        const r = row as Record<string, unknown>;
        const streamUrl = safeHttpsUrl(r.streamUrl ?? r.url);
        const title = typeof r.title === 'string' ? r.title.trim() : '';
        if (!streamUrl || !title) continue;
        const posterUrl = safeHttpsUrl(r.posterUrl ?? r.poster ?? r.logo) ?? undefined;
        const category = typeof r.category === 'string' && r.category.trim() ? r.category.trim() : undefined;
        const headers =
          r.headers && typeof r.headers === 'object' && !Array.isArray(r.headers)
            ? Object.fromEntries(
                Object.entries(r.headers as Record<string, unknown>)
                  .filter(([, v]) => typeof v === 'string')
                  .map(([k, v]) => [k, String(v)]),
              )
            : undefined;
        entries.push({
          id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `vip-${i}`,
          title,
          streamUrl,
          posterUrl,
          category,
          headers,
          isLive: Boolean(r.isLive),
        });
      }
      return entries;
    } catch {
      /* fall through to M3U check */
    }
  }

  if (looksLikePlaylist(text)) {
    return parsePlaylist(text, VIP_SOURCE).map((entry) => ({
      id: entry.id,
      title: entry.name,
      streamUrl: entry.streamUrl,
      posterUrl: entry.logoUrl,
      category: entry.categories[0] ?? undefined,
      headers: entry.headers,
      isLive: !/\.(mp4|mkv|webm|mov)(\?|$)/i.test(entry.streamUrl),
    }));
  }

  return [];
}

export async function loadVipCustomFeed(): Promise<VipPlaylistFeed> {
  const cfg = await fetchVipCatalogConfig();
  if (!cfg.enabled || !cfg.playlistUrl) {
    return { configured: false, title: cfg.title, items: [] };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(cfg.playlistUrl, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Playlist responded HTTP ${res.status}`);
    }
    const text = await res.text();
    return {
      configured: true,
      title: cfg.title,
      items: parseVipPlaylistPayload(text),
    };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// 18+ Adult Video Catalog & Stream Extraction (Eporner API v2)
// ---------------------------------------------------------------------------

export interface AdultCategory {
  id: string;
  label: string;
  query: string;
}

export const ADULT_CATEGORIES: AdultCategory[] = [
  { id: 'mixed', label: 'Mixed Feed', query: '__mixed__' },
  { id: 'american', label: 'American', query: 'american' },
  { id: 'european', label: 'European', query: 'european' },
  { id: 'milf', label: 'MILF', query: 'milf' },
  { id: 'amateur', label: 'Amateur', query: 'amateur' },
  { id: 'teen18', label: 'Teen 18+', query: 'teen' },
  { id: 'latina', label: 'Latina', query: 'latina' },
  { id: 'ebony', label: 'Ebony', query: 'ebony' },
  { id: 'lesbian', label: 'Lesbian', query: 'lesbian' },
  { id: 'threesome', label: 'Threesome', query: 'threesome' },
  { id: 'pov', label: 'POV', query: 'pov' },
  { id: 'hardcore', label: 'Hardcore', query: 'hardcore' },
  { id: 'anal', label: 'Anal', query: 'anal' },
  { id: 'blowjob', label: 'Blowjob', query: 'blowjob' },
  { id: 'big-tits', label: 'Big Tits', query: 'big tits' },
  { id: 'big-ass', label: 'Big Ass', query: 'big ass' },
  { id: 'homemade', label: 'Homemade', query: 'homemade' },
  { id: 'romantic', label: 'Romantic', query: 'romantic' },
  { id: 'bdsm', label: 'BDSM', query: 'bdsm' },
  { id: 'interracial', label: 'Interracial', query: 'interracial' },
  { id: 'cosplay', label: 'Cosplay', query: 'cosplay' },
  { id: 'solo', label: 'Solo', query: 'solo' },
  { id: 'asian', label: 'Asian', query: 'asian' },
  { id: 'indian', label: 'Indian / Desi', query: 'indian desi' },
  { id: 'hentai-18plus', label: 'Hentai 18+', query: 'hentai 18+' },
];

/**
 * A single unified "Hentai 18+" category that merges every animated / 3D / hentai query
 * so the feed is wide and rotates on refresh. All hentai sub-categories (Mix, 3D, Anime,
 * Parody, Cosplay, POV/VR, Uncensored) plus anime 18+ content feed into this one catalog.
 */
const ADULT_CATEGORY_MULTI_FEEDS: Record<string, string[]> = {
  // Broad group feeds: each vault chip below interleaves several granular queries so the
  // main row stays short while the feed stays wide. (The granular ADULT_CATEGORIES list
  // stays available in Browse All.)
  'western': ['american', 'european'],
  'asian desi': ['asian', 'indian desi'],
  'amateur pov': ['amateur', 'homemade', 'pov', 'solo'],
  'couples groups': ['lesbian', 'threesome', 'interracial', 'romantic', 'cosplay'],
  'hardcore fetish': ['hardcore', 'anal', 'blowjob', 'bdsm'],
  'hentai 18+': [
    'hentai',
    '3d hentai',
    'anime hentai',
    'hentai uncensored',
    'hentai english sub',
    'hentai cosplay',
  ],
};

/**
 * The short chip row shown at the top of the vault: broad groups instead of the full
 * granular list, so the default browsing surface stays clean. Every group either reuses
 * a single query or interleaves several through `ADULT_CATEGORY_MULTI_FEEDS`, so grouping
 * changes what is fetched, not just what is labelled. The full granular list remains one
 * tap away in Browse All.
 */
export const ADULT_CATEGORY_GROUPS: AdultCategory[] = [
  { id: 'mixed', label: 'Mixed Feed', query: '__mixed__' },
  { id: 'g-milf', label: 'MILF', query: 'milf' },
  { id: 'g-teen18', label: 'Teen 18+', query: 'teen' },
  { id: 'g-western', label: 'Western', query: 'western' },
  { id: 'g-asian-desi', label: 'Asian & Desi', query: 'asian desi' },
  { id: 'g-amateur-pov', label: 'Amateur & POV', query: 'amateur pov' },
  { id: 'g-couples', label: 'Couples & Groups', query: 'couples groups' },
  { id: 'g-hardcore', label: 'Hardcore & Fetish', query: 'hardcore fetish' },
  { id: 'g-hentai', label: 'Hentai 18+', query: 'hentai 18+' },
];

/**
 * Studio/brand filter chips for the VIP Explore screen, analogous to the main
 * feed's provider chips (Netflix, Prime, etc.). Each entry queries the existing
 * configured public catalog APIs (Eporner + RedTube fallback) — no new scraper
 * domains are added.
 */
export const ADULT_PROVIDERS: AdultCategory[] = [
  { id: 'p-brazzers', label: 'Brazzers', query: 'brazzers' },
  { id: 'p-blacked', label: 'Blacked', query: 'blacked' },
  { id: 'p-adult-time', label: 'Adult Time', query: 'adult time' },
  { id: 'p-breedme', label: 'BreedMe', query: 'breedme' },
  { id: 'p-bangbros', label: 'BangBros', query: 'bangbros' },
  { id: 'p-bellesa', label: 'Bellesa', query: 'bellesa' },
  { id: 'p-reality-kings', label: 'Reality Kings', query: 'reality kings' },
  { id: 'p-naughty-america', label: 'Naughty America', query: 'naughty america' },
  { id: 'p-tushy', label: 'Tushy', query: 'tushy' },
  { id: 'p-vixen', label: 'Vixen', query: 'vixen' },
  { id: 'p-mofos', label: 'Mofos', query: 'mofos' },
  { id: 'p-teamskeet', label: 'TeamSkeet', query: 'teamskeet' },
  { id: 'p-fake-taxi', label: 'Fake Taxi', query: 'fake taxi' },
  { id: 'p-pure-taboo', label: 'Pure Taboo', query: 'pure taboo' },
  { id: 'p-digital-playground', label: 'Digital Playground', query: 'digital playground' },
  { id: 'p-evil-angel', label: 'Evil Angel', query: 'evil angel' },
  { id: 'p-deeper', label: 'Deeper', query: 'deeper' },
  { id: 'p-babes', label: 'Babes', query: 'babes' },
];

export type AdultSortOrder = 'latest' | 'top-weekly' | 'most-popular' | 'top-rated';
export type AdultDurationFilter = 'any' | 'short' | 'medium' | 'long';
export type AdultQualityFilter = 'any' | 'hd' | '4k';

export const ADULT_DURATION_OPTIONS: { id: AdultDurationFilter; label: string }[] = [
  { id: 'any', label: 'Any length' },
  { id: 'short', label: 'Under 10m' },
  { id: 'medium', label: '10–30m' },
  { id: 'long', label: '30m+' },
];

export const ADULT_QUALITY_OPTIONS: { id: AdultQualityFilter; label: string }[] = [
  { id: 'any', label: 'Any quality' },
  { id: 'hd', label: 'HD' },
  { id: '4k', label: '4K / UHD' },
];

export const ADULT_SORT_OPTIONS: { id: AdultSortOrder; label: string }[] = [
  { id: 'latest', label: 'Newest' },
  { id: 'top-weekly', label: 'Top Weekly' },
  { id: 'most-popular', label: 'Most Popular' },
  { id: 'top-rated', label: 'Top Rated' },
];

export interface AdultVideoItem {
  id: string;
  title: string;
  thumbUrl: string;
  durationSec: number;
  durationLabel: string;
  views: number;
  rating: string;
  tags: string[];
  embedUrl: string;
  source?: 'eporner' | 'redtube';
  description?: string;
  /** Optional genuine upload timestamp (epoch ms) parsed only when provided by the API. */
  publishedAt?: number;
  /** Optional genuine vote/rating count parsed only when provided by the API. */
  ratingCount?: number;
}

export interface AdultVideoSearchResult {
  items: AdultVideoItem[];
  page: number;
  totalPages: number;
}

export interface AdultStreamQuality {
  label: string;
  url: string;
  height: number;
}

export interface AdultPlaybackCandidate {
  url: string;
  label: string;
  kind: 'hls' | 'mp4';
}

export interface ResolvedAdultStreams {
  videoId: string;
  mp4Qualities: AdultStreamQuality[];
  hlsUrl: string | null;
  bestPlaybackUrl: string;
  /**
   * Ordered failover chain for the player (Batch 12-C). The HLS master is
   * IP-bound (`hash`/`expires`/`ip` query) and can 403 in the native player
   * when its egress IP differs from the JS fetch that resolved it
   * (dual-stack/CGNAT), while the MP4 renditions are unsigned — so the
   * player must be able to fall through to MP4 instead of showing
   * "unavailable" for a video that resolved fine.
   */
  playbackCandidates: AdultPlaybackCandidate[];
  headers: Record<string, string>;
}

/**
 * HLS first (adaptive), then MP4 capped at 720p for a fast progressive
 * start (top renditions can be 2160p), then the remaining MP4s nearest
 * 720p first. Deduped by URL.
 */
export function buildAdultPlaybackCandidates(
  hlsUrl: string | null,
  mp4Qualities: AdultStreamQuality[],
): AdultPlaybackCandidate[] {
  const out: AdultPlaybackCandidate[] = [];
  const seen = new Set<string>();
  const push = (url: string, label: string, kind: 'hls' | 'mp4') => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, label, kind });
  };
  if (hlsUrl) push(hlsUrl, 'Auto (HLS)', 'hls');
  const byNear720 = [...mp4Qualities].sort((a, b) => {
    const da = Math.abs((a.height || 360) - 720);
    const db = Math.abs((b.height || 360) - 720);
    return da - db || b.height - a.height;
  });
  for (const q of byNear720) push(q.url, q.label, 'mp4');
  return out;
}

/**
 * Identity guard verdict for a stream-endpoint payload: `true` when any
 * id-shaped field names the requested video, `false` when fields are
 * present but none match, `null` when the payload names no video at all.
 * Checking only the FIRST field false-rejects when that field is an
 * internal numeric id and a later field (`vid`) is the catalog id.
 */
export function epornerPayloadIdentity(
  payload: { id?: unknown; video_id?: unknown; vid?: unknown },
  videoId: string,
): boolean | null {
  const wanted = videoId.trim().toLowerCase();
  const named = [payload.id, payload.video_id, payload.vid]
    .filter(
      (v): v is string | number =>
        (typeof v === 'string' && Boolean(v.trim())) || typeof v === 'number',
    )
    .map((v) => String(v).trim().toLowerCase());
  if (named.length === 0) return null;
  return named.includes(wanted);
}

/**
 * Second, independent identity signal: the search API reported the video's
 * length (`length_sec`) and the stream endpoint reports the duration of the
 * video it actually resolved — verified byte-identical on live pages
 * (415s→415s, 1209s→1209s). A divergence beyond 20% means the pipeline
 * resolved something other than the card the user tapped; refusing beats
 * playing a different movie under this card's artwork.
 */
export function epornerDurationMatches(
  streamDuration: unknown,
  expectedDurationSec: number | undefined,
): boolean | null {
  if (
    typeof streamDuration !== 'number' ||
    !Number.isFinite(streamDuration) ||
    streamDuration <= 0
  ) {
    return null;
  }
  if (
    expectedDurationSec == null ||
    !Number.isFinite(expectedDurationSec) ||
    expectedDurationSec <= 0
  ) {
    return null;
  }
  return (
    Math.abs(streamDuration - expectedDurationSec) / expectedDurationSec <= 0.2
  );
}

/** One request, own timeout — a slow embed fetch must not starve the XHR. */
async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const isTransientFetchError = (err: unknown): boolean => {
  const name =
    err && typeof err === 'object'
      ? String((err as { name?: unknown }).name ?? '')
      : '';
  const message = err instanceof Error ? err.message : '';
  return (
    name === 'AbortError' ||
    /fetch failed|network|connection|timed?\s*out/i.test(message)
  );
};

/** Retry a resolve-stage request once on a transient network/timeout/5xx. */
async function fetchResolveStage(
  stage: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const started = Date.now();
  try {
    const res = await fetchWithTimeout(url, init, 12_000);
    vipDebugLog(stage, {
      host: vipDebugHost(url),
      status: res.status,
      ms: Date.now() - started,
    });
    if (!(res.status >= 500)) return res;
    vipDebugLog(`${stage}:retry`, { status: res.status });
  } catch (err) {
    vipDebugLog(`${stage}:error`, {
      host: vipDebugHost(url),
      ms: Date.now() - started,
      transient: isTransientFetchError(err),
    });
    if (!isTransientFetchError(err)) throw err;
  }
  const retryStarted = Date.now();
  const res = await fetchWithTimeout(url, init, 12_000);
  vipDebugLog(`${stage}:retry-result`, {
    host: vipDebugHost(url),
    status: res.status,
    ms: Date.now() - retryStarted,
  });
  return res;
}

const EPORNER_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

export function epornerHexHashToBase36(hexHash: string): string {
  const clean = hexHash.trim();
  if (!/^[a-f0-9]{32}$/i.test(clean)) {
    throw new Error('Invalid Eporner video hash.');
  }
  let out = '';
  for (let i = 0; i < 32; i += 8) {
    out += parseInt(clean.slice(i, i + 8), 16).toString(36);
  }
  return out;
}

/**
 * The hash that unlocks the requested video's stream endpoint.
 *
 * The player's own `EP.video.player.hash` assignment is the only value on the
 * embed page that is guaranteed to belong to the requested video. Embed pages
 * also carry hashes for RELATED videos (widgets, previews, analytics), so the
 * old take-the-first-32-hex-string-in-the-page approach could hand a related
 * video's hash to the stream endpoint and play a completely different movie.
 * The generic pattern is therefore only trusted when every match on the page
 * agrees; when it is ambiguous, refusing beats silently playing the wrong
 * video.
 */
export function extractEpornerHashFromHtml(html: string): string | null {
  const specific = html.match(
    /EP\.video\.player\.hash\s*=\s*['"]([a-f0-9]{32})['"]/i,
  );
  if (specific?.[1]) return specific[1];
  const generic = [
    ...String(html ?? '').matchAll(
      /["']?hash["']?\s*[:=]\s*['"]([a-f0-9]{32})['"]/gi,
    ),
  ].map((m) => m[1].toLowerCase());
  if (generic.length === 0) return null;
  const unique = new Set(generic);
  return unique.size === 1 ? generic[0] : null;
}

const parseHeightFromLabel = (label: string): number => {
  const m = label.match(/(\d{3,4})p/i);
  return m ? Number(m[1]) : 0;
};

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export const decodeAdultHtmlEntities = (raw: string): string =>
  raw
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-z]+);/gi, (m, name) => HTML_ENTITIES[name.toLowerCase()] ?? m);

export const cleanAdultTitle = (raw: string): string =>
  decodeAdultHtmlEntities(raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const JUNK_SEO_TAGS = new Set([
  'hd', 'full hd', 'fullhd', '1080p', '720p', '480p', '360p', '4k', 'uhd', '60fps',
  'free', 'video', 'videos', 'porn', 'porno', 'xxx', 'sex', 'movie', 'watch', 'online',
]);

export const cleanAdultTags = (rawTags: readonly string[], limit = 12): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of rawTags) {
    const clean = cleanAdultTitle(tag);
    if (!clean || clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (JUNK_SEO_TAGS.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
};

export const parseDurationLabelToSec = (raw: string | undefined | null): number => {
  if (!raw || typeof raw !== 'string') return 0;
  const parts = raw
    .trim()
    .split(':')
    .map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return 0;
};

export function filterAdultVideos(
  items: readonly AdultVideoItem[],
  filters: { duration?: AdultDurationFilter; quality?: AdultQualityFilter },
): AdultVideoItem[] {
  const dur = filters.duration ?? 'any';
  const qual = filters.quality ?? 'any';
  if (dur === 'any' && qual === 'any') return [...items];
  return items.filter((item) => {
    if (dur !== 'any' && item.durationSec > 0) {
      if (dur === 'short' && item.durationSec >= 600) return false;
      if (dur === 'medium' && (item.durationSec < 600 || item.durationSec > 1800)) return false;
      if (dur === 'long' && item.durationSec <= 1800) return false;
    } else if (dur !== 'any') {
      return false;
    }
    if (qual !== 'any') {
      const hay = `${item.title} ${item.description ?? ''} ${item.tags.join(' ')}`.toLowerCase();
      if (qual === '4k' && !/\b(4k|2160p|uhd)\b/.test(hay)) return false;
      if (qual === 'hd' && !/\b(hd|720p|1080p|4k|2160p|uhd|fullhd)\b/.test(hay)) return false;
    }
    return true;
  });
}

async function fetchEpornerSearchPage(
  query: string,
  order: AdultSortOrder,
  page: number,
  perPage: number,
  callerSignal?: AbortSignal,
  includeLq = false,
  includeRankingMeta = false,
): Promise<AdultVideoSearchResult> {
  const params = new URLSearchParams({
    query,
    per_page: String(perPage),
    page: String(page),
    thumbsize: 'big',
    order,
    gay: '0',
    lq: includeLq ? '1' : '0',
    format: 'json',
  });

  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  if (callerSignal?.aborted) controller.abort();
  else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(`https://www.eporner.com/api/v2/video/search/?${params.toString()}`, {
      signal: controller.signal,
      headers: {
        'User-Agent': EPORNER_UA,
        Accept: 'application/json',
      },
    });
    vipDebugLog('catalog:eporner', {
      host: 'www.eporner.com',
      status: res.status,
    });
    if (!res.ok) {
      throw new Error(`Catalog responded HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      videos?: Array<{
        id?: string;
        title?: string;
        keywords?: string;
        views?: number;
        rate?: string;
        added?: unknown;
        length_sec?: number;
        length_min?: string;
        embed?: string;
        default_thumb?: { src?: string };
        thumbs?: Array<{ src?: string }>;
      }>;
      total_pages?: number;
    };

    const items: AdultVideoItem[] = [];
    const nowMs = Date.now();
    for (const v of data.videos ?? []) {
      const id = typeof v.id === 'string' ? v.id.trim() : '';
      const title = typeof v.title === 'string' ? cleanAdultTitle(v.title) : '';
      const thumbUrl =
        safeHttpsUrl(v.default_thumb?.src) ??
        safeHttpsUrl(v.thumbs?.[0]?.src) ??
        '';
      const embedUrl = safeHttpsUrl(v.embed) ?? `https://www.eporner.com/embed/${id}/`;
      if (!id || !title || !thumbUrl) continue;
      const tags =
        typeof v.keywords === 'string'
          ? cleanAdultTags(v.keywords.split(','), 12)
          : [];
      const durationSec = typeof v.length_sec === 'number' && v.length_sec > 0
        ? v.length_sec
        : parseDurationLabelToSec(v.length_min);
      const durationLabel = typeof v.length_min === 'string' ? v.length_min.trim() : '';
      const rating = typeof v.rate === 'string' && v.rate.trim() && v.rate.trim() !== '0'
        ? v.rate.trim()
        : '';
      const publishedAt = includeRankingMeta ? parseGenuineTimestampMs(v.added, nowMs) : undefined;
      // Do not parse Eporner `votes`/`ratings` as `ratingCount` until authoritative
      // API documentation or live payload evidence establishes their exact semantics.
      items.push({
        id,
        title,
        thumbUrl,
        durationSec,
        durationLabel,
        views: typeof v.views === 'number' && Number.isFinite(v.views) ? v.views : 0,
        rating,
        tags,
        embedUrl,
        source: 'eporner',
        ...(publishedAt !== undefined ? { publishedAt } : {}),
      });
    }
    return {
      items,
      page,
      totalPages: Math.max(1, Number(data.total_pages ?? 1)),
    };
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

const MIXED_FEED_STREAMS = ['all', 'american', 'european'] as const;

const mapRedTubeOrdering = (order: AdultSortOrder): string => {
  switch (order) {
    case 'most-popular':
    case 'top-weekly':
      return 'mostviewed';
    case 'top-rated':
      return 'rating';
    case 'latest':
    default:
      return 'newest';
  }
};

async function fetchRedTubeSearchPage(
  query: string,
  order: AdultSortOrder,
  page: number,
  callerSignal?: AbortSignal,
  includeRankingMeta = false,
): Promise<AdultVideoSearchResult> {
  const params = new URLSearchParams({
    data: 'redtube.Videos.searchVideos',
    output: 'json',
    thumbsize: 'big',
    ordering: mapRedTubeOrdering(order),
    page: String(page),
  });
  if (order === 'top-weekly') {
    params.set('period', 'weekly');
  }
  if (query && query !== 'all' && query !== '__mixed__') {
    params.set('search', query);
  }
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  if (callerSignal?.aborted) controller.abort();
  else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(`https://api.redtube.com/?${params.toString()}`, {
      signal: controller.signal,
      headers: { 'User-Agent': EPORNER_UA, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`Catalog HTTP ${res.status}`);
    const data = (await res.json()) as {
      count?: number;
      videos?: Array<{
        video?: {
          video_id?: string;
          title?: string;
          duration?: string;
          views?: number;
          rating?: string;
          publish_date?: unknown;
          thumb?: string;
          default_thumb?: string;
          embed_url?: string;
          tags?: Array<{ tag_name?: string } | string>;
        };
      }>;
    };
    const items: AdultVideoItem[] = [];
    const nowMs = Date.now();
    for (const row of data.videos ?? []) {
      const v = row.video;
      if (!v) continue;
      const rawId = String(v.video_id ?? '').trim();
      const title = cleanAdultTitle(String(v.title ?? ''));
      const thumbUrl = safeHttpsUrl(v.default_thumb ?? v.thumb) ?? '';
      if (!rawId || !title || !thumbUrl) continue;
      const rawRating = Number(v.rating);
      const ratingOut =
        v.rating != null && String(v.rating).trim() !== '' && Number.isFinite(rawRating) && rawRating > 0
          ? Math.min(5, Math.max(1, rawRating / 20)).toFixed(1)
          : '';
      const durationLabel = typeof v.duration === 'string' ? v.duration.trim() : '';
      const durationSec = parseDurationLabelToSec(durationLabel);
      const rawTags = Array.isArray(v.tags)
        ? v.tags
            .map((t) => (typeof t === 'string' ? t : t?.tag_name ?? ''))
            .filter(Boolean)
        : [];
      const publishedAt = includeRankingMeta
        ? parseGenuineTimestampMs(v.publish_date, nowMs)
        : undefined;
      // Do not parse RedTube `ratings` as `ratingCount` until authoritative API
      // documentation or live payload evidence establishes whether it is a vote count.
      items.push({
        id: `rt:${rawId}`,
        title,
        thumbUrl,
        durationSec,
        durationLabel,
        views: Number.isFinite(Number(v.views)) ? Number(v.views) : 0,
        rating: ratingOut,
        tags: cleanAdultTags(rawTags, 12),
        embedUrl: safeHttpsUrl(v.embed_url) ?? `https://embed.redtube.com/?id=${rawId}`,
        source: 'redtube',
        ...(publishedAt !== undefined ? { publishedAt } : {}),
      });
    }
    return {
      items,
      page,
      totalPages: Math.max(1, Math.ceil(Number(data.count ?? 200) / 20)),
    };
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

export function interleaveAdultFeeds(lists: AdultVideoItem[][]): AdultVideoItem[] {
  const seen = new Set<string>();
  const out: AdultVideoItem[] = [];
  const maxLen = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < maxLen; i += 1) {
    for (const list of lists) {
      const item = list[i];
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

const MIN_VALID_TIMESTAMP_MS = Date.UTC(2000, 0, 1);
const DAY_MS = 86_400_000;
const RECENCY_HALF_LIFE_DAYS = 90;
const RATING_COUNT_PRIOR = 25;
const VIEW_CONFIDENCE_SCALE = Math.log1p(100_000);
const VIEW_CONFIDENCE_CAP = 0.35;
const BASE_W_POPULARITY = 0.45;
const BASE_W_RATING = 0.35;
const BASE_W_RECENCY = 0.2;
const SCORE_EPS = 1e-12;
const TITLE_STOP_WORDS = new Set([
  'a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'into', 'is', 'of', 'on', 'or', 'the', 'to', 'with',
]);
const STUDIO_PATTERNS = ADULT_PROVIDERS.map((p) => ({
  id: p.id,
  needle: p.query.toLowerCase(),
}));

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

const parsePositiveCount = (raw: unknown): number | undefined => {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw > 0 ? raw : undefined;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return undefined;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n > 0 ? n : undefined;
  }
  return undefined;
};

const parseGenuineTimestampMs = (raw: unknown, nowMs: number): number | undefined => {
  if (raw == null || raw === '') return undefined;
  let ms: number;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return undefined;
    ms = raw < 1e12 ? raw * 1000 : raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n <= 0) return undefined;
      ms = n < 1e12 ? n * 1000 : n;
    } else {
      const sqlMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/);
      const normalized = sqlMatch ? `${sqlMatch[1]}T${sqlMatch[2]}Z` : trimmed;
      ms = Date.parse(normalized);
    }
  } else {
    return undefined;
  }
  if (!Number.isFinite(ms) || ms < MIN_VALID_TIMESTAMP_MS || ms > nowMs + DAY_MS) {
    return undefined;
  }
  return ms;
};

const extractValidViews = (item: AdultVideoItem): number | null =>
  typeof item.views === 'number' && Number.isFinite(item.views) && item.views > 0
    ? item.views
    : null;

const extractValidRating = (raw: string | undefined): number | null => {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0 || n > 5) return null;
  return n;
};

const tokenizeForDiversity = (title: string): string[] =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !TITLE_STOP_WORDS.has(t));

const inferStudioFromText = (item: AdultVideoItem): string | null => {
  const hay = `${item.title} ${Array.isArray(item.tags) ? item.tags.join(' ') : ''}`.toLowerCase();
  for (const s of STUDIO_PATTERNS) {
    if (hay.includes(s.needle)) return s.id;
  }
  return null;
};

const jaccard = (a: Set<string>, b: Set<string>): number => {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const v of a) {
    if (b.has(v)) inter += 1;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
};

interface MixedRankCandidate {
  item: AdultVideoItem;
  validViews: number | null;
  sourceKey: string;
  baseScore: number;
  titlePrefix: string;
  titleTokens: Set<string>;
  tagSet: Set<string>;
  studioId: string | null;
}

const compareCandidateFallback = (a: MixedRankCandidate, b: MixedRankCandidate): number => {
  if (Math.abs(b.baseScore - a.baseScore) > SCORE_EPS) {
    return b.baseScore - a.baseScore;
  }
  const av = a.validViews ?? -1;
  const bv = b.validViews ?? -1;
  if (bv !== av) return bv - av;
  return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
};

/**
 * Deterministic smart ranker for the VIP Mixed feed only.
 *
 * - Normalizes `log1p(views)` within each source group so one provider's raw
 *   view scale cannot dominate another's.
 * - Shrinks valid ratings toward neutral `0.5` (3.0/5) using genuine
 *   `ratingCount` when present (`n / (n + 25)`), or a conservative view-scaled
 *   confidence cap (`<= 0.35`, `0` when views are missing) so isolated ratings
 *   never dominate.
 * - Computes `baseScore = sum(validWeight * validScore) / sum(validWeight)` per
 *   item: popularity (0.45; 0 when views are absent/non-positive so zero-view
 *   items never leapfrog popular videos) and rating (0.35; neutral Bayesian
 *   prior 0.5 when unrated/malformed so unrated videos cannot beat equally-
 *   popular well-rated videos) are always active, while recency (0.20, 90-day
 *   half-life) is included ONLY when that item carries a genuine valid
 *   `publishedAt` timestamp. Missing or invalid timestamps are excluded from
 *   that item's weight denominator (never penalized as old content) while
 *   popularity and rating keep their exact 0.45:0.35 ratio.
 * - Applies greedy MMR-style diversity penalties against recently placed items
 *   for repeated sources (when multiple exist), title prefixes/tokens, studio
 *   mentions from title/tags, and tag overlap.
 * - Never mutates input items or fabricates missing metadata.
 */
export function rankMixedAdultVideos(
  items: readonly AdultVideoItem[],
  options: { nowMs?: number } = {},
): AdultVideoItem[] {
  if (items.length === 0) return [];
  const nowMs = options.nowMs ?? Date.now();

  const seen = new Set<string>();
  const unique: AdultVideoItem[] = [];
  for (const item of items) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    unique.push(item);
  }
  if (unique.length <= 1) return unique;

  // Per-source zero-anchored log1p(views) max for scale-independent normalization.
  // Anchoring at 0 (log1p(v) / maxLog) avoids min-max stretching tiny gaps among
  // popular items while keeping different providers on comparable [0, 1] scales.
  const sourceStats = new Map<string, { maxLog: number; validCount: number }>();
  const distinctSources = new Set<string>();
  for (const item of unique) {
    const sourceKey = item.source ?? '__unknown__';
    if (item.source) distinctSources.add(item.source);
    const v = extractValidViews(item);
    if (v !== null) {
      const lv = Math.log1p(v);
      const prev = sourceStats.get(sourceKey);
      if (!prev) {
        sourceStats.set(sourceKey, { maxLog: lv, validCount: 1 });
      } else {
        if (lv > prev.maxLog) prev.maxLog = lv;
        prev.validCount += 1;
      }
    }
  }

  const remaining: MixedRankCandidate[] = unique.map((item) => {
    const sourceKey = item.source ?? '__unknown__';
    const validViews = extractValidViews(item);
    let popScore = 0;
    if (validViews !== null) {
      const stats = sourceStats.get(sourceKey)!;
      popScore =
        stats.validCount < 2 || stats.maxLog <= SCORE_EPS
          ? 0.5
          : clamp01(Math.log1p(validViews) / stats.maxLog);
    }

    const ratingVal = extractValidRating(item.rating);
    let ratingScore = 0.5;
    if (ratingVal !== null) {
      const ratingNorm = clamp01((ratingVal - 1) / 4);
      const validCount = parsePositiveCount(item.ratingCount);
      const confidence =
        validCount !== undefined
          ? validCount / (validCount + RATING_COUNT_PRIOR)
          : validViews !== null
            ? VIEW_CONFIDENCE_CAP * clamp01(Math.log1p(validViews) / VIEW_CONFIDENCE_SCALE)
            : 0;
      ratingScore = confidence * ratingNorm + (1 - confidence) * 0.5;
    }

    const ts = parseGenuineTimestampMs(item.publishedAt, nowMs);
    const recencyScore =
      ts !== undefined
        ? Math.exp((-Math.LN2 * Math.max(0, (nowMs - ts) / DAY_MS)) / RECENCY_HALF_LIFE_DAYS)
        : 0;

    let weightedSum = BASE_W_POPULARITY * popScore + BASE_W_RATING * ratingScore;
    let weightTotal = BASE_W_POPULARITY + BASE_W_RATING;
    if (ts !== undefined) {
      weightedSum += BASE_W_RECENCY * recencyScore;
      weightTotal += BASE_W_RECENCY;
    }
    const baseScore = weightedSum / weightTotal;
    const tokens = tokenizeForDiversity(item.title ?? '');
    const titlePrefix = tokens.length >= 2 ? `${tokens[0]} ${tokens[1]}` : '';
    const tagSet = new Set(
      Array.isArray(item.tags)
        ? item.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
        : [],
    );

    return {
      item,
      validViews,
      sourceKey,
      baseScore,
      titlePrefix,
      titleTokens: new Set(tokens),
      tagSet,
      studioId: inferStudioFromText(item),
    };
  });

  remaining.sort(compareCandidateFallback);

  const hasMultipleSources = distinctSources.size > 1;
  const picked: MixedRankCandidate[] = [];
  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestEffective = -Infinity;
    const prev = picked.length > 0 ? picked[picked.length - 1] : null;
    const recent = picked.slice(Math.max(0, picked.length - 5), Math.max(0, picked.length - 1));

    for (let i = 0; i < remaining.length; i += 1) {
      const c = remaining[i];
      let penalty = 0;
      if (prev) {
        if (hasMultipleSources && c.item.source && prev.item.source && c.item.source === prev.item.source) {
          penalty += 0.08;
        }
        const samePrefix = Boolean(c.titlePrefix && prev.titlePrefix && c.titlePrefix === prev.titlePrefix);
        if (samePrefix || jaccard(c.titleTokens, prev.titleTokens) >= 0.5) {
          penalty += 0.18;
        }
        if (c.studioId && prev.studioId && c.studioId === prev.studioId) {
          penalty += 0.14;
        }
        if (c.tagSet.size > 0 && prev.tagSet.size > 0) {
          penalty += 0.1 * jaccard(c.tagSet, prev.tagSet);
        }
      }
      if (recent.length > 0) {
        if (c.titlePrefix && recent.some((r) => r.titlePrefix === c.titlePrefix)) {
          penalty += 0.06;
        }
        if (c.studioId && recent.some((r) => r.studioId === c.studioId)) {
          penalty += 0.05;
        }
      }

      const effective = c.baseScore - penalty;
      if (
        effective > bestEffective + SCORE_EPS ||
        (Math.abs(effective - bestEffective) <= SCORE_EPS &&
          compareCandidateFallback(c, remaining[bestIdx]) < 0)
      ) {
        bestEffective = effective;
        bestIdx = i;
      }
    }

    picked.push(remaining.splice(bestIdx, 1)[0]);
  }

  return picked.map((entry) => entry.item);
}

const hashU32 = (input: string): number => {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
};

const unitFromSeedAndId = (seed: number, id: string): number => {
  let x = hashU32(`${seed >>> 0}:${id}`);
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
};

/**
 * Deterministic, quality-preserving smart shuffler for VIP Mixed and category
 * feeds so reopened and refreshed sessions surface buried and unseen content
 * without fabricating metadata.
 *
 * Score = unseenBonus * 0.50 + baseRank * 0.20 + seededJitter * 0.30
 * - `baseRank`: normalized position from the input ordering (smart rank for
 *   Mixed, upstream order for other categories).
 * - `unseenBonus`: 1 when `item.id` is not in `seenIds`, else 0 (strictly
 *   promotes unseen items above seen items while preserving jitter & quality
 *   ordering within each group).
 * - `seededJitter`: deterministic uniform [0, 1) keyed by `(seed, item.id)`.
 */
export function shuffleSmartAdultVideos(
  items: readonly AdultVideoItem[],
  options: { seed: number; seenIds?: ReadonlySet<string> },
): AdultVideoItem[] {
  if (items.length === 0) return [];
  const seen = new Set<string>();
  const unique: AdultVideoItem[] = [];
  for (const item of items) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    unique.push(item);
  }
  if (unique.length <= 1 || !Number.isFinite(options.seed)) return unique;

  const seed = Math.floor(options.seed) >>> 0;
  const denom = Math.max(1, unique.length - 1);
  const scored = unique.map((item, idx) => {
    const baseRank = 1 - idx / denom;
    const unseenBonus = options.seenIds?.has(item.id) ? 0 : 1;
    const jitter = unitFromSeedAndId(seed, item.id);
    const score = unseenBonus * 0.5 + baseRank * 0.2 + jitter * 0.3;
    return { item, jitter, score };
  });

  scored.sort((a, b) => {
    if (Math.abs(b.score - a.score) > SCORE_EPS) return b.score - a.score;
    if (Math.abs(b.jitter - a.jitter) > SCORE_EPS) return b.jitter - a.jitter;
    return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
  });

  return scored.map((entry) => entry.item);
}

/**
 * Picks the next upstream page inside a capped window so refresh rotates
 * deeper catalog pages to the top while staying off sparse tail pages.
 */
export function pickNextRotatedPage(
  currentPage: number,
  totalPages: number,
  maxWindow = 6,
): number {
  const cap = Math.min(Math.max(1, Math.floor(totalPages)), Math.max(1, Math.floor(maxWindow)));
  if (cap <= 1) return 1;
  return (Math.max(1, Math.floor(currentPage)) % cap) + 1;
}

/**
 * Short, user-safe reason for a catalog source failure. Raw error text can
 * carry request URLs / query strings, so only a status, a timeout/network
 * label, or a stripped, truncated message is ever surfaced.
 */
const sanitizeCatalogReason = (err: unknown): string => {
  const name =
    err && typeof err === 'object' ? String((err as { name?: unknown }).name ?? '') : '';
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (name === 'AbortError' || /abort|timed?\s*out/i.test(message)) return 'timeout';
  const http = message.match(/HTTP\s+(\d{3})/i);
  if (http) return `HTTP ${http[1]}`;
  if (/fetch failed|network|connection|offline/i.test(message)) return 'network error';
  const stripped = message
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return stripped || 'unavailable';
};

type SettledCatalog = PromiseSettledResult<AdultVideoSearchResult>[];

/** Fulfilled pages that actually contain videos; an empty page is a failure for fallback purposes. */
const nonEmptyPages = (settled: SettledCatalog): AdultVideoSearchResult[] =>
  settled
    .filter(
      (r): r is PromiseFulfilledResult<AdultVideoSearchResult> =>
        r.status === 'fulfilled' && r.value.items.length > 0,
    )
    .map((r) => r.value);

/** Deduped per-source failure reasons (empty success counts as "no results"). */
const settledFailureReasons = (settled: SettledCatalog): string[] => {
  const reasons: string[] = [];
  for (const r of settled) {
    const reason =
      r.status === 'rejected'
        ? sanitizeCatalogReason(r.reason)
        : r.value.items.length === 0
          ? 'no results'
          : null;
    if (reason && !reasons.includes(reason)) reasons.push(reason);
  }
  return reasons;
};

const catalogAggregateError = (parts: Array<[string, string[]]>): Error => {
  const detail = parts
    .filter(([, reasons]) => reasons.length > 0)
    .map(([source, reasons]) => `${source}: ${reasons.join(', ')}`)
    .join(' · ');
  return new Error(
    detail ? `Unable to load catalog (${detail}).` : 'Unable to load catalog.',
  );
};

const mergeReasons = (...lists: string[][]): string[] => [...new Set(lists.flat())];

const mergeMixedDuplicateMeta = (
  interleaved: AdultVideoItem[],
  lists: readonly (readonly AdultVideoItem[])[],
): AdultVideoItem[] => {
  const byId = new Map<string, AdultVideoItem>();
  for (const item of interleaved) {
    byId.set(item.id, item);
  }
  for (const list of lists) {
    for (const dup of list) {
      const cur = byId.get(dup.id);
      if (!cur || cur === dup) continue;
      let next = cur;
      if (cur.publishedAt === undefined && dup.publishedAt !== undefined) {
        next = { ...next, publishedAt: dup.publishedAt };
      }
      if (cur.ratingCount === undefined && dup.ratingCount !== undefined) {
        next = { ...next, ratingCount: dup.ratingCount };
      }
      if (!cur.rating && dup.rating) {
        next = { ...next, rating: dup.rating };
      }
      if (next !== cur) byId.set(dup.id, next);
    }
  }
  return interleaved.map((item) => byId.get(item.id) ?? item);
};

export async function fetchAdultVideos(options: {
  query?: string;
  categoryQuery?: string;
  order?: AdultSortOrder;
  page?: number;
  signal?: AbortSignal;
  shuffleSeed?: number;
  seenIds?: ReadonlySet<string>;
}): Promise<AdultVideoSearchResult> {
  const rawQuery = options.query?.trim();
  const catQuery = options.categoryQuery?.trim();
  const hasRealCat = Boolean(catQuery && catQuery !== '__mixed__' && catQuery !== 'all');
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const order = options.order ?? 'latest';
  const signal = options.signal;
  const applyShuffle = (items: AdultVideoItem[]): AdultVideoItem[] =>
    typeof options.shuffleSeed === 'number' && Number.isFinite(options.shuffleSeed)
      ? shuffleSmartAdultVideos(items, {
          seed: options.shuffleSeed,
          seenIds: options.seenIds,
        })
      : items;

  if (!rawQuery && !hasRealCat) {
    const epornerSettled = await Promise.allSettled(
      MIXED_FEED_STREAMS.map((q) =>
        fetchEpornerSearchPage(q, order, page, 12, signal, false, true),
      ),
    );
    const epornerOk = nonEmptyPages(epornerSettled);
    if (epornerOk.length > 0) {
      const lists = epornerOk.map((s) => s.items);
      return {
        items: applyShuffle(
          rankMixedAdultVideos(
            mergeMixedDuplicateMeta(interleaveAdultFeeds(lists), lists),
          ),
        ),
        page,
        totalPages: Math.max(...epornerOk.map((s) => s.totalPages)),
      };
    }
    // Empty-but-successful Eporner pages must not suppress the RedTube fallback.
    const rtSettled = await Promise.allSettled([
      fetchRedTubeSearchPage('american', order, page, signal, true),
      fetchRedTubeSearchPage('european', order, page, signal, true),
      fetchRedTubeSearchPage('milf', order, page, signal, true),
    ]);
    const rtOk = nonEmptyPages(rtSettled);
    if (rtOk.length > 0) {
      const lists = rtOk.map((s) => s.items);
      return {
        items: applyShuffle(
          rankMixedAdultVideos(
            mergeMixedDuplicateMeta(interleaveAdultFeeds(lists), lists),
          ),
        ),
        page,
        totalPages: Math.max(...rtOk.map((s) => s.totalPages)),
      };
    }
    throw catalogAggregateError([
      ['Eporner', settledFailureReasons(epornerSettled)],
      ['RedTube', settledFailureReasons(rtSettled)],
    ]);
  }

  // Combine provider/search query with a selected category so advanced search
  // narrows within the category rather than silently discarding it.
  const combinedQuery = (() => {
    if (rawQuery && hasRealCat && catQuery) {
      const catClean = catQuery === 'hentai 18+' ? 'hentai' : catQuery;
      return rawQuery.toLowerCase().includes(catClean.toLowerCase())
        ? rawQuery
        : `${rawQuery} ${catClean}`;
    }
    return rawQuery || catQuery || 'all';
  })().slice(0, 80);

  const multiFeeds = !rawQuery && catQuery
    ? ADULT_CATEGORY_MULTI_FEEDS[catQuery.toLowerCase()]
    : undefined;
  let epornerReasons: string[] = [];
  if (multiFeeds && multiFeeds.length > 0) {
    const settled = await Promise.allSettled(
      multiFeeds.map((feed) => fetchEpornerSearchPage(feed, order, page, 12, signal)),
    );
    const ok = nonEmptyPages(settled);
    if (ok.length > 0) {
      return {
        items: applyShuffle(interleaveAdultFeeds(ok.map((result) => result.items))),
        page,
        totalPages: Math.max(...ok.map((result) => result.totalPages)),
      };
    }
    epornerReasons = settledFailureReasons(settled);
  }

  try {
    const eporner = await fetchEpornerSearchPage(combinedQuery, order, page, 30, signal);
    if (eporner.items.length > 0) {
      return { ...eporner, items: applyShuffle(eporner.items) };
    }
    epornerReasons = mergeReasons(epornerReasons, ['no results']);
  } catch (e) {
    epornerReasons = mergeReasons(epornerReasons, [sanitizeCatalogReason(e)]);
  }

  let redTubeReasons: string[];
  try {
    const redTube = await fetchRedTubeSearchPage(combinedQuery, order, page, signal);
    if (redTube.items.length > 0) {
      return { ...redTube, items: applyShuffle(redTube.items) };
    }
    redTubeReasons = ['no results'];
  } catch (e) {
    redTubeReasons = [sanitizeCatalogReason(e)];
  }
  throw catalogAggregateError([
    ['Eporner', epornerReasons],
    ['RedTube', redTubeReasons],
  ]);
}

async function resolveRedTubeVideoStreams(rawId: string): Promise<ResolvedAdultStreams> {
  const pageUrl = `https://www.redtube.com/${encodeURIComponent(rawId)}`;
  const headers = {
    'User-Agent': EPORNER_UA,
    Referer: pageUrl,
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetchResolveStage('resolve:redtube-page', pageUrl, {
      headers: { 'User-Agent': EPORNER_UA },
    });
    if (!res.ok) throw new Error(`Stream page HTTP ${res.status}`);
    const html = await res.text();
    const mp4Qualities: AdultStreamQuality[] = [];
    let hlsUrl: string | null = null;

    const defMatch = html.match(/mediaDefinition\s*:\s*(\[[\s\S]*?\])\s*,\s*\n/);
    if (defMatch?.[1]) {
      try {
        const defs = JSON.parse(defMatch[1]) as Array<{ format?: string; videoUrl?: string }>;
        await Promise.allSettled(
          defs.map(async (d) => {
            if (!d.videoUrl) return;
            const fullUrl = d.videoUrl.startsWith('/')
              ? `https://www.redtube.com${d.videoUrl}`
              : d.videoUrl;
            let parsedFull: URL;
            try {
              parsedFull = new URL(fullUrl);
            } catch {
              return;
            }
            if (
              parsedFull.protocol !== 'https:' ||
              (!parsedFull.hostname.endsWith('redtube.com') && !parsedFull.hostname.endsWith('rdtcdn.com'))
            ) {
              return;
            }
            const mr = await fetch(parsedFull.toString(), { signal: controller.signal, headers });
            if (!mr.ok) return;
            const list = (await mr.json()) as Array<{ quality?: string; videoUrl?: string }>;
            if (Array.isArray(list)) {
              for (const item of list) {
                const u = safeHttpsUrl(item.videoUrl);
                if (!u) continue;
                if (d.format === 'hls') {
                  if (!hlsUrl) hlsUrl = u;
                } else {
                  const label = String(item.quality || '360p').replace(/(\d+)$/, '$1p');
                  mp4Qualities.push({ label, url: u, height: parseHeightFromLabel(label) });
                }
              }
            }
          }),
        );
      } catch {
        /* fall through to HTML regex fallback */
      }
    }

    if (mp4Qualities.length === 0 && !hlsUrl) {
      const fallbackUrls =
        html.match(/https?:\\?\/\\?\/[^"'\s]+\.mp4[^"'\s]*/gi) ?? [];
      for (const raw of fallbackUrls) {
        const clean = raw.replace(/\\\//g, '/').replace(/&amp;/g, '&');
        if (/^https:\/\/ev-ph\.rdtcdn\.com/i.test(clean)) {
          mp4Qualities.push({ label: '360p', url: clean, height: 360 });
          break;
        }
      }
    }

    mp4Qualities.sort((a, b) => b.height - a.height);
    const playbackCandidates = buildAdultPlaybackCandidates(hlsUrl, mp4Qualities);
    const bestPlaybackUrl = playbackCandidates[0]?.url;
    vipDebugLog('resolve:redtube-sources', {
      mp4: mp4Qualities.length,
      hls: Boolean(hlsUrl),
      candidates: playbackCandidates.length,
      bestHost: vipDebugHost(bestPlaybackUrl),
    });
    if (!bestPlaybackUrl) {
      throw new Error('No playable stream sources returned.');
    }
    return {
      videoId: `rt:${rawId}`,
      mp4Qualities,
      hlsUrl,
      bestPlaybackUrl,
      playbackCandidates,
      headers,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveAdultVideoStreams(
  videoId: string,
  options: { expectedDurationSec?: number } = {},
): Promise<ResolvedAdultStreams> {
  const cleanId = videoId.trim();
  if (!cleanId) throw new Error('Missing video ID');
  if (cleanId.startsWith('rt:')) {
    return resolveRedTubeVideoStreams(cleanId.slice(3));
  }
  const embedUrl = `https://www.eporner.com/embed/${encodeURIComponent(cleanId)}/`;
  const headers = {
    'User-Agent': EPORNER_UA,
    Referer: embedUrl,
  };

  try {
    const embedRes = await fetchResolveStage('resolve:embed', embedUrl, {
      headers: { 'User-Agent': EPORNER_UA },
    });
    if (!embedRes.ok) {
      throw new Error(`Embed responded HTTP ${embedRes.status}`);
    }
    const html = await embedRes.text();
    // Identity: the embed page names its own video; a mismatch means the
    // hash on this page belongs to a different video — refuse, don't play.
    const embedVid = html.match(
      /EP\.video\.player\.vid\s*=\s*['"]([^'"]+)['"]/i,
    )?.[1];
    vipDebugLog('resolve:embed-identity', {
      bytes: html.length,
      vidPresent: Boolean(embedVid),
      vidMatch: embedVid
        ? embedVid.trim().toLowerCase() === cleanId.toLowerCase()
        : null,
    });
    if (
      embedVid &&
      embedVid.trim().toLowerCase() !== cleanId.toLowerCase()
    ) {
      throw new Error('Stream identity mismatch for this video.');
    }
    const hexHash = extractEpornerHashFromHtml(html);
    vipDebugLog('resolve:hash', { found: Boolean(hexHash) });
    if (!hexHash) {
      throw new Error('Could not extract stream token for this video.');
    }
    const b36 = epornerHexHashToBase36(hexHash);

    const xhrUrl = `https://www.eporner.com/xhr/video/${encodeURIComponent(cleanId)}?hash=${encodeURIComponent(b36)}&domain=www.eporner.com&fallback=false&embed=true&supportedFormats=hls,mp4`;
    const xhrRes = await fetchResolveStage('resolve:xhr', xhrUrl, {
      headers: {
        ...headers,
        Accept: 'application/json',
      },
    });
    if (!xhrRes.ok) {
      throw new Error(`Stream endpoint responded HTTP ${xhrRes.status}`);
    }
    const payload = (await xhrRes.json()) as {
      available?: boolean;
      id?: unknown;
      video_id?: unknown;
      vid?: unknown;
      sources?: {
        mp4?: Record<string, { labelShort?: string; src?: string }>;
        hls?: Record<string, { src?: string }>;
      };
    };
    if (payload.available === false) {
      throw new Error('This video is currently unavailable.');
    }
    // Identity guard: when the endpoint names the video it answered for, a
    // mismatch must fail loudly instead of playing a different movie under
    // this card's title. Any id-shaped field may carry the catalog id
    // (live payloads name it in `vid`); reject only when none match.
    const identity = epornerPayloadIdentity(payload, cleanId);
    vipDebugLog('resolve:xhr-identity', {
      available: payload.available ?? null,
      identity: identity === null ? 'unnamed' : identity ? 'match' : 'mismatch',
    });
    if (identity === false) {
      throw new Error('Stream identity mismatch for this video.');
    }
    const durationOk = epornerDurationMatches(
      (payload as { duration?: unknown }).duration,
      options.expectedDurationSec,
    );
    if (durationOk === false) {
      const streamDuration = (payload as { duration?: unknown }).duration;
      vipDebugLog('resolve:duration-mismatch', {
        stream: typeof streamDuration === 'number' ? streamDuration : null,
        expected: options.expectedDurationSec ?? null,
      });
      throw new Error('Stream duration mismatch for this video.');
    }

    const mp4Qualities: AdultStreamQuality[] = [];
    for (const [key, entry] of Object.entries(payload.sources?.mp4 ?? {})) {
      const url = safeHttpsUrl(entry?.src);
      if (!url) continue;
      const label = entry?.labelShort?.trim() || key;
      mp4Qualities.push({
        label,
        url,
        height: parseHeightFromLabel(label),
      });
    }
    mp4Qualities.sort((a, b) => b.height - a.height);

    const hlsUrl =
      safeHttpsUrl(payload.sources?.hls?.auto?.src) ??
      safeHttpsUrl(Object.values(payload.sources?.hls ?? {})[0]?.src) ??
      null;

    const playbackCandidates = buildAdultPlaybackCandidates(hlsUrl, mp4Qualities);
    const bestPlaybackUrl = playbackCandidates[0]?.url;
    vipDebugLog('resolve:sources', {
      mp4: mp4Qualities.length,
      hls: Boolean(hlsUrl),
      candidates: playbackCandidates.length,
      bestKind: playbackCandidates[0]?.kind ?? null,
      bestHost: vipDebugHost(bestPlaybackUrl),
    });
    if (!bestPlaybackUrl) {
      throw new Error('No playable stream sources returned.');
    }

    return {
      videoId: cleanId,
      mp4Qualities,
      hlsUrl,
      bestPlaybackUrl,
      playbackCandidates,
      headers,
    };
  } catch (err) {
    vipDebugLog('resolve:failed', {
      reason: err instanceof Error ? err.message : 'unknown',
    });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Title-based resolution (hentai TMDB catalog)
// ---------------------------------------------------------------------------

/**
 * Tokenize a title for adult-catalog matching. Punctuation, season/episode
 * markers and filler words are dropped: a TMDB title like
 * "Some Name The Animation Season 2 Episode 3" must search as its core
 * words only, because catalog titles never carry season/episode markers.
 */
const ADULT_TITLE_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'and', 'or', 'to', 'in', 'on', 'with', 'for',
  'episode', 'ep', 'season', 'part', 'movie', 'special', 'ova', 'dubbed',
  'subbed', 'english', 'raw', 'hd', 'uncensored', 'censored',
]);

const ADULT_FORMAT_NOISE_WORDS = new Set([
  'animation', 'anime', 'ova', 'oad', 'uncensored', 'censored',
  'subbed', 'dubbed', 'eng', 'english', 'sub', 'raw', 'hd',
]);

const JAPANESE_PARTICLES = new Set(['no', 'wa', 'ga', 'ni', 'wo', 'de']);

/**
 * Normalize punctuation, diacritics, and spacing identically on both query
 * titles and candidate video titles so `:` / `-` / `'` / `_` never break
 * phrase containment checks.
 */
export const normalizeAdultComparisonText = (raw: string): string =>
  cleanAdultTitle(raw)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** True when a title contains ASCII Latin letters usable on English/romaji catalogs. */
export const isLatinSearchableTitle = (raw: string): boolean =>
  /[a-z]/i.test(normalizeAdultComparisonText(raw));

/**
 * Remove release/format suffixes ("The Animation", "OVA", "Uncensored", etc.)
 * for core phrase and token matching without emptying titles made solely of them.
 */
export const stripAdultFormatNoise = (raw: string): string => {
  const norm = normalizeAdultComparisonText(raw)
    .replace(/\b(season|episode|part|vol|volume)\s*\d+\b/gi, ' ')
    .replace(/\b(?:the\s+animation|english\s+sub(?:bed)?|eng\s+sub(?:bed)?)\b/gi, ' ');
  const kept = norm
    .split(/\s+/)
    .filter((w) => w && !ADULT_FORMAT_NOISE_WORDS.has(w));
  if (kept.length === 0) return normalizeAdultComparisonText(raw);
  // Trim leading/trailing dangling articles left after stripping format words.
  return kept
    .join(' ')
    .replace(/^(?:the|a|an)\s+|\s+(?:the|a|an|of)$/g, '')
    .trim();
};

/**
 * Lightweight romanization canonicalizer for Japanese hentai/anime titles
 * (e.g. "shidou" ~ "shido", "tsu" ~ "tu", "shi" ~ "si").
 */
export const foldRomanization = (raw: string): string =>
  raw
    .replace(/ou|oo|oh/g, 'o')
    .replace(/uu/g, 'u')
    .replace(/aa/g, 'a')
    .replace(/ii/g, 'i')
    .replace(/tsu/g, 'tu')
    .replace(/shi/g, 'si')
    .replace(/chi/g, 'ti')
    .replace(/fu/g, 'hu')
    .replace(/jy/g, 'j')
    .replace(/sy/g, 's')
    .replace(/ty/g, 't')
    .replace(/cch/g, 'tch');

export const tokenizeAdultTitle = (title: string): string[] =>
  normalizeAdultComparisonText(title)
    .replace(/\b(season|episode|part|vol|volume)\s*\d+\b/gi, ' ')
    .split(/\s+/)
    .filter((w) => {
      if (!w || ADULT_TITLE_STOPWORDS.has(w)) return false;
      // Preserve single-character sequel numbers/letters ("2", "3", "x") and CJK glyphs.
      if (w.length === 1) return /^[0-9x]|[^\x00-\x7f]/i.test(w);
      return true;
    });

/**
 * Core matching tokens for hentai/anime title lookup: strips format noise
 * ("The Animation", "OVA", etc.) and drops Japanese particles ("no", "wa",
 * "ni", "wo", ...) when at least two content words remain.
 */
export const coreAdultTitleTokens = (title: string): string[] => {
  const base = tokenizeAdultTitle(stripAdultFormatNoise(title));
  const fallback = base.length > 0 ? base : tokenizeAdultTitle(title);
  const withoutParticles = fallback.filter((w) => !JAPANESE_PARTICLES.has(w));
  return withoutParticles.length >= 2 ? withoutParticles : fallback;
};

export interface AdultTitleMatch {
  streams: ResolvedAdultStreams;
  matchedTitle: string;
  matchedDurationSec: number;
  /** Token-overlap score of the winning search hit (0..1). */
  score: number;
}

const ADULT_TITLE_MIN_OVERLAP = 0.6;
const COMPACT_PHRASE_MIN_LEN = 6;

/**
 * Strip the player/Detail label suffixes from a catalog title so the
 * search query is the work's own name. DetailScreen passes
 * `${title} — ${episode.name}` for TV, and episode names pollute both
 * search and token-overlap math.
 */
export const stripEpisodeLabelSuffix = (title: string): string =>
  title
    .split(/\s+[—–]\s+/)[0]
    .replace(/\s*[[(](?:[^\])]*)[\])]$/g, '')
    .trim();

export const stripSubtitleSuffix = (title: string): string =>
  title
    .split(/\s*(?::|\s-\s|[~〜])\s*/)[0]
    .replace(/\s*[[(](?:[^\])]*)[\])]$/g, '')
    .trim();

export interface AdultTitleCandidateScore {
  item: AdultVideoItem;
  overlap: number;
  /** The hit's normalized title contains the work title as a contiguous (or compact) phrase. */
  phraseMatch: boolean;
  durationPenalty: number;
  refused: boolean;
  episodeBoost: number;
  prefixMatched: boolean;
}

const matchesEpisodeMarker = (title: string, episode?: number | null): boolean => {
  if (episode == null || !Number.isFinite(episode) || episode <= 0) return false;
  const ep = Math.floor(episode);
  const padded = ep < 10 ? `0${ep}` : String(ep);
  const rx = new RegExp(`\\b(?:ep(?:isode)?\\s*0*${ep}|e0*${ep}|#0*${ep}|\\s${padded})\\b`, 'i');
  return rx.test(title);
};

interface EvaluatedScores {
  accepted: AdultTitleCandidateScore[];
  durationRejected: AdultTitleCandidateScore[];
}

const evaluateAdultTitleScores = (
  items: readonly AdultVideoItem[],
  tokens: readonly string[],
  expectedSec: number | null,
  normalizedTitle: string,
  opts?: { episode?: number | null },
): EvaluatedScores => {
  const coreTokens = coreAdultTitleTokens(normalizedTitle);
  const effectiveTokens = coreTokens.length > 0 ? coreTokens : tokens;
  const foldedEffectiveTokens = effectiveTokens.map(foldRomanization);
  const rawQueryTokens = new Set(tokens);
  const foldedRawTokens = new Set(tokens.map(foldRomanization));

  const normQuery = normalizeAdultComparisonText(normalizedTitle);
  const foldedQuery = foldRomanization(normQuery);
  const coreNorm = stripAdultFormatNoise(normalizedTitle);
  const foldedCoreNorm = foldRomanization(coreNorm);
  const compactCoreQuery = foldedCoreNorm.replace(/\s+/g, '');

  const accepted: AdultTitleCandidateScore[] = [];
  const durationRejected: AdultTitleCandidateScore[] = [];

  for (const item of items) {
    const hitTitle = normalizeAdultComparisonText(item.title || '');
    const foldedHitTitle = foldRomanization(hitTitle);

    const hitTokensArr = tokenizeAdultTitle(item.title || '');
    const hitTokens = new Set(hitTokensArr);
    const foldedHitTokens = new Set(hitTokensArr.map(foldRomanization));

    let rawHits = 0;
    for (const t of rawQueryTokens) {
      if (hitTokens.has(t) || foldedHitTokens.has(foldRomanization(t))) rawHits += 1;
    }
    let rawFoldedHits = 0;
    for (const t of foldedRawTokens) {
      if (foldedHitTokens.has(t)) rawFoldedHits += 1;
    }
    const rawOverlap = rawQueryTokens.size
      ? Math.max(rawHits / rawQueryTokens.size, rawFoldedHits / foldedRawTokens.size)
      : 0;

    let coreHits = 0;
    for (let i = 0; i < effectiveTokens.length; i += 1) {
      const t = effectiveTokens[i];
      const ft = foldedEffectiveTokens[i];
      if (hitTokens.has(t) || foldedHitTokens.has(ft)) coreHits += 1;
    }
    const coreOverlap = effectiveTokens.length ? coreHits / effectiveTokens.length : 0;

    const hitWordsFolded = hitTitle
      .split(/\s+/)
      .filter(Boolean)
      .map(foldRomanization);
    const fullCompactQuery = foldedQuery.replace(/\s+/g, '');
    const spansCompactMatch = (target: string): boolean => {
      if (target.length < COMPACT_PHRASE_MIN_LEN) return false;
      for (let i = 0; i < hitWordsFolded.length; i += 1) {
        let joined = '';
        for (let j = i; j < Math.min(hitWordsFolded.length, i + 5); j += 1) {
          joined += hitWordsFolded[j];
          if (joined === target) return true;
          if (joined.length > target.length) break;
        }
      }
      return false;
    };
    const compactPhraseMatch =
      spansCompactMatch(compactCoreQuery) ||
      spansCompactMatch(fullCompactQuery);
    const phraseMatch =
      compactPhraseMatch ||
      (normQuery.length > 0 && hitTitle.includes(normQuery)) ||
      (foldedQuery.length > 2 && foldedHitTitle.includes(foldedQuery)) ||
      (coreNorm.length > 2 && hitTitle.includes(coreNorm)) ||
      (foldedCoreNorm.length > 2 && foldedHitTitle.includes(foldedCoreNorm));

    const overlap = compactPhraseMatch ? 1 : Math.max(rawOverlap, coreOverlap);
    const prefixMatched =
      effectiveTokens.length >= 2 &&
      (hitTokens.has(effectiveTokens[0]) ||
        foldedHitTokens.has(foldedEffectiveTokens[0])) &&
      (hitTokens.has(effectiveTokens[1]) ||
        foldedHitTokens.has(foldedEffectiveTokens[1]));

    let durationPenalty = 0;
    let refused = false;
    if (expectedSec != null && item.durationSec > 0) {
      if (
        item.durationSec < expectedSec * 0.5 ||
        item.durationSec > expectedSec * 2.0
      ) {
        refused = true;
      } else {
        durationPenalty = Math.abs(item.durationSec - expectedSec) / expectedSec;
      }
    }

    const episodeBoost = matchesEpisodeMarker(item.title || '', opts?.episode) ? 1 : 0;
    const entry: AdultTitleCandidateScore = {
      item,
      overlap,
      phraseMatch,
      durationPenalty,
      refused,
      episodeBoost,
      prefixMatched,
    };

    if (overlap >= ADULT_TITLE_MIN_OVERLAP) {
      if (refused) durationRejected.push(entry);
      else accepted.push(entry);
    }
  }

  accepted.sort(
    (a, b) =>
      (b.phraseMatch ? 1 : 0) - (a.phraseMatch ? 1 : 0) ||
      b.episodeBoost - a.episodeBoost ||
      b.overlap - a.overlap ||
      a.durationPenalty - b.durationPenalty ||
      b.item.views - a.item.views,
  );
  return { accepted, durationRejected };
};

/**
 * Pure scoring for by-title adult resolution. Refusal rules:
 *  - token overlap below {@link ADULT_TITLE_MIN_OVERLAP};
 *  - with a known expected runtime, duration outside [0.5×, 2.0×];
 *  - with a known expected runtime and no phrase match anywhere, caller
 *    requires full token overlap for short titles (≤3 tokens) or ≥75% overlap
 *    with the first two distinctive tokens matching for longer titles.
 */
export const scoreAdultTitleCandidates = (
  items: readonly AdultVideoItem[],
  tokens: readonly string[],
  expectedSec: number | null,
  normalizedTitle: string,
  opts?: { episode?: number | null },
): AdultTitleCandidateScore[] =>
  evaluateAdultTitleScores(items, tokens, expectedSec, normalizedTitle, opts).accepted;

export async function resolveAdultVideoByTitle(options: {
  title: string;
  /** Additional localized / romaji / synonym titles (e.g. from AniList/TMDB). */
  altTitles?: readonly string[];
  originalTitle?: string | null;
  year?: string | number | null;
  season?: number | null;
  episode?: number | null;
  /** TMDB runtime (minutes) of the movie/episode, when known. */
  expectedRuntimeMinutes?: number | null;
}): Promise<AdultTitleMatch> {
  const rawNames = [
    options.title,
    ...(options.altTitles ?? []),
    options.originalTitle ?? '',
  ];

  // Prioritize Latin/romaji candidates ahead of non-Latin (kanji/Cyrillic/Hangul)
  // titles so localized TMDB metadata never crowds out AniList romaji names.
  const latinCandidates: string[] = [];
  const otherCandidates: string[] = [];
  const seenNames = new Set<string>();
  const pushCandidate = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    const norm = normalizeAdultComparisonText(clean);
    if (!norm || seenNames.has(norm)) return;
    seenNames.add(norm);
    if (isLatinSearchableTitle(clean)) latinCandidates.push(clean);
    else otherCandidates.push(clean);
  };

  for (const raw of rawNames) {
    const base = stripEpisodeLabelSuffix(raw || '');
    if (!base) continue;
    pushCandidate(base);
    const shortBase = stripSubtitleSuffix(base);
    if (shortBase) pushCandidate(shortBase);
    const coreBase = stripAdultFormatNoise(shortBase || base);
    if (coreBase && coreBase !== normalizeAdultComparisonText(base)) {
      pushCandidate(coreBase);
    }
  }
  const candidateNames = [...latinCandidates, ...otherCandidates].slice(0, 12);

  const nameTokenSets = candidateNames
    .map((name) => {
      const normalized = normalizeAdultComparisonText(name);
      const tokens = tokenizeAdultTitle(name);
      const coreTokens = coreAdultTitleTokens(name);
      return {
        name,
        normalized,
        tokens,
        coreTokens: coreTokens.length > 0 ? coreTokens : tokens,
        isLatin: isLatinSearchableTitle(name),
      };
    })
    .filter((entry) => entry.coreTokens.length > 0);

  if (nameTokenSets.length === 0) {
    throw new Error('This title has no searchable words.');
  }

  const expectedSec =
    options.expectedRuntimeMinutes != null &&
    Number.isFinite(options.expectedRuntimeMinutes) &&
    options.expectedRuntimeMinutes > 0
      ? options.expectedRuntimeMinutes * 60
      : null;

  const dedupeItems = (list: AdultVideoItem[]): AdultVideoItem[] => {
    const seen = new Set<string>();
    const out: AdultVideoItem[] = [];
    for (const item of list) {
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
    return out;
  };

  const evaluateCandidates = (candidates: AdultVideoItem[]) => {
    const bestById = new Map<string, AdultTitleCandidateScore>();
    const durationRejectedById = new Map<string, AdultTitleCandidateScore>();

    for (const entry of nameTokenSets) {
      const { accepted: scored, durationRejected } = evaluateAdultTitleScores(
        candidates,
        entry.tokens,
        expectedSec,
        entry.normalized,
        { episode: options.episode },
      );
      for (const dr of durationRejected) {
        if (!durationRejectedById.has(dr.item.id)) {
          durationRejectedById.set(dr.item.id, dr);
        }
      }
      const requireStrict =
        expectedSec != null && !scored.some((c) => c.phraseMatch);
      const filtered = requireStrict
        ? scored.filter((c) =>
            entry.coreTokens.length >= 4
              ? c.overlap >= 0.75 && c.prefixMatched
              : c.overlap >= 0.999,
          )
        : scored;
      for (const hit of filtered) {
        const prev = bestById.get(hit.item.id);
        if (
          !prev ||
          (hit.phraseMatch && !prev.phraseMatch) ||
          (hit.phraseMatch === prev.phraseMatch &&
            (hit.episodeBoost > prev.episodeBoost ||
              (hit.episodeBoost === prev.episodeBoost && hit.overlap > prev.overlap)))
        ) {
          bestById.set(hit.item.id, hit);
        }
      }
    }

    const accepted = Array.from(bestById.values()).sort(
      (a, b) =>
        (b.phraseMatch ? 1 : 0) - (a.phraseMatch ? 1 : 0) ||
        b.episodeBoost - a.episodeBoost ||
        b.overlap - a.overlap ||
        a.durationPenalty - b.durationPenalty ||
        b.item.views - a.item.views,
    );
    return {
      accepted,
      durationRejected: Array.from(durationRejectedById.values()),
    };
  };

  const primary = nameTokenSets.find((e) => e.isLatin) ?? nameTokenSets[0];
  const fullQuery = primary.coreTokens.join(' ');
  const errorReasons: string[] = [];
  let anyFulfilled = false;
  let queriesTried = 1;

  const trackSettled = (res: PromiseSettledResult<AdultVideoSearchResult>[]): AdultVideoItem[] => {
    const out: AdultVideoItem[] = [];
    for (const r of res) {
      if (r.status === 'fulfilled') {
        anyFulfilled = true;
        out.push(...r.value.items);
      } else {
        const reason = sanitizeCatalogReason(r.reason);
        if (!errorReasons.includes(reason)) errorReasons.push(reason);
      }
    }
    return out;
  };

  // Search all-time popular + newest (not `top-weekly`, which only returns
  // uploads from the last 7 days and missed almost every catalog title).
  const initialCalls: Array<Promise<AdultVideoSearchResult>> = [
    fetchEpornerSearchPage(fullQuery, 'most-popular', 1, 20),
    fetchEpornerSearchPage(fullQuery, 'most-popular', 2, 20),
    fetchEpornerSearchPage(fullQuery, 'latest', 1, 20),
  ];
  const primaryPages = await Promise.allSettled(initialCalls);
  let items = dedupeItems(trackSettled(primaryPages));
  let evaluation = evaluateCandidates(items);

  // Ordered fallback queries: short 3-token core first, then distinct Latin
  // alt/romaji titles (never wasted on CJK strings), then 2-token core and episode form.
  const fallbackQueries: string[] = [];
  const latinAltQueries: string[] = [];
  const seenQueries = new Set<string>([fullQuery]);
  const pushQuery = (target: string[], q: string) => {
    const clean = q.trim();
    if (!clean || seenQueries.has(clean)) return;
    seenQueries.add(clean);
    target.push(clean);
  };

  const primaryShort3 =
    primary.coreTokens.length > 3 ? primary.coreTokens.slice(0, 3).join(' ') : '';
  if (primaryShort3) pushQuery(fallbackQueries, primaryShort3);

  for (const alt of nameTokenSets) {
    if (alt === primary || !alt.isLatin) continue;
    const altFull = alt.coreTokens.join(' ');
    const before = latinAltQueries.length;
    pushQuery(latinAltQueries, altFull);
    if (latinAltQueries.length > before) fallbackQueries.push(altFull);
    if (alt.coreTokens.length > 3) {
      const altShort = alt.coreTokens.slice(0, 3).join(' ');
      const beforeShort = latinAltQueries.length;
      pushQuery(latinAltQueries, altShort);
      if (latinAltQueries.length > beforeShort) fallbackQueries.push(altShort);
    }
  }

  if (primary.coreTokens.length > 2) {
    pushQuery(fallbackQueries, primary.coreTokens.slice(0, 2).join(' '));
  }
  if (options.episode != null && options.episode > 0) {
    pushQuery(
      fallbackQueries,
      `${primary.coreTokens.slice(0, 3).join(' ')} episode ${Math.floor(options.episode)}`,
    );
  }

  for (const fq of fallbackQueries.slice(0, 6)) {
    if (evaluation.accepted.length > 0) break;
    queriesTried += 1;
    const res = await Promise.allSettled([
      fetchEpornerSearchPage(fq, 'most-popular', 1, 20),
    ]);
    items = dedupeItems([...items, ...trackSettled(res)]);
    evaluation = evaluateCandidates(items);
  }

  // RedTube fallback searches the primary query, distinct Latin romaji aliases,
  // and the shortened primary query (never pure CJK when Latin exists).
  const rtQueries: string[] = [];
  const rtSeen = new Set<string>();
  const pushRt = (q: string) => {
    const clean = q.trim();
    if (!clean || rtSeen.has(clean)) return;
    rtSeen.add(clean);
    rtQueries.push(clean);
  };
  pushRt(fullQuery);
  for (const altQ of latinAltQueries.slice(0, 2)) pushRt(altQ);
  if (primaryShort3) pushRt(primaryShort3);

  for (const rtq of rtQueries.slice(0, 4)) {
    if (evaluation.accepted.length > 0) break;
    queriesTried += 1;
    const res = await Promise.allSettled([
      fetchRedTubeSearchPage(rtq, 'most-popular', 1),
    ]);
    items = dedupeItems([...items, ...trackSettled(res)]);
    evaluation = evaluateCandidates(items);
  }

  // Final bounded Eporner pass allowing older 360p/480p OVAs (`lq=1`) when strict HD
  // searches produced zero accepted matches.
  if (evaluation.accepted.length === 0) {
    const lqQueries = [fullQuery, ...latinAltQueries.slice(0, 1)];
    for (const lqq of lqQueries) {
      if (evaluation.accepted.length > 0) break;
      queriesTried += 1;
      const res = await Promise.allSettled([
        fetchEpornerSearchPage(lqq, 'most-popular', 1, 20, undefined, true),
      ]);
      items = dedupeItems([...items, ...trackSettled(res)]);
      evaluation = evaluateCandidates(items);
    }
  }

  if (items.length === 0) {
    if (!anyFulfilled && errorReasons.length > 0) {
      throw new Error(`Unable to reach 18+ sources (${errorReasons.join(', ')}).`);
    }
    throw new Error('No 18+ source carries this title.');
  }
  if (evaluation.accepted.length === 0) {
    if (expectedSec != null && evaluation.durationRejected.length > 0) {
      const closest = evaluation.durationRejected.reduce((best, cur) =>
        Math.abs(cur.item.durationSec - expectedSec) <
        Math.abs(best.item.durationSec - expectedSec)
          ? cur
          : best,
      );
      const expectedMin = Math.max(1, Math.round(expectedSec / 60));
      const closestMin = Math.max(1, Math.round(closest.item.durationSec / 60));
      throw new Error(
        `Found ${evaluation.durationRejected.length} matching 18+ result(s), but none matched the expected ~${expectedMin}m runtime (closest: ${closestMin}m).`,
      );
    }
    throw new Error(
      `No 18+ source matches this title closely enough (checked ${items.length} result(s) across ${queriesTried} search(es)).`,
    );
  }

  let lastError: unknown = null;
  for (const candidate of evaluation.accepted.slice(0, 5)) {
    try {
      const streams = await resolveAdultVideoStreams(candidate.item.id, {
        expectedDurationSec: candidate.item.durationSec,
      });
      vipDebugLog('resolve:by-title', {
        overlap: Math.round(candidate.overlap * 100),
        host: vipDebugHost(streams.bestPlaybackUrl),
      });
      return {
        streams,
        matchedTitle: candidate.item.title,
        matchedDurationSec: candidate.item.durationSec,
        score: candidate.overlap,
      };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('No 18+ source could be resolved for this title.');
}
