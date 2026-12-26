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
    'hentai animation',
    'anime hentai',
    'hentai parody',
    'cartoon hentai',
    'sfm hentai',
    'blender hentai',
    'hentai cosplay',
    'cosplay hentai',
    'cosplay adult',
    'anime cosplay',
    'pov hentai',
    'hentai pov',
    'vr hentai',
    'first person hentai',
    'hentai uncensored',
    'uncensored hentai',
    'hentai english sub',
    'hentai rule 34',
    'anime porn',
    'animated adult',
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

async function fetchEpornerSearchPage(
  query: string,
  order: AdultSortOrder,
  page: number,
  perPage: number,
): Promise<AdultVideoSearchResult> {
  const params = new URLSearchParams({
    query,
    per_page: String(perPage),
    page: String(page),
    thumbsize: 'big',
    order,
    gay: '0',
    lq: '0',
    format: 'json',
  });

  const controller = new AbortController();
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
        length_sec?: number;
        length_min?: string;
        embed?: string;
        default_thumb?: { src?: string };
      }>;
      total_pages?: number;
    };

    const items: AdultVideoItem[] = [];
    for (const v of data.videos ?? []) {
      const id = typeof v.id === 'string' ? v.id.trim() : '';
      const title = typeof v.title === 'string' ? v.title.trim() : '';
      const thumbUrl = safeHttpsUrl(v.default_thumb?.src) ?? '';
      const embedUrl = safeHttpsUrl(v.embed) ?? `https://www.eporner.com/embed/${id}/`;
      if (!id || !title || !thumbUrl) continue;
      const tags =
        typeof v.keywords === 'string'
          ? v.keywords
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean)
              .slice(0, 4)
          : [];
      items.push({
        id,
        title,
        thumbUrl,
        durationSec: typeof v.length_sec === 'number' ? v.length_sec : 0,
        durationLabel: typeof v.length_min === 'string' && v.length_min ? v.length_min : '0:00',
        views: typeof v.views === 'number' ? v.views : 0,
        rating: typeof v.rate === 'string' && v.rate ? v.rate : '4.0',
        tags,
        embedUrl,
      });
    }
    return {
      items,
      page,
      totalPages: Math.max(1, Number(data.total_pages ?? 1)),
    };
  } finally {
    clearTimeout(timer);
  }
}

const MIXED_FEED_STREAMS = ['all', 'american', 'european'] as const;

const mapRedTubeOrdering = (order: AdultSortOrder): string => {
  switch (order) {
    case 'most-popular':
      return 'mostviewed';
    case 'top-rated':
      return 'rating';
    case 'latest':
    case 'top-weekly':
    default:
      return 'newest';
  }
};

async function fetchRedTubeSearchPage(
  query: string,
  order: AdultSortOrder,
  page: number,
): Promise<AdultVideoSearchResult> {
  const params = new URLSearchParams({
    data: 'redtube.Videos.searchVideos',
    output: 'json',
    thumbsize: 'big',
    ordering: mapRedTubeOrdering(order),
    page: String(page),
  });
  if (query && query !== 'all' && query !== '__mixed__') {
    params.set('search', query);
  }
  const controller = new AbortController();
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
          thumb?: string;
          default_thumb?: string;
          embed_url?: string;
        };
      }>;
    };
    const items: AdultVideoItem[] = [];
    for (const row of data.videos ?? []) {
      const v = row.video;
      if (!v) continue;
      const rawId = String(v.video_id ?? '').trim();
      const title = String(v.title ?? '').trim();
      const thumbUrl = safeHttpsUrl(v.default_thumb ?? v.thumb) ?? '';
      if (!rawId || !title || !thumbUrl) continue;
      const ratingNum = Number(v.rating ?? 80);
      const ratingOut = Number.isFinite(ratingNum)
        ? (Math.min(5, Math.max(1, ratingNum / 20))).toFixed(1)
        : '4.5';
      items.push({
        id: `rt:${rawId}`,
        title,
        thumbUrl,
        durationSec: 0,
        durationLabel: String(v.duration ?? '0:00'),
        views: Number(v.views ?? 0),
        rating: ratingOut,
        tags: [],
        embedUrl: safeHttpsUrl(v.embed_url) ?? `https://embed.redtube.com/?id=${rawId}`,
      });
    }
    return {
      items,
      page,
      totalPages: Math.max(1, Math.ceil(Number(data.count ?? 200) / 20)),
    };
  } finally {
    clearTimeout(timer);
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

export async function fetchAdultVideos(options: {
  query?: string;
  categoryQuery?: string;
  order?: AdultSortOrder;
  page?: number;
}): Promise<AdultVideoSearchResult> {
  const rawQuery = options.query?.trim();
  const catQuery = options.categoryQuery?.trim();
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const order = options.order ?? 'latest';

  if (!rawQuery && (!catQuery || catQuery === '__mixed__')) {
    const epornerSettled = await Promise.allSettled(
      MIXED_FEED_STREAMS.map((q) => fetchEpornerSearchPage(q, order, page, 12)),
    );
    const epornerOk = nonEmptyPages(epornerSettled);
    if (epornerOk.length > 0) {
      return {
        items: interleaveAdultFeeds(epornerOk.map((s) => s.items)),
        page,
        totalPages: Math.max(...epornerOk.map((s) => s.totalPages)),
      };
    }
    // Empty-but-successful Eporner pages must not suppress the RedTube fallback.
    const rtSettled = await Promise.allSettled([
      fetchRedTubeSearchPage('american', order, page),
      fetchRedTubeSearchPage('european', order, page),
      fetchRedTubeSearchPage('milf', order, page),
    ]);
    const rtOk = nonEmptyPages(rtSettled);
    if (rtOk.length > 0) {
      return {
        items: interleaveAdultFeeds(rtOk.map((s) => s.items)),
        page,
        totalPages: Math.max(...rtOk.map((s) => s.totalPages)),
      };
    }
    throw catalogAggregateError([
      ['Eporner', settledFailureReasons(epornerSettled)],
      ['RedTube', settledFailureReasons(rtSettled)],
    ]);
  }

  const q = (rawQuery || catQuery || 'all').slice(0, 80);
  const multiFeeds = !rawQuery && catQuery
    ? ADULT_CATEGORY_MULTI_FEEDS[catQuery.toLowerCase()]
    : undefined;
  let epornerReasons: string[] = [];
  if (multiFeeds && multiFeeds.length > 0) {
    const settled = await Promise.allSettled(
      multiFeeds.map((feed) => fetchEpornerSearchPage(feed, order, page, 12)),
    );
    const ok = nonEmptyPages(settled);
    if (ok.length > 0) {
      return {
        items: interleaveAdultFeeds(ok.map((result) => result.items)),
        page,
        totalPages: Math.max(...ok.map((result) => result.totalPages)),
      };
    }
    // All multi-feed pages empty/failed: fall through to the single-query
    // Eporner attempt and then RedTube instead of returning an empty feed.
    epornerReasons = settledFailureReasons(settled);
  }

  try {
    const eporner = await fetchEpornerSearchPage(q, order, page, 30);
    if (eporner.items.length > 0) return eporner;
    epornerReasons = mergeReasons(epornerReasons, ['no results']);
  } catch (e) {
    epornerReasons = mergeReasons(epornerReasons, [sanitizeCatalogReason(e)]);
  }

  let redTubeReasons: string[];
  try {
    const redTube = await fetchRedTubeSearchPage(q, order, page);
    if (redTube.items.length > 0) return redTube;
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

export const tokenizeAdultTitle = (title: string): string[] =>
  title
    .toLowerCase()
    .replace(/\b(season|episode|part|vol|volume)\s*\d+\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !ADULT_TITLE_STOPWORDS.has(w));

export interface AdultTitleMatch {
  streams: ResolvedAdultStreams;
  matchedTitle: string;
  matchedDurationSec: number;
  /** Token-overlap score of the winning search hit (0..1). */
  score: number;
}

/**
 * Minimum share of the catalog title's tokens that a search hit's title must
 * contain before it may be played. Below this the hit is *some other video*
 * that merely shares a word — playing it is exactly the wrong-content bug
 * the hentai catalog shipped with (TMDB titles resolved through the general
 * stream chain, which has no hentai sources and returns whatever it can).
 */
const ADULT_TITLE_MIN_OVERLAP = 0.6;

/**
 * Resolve playback for a TMDB hentai-catalog title by *searching the adult
 * catalog* for the title, then running the same identity-guarded embed/xhr
 * resolution used by every vault card. Duration sanity against the TMDB
 * runtime rejects full-movie compilations matched for an episode-length
 * title; the returned streams are the matched video's own, so id/title/
 * duration stay internally consistent by construction.
 */
/**
 * Strip the player/Detail label suffixes from a catalog title so the
 * search query is the work's own name. DetailScreen passes
 * `${title} — ${episode.name}` for TV, and episode names ("The Beginning")
 * pollute both the search and the token-overlap math: the search then
 * returns tag-stuffed videos matching the episode's generic words, which
 * is exactly the wrong-content bug. Only em/en-dash separators are
 * stripped — they are this app's own label format, not title punctuation.
 */
export const stripEpisodeLabelSuffix = (title: string): string =>
  title
    .split(/\s+[—–]\s+/)[0]
    .replace(/\s*[[(](?:[^\])]*)[\])]$/g, '')
    .trim();

export interface AdultTitleCandidateScore {
  item: AdultVideoItem;
  overlap: number;
  /** The hit's title contains the full work title as a contiguous phrase. */
  phraseMatch: boolean;
  durationPenalty: number;
  refused: boolean;
}

/**
 * Pure scoring for by-title adult resolution. Refusal rules:
 *  - token overlap below {@link ADULT_TITLE_MIN_OVERLAP};
 *  - with a known expected runtime, duration outside [0.5×, 2.0×] — the
 *    old rule only refused >2.5×, so a 3-minute scene clip of a 20-minute
 *    episode (and a 50-minute compilation) both passed and played;
 *  - with a known expected runtime and no phrase match anywhere, a hit
 *    must contain EVERY query token — generic English titles ("Angel of
 *    Darkness") tag-match junk at 0.6–0.9 overlap, and the phrase test is
 *    what separates the actual work from keyword spam.
 */
export const scoreAdultTitleCandidates = (
  items: readonly AdultVideoItem[],
  tokens: readonly string[],
  expectedSec: number | null,
  normalizedTitle: string,
): AdultTitleCandidateScore[] => {
  const queryTokens = new Set(tokens);
  return items
    .map((item) => {
      const hitTitle = (item.title || '').toLowerCase();
      const hitTokens = new Set(tokenizeAdultTitle(item.title));
      let hits = 0;
      for (const t of queryTokens) if (hitTokens.has(t)) hits += 1;
      const overlap = queryTokens.size ? hits / queryTokens.size : 0;
      const phraseMatch =
        normalizedTitle.length > 0 && hitTitle.includes(normalizedTitle);
      let durationPenalty = 0;
      let refused = false;
      if (expectedSec != null && item.durationSec > 0) {
        // Both sides bounded now: a clip far SHORTER than the episode is
        // a scene, not the episode; a far longer one is a compilation.
        if (
          item.durationSec < expectedSec * 0.5 ||
          item.durationSec > expectedSec * 2.0
        ) {
          refused = true;
        } else {
          durationPenalty =
            Math.abs(item.durationSec - expectedSec) / expectedSec;
        }
      }
      return { item, overlap, phraseMatch, durationPenalty, refused };
    })
    .filter((c) => c.overlap >= ADULT_TITLE_MIN_OVERLAP && !c.refused)
    .sort(
      (a, b) =>
        (b.phraseMatch ? 1 : 0) - (a.phraseMatch ? 1 : 0) ||
        b.overlap - a.overlap ||
        a.durationPenalty - b.durationPenalty ||
        b.item.views - a.item.views,
    );
};

export async function resolveAdultVideoByTitle(options: {
  title: string;
  /** TMDB runtime (minutes) of the movie/episode, when known. */
  expectedRuntimeMinutes?: number | null;
}): Promise<AdultTitleMatch> {
  const baseTitle = stripEpisodeLabelSuffix(options.title);
  const tokens = tokenizeAdultTitle(baseTitle);
  if (tokens.length === 0) {
    throw new Error('This title has no searchable words.');
  }
  const expectedSec =
    options.expectedRuntimeMinutes != null &&
    Number.isFinite(options.expectedRuntimeMinutes) &&
    options.expectedRuntimeMinutes > 0
      ? options.expectedRuntimeMinutes * 60
      : null;

  const normalizedTitle = baseTitle
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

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
    const scored = scoreAdultTitleCandidates(
      candidates,
      tokens,
      expectedSec,
      normalizedTitle,
    );
    // No phrase match anywhere and a runtime to check against: generic-English
    // titles cannot be told apart from tag-stuffed junk by token overlap
    // alone (spam titles carry every query word), so require the full token
    // set before playing anything.
    const requireFullOverlap =
      expectedSec != null && !scored.some((c) => c.phraseMatch);
    return requireFullOverlap
      ? scored.filter((c) => c.overlap >= 0.999)
      : scored;
  };

  const fullQuery = tokens.join(' ');
  // Search all-time popular + newest (not `top-weekly`, which only returns
  // uploads from the last 7 days and missed almost every catalog title).
  const pages = await Promise.allSettled([
    fetchEpornerSearchPage(fullQuery, 'most-popular', 1, 20),
    fetchEpornerSearchPage(fullQuery, 'most-popular', 2, 20),
    fetchEpornerSearchPage(fullQuery, 'latest', 1, 20),
  ]);
  let items = dedupeItems(
    pages.flatMap((p) => (p.status === 'fulfilled' ? p.value.items : [])),
  );
  let accepted = evaluateCandidates(items);

  // Long anime/hentai titles often carry subtitles that miss strict AND search;
  // try the first 3 core tokens while still scoring against the FULL token set.
  if (accepted.length === 0 && tokens.length > 3) {
    try {
      const shortRes = await fetchEpornerSearchPage(
        tokens.slice(0, 3).join(' '),
        'most-popular',
        1,
        20,
      );
      items = dedupeItems([...items, ...shortRes.items]);
      accepted = evaluateCandidates(items);
    } catch {
      // Keep going to RedTube fallback.
    }
  }

  if (accepted.length === 0) {
    try {
      const rtRes = await fetchRedTubeSearchPage(fullQuery, 'most-popular', 1);
      items = dedupeItems([...items, ...rtRes.items]);
      accepted = evaluateCandidates(items);
    } catch {
      // Handled by empty checks below.
    }
  }

  if (items.length === 0) {
    throw new Error('No 18+ source carries this title.');
  }
  if (accepted.length === 0) {
    throw new Error('No 18+ source matches this title closely enough.');
  }

  let lastError: unknown = null;
  for (const candidate of accepted.slice(0, 3)) {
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
