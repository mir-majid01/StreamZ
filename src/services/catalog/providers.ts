/**
 * Provider registry for the catalog sources.
 *
 * Each provider knows how to search its own site and how to score a search
 * hit against the requested title. Everything after the movie page is shared
 * in `extractors.ts`, because these sites converge on the same handful of
 * download hosts (HubCloud, GDFlix, vcloud, PixelDrain, Driveseed, R2).
 */
import {
  CATALOG_USER_AGENT,
  CatalogCookieJar,
  catalogFetchJson,
  catalogFetchText,
  resolveUrl,
} from './http';
import {
  decodeEntities,
  extractAnchors,
  extractYear,
  normalizeTitle,
  parseLanguages,
  parseResolution,
  primaryTitle,
  qualityLabelFor,
  titleMatchScore,
} from './text';
import type { CatalogProviderId } from './domains';

export interface CatalogSearchQuery {
  title: string;
  year?: number;
  mediaType: 'movie' | 'tv';
  season?: number;
  episode?: number;
}

export interface CatalogSearchHit {
  title: string;
  url: string;
  score: number;
  year?: number;
  language?: string;
  quality?: string;
  resolution?: number;
}

export interface CatalogProviderDef {
  id: CatalogProviderId;
  name: string;
  language: string;
  /** Structural prior (0..50) consumed by sourceRanking's EXTRACTOR_PRIORS. */
  prior: number;
  reason: string;
  search: (
    base: string,
    query: CatalogSearchQuery,
    signal?: AbortSignal,
  ) => Promise<CatalogSearchHit[]>;
}

const SEARCH_TIMEOUT_MS = 3200;

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

const slugOf = (url: string): string => {
  try {
    const path = new URL(url).pathname;
    const segments = path.split('/').filter(Boolean);
    const last = segments[segments.length - 1] ?? '';
    return decodeURIComponent(last)
      .replace(/\.(?:html?|php)$/i, '')
      .replace(/[-_]+/g, ' ');
  } catch {
    return '';
  }
};

const seasonTokenRe = (season: number): RegExp =>
  new RegExp(`\\b(?:season\\s*0?${season}|s0?${season}(?:\\b|e))`, 'i');

export const scoreCatalogHit = (
  query: CatalogSearchQuery,
  candidateTitle: string,
  candidateUrl: string,
): number => {
  const wantedTitle = query.title.trim();
  if (!wantedTitle) return 0;
  const wantedYear = query.mediaType === 'movie' ? query.year : undefined;
  const slug = slugOf(candidateUrl);
  const combined = `${candidateTitle} ${slug}`;
  const candidateYear = extractYear(combined);
  if (wantedYear != null && candidateYear != null && candidateYear !== wantedYear) {
    return 0;
  }

  const wantedNorm = normalizeTitle(wantedTitle);
  const wantedTokens = wantedNorm.split(' ').filter(Boolean);
  if (!wantedTokens.length) return 0;
  const candidateTokens = new Set(
    normalizeTitle(combined)
      .split(' ')
      .filter(Boolean),
  );
  if (!candidateTokens.size) return 0;

  const hitCount = wantedTokens.filter((token) => candidateTokens.has(token)).length;
  /**
   * TV pages name the show plus its episode marker ("Up S01E01", "Up Season 1"). For a TV
   * query the marker is not part of the title's identity, so the exact-match comparison
   * strips it; without this, "Up" vs "Up S01E01" would fail the exact check and fall into
   * the fuzzy rules the single-token guard below rightly refuses.
   */
  const stripEpisodeMarkers = (value: string): string =>
    value
      .replace(/\bs\d{1,2}\s*[-._ ]?e\d{1,3}\b/gi, ' ')
      .replace(/\bseason\s*\d+\b/gi, ' ')
      .replace(/\bepisode\s*\d+\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const titleKeys = (text: string): string[] => {
    const base = normalizeTitle(primaryTitle(text));
    return query.mediaType === 'tv' && base !== wantedNorm
      ? [base, stripEpisodeMarkers(base)]
      : [base];
  };
  let score = 0;
  if (hitCount === wantedTokens.length) {
    const yearBonus = wantedYear != null && candidateYear != null ? 10 : 0;
    const exactTitle = titleKeys(candidateTitle).includes(wantedNorm);
    const exactSlug = titleKeys(slug).includes(wantedNorm);
    // A single-token wanted title must match exactly (episode markers aside): with no
    // year to cross-check (the TV path carries none), a token hit inside a longer title
    // ("Up" in "Up in the Air S01E01") would rank as a strong match and extract the
    // wrong title. Multi-token titles keep the token rule — every wanted token must
    // appear, in either order.
    if (wantedTokens.length > 1 || exactTitle || exactSlug) {
      score = exactTitle || exactSlug ? 95 + yearBonus : 82 + yearBonus;
      // Prefer an exact full-title match over a token match.
      if (exactTitle) score += 5;
    }
  }
  score = Math.max(
    score,
    titleMatchScore(wantedTitle, wantedYear, candidateTitle),
    titleMatchScore(wantedTitle, wantedYear, slug),
  );
  if (score <= 0) return 0;
  if (query.mediaType === 'tv' && query.season != null) {
    if (seasonTokenRe(query.season).test(combined)) score += 5;
  }
  return Math.min(100, score);
};

const hitFrom = (
  query: CatalogSearchQuery,
  rawTitle: string,
  rawUrl: string,
  base: string,
): CatalogSearchHit | null => {
  const url = resolveUrl(decodeEntities(rawUrl), base);
  if (!/^https?:\/\//i.test(url)) return null;
  const title = decodeEntities(rawTitle).replace(/\s+/g, ' ').trim();
  const score = scoreCatalogHit(query, title, url);
  if (score <= 0) return null;
  const resolution = parseResolution(`${title} ${slugOf(url)}`);
  return {
    title,
    url,
    score,
    year: extractYear(`${title} ${slugOf(url)}`),
    language: parseLanguages(title),
    quality: qualityLabelFor(resolution, title),
    resolution,
  };
};

const sortHits = (hits: CatalogSearchHit[]): CatalogSearchHit[] => {
  const byUrl = new Map<string, CatalogSearchHit>();
  for (const hit of hits) {
    const prev = byUrl.get(hit.url);
    if (!prev || hit.score > prev.score) byUrl.set(hit.url, hit);
  }
  return Array.from(byUrl.values()).sort((a, b) => b.score - a.score);
};

// ---------------------------------------------------------------------------
// HTML search
// ---------------------------------------------------------------------------

const NAV_PATH_RE =
  /\/(?:category|tag|genre|quality|page|author|search|feed|wp-json|wp-content|wp-includes|how-to(?:-download)?|dmca|contact|privacy|about|request|login|signup|register|movies?|tv|series|web-series)\/?(?:$|\?)/i;

const GENERIC_ANCHOR_TEXT_RE =
  /^(?:movie|movies|download|download now|download links?|web-dl|webrip|bluray|blu-ray|hdtc|hdrip|watch|watch online|play|free download|click here|\d{3,4}p)$/i;

export const parseSearchHitsFromHtml = (
  html: string,
  pageUrl: string,
  query: CatalogSearchQuery,
): CatalogSearchHit[] => {
  const pageHost = (() => {
    try {
      return new URL(pageUrl).host.toLowerCase().replace(/^www\./, '');
    } catch {
      return '';
    }
  })();
  const hits: CatalogSearchHit[] = [];
  for (const anchor of extractAnchors(html, 80)) {
    const href = anchor.href.trim();
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) continue;
    const url = resolveUrl(href, pageUrl);
    if (!/^https?:\/\//i.test(url)) continue;
    if (url.includes('?')) {
      // Query-string links on these sites are search/filter endpoints, not posts.
      if (/[?&](?:s|search|q|paged|page)=/i.test(url)) continue;
    }
    const urlHost = (() => {
      try {
        return new URL(url).host.toLowerCase().replace(/^www\./, '');
      } catch {
        return '';
      }
    })();
    if (pageHost && urlHost !== pageHost) continue;
    let path = '';
    try {
      path = new URL(url).pathname;
    } catch {
      continue;
    }
    if (path === '/' || path.length < 2) continue;
    if (NAV_PATH_RE.test(path)) continue;
    if (/\.(?:css|js|png|jpe?g|gif|svg|ico|webp|xml|txt|apk)$/i.test(path)) continue;

    const anchorText = anchor.text || anchor.title;
    const title =
      anchorText && anchorText.length >= 3 && !GENERIC_ANCHOR_TEXT_RE.test(anchorText)
        ? anchorText
        : slugOf(url);
    const hit = hitFrom(query, title, url, pageUrl);
    if (hit) hits.push(hit);
  }
  return sortHits(hits).slice(0, 12);
};

const fetchSearchHtml = async (
  url: string,
  base: string,
  signal?: AbortSignal,
): Promise<{ html: string; url: string } | null> => {
  const res = await catalogFetchText(
    url,
    {
      headers: {
        'User-Agent': CATALOG_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        Referer: `${base}/`,
      },
      timeoutMs: SEARCH_TIMEOUT_MS,
      signal,
    },
    new CatalogCookieJar(),
  );
  if (!res?.ok) return null;
  if (/<title>\s*Just a moment\.\.\./i.test(res.text)) return null;
  return { html: res.text, url: res.finalUrl || url };
};

const htmlSearch = (
  pathTemplate: (query: CatalogSearchQuery) => string,
) => async (
  base: string,
  query: CatalogSearchQuery,
  signal?: AbortSignal,
): Promise<CatalogSearchHit[]> => {
  const url = `${base}${pathTemplate(query)}`;
  const res = await fetchSearchHtml(url, base, signal);
  if (!res) return [];
  return parseSearchHitsFromHtml(res.html, res.url, query);
};

// ---------------------------------------------------------------------------
// JSON search adapters
// ---------------------------------------------------------------------------

interface TypesenseHit {
  document?: {
    post_title?: string;
    permalink?: string;
    post_type?: string;
  };
}

interface TypesenseResponse {
  hits?: TypesenseHit[];
}

const jsonHitsToResults = (
  rawHits: Array<{ title?: string; permalink?: string }>,
  base: string,
  query: CatalogSearchQuery,
): CatalogSearchHit[] => {
  const hits: CatalogSearchHit[] = [];
  for (const raw of rawHits) {
    if (!raw?.title || !raw?.permalink) continue;
    const hit = hitFrom(query, raw.title, raw.permalink, base);
    if (hit) hits.push(hit);
  }
  return sortHits(hits).slice(0, 12);
};

const typesenseSearch = (
  pathTemplate: (query: CatalogSearchQuery) => string,
) => async (
  base: string,
  query: CatalogSearchQuery,
  signal?: AbortSignal,
): Promise<CatalogSearchHit[]> => {
  const url = `${base}${pathTemplate(query)}`;
  const data = await catalogFetchJson<TypesenseResponse>(
    url,
    {
      headers: {
        'User-Agent': CATALOG_USER_AGENT,
        Accept: 'application/json, text/plain, */*',
        Referer: `${base}/`,
      },
      timeoutMs: SEARCH_TIMEOUT_MS,
      signal,
    },
    new CatalogCookieJar(),
  );
  const rawHits = (data?.hits ?? []).map((hit) => ({
    title: hit.document?.post_title,
    permalink: hit.document?.permalink,
  }));
  return jsonHitsToResults(rawHits, base, query);
};

const movies4uSearch: CatalogProviderDef['search'] = async (base, query, signal) => {
  const url = `${base}/lookup.php?q=${encodeURIComponent(query.title)}&page=1&per_page=30`;
  const data = await catalogFetchJson<{
    hits?: Array<{ post_title?: string; permalink?: string }>;
  }>(
    url,
    {
      headers: {
        'User-Agent': CATALOG_USER_AGENT,
        Accept: 'application/json, text/plain, */*',
        Referer: `${base}/find-movie/`,
      },
      timeoutMs: SEARCH_TIMEOUT_MS,
      signal,
    },
    new CatalogCookieJar(),
  );
  const rawHits = (data?.hits ?? []).map((hit) => ({
    title: hit.post_title,
    permalink: hit.permalink,
  }));
  return jsonHitsToResults(rawHits, base, query);
};

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export const CATALOG_PROVIDERS: readonly CatalogProviderDef[] = [
  {
    id: 'hdhub4u',
    name: 'HDHub4u',
    language: 'Hindi',
    prior: 50,
    reason: 'large dual-audio catalogue; movie pages expose direct HubCloud/R2 links with fast signed CDN mirrors',
    search: htmlSearch((q) => `/search/${encodeURIComponent(q.title)}/`),
  },
  {
    id: 'khdhub',
    name: '4KHDHub',
    language: 'Hindi',
    prior: 49,
    reason: '4K HDR/DV catalogue; redirect pages decode to HubCloud archives with fast R2 mirrors',
    search: htmlSearch((q) => `/?s=${encodeURIComponent(q.title)}`),
  },
  {
    id: 'moviesdrive',
    name: 'MoviesDrive',
    language: 'Hindi',
    prior: 48,
    reason: 'Typesense search plus direct mdrive archive pages linking straight to HubCloud',
    search: typesenseSearch(
      (q) => `/search.php?q=${encodeURIComponent(q.title)}&page=1`,
    ),
  },
  {
    id: 'movies4u',
    name: 'Movies4u',
    language: 'Hindi',
    prior: 47,
    reason: 'JSON lookup search and intermediate pages exposing HubCloud + GDFlix mirrors',
    search: movies4uSearch,
  },
  {
    id: 'zinkmovies',
    name: 'ZinkMovies',
    language: 'Hindi',
    prior: 46,
    reason: 'quality-labelled file-dl pages that resolve to HubCloud with R2 direct links',
    search: htmlSearch((q) => `/?s=${encodeURIComponent(q.title)}`),
  },
  {
    id: 'vegamovies',
    name: 'Vegamovies',
    language: 'Hindi',
    prior: 45,
    reason: 'Typesense search plus NexDrive/vcloud pages exposing signed R2 and PixelDrain files',
    search: typesenseSearch(
      (q) => `/ts-search.php?q=${encodeURIComponent(q.title)}&page=1`,
    ),
  },
  {
    id: 'uhdmovies',
    name: 'UHDMovies',
    language: 'Hindi',
    prior: 44,
    reason: '4K/1080p dual-audio catalogue with HubCloud/Driveseed links behind landing forms',
    search: htmlSearch((q) => `/?s=${encodeURIComponent(q.title)}`),
  },
  {
    id: 'moviesmod',
    name: 'MoviesMod',
    language: 'Hindi',
    prior: 43,
    reason: 'episode/season archives with HubCloud and Driveseed instant/resume extraction',
    search: htmlSearch((q) => {
      const term =
        q.mediaType === 'tv' && q.season != null
          ? `${q.title} ${q.season}`
          : q.title;
      return `/search/${encodeURIComponent(term)}`;
    }),
  },
  {
    id: 'hindmoviez',
    name: 'HindMoviez',
    language: 'Hindi',
    prior: 42,
    reason: 'dual-audio catalogue with intermediate pages leading to GDirect/HCloud mirrors',
    search: htmlSearch((q) => `/?s=${encodeURIComponent(q.title)}`),
  },
  {
    id: 'hdmovie2',
    name: 'HDMovie2',
    language: 'Hindi',
    prior: 41,
    reason: 'movie pages linking to GDFlix/GDTot pages with direct R2/worker links',
    search: htmlSearch((q) => `/?s=${encodeURIComponent(q.title)}`),
  },
  {
    id: 'rogmovies',
    name: 'RogMovies',
    language: 'Hindi',
    prior: 38,
    reason: 'secondary catalogue mirror; link quality varies more than the primary providers',
    search: htmlSearch((q) => `/?s=${encodeURIComponent(q.title)}`),
  },
  {
    id: 'katmovieshd',
    name: 'KatMoviesHD',
    language: 'Hindi',
    prior: 36,
    reason: 'legacy mirror; domain frequently rotates so extraction succeeds less reliably',
    search: htmlSearch((q) => `/?s=${encodeURIComponent(q.title)}`),
  },
  {
    id: 'filmyfly',
    name: 'FilmyFly',
    language: 'Hindi',
    prior: 34,
    reason: 'legacy mirror; search endpoint is intermittently parked, kept below primary sources',
    search: htmlSearch((q) => `/?s=${encodeURIComponent(q.title)}`),
  },
  {
    id: 'skymovieshd',
    name: 'SkymoviesHD',
    language: 'Hindi',
    prior: 33,
    reason: 'legacy mirror; search endpoint is intermittent, kept as a low-priority fallback',
    search: htmlSearch((q) => `/search.php?search=${encodeURIComponent(q.title)}`),
  },
];

export const CATALOG_PROVIDER_IDS: readonly CatalogProviderId[] = CATALOG_PROVIDERS.map(
  (provider) => provider.id,
);

/**
 * Batch 13C delist (sweep-b12, 2026-12-22, 3 runs / 16 titles): these nine
 * providers answered `empty_sources`/`negative_cache` on every title they
 * were listed for and produced zero probe-ok candidates in any run. A stub
 * with no observed yield is not a fallback, it is wave/deadline tax, so
 * they are no longer listed. Registry entries, extractor ids and priors
 * stay so a legacy/explicit stub still resolves and re-listing is a
 * one-line canary change here. The five providers with probe-ok yield
 * (hdhub4u, khdhub, moviesdrive, movies4u, vegamovies) remain listed as
 * the capped fallback wave.
 */
export const CATALOG_DELISTED_IDS: ReadonlySet<CatalogProviderId> = new Set([
  'zinkmovies',
  'uhdmovies',
  'moviesmod',
  'hindmoviez',
  'hdmovie2',
  'rogmovies',
  'katmovieshd',
  'filmyfly',
  'skymovieshd',
]);

/** Providers actually listed as stubs for a title (delisted excluded). */
export const CATALOG_LISTED_PROVIDERS: readonly CatalogProviderDef[] =
  CATALOG_PROVIDERS.filter((provider) => !CATALOG_DELISTED_IDS.has(provider.id));

export const CATALOG_EXTRACTOR_IDS = [
  'hdhub4u',
  'khdhub',
  'moviesdrive',
  'movies4u',
  'zinkmovies',
  'vegamovies',
  'uhdmovies',
  'moviesmod',
  'hindmoviez',
  'hdmovie2',
  'rogmovies',
  'katmovieshd',
  'filmyfly',
  'skymovieshd',
] as const;

export type CatalogExtractor = (typeof CATALOG_EXTRACTOR_IDS)[number];

export const CATALOG_EXTRACTOR_SET: ReadonlySet<string> = new Set(CATALOG_EXTRACTOR_IDS);

export const isCatalogExtractor = (extractor: string): extractor is CatalogExtractor =>
  CATALOG_EXTRACTOR_SET.has(extractor);

export const getCatalogProvider = (
  id: string,
): CatalogProviderDef | undefined =>
  CATALOG_PROVIDERS.find((provider) => provider.id === id);

export const CATALOG_PRIORS: Record<string, { points: number; reason: string }> =
  Object.fromEntries(
    CATALOG_PROVIDERS.map((provider) => [
      provider.id,
      { points: provider.prior, reason: provider.reason },
    ]),
  );
