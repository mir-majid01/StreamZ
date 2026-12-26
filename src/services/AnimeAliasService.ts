/**
 * Lightweight anime title-alias resolver (metadata only — no video scraping).
 * Queries AniList's public GraphQL metadata endpoint to enrich Japanese/English
 * TMDB titles with official romaji titles and synonyms so catalog lookups can
 * match works indexed under romanized names.
 */
export interface AnimeAliasResult {
  aliases: string[];
  durationMinutes: number | null;
}

const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const ANILIST_TIMEOUT_MS = 4_000;
const CACHE_TTL_MS = 30 * 60_000;
const MAX_CACHE_ENTRIES = 64;

const cache = new Map<string, { value: AnimeAliasResult; expiresAt: number }>();

const QUERY = `query ($search: String) {
  Page(page: 1, perPage: 3) {
    media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
      title { romaji english native }
      synonyms
      duration
      startDate { year }
    }
  }
}`;

export function clearAnimeAliasCacheForTest(): void {
  cache.clear();
}

const normalizeKey = (title: string, year?: string | number | null): string =>
  `${title.trim().toLowerCase()}|${year ?? ''}`;

const dedupeAliases = (raw: Array<string | null | undefined>, primary: string): string[] => {
  const seen = new Set<string>([primary.trim().toLowerCase()]);
  const out: string[] = [];
  for (const item of raw) {
    const clean = typeof item === 'string' ? item.trim() : '';
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 8) break;
  }
  return out;
};

export async function fetchAnimeTitleAliases(options: {
  title: string;
  year?: string | number | null;
  signal?: AbortSignal;
}): Promise<AnimeAliasResult> {
  const cleanTitle = options.title.trim();
  if (!cleanTitle) return { aliases: [], durationMinutes: null };

  const key = normalizeKey(cleanTitle, options.year);
  const cached = cache.get(key);
  if (cached && Date.now() < cached.expiresAt) return cached.value;

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), ANILIST_TIMEOUT_MS);

  try {
    const res = await fetch(ANILIST_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query: QUERY, variables: { search: cleanTitle } }),
      signal: controller.signal,
    });
    if (!res.ok) return { aliases: [], durationMinutes: null };
    const json = (await res.json()) as {
      data?: {
        Page?: {
          media?: Array<{
            title?: { romaji?: string | null; english?: string | null; native?: string | null };
            synonyms?: Array<string | null>;
            duration?: number | null;
            startDate?: { year?: number | null };
          }>;
        };
      };
    };
    const mediaList = json.data?.Page?.media ?? [];
    if (!mediaList.length) return { aliases: [], durationMinutes: null };

    const targetYear =
      options.year != null && String(options.year).match(/^\d{4}$/)
        ? Number(options.year)
        : null;
    const best =
      (targetYear != null
        ? mediaList.find(
            (m) =>
              m.startDate?.year != null &&
              Math.abs(m.startDate.year - targetYear) <= 1,
          )
        : undefined) ?? mediaList[0];

    const value: AnimeAliasResult = {
      aliases: dedupeAliases(
        [
          best.title?.romaji,
          best.title?.english,
          ...(best.synonyms ?? []),
        ],
        cleanTitle,
      ),
      durationMinutes:
        typeof best.duration === 'number' && Number.isFinite(best.duration) && best.duration > 0
          ? best.duration
          : null,
    };
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    return value;
  } catch {
    return { aliases: [], durationMinutes: null };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
