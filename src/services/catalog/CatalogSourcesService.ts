/**
 * Catalog-site source lister + extractor.
 *
 * Listing is deliberately network-free: every provider becomes a stub whose
 * `extractUrl` is a synthetic search descriptor. Extraction then performs the
 * provider search, picks the best title/year match, and walks the shared
 * download-host chain (HubCloud/GDFlix/vcloud/PixelDrain/Driveseed/R2).
 *
 * That keeps `listSources` instant and lets the normal ranking/racing loop
 * decide which provider is worth the multi-hop resolution cost.
 */
import { CATALOG_USER_AGENT, CatalogCookieJar } from './http';
import { parseLanguages } from './text';
import {
  CATALOG_LISTED_PROVIDERS,
  getCatalogProvider,
  isCatalogExtractor,
  type CatalogExtractor,
  type CatalogProviderDef,
  type CatalogSearchHit,
  type CatalogSearchQuery,
} from './providers';
import { resolveCatalogBases, warmCatalogDomains, type CatalogProviderId } from './domains';
import {
  isDirectMediaUrl,
  rankMediaCandidates,
  resolveCatalogChain,
  type MediaCandidate,
} from './extractors';

export const CATALOG_SEARCH_ORIGIN = 'https://catalog.streamz';

export interface CatalogResolveRequest {
  title?: string;
  year?: string | number;
  mediaType: 'movie' | 'tv';
  season?: number;
  episode?: number;
}

/** Minimal structural source shape shared with StreamflixService. */
export interface CatalogSource {
  id: string;
  name: string;
  language?: string;
  quality?: string;
  resolution?: number;
  kind: 'hls' | 'file';
  uri: string;
  headers: Record<string, string>;
  subtitles: Array<{ label: string; file: string }>;
  extractor: CatalogExtractor;
  extractUrl?: string;
  skipDubProbe?: boolean;
  alternateSources?: CatalogSource[];
}

export const buildCatalogSearchUrl = (
  providerId: CatalogProviderId,
  query: CatalogSearchQuery,
): string => {
  const params = new URLSearchParams();
  params.set('title', query.title);
  if (query.year != null) params.set('year', String(query.year));
  params.set('type', query.mediaType);
  if (query.season != null) params.set('season', String(query.season));
  if (query.episode != null) params.set('episode', String(query.episode));
  return `${CATALOG_SEARCH_ORIGIN}/${providerId}?${params.toString()}`;
};

export const parseCatalogSearchUrl = (
  raw: string | undefined,
): { providerId: string; query: CatalogSearchQuery } | null => {
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.origin !== CATALOG_SEARCH_ORIGIN) return null;
  const providerId = parsed.pathname.replace(/^\/+|\/+$/g, '');
  const title = parsed.searchParams.get('title')?.trim() ?? '';
  if (!providerId || !title) return null;
  const yearRaw = parsed.searchParams.get('year');
  const yearNum = yearRaw ? Number.parseInt(yearRaw, 10) : NaN;
  const seasonRaw = parsed.searchParams.get('season');
  const episodeRaw = parsed.searchParams.get('episode');
  const season = seasonRaw != null ? Number.parseInt(seasonRaw, 10) : undefined;
  const episode = episodeRaw != null ? Number.parseInt(episodeRaw, 10) : undefined;
  const mediaType = parsed.searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  return {
    providerId,
    query: {
      title,
      year: Number.isFinite(yearNum) ? yearNum : undefined,
      mediaType,
      season: Number.isFinite(season) ? season : undefined,
      episode: Number.isFinite(episode) ? episode : undefined,
    },
  };
};

/**
 * Synchronous lister: one stub per LISTED provider (Batch 13C: nine
 * zero-yield providers delisted, see CATALOG_DELISTED_IDS) for any title
 * (and S/E for series). No network calls happen here.
 */
export const listCatalogSources = (
  req: CatalogResolveRequest,
): CatalogSource[] => {
  const title = req.title?.trim();
  if (!title) return [];
  if (req.mediaType === 'tv' && (req.season == null || req.episode == null)) {
    return [];
  }
  const yearNum =
    typeof req.year === 'number'
      ? req.year
      : req.year
        ? Number.parseInt(req.year, 10)
        : NaN;
  const query: CatalogSearchQuery = {
    title,
    year: Number.isFinite(yearNum) ? yearNum : undefined,
    mediaType: req.mediaType,
    season: req.mediaType === 'tv' ? req.season : undefined,
    episode: req.mediaType === 'tv' ? req.episode : undefined,
  };
  return CATALOG_LISTED_PROVIDERS.map((provider) => ({
    id: provider.id,
    name: provider.name,
    language: provider.language,
    kind: 'file' as const,
    uri: '',
    headers: {},
    subtitles: [],
    extractor: provider.id as CatalogExtractor,
    extractUrl: buildCatalogSearchUrl(provider.id, query),
    skipDubProbe: true,
  }));
};

const isHlsUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return /\.m3u8$/i.test(parsed.pathname);
  } catch {
    return /\.m3u8(?:$|[?#])/i.test(url);
  }
};

const buildResolvedSource = (
  base: CatalogSource,
  provider: CatalogProviderDef,
  candidate: MediaCandidate,
  index: number,
  fallbackLanguage: string,
): CatalogSource => {
  const quality = candidate.quality;
  const size = candidate.size;
  const suffix = `${quality ? ` · ${quality}` : ''}${size ? ` · ${size}` : ''}`;
  const headers: Record<string, string> = {
    'User-Agent': CATALOG_USER_AGENT,
    ...(candidate.headers ?? {}),
  };
  return {
    id: index === 0 ? base.id : `${base.id}-alt${index}`,
    name: `${provider.name}${suffix}`,
    language: candidate.language ?? fallbackLanguage,
    quality,
    resolution: candidate.resolution,
    kind: isHlsUrl(candidate.url) ? 'hls' : 'file',
    uri: candidate.url,
    headers,
    subtitles: [],
    extractor: base.extractor,
    skipDubProbe: true,
  };
};

const searchProvider = async (
  provider: CatalogProviderDef,
  query: CatalogSearchQuery,
  signal?: AbortSignal,
): Promise<{ hit: CatalogSearchHit; base: string } | null> => {
  const bases = await resolveCatalogBases(provider.id, signal);
  for (const base of bases) {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    const hits = await provider.search(base, query, signal);
    if (hits.length) return { hit: hits[0], base };
  }
  return null;
};

/**
 * Resolve one catalog stub into a playable direct URL plus sibling quality/host
 * candidates (alternateSources). Returns null when the title is not on the
 * site or no chain yields a direct media URL.
 */
export const extractCatalogSource = async (
  source: CatalogSource,
  signal?: AbortSignal,
): Promise<CatalogSource | null> => {
  if (!isCatalogExtractor(source.extractor)) return null;
  const parsed = parseCatalogSearchUrl(source.extractUrl);
  if (!parsed) return null;
  const provider = getCatalogProvider(source.extractor);
  if (!provider) return null;
  const query: CatalogSearchQuery = {
    ...parsed.query,
    title: parsed.query.title,
    mediaType: parsed.query.mediaType,
  };

  const found = await searchProvider(provider, query, signal);
  if (!found || found.hit.score < 35) return null;

  const hit = found.hit;
  const language = parseLanguages(hit.title) ?? provider.language;
  const candidates = await resolveCatalogChain(hit.url, {
    signal,
    jar: new CatalogCookieJar(),
    language,
    season: query.mediaType === 'tv' ? query.season : undefined,
    episode: query.mediaType === 'tv' ? query.episode : undefined,
    timeoutMs: 3500,
  });
  const ranked = rankMediaCandidates(candidates)
    .filter((candidate) => isDirectMediaUrl(candidate.url))
    .slice(0, 8);
  if (!ranked.length) return null;

  const [primary, ...rest] = ranked;
  const primarySource = buildResolvedSource(source, provider, primary, 0, language);
  if (!rest.length) return primarySource;
  return {
    ...primarySource,
    alternateSources: rest.map((candidate, index) =>
      buildResolvedSource(source, provider, candidate, index + 1, language),
    ),
  };
};

export const CatalogSourcesService = {
  listSources: listCatalogSources,
  extractSource: extractCatalogSource,
  buildSearchUrl: buildCatalogSearchUrl,
  parseSearchUrl: parseCatalogSearchUrl,
  warmDomains: warmCatalogDomains,
  isCatalogExtractor,
};

export { isCatalogExtractor, warmCatalogDomains };
export type { CatalogProviderId };
