import {
  ACTIVE_STREAMING_PROVIDERS,
  getProviderById,
  type ProviderFilterCategory,
  type StreamingProvider,
  type StreamingProviderId,
} from '@/src/config/streamingProviders';
import type {
  ContentProviderLink,
  MediaItem,
  ProviderAvailabilityKind,
  TitleWatchProvidersResponse,
  WatchProviderEntry,
} from '@/src/types';

export interface ResolvedProvider {
  provider: StreamingProvider;
  /** Region-resolved TMDB provider_id (undefined if absent in TMDB watch-provider list). */
  tmdbProviderId?: number;
  /** Active TMDB watch_region used for discovery queries. */
  queryRegion: string;
  /** True when matched against live TMDB `/watch/providers` data. */
  tmdbVerified: boolean;
  /** Official TMDB provider logo URL when returned by `/watch/providers`. */
  tmdbLogoUrl?: string;
  /** Official display name returned by TMDB for the matched region. */
  tmdbName?: string;
}

export interface ProviderOverviewSection {
  id: 'trending' | 'movies' | 'tv' | 'more';
  title: string;
  items: MediaItem[];
}

export interface ProviderOverviewData {
  featured: MediaItem | null;
  sections: ProviderOverviewSection[];
}

const TMDB_LOGO_BASE = 'https://image.tmdb.org/t/p/w185';

export const normalizeProviderName = (value: string): string =>
  value
    .toLowerCase()
    .replace(/\+/g, ' plus ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const isSafeHttpsUrl = (raw: string | null | undefined): raw is string => {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
};

const matchesProviderAlias = (
  entryName: string,
  provider: StreamingProvider,
): boolean => {
  const normalized = normalizeProviderName(entryName);
  if (!normalized) return false;
  const normalizedAliases = provider.tmdbAliases.map(normalizeProviderName);
  if (normalizedAliases.includes(normalized)) return true;
  if (normalized === normalizeProviderName(provider.name)) return true;
  return false;
};

/**
 * Finds the matching TMDB watch-provider record for a registry entry using
 * normalized alias matching first, then known baseline IDs.
 */
export const findMatchingTmdbEntry = (
  provider: StreamingProvider,
  entries: readonly WatchProviderEntry[],
): WatchProviderEntry | undefined => {
  for (const entry of entries) {
    if (matchesProviderAlias(entry.provider_name, provider)) return entry;
  }
  if (provider.fallbackTmdbIds.length > 0) {
    for (const fallbackId of provider.fallbackTmdbIds) {
      const hit = entries.find((entry) => entry.provider_id === fallbackId);
      if (hit) return hit;
    }
  }
  return undefined;
};

/**
 * Matches an arbitrary TMDB watch-provider entry back to a known StreamZ
 * registry provider, if one exists.
 */
export const matchRegistryProviderForTmdbEntry = (
  entry: WatchProviderEntry,
  providers: readonly StreamingProvider[] = ACTIVE_STREAMING_PROVIDERS,
): StreamingProvider | undefined => {
  const videoProviders = providers.filter((p) => p.supportsVideoCatalog);
  const byAlias = videoProviders.find((p) =>
    matchesProviderAlias(entry.provider_name, p),
  );
  if (byAlias) return byAlias;
  return videoProviders.find((p) =>
    p.fallbackTmdbIds.includes(entry.provider_id),
  );
};

export const resolveProviderForRegion = (
  provider: StreamingProvider,
  userRegion: string,
  primaryEntries: readonly WatchProviderEntry[],
  fallbackEntries: readonly WatchProviderEntry[] = [],
  fallbackRegion = 'IN',
): ResolvedProvider => {
  if (!provider.supportsVideoCatalog) {
    return {
      provider,
      queryRegion: userRegion,
      tmdbVerified: false,
    };
  }

  const primaryHit = findMatchingTmdbEntry(provider, primaryEntries);
  if (primaryHit) {
    return {
      provider,
      tmdbProviderId: primaryHit.provider_id,
      queryRegion: userRegion,
      tmdbVerified: true,
      tmdbLogoUrl: primaryHit.logo_path
        ? `${TMDB_LOGO_BASE}${primaryHit.logo_path}`
        : undefined,
      tmdbName: primaryHit.provider_name,
    };
  }

  if (fallbackEntries.length > 0) {
    const fallbackHit = findMatchingTmdbEntry(provider, fallbackEntries);
    if (fallbackHit) {
      return {
        provider,
        tmdbProviderId: fallbackHit.provider_id,
        queryRegion: fallbackRegion,
        tmdbVerified: true,
        tmdbLogoUrl: fallbackHit.logo_path
          ? `${TMDB_LOGO_BASE}${fallbackHit.logo_path}`
          : undefined,
        tmdbName: fallbackHit.provider_name,
      };
    }
  }

  return {
    provider,
    tmdbProviderId: provider.fallbackTmdbIds[0],
    queryRegion: provider.defaultRegion ?? userRegion,
    tmdbVerified: false,
  };
};

/** Case-insensitive partial search + category filtering for Explore Platforms. */
export const filterProviders = (
  providers: readonly StreamingProvider[],
  options: { query?: string; category?: ProviderFilterCategory },
): StreamingProvider[] => {
  const category = options.category ?? 'all';
  const q = (options.query ?? '').trim().toLowerCase();

  return providers.filter((p) => {
    if (!p.active) return false;
    if (category !== 'all' && p.category !== category) return false;
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.shortName.toLowerCase().includes(q) ||
      p.categoryLabel.toLowerCase().includes(q) ||
      p.tmdbAliases.some((a) => a.toLowerCase().includes(q))
    );
  });
};

import type { ProviderBadgeInfo } from '@/src/components/providers/ProviderBadge';

/**
 * Tags discovered catalogue items with a platform association. Callers whose
 * region resolution fell back without dynamic `/watch/providers` confirmation
 * can pass `verified: false` so unverified associations are surfaced honestly.
 */
export const tagItemsWithProvider = (
  items: readonly MediaItem[],
  providerId: StreamingProviderId,
  region: string,
  tmdbProviderId?: number,
  options?: { verified?: boolean; availability?: ProviderAvailabilityKind },
): MediaItem[] => {
  const provider = getProviderById(providerId);
  if (!provider) return [...items];

  const verified = options?.verified ?? true;
  const availability: ProviderAvailabilityKind =
    options?.availability ?? (verified ? 'external' : 'unverified');

  const link: ContentProviderLink = {
    providerId,
    availability,
    verified,
    tmdbProviderId,
    tmdbProviderName: provider.name,
    externalUrl: provider.externalUrl,
    region,
  };

  return items.map((item) => {
    const existing = item.providers ?? [];
    if (existing.some((p) => p.providerId === providerId)) return item;
    return {
      ...item,
      providers: [...existing, link],
    };
  });
};

/**
 * Resolves the subtle corner badge metadata for a `MediaItem` card, combining
 * an explicit row-level badge with any multi-provider links attached to the item.
 */
export const primaryBadgeForItem = (
  item: Pick<MediaItem, 'providers'>,
  explicitBadge?: ProviderBadgeInfo,
): ProviderBadgeInfo | undefined => {
  const verifiedLinks = (item.providers ?? []).filter((p) => p.verified);
  if (explicitBadge) {
    const extras = verifiedLinks.filter((p) => p.providerId !== explicitBadge.providerId).length;
    return extras > 0 && !explicitBadge.extraCount
      ? { ...explicitBadge, extraCount: extras }
      : explicitBadge;
  }
  const primary = verifiedLinks[0];
  if (!primary) return undefined;
  const reg = getProviderById(primary.providerId);
  return {
    providerId: primary.providerId,
    name: reg?.shortName ?? primary.tmdbProviderName ?? primary.providerId,
    isSquareIcon: reg?.isSquareIcon,
    logoUrl: primary.logoUrl,
    extraCount: verifiedLinks.length > 1 ? verifiedLinks.length - 1 : undefined,
  };
};

/**
 * Maps TMDB `/{media}/{id}/watch/providers` into verified, deduplicated
 * `ContentProviderLink[]` records (flatrate first, then free/ads).
 * Only returns verified external platform availability — never invents data.
 */
export const buildTitleProviderLinks = (
  response: TitleWatchProvidersResponse | null | undefined,
  preferredRegion: string,
  fallbackRegions: readonly string[] = ['IN', 'US'],
): ContentProviderLink[] => {
  const byRegion = response?.results;
  if (!byRegion) return [];

  const regionsToTry = [
    preferredRegion,
    ...fallbackRegions.filter((r) => r !== preferredRegion),
  ];

  const chosenRegion = regionsToTry.find((code) => {
    const bucket = byRegion[code];
    return Boolean(
      bucket &&
        ((bucket.flatrate?.length ?? 0) > 0 ||
          (bucket.free?.length ?? 0) > 0 ||
          (bucket.ads?.length ?? 0) > 0),
    );
  });

  if (!chosenRegion) return [];
  const bucket = byRegion[chosenRegion];
  const entries = [
    ...(bucket.flatrate ?? []),
    ...(bucket.free ?? []),
    ...(bucket.ads ?? []),
  ];

  const seen = new Set<string>();
  const links: ContentProviderLink[] = [];
  const regionPageUrl = isSafeHttpsUrl(bucket.link) ? bucket.link : undefined;
  for (const entry of entries) {
    const matched = matchRegistryProviderForTmdbEntry(entry);
    const id = matched?.id ?? `tmdb_${entry.provider_id}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const safeLogo =
      typeof entry.logo_path === 'string' && entry.logo_path.startsWith('/')
        ? `${TMDB_LOGO_BASE}${entry.logo_path}`
        : undefined;

    links.push({
      providerId: id,
      availability: 'external',
      verified: true,
      tmdbProviderId: entry.provider_id,
      tmdbProviderName: matched?.name ?? entry.provider_name,
      logoUrl: safeLogo,
      externalUrl: matched?.externalUrl ?? regionPageUrl,
      region: chosenRegion,
    });
  }

  return links;
};

export const formatAvailabilityLabel = (
  availability: ProviderAvailabilityKind,
  verified: boolean,
): string => {
  if (!verified || availability === 'unverified') return 'Unverified availability';
  if (availability === 'in_app') return 'Available in StreamZ';
  return 'External platform';
};

const mediaKey = (item: MediaItem): string => `${item.media_type ?? 'movie'}-${item.id}`;

/**
 * Deduplicates titles across provider Overview shelves so the user does not see
 * the exact same poster repeated in every section. Empty sections are omitted.
 */
export const buildProviderOverviewData = (input: {
  trending: readonly MediaItem[];
  movies: readonly MediaItem[];
  tv: readonly MediaItem[];
  popular?: readonly MediaItem[];
}): ProviderOverviewData => {
  const used = new Set<string>();

  const takeUnique = (source: readonly MediaItem[], maxCount: number): MediaItem[] => {
    const out: MediaItem[] = [];
    for (const item of source) {
      const k = mediaKey(item);
      if (used.has(k)) continue;
      used.add(k);
      out.push(item);
      if (out.length >= maxCount) break;
    }
    return out;
  };

  const featured =
    input.trending[0] ??
    input.popular?.[0] ??
    input.movies[0] ??
    input.tv[0] ??
    null;

  if (featured) {
    used.add(mediaKey(featured));
  }

  const trendingItems = takeUnique(input.trending, 12);
  const movieItems = takeUnique(input.movies, 12);
  const tvItems = takeUnique(input.tv, 12);
  const moreItems = takeUnique(
    [...(input.popular ?? []), ...input.movies, ...input.tv],
    12,
  );

  const sections: ProviderOverviewSection[] = [];
  if (trendingItems.length > 0) {
    sections.push({
      id: 'trending',
      title: 'Trending on this platform',
      items: trendingItems,
    });
  }
  if (movieItems.length > 0) {
    sections.push({
      id: 'movies',
      title: 'Popular Movies',
      items: movieItems,
    });
  }
  if (tvItems.length > 0) {
    sections.push({
      id: 'tv',
      title: 'Popular TV Shows',
      items: tvItems,
    });
  }
  if (moreItems.length > 0) {
    sections.push({
      id: 'more',
      title: 'More to Explore',
      items: moreItems,
    });
  }

  return { featured, sections };
};

/** ISO date string N days ago (YYYY-MM-DD) for TMDB recent-release filters. */
export const isoDateDaysAgo = (days: number, now: Date = new Date()): string => {
  const target = new Date(now.getTime() - days * 86_400_000);
  const y = target.getUTCFullYear();
  const m = String(target.getUTCMonth() + 1).padStart(2, '0');
  const d = String(target.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export const formatProviderCount = (total: number | null | undefined): string | null => {
  if (total == null || !Number.isFinite(total) || total <= 0) return null;
  if (total >= 1000) {
    const tenths = Math.round(total / 100) / 10;
    return `${tenths.toFixed(1).replace(/\.0$/, '')}k titles`;
  }
  return `${total} title${total === 1 ? '' : 's'}`;
};

/**
 * Checks whether a TMDB title's watch/providers response confirms availability
 * on a specific streaming platform in the requested region (or optional fallback
 * regions). Never assumes or fabricates availability when no match exists.
 */
export const matchesProviderInTitleWatch = (
  response: TitleWatchProvidersResponse | null | undefined,
  provider: StreamingProvider,
  region: string,
  extraTmdbProviderId?: number,
): boolean => {
  const bucket = response?.results?.[region];
  if (!bucket) return false;
  const entries = [
    ...(bucket.flatrate ?? []),
    ...(bucket.free ?? []),
    ...(bucket.ads ?? []),
  ];
  return entries.some((entry) => {
    if (extraTmdbProviderId && entry.provider_id === extraTmdbProviderId) return true;
    if (provider.fallbackTmdbIds.includes(entry.provider_id)) return true;
    return matchRegistryProviderForTmdbEntry(entry)?.id === provider.id;
  });
};
