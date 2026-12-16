import { NOTIFICATIONS_CONFIG } from '@/src/config/env';
import { BoundedTtlCache } from '@/src/services/tmdbCache';

const MANGADEX_API = 'https://api.mangadex.org';
const MANGADEX_UPLOADS = 'https://uploads.mangadex.org';
const DIRECT_TIMEOUT_MS = 6_500;
const WORKER_TIMEOUT_MS = 10_000;
const USER_AGENT = 'StreamZ/1.0';

const isAbortedOrCanceledError = (err: unknown): boolean => {
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError') return true;
  return /fetch request has been canceled|aborted|timed out|timeout/i.test(err.message);
};

export type MangaCategoryId =
  | 'popular'
  | 'topRated'
  | 'latest'
  | 'action'
  | 'fantasy'
  | 'adventure'
  | 'romance'
  | 'comedy'
  | 'sciFi'
  | 'horror'
  | 'webtoon'
  | 'isekai';

export const MANGA_CATEGORIES: readonly { id: MangaCategoryId; label: string }[] = [
  { id: 'popular', label: 'Popular' },
  { id: 'topRated', label: 'Top Rated' },
  { id: 'latest', label: 'Latest Updates' },
  { id: 'action', label: 'Action' },
  { id: 'fantasy', label: 'Fantasy' },
  { id: 'adventure', label: 'Adventure' },
  { id: 'romance', label: 'Romance' },
  { id: 'comedy', label: 'Comedy' },
  { id: 'sciFi', label: 'Sci-Fi' },
  { id: 'horror', label: 'Horror' },
  { id: 'webtoon', label: 'Webtoon' },
  { id: 'isekai', label: 'Isekai' },
];

const MANGA_TAG_IDS: Partial<Record<MangaCategoryId, string>> = {
  action: '391b0423-d847-456f-aff0-8b0cfc03066b',
  fantasy: 'cdc58593-87dd-415e-bbc0-2ec27bf404cc',
  adventure: '87cc87cd-a395-47af-b27a-93258283bbc6',
  romance: '423e2eae-a7a2-4a8b-ac03-a8351462d71d',
  comedy: '4d32cc48-9f00-4cca-9b5a-a839f0764984',
  sciFi: '256c8bd9-4904-4360-bf4f-508a76d67183',
  horror: 'cdad7e68-1419-41dd-bdce-27753074a640',
  webtoon: '3e2b8dae-350e-4ab8-a8ce-016e844b9f0d',
  isekai: 'ace04997-f6bd-436e-b261-779182193d3d',
};

export interface MangaItem {
  id: string;
  title: string;
  altTitle?: string;
  description: string;
  coverUrl?: string;
  coverLargeUrl?: string;
  status: string;
  year: number | null;
  demographic?: string;
  contentRating: string;
  tags: string[];
  author?: string;
  artist?: string;
  availableLanguages: string[];
}

export interface MangaBrowseResponse {
  items: MangaItem[];
  total: number;
  hasMore: boolean;
}

export interface MangaChapter {
  id: string;
  chapter: string | null;
  volume: string | null;
  title: string;
  translatedLanguage: string;
  pages: number;
  externalUrl: string | null;
  scanlationGroup?: string;
  readableAt: string | null;
}

export interface MangaChapterListResponse {
  chapters: MangaChapter[];
  total: number;
  hasMore: boolean;
}

export interface MangaChapterPages {
  chapterId: string;
  pages: string[];
  dataSaver: boolean;
}

interface RawRelationship {
  id?: string;
  type?: string;
  attributes?: {
    fileName?: string;
    name?: string;
  };
}

interface RawMangaEntity {
  id?: string;
  attributes?: {
    title?: Record<string, string>;
    altTitles?: Array<Record<string, string>>;
    description?: Record<string, string>;
    status?: string;
    year?: number | null;
    publicationDemographic?: string | null;
    contentRating?: string;
    availableTranslatedLanguages?: string[];
    tags?: Array<{
      id?: string;
      attributes?: {
        name?: Record<string, string>;
      };
    }>;
  };
  relationships?: RawRelationship[];
}

const listCache = new BoundedTtlCache<MangaBrowseResponse>(8 * 60 * 1000, 60);
const detailCache = new BoundedTtlCache<MangaItem>(15 * 60 * 1000, 80);

export const clearMangaServiceCache = (): void => {
  listCache.clear();
  detailCache.clear();
};

const pickLocalized = (map: Record<string, string> | undefined): string => {
  if (!map || typeof map !== 'object') return '';
  if (map.en?.trim()) return map.en.trim();
  if (map['ja-ro']?.trim()) return map['ja-ro'].trim();
  if (map['ko-ro']?.trim()) return map['ko-ro'].trim();
  const first = Object.values(map).find((v) => typeof v === 'string' && v.trim());
  return first?.trim() ?? '';
};

const pickEnglishAltTitle = (
  altTitles: Array<Record<string, string>> | undefined,
  primary: string,
): string | undefined => {
  if (!Array.isArray(altTitles)) return undefined;
  for (const entry of altTitles) {
    const val = entry?.en?.trim() || entry?.['ja-ro']?.trim();
    if (val && val.toLowerCase() !== primary.toLowerCase()) return val;
  }
  return undefined;
};

const sanitizeText = (raw: string): string =>
  raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\r?\n{3,}/g, '\n\n')
    .trim();

export const mapRawMangaEntity = (raw: RawMangaEntity): MangaItem | null => {
  const id = typeof raw?.id === 'string' ? raw.id.trim() : '';
  if (!id || !raw.attributes) return null;
  const attrs = raw.attributes;
  const title = pickLocalized(attrs.title) || 'Untitled Manga';
  const coverRel = raw.relationships?.find(
    (r) => r.type === 'cover_art' && r.attributes?.fileName,
  );
  const coverFile = coverRel?.attributes?.fileName?.trim();
  const authorRel = raw.relationships?.find(
    (r) => r.type === 'author' && r.attributes?.name,
  );
  const artistRel = raw.relationships?.find(
    (r) => r.type === 'artist' && r.attributes?.name,
  );
  const tags = (attrs.tags ?? [])
    .map((t) => pickLocalized(t.attributes?.name))
    .filter(Boolean)
    .slice(0, 6);

  return {
    id,
    title,
    altTitle: pickEnglishAltTitle(attrs.altTitles, title),
    description: sanitizeText(pickLocalized(attrs.description) || 'No synopsis available.'),
    coverUrl: coverFile ? `${MANGADEX_UPLOADS}/covers/${id}/${coverFile}.256.jpg` : undefined,
    coverLargeUrl: coverFile ? `${MANGADEX_UPLOADS}/covers/${id}/${coverFile}.512.jpg` : undefined,
    status: (attrs.status ?? 'ongoing').trim(),
    year: typeof attrs.year === 'number' ? attrs.year : null,
    demographic: attrs.publicationDemographic?.trim() || undefined,
    contentRating: attrs.contentRating ?? 'safe',
    tags,
    author: authorRel?.attributes?.name?.trim() || undefined,
    artist: artistRel?.attributes?.name?.trim() || undefined,
    availableLanguages: (attrs.availableTranslatedLanguages ?? []).filter(
      (code): code is string => typeof code === 'string' && code.length > 0,
    ),
  };
};

const mangaWorkerFetchJson = async <T>(
  pathWithQuery: string,
  signal?: AbortSignal,
): Promise<T> => {
  const baseUrl = NOTIFICATIONS_CONFIG.enabled
    ? NOTIFICATIONS_CONFIG.workerUrl.trim().replace(/\/+$/, '')
    : '';
  if (!baseUrl) {
    throw new Error('Worker gateway unavailable');
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), WORKER_TIMEOUT_MS);

  try {
    const res = await fetch(`${baseUrl}${pathWithQuery}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Manga gateway returned HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (isAbortedOrCanceledError(err)) {
      throw new Error('Manga catalog request timed out. Tap Try again.');
    }
    throw err instanceof Error ? err : new Error('Unable to load manga catalog.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
};

const mangaFetchJson = async <T>(
  pathWithQuery: string,
  signal?: AbortSignal,
): Promise<T> => {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), DIRECT_TIMEOUT_MS);

  try {
    const res = await fetch(`${MANGADEX_API}${pathWithQuery}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Manga catalog returned HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (isAbortedOrCanceledError(err)) {
      throw new Error('Manga catalog request timed out. Tap Try again.');
    }
    throw err instanceof Error ? err : new Error('Unable to load manga catalog.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
};

export const formatChapterTitle = (ch: Pick<MangaChapter, 'chapter' | 'volume' | 'title'>): string => {
  const num = ch.chapter ? `Ch. ${ch.chapter}` : ch.volume ? `Vol. ${ch.volume}` : 'One-shot';
  return ch.title?.trim() ? `${num} — ${ch.title.trim()}` : num;
};

export const browseManga = async (
  options: {
    category?: MangaCategoryId;
    page?: number;
    limit?: number;
  } = {},
  signal?: AbortSignal,
): Promise<MangaBrowseResponse> => {
  const category = options.category ?? 'popular';
  const page = Math.max(1, options.page ?? 1);
  const limit = Math.min(36, Math.max(6, options.limit ?? 20));
  const offset = (page - 1) * limit;
  const cacheKey = `browse:${category}:${page}:${limit}`;
  const cached = listCache.get(cacheKey);
  if (cached) return cached;

  try {
    const workerRes = await mangaWorkerFetchJson<Partial<MangaBrowseResponse>>(
      `/manga/catalog?category=${encodeURIComponent(category)}&page=${page}&limit=${limit}`,
      signal,
    );
    if (Array.isArray(workerRes?.items) && workerRes.items.length > 0) {
      const normalized: MangaBrowseResponse = {
        items: workerRes.items,
        total: typeof workerRes.total === 'number' ? workerRes.total : workerRes.items.length,
        hasMore: Boolean(workerRes.hasMore),
      };
      listCache.set(cacheKey, normalized);
      return normalized;
    }
  } catch {
    if (signal?.aborted) throw new Error('Request canceled');
    // Fall back to direct MangaDex when Worker gateway is unreachable.
  }

  const params = new URLSearchParams();
  params.set('limit', String(limit));
  params.set('offset', String(offset));
  params.append('includes[]', 'cover_art');
  params.append('includes[]', 'author');
  params.append('contentRating[]', 'safe');
  params.append('contentRating[]', 'suggestive');
  params.set('hasAvailableChapters', 'true');

  if (category === 'topRated') {
    params.set('order[rating]', 'desc');
  } else if (category === 'latest') {
    params.set('order[latestUploadedChapter]', 'desc');
  } else {
    params.set('order[followedCount]', 'desc');
  }

  const tagId = MANGA_TAG_IDS[category];
  if (tagId) {
    params.append('includedTags[]', tagId);
  }

  const json = await mangaFetchJson<{
    data?: RawMangaEntity[];
    total?: number;
  }>(`/manga?${params.toString()}`, signal);

  const items = (json.data ?? [])
    .map(mapRawMangaEntity)
    .filter((item): item is MangaItem => item !== null);
  const total = typeof json.total === 'number' ? json.total : items.length;
  const result: MangaBrowseResponse = {
    items,
    total,
    hasMore: offset + items.length < total && items.length >= limit,
  };
  listCache.set(cacheKey, result);
  return result;
};

export const searchManga = async (
  query: string,
  page = 1,
  limit = 20,
  signal?: AbortSignal,
): Promise<MangaBrowseResponse> => {
  const trimmed = query.trim();
  if (!trimmed) {
    return browseManga({ category: 'popular', page, limit }, signal);
  }
  const offset = (Math.max(1, page) - 1) * limit;
  const cacheKey = `search:${trimmed.toLowerCase()}:${page}:${limit}`;
  const cached = listCache.get(cacheKey);
  if (cached) return cached;

  try {
    const workerRes = await mangaWorkerFetchJson<Partial<MangaBrowseResponse>>(
      `/manga/catalog?q=${encodeURIComponent(trimmed)}&page=${page}&limit=${limit}`,
      signal,
    );
    if (Array.isArray(workerRes?.items)) {
      const normalized: MangaBrowseResponse = {
        items: workerRes.items,
        total: typeof workerRes.total === 'number' ? workerRes.total : workerRes.items.length,
        hasMore: Boolean(workerRes.hasMore),
      };
      listCache.set(cacheKey, normalized);
      return normalized;
    }
  } catch {
    if (signal?.aborted) throw new Error('Request canceled');
  }

  const params = new URLSearchParams();
  params.set('title', trimmed);
  params.set('limit', String(limit));
  params.set('offset', String(offset));
  params.append('includes[]', 'cover_art');
  params.append('includes[]', 'author');
  params.append('contentRating[]', 'safe');
  params.append('contentRating[]', 'suggestive');
  params.set('order[relevance]', 'desc');

  const json = await mangaFetchJson<{
    data?: RawMangaEntity[];
    total?: number;
  }>(`/manga?${params.toString()}`, signal);

  const items = (json.data ?? [])
    .map(mapRawMangaEntity)
    .filter((item): item is MangaItem => item !== null);
  const total = typeof json.total === 'number' ? json.total : items.length;
  const result: MangaBrowseResponse = {
    items,
    total,
    hasMore: offset + items.length < total && items.length >= limit,
  };
  listCache.set(cacheKey, result);
  return result;
};

export const fetchMangaDetail = async (
  mangaId: string,
  signal?: AbortSignal,
): Promise<MangaItem | null> => {
  const cached = detailCache.get(mangaId);
  if (cached) return cached;

  try {
    const workerRes = await mangaWorkerFetchJson<{ item?: MangaItem | null }>(
      `/manga/title?id=${encodeURIComponent(mangaId)}`,
      signal,
    );
    if (workerRes && 'item' in workerRes) {
      if (workerRes.item) detailCache.set(mangaId, workerRes.item);
      return workerRes.item ?? null;
    }
  } catch (err) {
    if (signal?.aborted) throw new Error('Request canceled');
    if (mangaId.startsWith('mp:')) {
      throw err instanceof Error ? err : new Error('Unable to load manga details.');
    }
  }

  const params = new URLSearchParams();
  params.append('includes[]', 'cover_art');
  params.append('includes[]', 'author');
  params.append('includes[]', 'artist');

  const json = await mangaFetchJson<{ data?: RawMangaEntity }>(
    `/manga/${encodeURIComponent(mangaId)}?${params.toString()}`,
    signal,
  );
  const mapped = json.data ? mapRawMangaEntity(json.data) : null;
  if (mapped) detailCache.set(mangaId, mapped);
  return mapped;
};

export const fetchMangaChapters = async (
  mangaId: string,
  options: {
    language?: string;
    order?: 'asc' | 'desc';
    offset?: number;
    limit?: number;
    title?: string;
    altTitle?: string;
  } = {},
  signal?: AbortSignal,
): Promise<MangaChapterListResponse> => {
  const limit = Math.min(100, Math.max(10, options.limit ?? 80));
  const offset = Math.max(0, options.offset ?? 0);
  const order = options.order ?? 'asc';
  const lang = (options.language ?? 'en').trim() || 'en';

  try {
    const workerQs = new URLSearchParams({
      id: mangaId,
      lang,
      order,
      offset: String(offset),
      limit: String(limit),
    });
    if (options.title?.trim()) workerQs.set('title', options.title.trim());
    if (options.altTitle?.trim()) workerQs.set('altTitle', options.altTitle.trim());
    const workerRes = await mangaWorkerFetchJson<Partial<MangaChapterListResponse>>(
      `/manga/chapters?${workerQs.toString()}`,
      signal,
    );
    if (Array.isArray(workerRes?.chapters)) {
      return {
        chapters: workerRes.chapters,
        total: typeof workerRes.total === 'number' ? workerRes.total : workerRes.chapters.length,
        hasMore: Boolean(workerRes.hasMore),
      };
    }
  } catch (err) {
    if (signal?.aborted) throw new Error('Request canceled');
    if (mangaId.startsWith('mp:')) {
      throw err instanceof Error ? err : new Error('Unable to load manga chapters.');
    }
  }

  const params = new URLSearchParams();
  params.set('limit', String(limit));
  params.set('offset', String(offset));
  params.append('translatedLanguage[]', lang);
  params.append('includes[]', 'scanlation_group');
  params.set('order[volume]', order);
  params.set('order[chapter]', order);
  params.append('contentRating[]', 'safe');
  params.append('contentRating[]', 'suggestive');

  const json = await mangaFetchJson<{
    data?: Array<{
      id?: string;
      attributes?: {
        chapter?: string | null;
        volume?: string | null;
        title?: string | null;
        translatedLanguage?: string;
        pages?: number;
        externalUrl?: string | null;
        readableAt?: string | null;
      };
      relationships?: RawRelationship[];
    }>;
    total?: number;
  }>(`/manga/${encodeURIComponent(mangaId)}/feed?${params.toString()}`, signal);

  const chapters: MangaChapter[] = [];
  for (const row of json.data ?? []) {
    if (!row.id || !row.attributes) continue;
    const ext =
      typeof row.attributes.externalUrl === 'string' &&
      /^https:\/\//i.test(row.attributes.externalUrl.trim())
        ? row.attributes.externalUrl.trim()
        : null;
    const pages = typeof row.attributes.pages === 'number' ? row.attributes.pages : 0;
    // Skip broken entries with neither pages nor valid external reader link.
    if (pages <= 0 && !ext) continue;
    const groupRel = row.relationships?.find(
      (r) => r.type === 'scanlation_group' && r.attributes?.name,
    );
    chapters.push({
      id: row.id,
      chapter: row.attributes.chapter ?? null,
      volume: row.attributes.volume ?? null,
      title: row.attributes.title?.trim() ?? '',
      translatedLanguage: row.attributes.translatedLanguage ?? lang,
      pages,
      externalUrl: ext,
      scanlationGroup: groupRel?.attributes?.name?.trim() || undefined,
      readableAt: row.attributes.readableAt ?? null,
    });
  }

  const total = typeof json.total === 'number' ? json.total : chapters.length;
  return {
    chapters,
    total,
    hasMore: offset + (json.data?.length ?? 0) < total,
  };
};

export const fetchChapterPages = async (
  chapterId: string,
  options: { dataSaver?: boolean } = {},
  signal?: AbortSignal,
): Promise<MangaChapterPages> => {
  const dataSaver = options.dataSaver ?? true;

  try {
    const workerRes = await mangaWorkerFetchJson<Partial<MangaChapterPages>>(
      `/manga/pages?chapterId=${encodeURIComponent(chapterId)}&dataSaver=${dataSaver ? 'true' : 'false'}`,
      signal,
    );
    if (Array.isArray(workerRes?.pages) && workerRes.pages.length > 0) {
      return {
        chapterId,
        pages: workerRes.pages,
        dataSaver: Boolean(workerRes.dataSaver),
      };
    }
  } catch (err) {
    if (signal?.aborted) throw new Error('Request canceled');
    if (chapterId.startsWith('mp:')) {
      throw err instanceof Error ? err : new Error('Could not load chapter pages.');
    }
  }

  const json = await mangaFetchJson<{
    baseUrl?: string;
    chapter?: {
      hash?: string;
      data?: string[];
      dataSaver?: string[];
    };
  }>(`/at-home/server/${encodeURIComponent(chapterId)}`, signal);

  const baseUrl = typeof json.baseUrl === 'string' ? json.baseUrl.replace(/\/+$/, '') : '';
  const hash = json.chapter?.hash ?? '';
  if (!/^https:\/\//i.test(baseUrl) || !hash) {
    throw new Error('Could not load chapter pages.');
  }
  const files = dataSaver
    ? json.chapter?.dataSaver?.length
      ? json.chapter.dataSaver
      : json.chapter?.data ?? []
    : json.chapter?.data?.length
      ? json.chapter.data
      : json.chapter?.dataSaver ?? [];
  const modeSegment =
    dataSaver && json.chapter?.dataSaver?.length ? 'data-saver' : 'data';

  const pages = files
    .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
    .map((file) => `${baseUrl}/${modeSegment}/${hash}/${encodeURIComponent(file)}`);

  return { chapterId, pages, dataSaver };
};
