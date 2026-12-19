/**
 * ETV Win public catalog integration.
 *
 * ETV Win is not indexed by TMDB / JustWatch, so the generic watch-provider
 * catalog has nothing to show. ETV Win's own website talks to a public,
 * unauthenticated JSON API (`prodetvapi.etvwin.com`) for its home shelves and
 * search, which gives us real live listings without fabricating TMDB ids.
 *
 * This service normalizes that API into small typed records the provider
 * screen can render. All image URLs are validated HTTPS URLs.
 */

const API_BASE = 'https://prodetvapi.etvwin.com';
const REQUEST_TIMEOUT_MS = 12_000;
const CACHE_TTL_MS = 10 * 60 * 1000;

const API_HEADERS = {
  Accept: 'application/json',
  Origin: 'https://www.etvwin.com',
  Referer: 'https://www.etvwin.com/',
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
};

export interface EtwItem {
  id: string;
  title: string;
  contentType: string;
  posterUrl?: string;
  backdropUrl?: string;
  description?: string;
  durationSeconds?: number;
  rating?: number;
  ageRating?: string;
  releasedAt?: string;
  genres: string[];
  languages: string[];
  isPremium: boolean;
  seriesId?: string;
  seriesName?: string;
  seasonId?: string;
  seasonName?: string;
  episodeNo?: number;
  seasonNo?: number;
  totalEpisodes?: number;
  totalSeasons?: number;
  productionHouse?: string;
  casts: string[];
  webUrl: string;
}

export interface EtwSection {
  id: string;
  title: string;
  items: EtwItem[];
}

export interface EtwSearchResult {
  items: EtwItem[];
  total: number;
  page: number;
}

const isSafeHttps = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.startsWith('https://') &&
  !/\s/.test(value) &&
  value.length <= 2048;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const asNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const asStringList = (
  value: unknown,
  keys: readonly string[],
): string[] => {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const raw of value) {
    const record = asRecord(raw);
    if (!record) continue;
    for (const key of keys) {
      const text = asString(record[key]);
      if (text) {
        out.push(text);
        break;
      }
    }
  }
  return out;
};

const IMAGE_KEYS_POSTER = [
  'image2x3WithTitleP1',
  'image2x3WithTitle',
  'image2x3WithoutTitleP1',
  'image2x3WithoutTitle',
  'verticalWithTitleV2',
  'verticalWithTitleV1',
  'verticalWithTitle',
  'verticalWithoutTitleV2',
  'verticalWithoutTitleV1',
  'verticalWithoutTitle',
  'tvBannerImage',
  'horizontalWithTitle',
  'horizontalWithoutTitle',
  'titleImage',
] as const;

const IMAGE_KEYS_BACKDROP = [
  'horizontalWithoutTitle',
  'horizontalWithTitle',
  'tvBannerImage',
  'image2x3WithTitle',
  'verticalWithTitleV2',
  'image2x3WithoutTitle',
] as const;

const pickImage = (
  images: Record<string, string>,
  keys: readonly string[],
): string | undefined => {
  for (const key of keys) {
    const url = images[key];
    if (url) return url;
  }
  return undefined;
};

/** URL-safe slug matching the ETV Win website's routes. */
export const etwSlug = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'title';

/** Public ETV Win website URL for an item, mirroring the site's own routes. */
export const buildEtwWebUrl = (
  contentType: string,
  contentName: string,
  contentId: string,
): string => {
  switch (contentType) {
    case 'Videos':
      return `https://www.etvwin.com/movies/${etwSlug(contentName)}/${encodeURIComponent(contentId)}`;
    case 'Series':
      return `https://www.etvwin.com/series/${etwSlug(contentName)}/${encodeURIComponent(contentId)}`;
    case 'Episodes':
      return `https://www.etvwin.com/episodes/${etwSlug(contentName)}/${encodeURIComponent(contentId)}`;
    case 'Season':
      return `https://www.etvwin.com/seasons/${etwSlug(contentName)}/${encodeURIComponent(contentId)}`;
    case 'LiveTV':
      return 'https://www.etvwin.com/live-tv';
    default:
      return `https://www.etvwin.com/search?q=${encodeURIComponent(contentName)}`;
  }
};

/** Normalize one raw ETV content item. Returns null when unusable. */
export const normalizeEtwItem = (raw: unknown): EtwItem | null => {
  const record = asRecord(raw);
  if (!record) return null;

  const id = asString(record.contentId) ?? asString(record.id);
  const title = asString(record.contentName) ?? asString(record.title);
  if (!id || !title) return null;

  const contentType = asString(record.contentType) ?? 'Videos';

  const imageMap: Record<string, string> = {};
  if (Array.isArray(record.images)) {
    for (const rawImage of record.images) {
      const image = asRecord(rawImage);
      if (!image) continue;
      const type = asString(image.imageType);
      const url = image.imageUrl ?? image.imageURL;
      if (type && isSafeHttps(url) && !imageMap[type]) {
        imageMap[type] = url;
      }
    }
  }

  const rawRating = asNumber(record.rating);
  const duration = asNumber(record.duration);

  return {
    id,
    title,
    contentType,
    posterUrl: pickImage(imageMap, IMAGE_KEYS_POSTER),
    backdropUrl: pickImage(imageMap, IMAGE_KEYS_BACKDROP),
    description: asString(record.description),
    durationSeconds:
      duration !== undefined && duration > 0 ? duration : undefined,
    rating:
      rawRating !== undefined && rawRating > 0 ? rawRating : undefined,
    ageRating: asString(record.ageRating),
    releasedAt: asString(record.releasedAt),
    genres: asStringList(record.genres, ['genreName', 'name']),
    languages: asStringList(record.languages, [
      'languageName',
      'name',
    ]),
    isPremium: record.isPremium === true,
    seriesId: asString(record.seriesId),
    seriesName: asString(record.seriesName),
    seasonId: asString(record.seasonId),
    seasonName: asString(record.seasonName),
    episodeNo: asNumber(record.episodeNo),
    seasonNo: asNumber(record.seasonNo),
    totalEpisodes: asNumber(record.totalEpisodes),
    totalSeasons: asNumber(record.totalSeasons),
    productionHouse: asString(record.productionHouse),
    casts: asStringList(record.casts, ['castName', 'name']),
    webUrl: buildEtwWebUrl(contentType, title, id),
  };
};

const dedupeItems = (items: EtwItem[]): EtwItem[] => {
  const seen = new Set<string>();
  const out: EtwItem[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
};

/** Normalize the `/api/videos/contents/HomePage` payload into shelves. */
export const normalizeEtwHome = (payload: unknown): EtwSection[] => {
  const root = asRecord(payload);
  const sectionsRaw = root?.data;
  if (!Array.isArray(sectionsRaw)) return [];

  const sections: EtwSection[] = [];
  sectionsRaw.forEach((rawSection, index) => {
    const section = asRecord(rawSection);
    if (!section) return;
    const contents = section.contents;
    if (!Array.isArray(contents)) return;

    const items = dedupeItems(
      contents
        .map(normalizeEtwItem)
        .filter((item): item is EtwItem => item !== null),
    );
    if (items.length === 0) return;

    const title =
      asString(section.layoutName) ??
      asString(section.name) ??
      asString(section.title) ??
      `Collection ${index + 1}`;
    const id = asString(section.layoutSectionId) ?? `${index}-${title}`;
    sections.push({ id, title, items: items.slice(0, 24) });
  });

  return sections;
};

/** Normalize the search payload into items + total. */
export const normalizeEtwSearch = (
  payload: unknown,
  page = 1,
): EtwSearchResult => {
  const root = asRecord(payload);
  const rawItems = root?.data;
  const items = Array.isArray(rawItems)
    ? dedupeItems(
        rawItems
          .map(normalizeEtwItem)
          .filter((item): item is EtwItem => item !== null),
      )
    : [];
  const totalRaw = asNumber(root?.totalRecords);
  return {
    items,
    total: totalRaw !== undefined ? totalRaw : items.length,
    page,
  };
};

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

let homeCache: CacheEntry<EtwSection[]> | null = null;

export const clearEtwCache = (): void => {
  homeCache = null;
};

async function fetchEtwJson(
  path: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'GET',
      headers: API_HEADERS,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`ETV Win catalog request failed (${res.status}).`);
    }
    const parsed = (await res.json()) as unknown;
    const root = asRecord(parsed);
    // ETV uses status 204 inside a 200 body for "no data available".
    if (root && asNumber(root.status) === 204) {
      return { data: [], totalRecords: 0 };
    }
    return parsed;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('ETV Win catalog request timed out.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

/** Fetch and normalize the ETV Win home shelves (cached for 10 minutes). */
export async function fetchEtwHome(
  options: { forceRefresh?: boolean; signal?: AbortSignal } = {},
): Promise<EtwSection[]> {
  if (
    !options.forceRefresh &&
    homeCache &&
    homeCache.expiresAt > Date.now()
  ) {
    return homeCache.value;
  }

  const payload = await fetchEtwJson(
    '/api/videos/contents/HomePage',
    options.signal,
  );
  const sections = normalizeEtwHome(payload);
  if (sections.length > 0) {
    homeCache = { value: sections, expiresAt: Date.now() + CACHE_TTL_MS };
  }
  return sections;
}

/** Search ETV Win's catalog. */
export async function searchEtw(
  query: string,
  options: { page?: number; size?: number; signal?: AbortSignal } = {},
): Promise<EtwSearchResult> {
  const trimmed = query.trim();
  if (!trimmed) return { items: [], total: 0, page: 1 };
  const page = Math.max(1, options.page ?? 1);
  const size = Math.max(1, Math.min(30, options.size ?? 24));
  const payload = await fetchEtwJson(
    `/api/videos/contents/search?searchText=${encodeURIComponent(
      trimmed,
    )}&page=${page}&size=${size}`,
    options.signal,
  );
  return normalizeEtwSearch(payload, page);
}

/** Fetch full details (including cast) for a single ETV Win item. */
export async function fetchEtwDetail(
  contentId: string,
  options: { signal?: AbortSignal } = {},
): Promise<EtwItem | null> {
  const id = contentId.trim();
  if (!id) return null;
  const payload = await fetchEtwJson(
    `/api/videos/contents/details/${encodeURIComponent(id)}`,
    options.signal,
  );
  const root = asRecord(payload);
  return normalizeEtwItem(root?.data);
}
