/**
 * Runtime domain resolution for the catalog providers.
 *
 * These sites rotate domains every few weeks. Instead of baking one host into
 * the app, the registry pulls the shared `domains.json` list (cached) and
 * merges it over known-good fallbacks, so a mirror change needs no app update.
 */
import { catalogFetchJson } from './http';

export type CatalogProviderId =
  | 'hdhub4u'
  | 'khdhub'
  | 'moviesdrive'
  | 'movies4u'
  | 'zinkmovies'
  | 'vegamovies'
  | 'uhdmovies'
  | 'moviesmod'
  | 'hindmoviez'
  | 'hdmovie2'
  | 'katmovieshd'
  | 'filmyfly'
  | 'skymovieshd'
  | 'rogmovies';

export interface CatalogDomainEntry {
  /** Fallback base URL (no trailing slash) used when the live list is unavailable. */
  fallback: string;
  /** Additional known mirrors tried in order if the primary has no results. */
  alternates?: string[];
  /** Keys in domains.json (matched case-insensitively). */
  keys: string[];
}

export const CATALOG_DOMAINS_URL =
  'https://raw.githubusercontent.com/phisher98/TVVVV/refs/heads/main/domains.json';

export const CATALOG_DOMAIN_ENTRIES: Record<CatalogProviderId, CatalogDomainEntry> = {
  hdhub4u: { fallback: 'https://new18.hdhub4u.cl', keys: ['HDHUB4u', 'hdhub4u'] },
  khdhub: { fallback: 'https://4khdhub.lol', alternates: ['https://4khdhub.one'], keys: ['4khdhub'] },
  moviesdrive: { fallback: 'https://new6.moviesdrive.cyou', keys: ['moviesdrive'] },
  movies4u: { fallback: 'https://new11.movies4u.garden', keys: ['movies4u'] },
  zinkmovies: { fallback: 'https://new3.zinkmovies.casa', keys: ['zinkmovies'] },
  vegamovies: { fallback: 'https://vegamoviez.cv', keys: ['vegamovies'] },
  uhdmovies: {
    fallback: 'https://uhdmovies.forum',
    alternates: ['https://uhdmovies.my', 'https://uhdmovies.ceo'],
    keys: ['UHDMovies', 'uhdmovies'],
  },
  moviesmod: {
    fallback: 'https://moviesmod.free',
    alternates: ['https://moviesmod.ceo', 'https://moviesmod.army'],
    keys: ['moviesmod'],
  },
  hindmoviez: { fallback: 'https://v5.hindmovie.im', keys: ['hindmoviez'] },
  hdmovie2: { fallback: 'https://hdmovie2a.world', keys: ['hdmovie2'] },
  katmovieshd: { fallback: 'https://katmoviehd.lol', keys: ['kat'] },
  filmyfly: { fallback: 'https://filmyfly.haus', keys: ['filmyfly'] },
  skymovieshd: { fallback: 'https://new6.skymovieshd.clinic', keys: ['skymovieshd'] },
  rogmovies: {
    fallback: 'https://rogmovies.hair',
    alternates: ['https://rogmovies.boats'],
    keys: ['rogmovies'],
  },
};

const DOMAIN_CACHE_TTL_MS = 30 * 60 * 1000;

let cachedDomains: Record<string, string> | null = null;
let cachedAt = 0;
let inFlight: Promise<Record<string, string>> | null = null;

const normalizeBase = (value: string): string => {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withScheme.replace(/\/+$/, '');
};

/** Parse the live domain JSON, tolerating both `{key: url}` and `{key: {url}}`. */
export const parseDomainList = (raw: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const url =
      typeof value === 'string'
        ? value
        : value && typeof value === 'object' && typeof (value as { url?: unknown }).url === 'string'
          ? (value as { url: string }).url
          : '';
    const base = normalizeBase(url);
    if (base) out[key.toLowerCase()] = base;
  }
  return out;
};

const loadDomainList = async (
  signal?: AbortSignal,
): Promise<Record<string, string>> => {
  const now = Date.now();
  if (cachedDomains && now - cachedAt < DOMAIN_CACHE_TTL_MS) return cachedDomains;
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const raw = await catalogFetchJson<unknown>(CATALOG_DOMAINS_URL, {
      timeoutMs: 3500,
      signal,
    });
    const parsed = raw ? parseDomainList(raw) : {};
    if (Object.keys(parsed).length) {
      cachedDomains = parsed;
      cachedAt = Date.now();
    }
    return cachedDomains ?? {};
  })();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
};

/**
 * Base URLs for a provider, live domain first, then known mirrors/fallbacks.
 * Never throws: a dead domain list just leaves the baked-in fallback.
 */
export const resolveCatalogBases = async (
  providerId: CatalogProviderId,
  signal?: AbortSignal,
): Promise<string[]> => {
  const entry = CATALOG_DOMAIN_ENTRIES[providerId];
  if (!entry) return [];
  let live: Record<string, string> = {};
  try {
    live = await loadDomainList(signal);
  } catch {
    live = {};
  }
  const found: string[] = [];
  for (const key of entry.keys) {
    const hit = live[key.toLowerCase()];
    if (hit) found.push(hit);
  }
  const all = [...found, entry.fallback, ...(entry.alternates ?? [])]
    .map(normalizeBase)
    .filter(Boolean);
  return Array.from(new Set(all));
};

export const warmCatalogDomains = async (signal?: AbortSignal): Promise<void> => {
  try {
    await loadDomainList(signal);
  } catch {
    // Best-effort cache warm; extractors fall back to baked-in hosts.
  }
};

export const resetCatalogDomainCache = (): void => {
  cachedDomains = null;
  cachedAt = 0;
  inFlight = null;
};
