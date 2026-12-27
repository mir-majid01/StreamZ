import { getReleaseDate, getTitle, isMovie, type MediaItem } from '@/src/types';

export const itemClashKey = (item: MediaItem): string =>
  `${item.media_type ?? (isMovie(item) ? 'movie' : 'tv')}-${item.id}`;

/**
 * Normalize a TMDB title for clash detection (e.g. "Dune" 1984 vs "Dune" 2021,
 * "The Office" UK vs US, "IT" movie vs TV). Strips diacritics and punctuation
 * while keeping words and digits intact.
 */
export const normalizeClashTitle = (item: MediaItem): string =>
  getTitle(item)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const getItemYear = (item: MediaItem): string | null => {
  const raw = getReleaseDate(item);
  if (!raw) return null;
  const match = raw.match(/\b(\d{4})\b/);
  return match ? match[1] : null;
};

export const getMediaTypeLabel = (item: MediaItem): 'Movie' | 'TV' => {
  if (item.media_type === 'tv') return 'TV';
  if (item.media_type === 'movie') return 'Movie';
  return isMovie(item) ? 'Movie' : 'TV';
};

export const hasLanguageSpread = (items: readonly MediaItem[]): boolean => {
  const langs = new Set<string>();
  for (const item of items) {
    const code = item.original_language?.trim().toLowerCase();
    if (code) langs.add(code);
  }
  return langs.size > 1;
};

export const formatDisambiguationMeta = (
  item: MediaItem,
  opts?: { includeLanguage?: boolean },
): string => {
  const parts: string[] = [];
  const year = getItemYear(item);
  if (year) parts.push(year);
  parts.push(getMediaTypeLabel(item));
  if (opts?.includeLanguage) {
    const lang = item.original_language?.trim().toUpperCase();
    if (lang) parts.push(lang);
  }
  if (
    typeof item.vote_average === 'number' &&
    Number.isFinite(item.vote_average) &&
    item.vote_average > 0
  ) {
    parts.push(`★ ${item.vote_average.toFixed(1)}`);
  }
  return parts.join(' · ');
};

export const sortClashCandidates = (items: readonly MediaItem[]): MediaItem[] =>
  [...items].sort((a, b) => {
    const yearA = Number(getItemYear(a) ?? 0);
    const yearB = Number(getItemYear(b) ?? 0);
    if (yearB !== yearA) return yearB - yearA;
    const popA = a.popularity ?? 0;
    const popB = b.popularity ?? 0;
    if (popB !== popA) return popB - popA;
    return (b.vote_average ?? 0) - (a.vote_average ?? 0);
  });

/**
 * Find groups of 2+ search results that share the same normalized title.
 * Each group is sorted newest-year-first, then popularity/rating.
 */
export const findTitleClashes = (
  items: readonly MediaItem[],
): Map<string, MediaItem[]> => {
  const buckets = new Map<string, MediaItem[]>();
  for (const item of items) {
    const key = normalizeClashTitle(item);
    if (!key) continue;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(item);
    else buckets.set(key, [item]);
  }
  const clashes = new Map<string, MediaItem[]>();
  for (const [key, bucket] of buckets) {
    if (bucket.length >= 2) {
      clashes.set(key, sortClashCandidates(bucket));
    }
  }
  return clashes;
};
