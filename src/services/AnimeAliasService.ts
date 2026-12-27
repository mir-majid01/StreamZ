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
  Page(page: 1, perPage: 5) {
    media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
      title { romaji english native }
      synonyms
      duration
      isAdult
      startDate { year }
    }
  }
}`;

interface AniListMediaItem {
  title?: { romaji?: string | null; english?: string | null; native?: string | null };
  synonyms?: Array<string | null>;
  duration?: number | null;
  isAdult?: boolean | null;
  startDate?: { year?: number | null };
}

export function clearAnimeAliasCacheForTest(): void {
  cache.clear();
}

const normalizeKey = (
  title: string,
  year?: string | number | null,
  originalTitle?: string | null,
  preferAdult?: boolean,
): string =>
  `${title.trim().toLowerCase()}|${originalTitle?.trim().toLowerCase() ?? ''}|${year ?? ''}|${preferAdult ? '1' : '0'}`;

const hasLatinChars = (s: string): boolean => /[a-z]/i.test(s);

const dedupeAliases = (
  raw: Array<string | null | undefined>,
  excludeList: readonly string[],
): string[] => {
  const seen = new Set<string>(
    excludeList.map((t) => t.trim().toLowerCase()).filter(Boolean),
  );
  const latin: string[] = [];
  const other: string[] = [];
  for (const item of raw) {
    const clean = typeof item === 'string' ? item.trim() : '';
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (hasLatinChars(clean)) latin.push(clean);
    else other.push(clean);
    if (latin.length + other.length >= 10) break;
  }
  return [...latin, ...other].slice(0, 8);
};

async function queryAniList(
  search: string,
  signal: AbortSignal,
): Promise<AniListMediaItem[]> {
  const res = await fetch(ANILIST_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ query: QUERY, variables: { search } }),
    signal,
  });
  if (!res.ok) return [];
  const json = (await res.json()) as {
    data?: {
      Page?: {
        media?: AniListMediaItem[];
      };
    };
  };
  return json.data?.Page?.media ?? [];
}

export async function fetchAnimeTitleAliases(options: {
  title: string;
  originalTitle?: string | null;
  year?: string | number | null;
  preferAdult?: boolean;
  signal?: AbortSignal;
}): Promise<AnimeAliasResult> {
  const cleanTitle = options.title.trim();
  const cleanOriginal = options.originalTitle?.trim() ?? '';
  if (!cleanTitle && !cleanOriginal) return { aliases: [], durationMinutes: null };

  const key = normalizeKey(cleanTitle, options.year, cleanOriginal, options.preferAdult);
  const cached = cache.get(key);
  if (cached && Date.now() < cached.expiresAt) return cached.value;

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), ANILIST_TIMEOUT_MS);

  try {
    let mediaList = cleanTitle ? await queryAniList(cleanTitle, controller.signal) : [];
    const targetYear =
      options.year != null && String(options.year).match(/^\d{4}$/)
        ? Number(options.year)
        : null;

    // If the English title yielded no match (or, for adult lookups, zero adult entries
    // while a native kanji title is available), query AniList by originalTitle directly.
    const shouldTryOriginal =
      Boolean(cleanOriginal) &&
      cleanOriginal.toLowerCase() !== cleanTitle.toLowerCase() &&
      (mediaList.length === 0 ||
        (Boolean(options.preferAdult) &&
          mediaList.every((m) => m.isAdult === false)));
    if (shouldTryOriginal) {
      const origList = await queryAniList(cleanOriginal, controller.signal);
      if (origList.length > 0) {
        mediaList = [...origList, ...mediaList];
      }
    }

    if (!mediaList.length) return { aliases: [], durationMinutes: null };

    const scoreCandidate = (m: AniListMediaItem, idx: number): number => {
      let score = 0;
      if (options.preferAdult) {
        if (m.isAdult === true) score += 3;
        else if (m.isAdult === false) score -= 2;
      }
      if (targetYear != null && m.startDate?.year != null) {
        const diff = Math.abs(m.startDate.year - targetYear);
        if (diff <= 1) score += 4;
        else if (diff <= 2) score += 2;
      }
      // Small deterministic tie-breaker favoring earlier AniList SEARCH_MATCH hits.
      return score * 100 - idx;
    };

    let best = mediaList[0];
    let bestScore = scoreCandidate(best, 0);
    for (let i = 1; i < mediaList.length; i += 1) {
      const s = scoreCandidate(mediaList[i], i);
      if (s > bestScore) {
        best = mediaList[i];
        bestScore = s;
      }
    }

    const value: AnimeAliasResult = {
      aliases: dedupeAliases(
        [
          best.title?.romaji,
          best.title?.english,
          ...(best.synonyms ?? []),
        ],
        [cleanTitle, cleanOriginal],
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
