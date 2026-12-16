import type { Env } from './types.js';

const MANGADEX_API = 'https://api.mangadex.org';
const MANGAPILL_BASE = 'https://mangapill.com';
const USER_AGENT = 'StreamZ/1.0 (+https://github.com/mir-majid01/StreamZ)';
const UPSTREAM_TIMEOUT_MS = 6_000;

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

const MANGADEX_TAG_IDS: Partial<Record<MangaCategoryId, string>> = {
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

const MANGAPILL_GENRES: Partial<Record<MangaCategoryId, string>> = {
  action: 'Action',
  fantasy: 'Fantasy',
  adventure: 'Adventure',
  romance: 'Romance',
  comedy: 'Comedy',
  sciFi: 'Sci-Fi',
  horror: 'Horror',
  isekai: 'Isekai',
};

const BLOCKED_TAGS = new Set([
  'ecchi',
  'hentai',
  'smut',
  'erotica',
  'adult',
  'pornographic',
]);

export interface RelayMangaItem {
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

export interface RelayMangaChapter {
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

const ipHits = new Map<string, number[]>();

export function resetMangaRateLimitsForTest(): void {
  ipHits.clear();
}

export function checkMangaRateLimits(
  clientIp: string,
  nowMs = Date.now(),
): { allowed: boolean; retryAfterSec: number } {
  const key = clientIp.trim() || 'unknown';
  const windowStart = nowMs - 60_000;
  const recent = (ipHits.get(key) ?? []).filter((t) => t > windowStart);
  if (recent.length >= 120) {
    ipHits.set(key, recent);
    return { allowed: false, retryAfterSec: 15 };
  }
  recent.push(nowMs);
  ipHits.set(key, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export function isAllowedMangaImageUrl(rawUrl: string | null | undefined): URL | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'uploads.mangadex.org') {
    return parsed.pathname.startsWith('/covers/') ||
      parsed.pathname.startsWith('/data/') ||
      parsed.pathname.startsWith('/data-saver/')
      ? parsed
      : null;
  }
  if (host === 'cdn.readdetectiveconan.com') {
    return parsed.pathname.startsWith('/file/mangap/') ||
      parsed.pathname.startsWith('/file/mangapill/')
      ? parsed
      : null;
  }
  if (/^[a-z0-9-]+\.mangadex\.network$/i.test(host)) {
    return parsed.pathname.startsWith('/data/') || parsed.pathname.startsWith('/data-saver/')
      ? parsed
      : null;
  }
  return null;
}

export function wrapProxyImageUrl(origin: string, rawUrl: string | undefined): string | undefined {
  if (!rawUrl || !isAllowedMangaImageUrl(rawUrl)) return undefined;
  return `${origin}/manga/img?url=${encodeURIComponent(rawUrl)}`;
}

const decodeHtml = (raw: string): string =>
  raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 ? String.fromCharCode(code) : '';
    });

const stripTags = (raw: string): string =>
  decodeHtml(raw.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))
    .replace(/\r?\n{3,}/g, '\n\n')
    .trim();

const fetchWithTimeout = async (
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

const pickLocalized = (map: Record<string, string> | undefined): string => {
  if (!map || typeof map !== 'object') return '';
  if (map.en?.trim()) return map.en.trim();
  if (map['ja-ro']?.trim()) return map['ja-ro'].trim();
  if (map['ko-ro']?.trim()) return map['ko-ro'].trim();
  const first = Object.values(map).find((v) => typeof v === 'string' && v.trim());
  return first?.trim() ?? '';
};

interface RawMangaDexEntity {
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
    tags?: Array<{ attributes?: { name?: Record<string, string> } }>;
  };
  relationships?: Array<{
    type?: string;
    attributes?: { fileName?: string; name?: string };
  }>;
}

const mapMangaDexEntity = (raw: RawMangaDexEntity, origin: string): RelayMangaItem | null => {
  const id = typeof raw?.id === 'string' ? raw.id.trim() : '';
  if (!id || !raw.attributes) return null;
  const attrs = raw.attributes;
  const title = pickLocalized(attrs.title) || 'Untitled Manga';
  const coverRel = raw.relationships?.find(
    (r) => r.type === 'cover_art' && r.attributes?.fileName,
  );
  const coverFile = coverRel?.attributes?.fileName?.trim();
  const authorRel = raw.relationships?.find((r) => r.type === 'author' && r.attributes?.name);
  const artistRel = raw.relationships?.find((r) => r.type === 'artist' && r.attributes?.name);
  const tags = (attrs.tags ?? [])
    .map((t) => pickLocalized(t.attributes?.name))
    .filter(Boolean)
    .slice(0, 6);

  const raw256 = coverFile ? `https://uploads.mangadex.org/covers/${id}/${coverFile}.256.jpg` : undefined;
  const raw512 = coverFile ? `https://uploads.mangadex.org/covers/${id}/${coverFile}.512.jpg` : undefined;
  const alt = attrs.altTitles?.find((e) => e?.en?.trim() || e?.['ja-ro']?.trim());
  const altTitleRaw = alt?.en?.trim() || alt?.['ja-ro']?.trim();
  const altTitle =
    altTitleRaw && altTitleRaw.toLowerCase() !== title.toLowerCase() ? altTitleRaw : undefined;

  return {
    id,
    title,
    altTitle,
    description: decodeHtml(
      (pickLocalized(attrs.description) || 'No synopsis available.')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/\r?\n{3,}/g, '\n\n')
        .trim(),
    ),
    coverUrl: wrapProxyImageUrl(origin, raw256),
    coverLargeUrl: wrapProxyImageUrl(origin, raw512),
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

async function fetchMangaDexCatalog(
  params: {
    category: MangaCategoryId;
    query: string;
    page: number;
    limit: number;
    origin: string;
  },
  fetchFn: typeof fetch,
): Promise<{ items: RelayMangaItem[]; total: number; hasMore: boolean; source: 'mangadex' }> {
  const { category, query, page, limit, origin } = params;
  const offset = (page - 1) * limit;
  const qs = new URLSearchParams();
  qs.set('limit', String(limit));
  qs.set('offset', String(offset));
  qs.append('includes[]', 'cover_art');
  qs.append('includes[]', 'author');
  qs.append('contentRating[]', 'safe');
  qs.append('contentRating[]', 'suggestive');

  if (query) {
    qs.set('title', query);
    qs.set('order[relevance]', 'desc');
  } else {
    qs.set('hasAvailableChapters', 'true');
    if (category === 'topRated') qs.set('order[rating]', 'desc');
    else if (category === 'latest') qs.set('order[latestUploadedChapter]', 'desc');
    else qs.set('order[followedCount]', 'desc');
    const tagId = MANGADEX_TAG_IDS[category];
    if (tagId) qs.append('includedTags[]', tagId);
  }

  const res = await fetchWithTimeout(
    `${MANGADEX_API}/manga?${qs.toString()}`,
    { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } },
    UPSTREAM_TIMEOUT_MS,
    fetchFn,
  );
  if (!res.ok) throw new Error(`MangaDex HTTP ${res.status}`);
  const json = (await res.json()) as { data?: RawMangaDexEntity[]; total?: number };
  const items = (json.data ?? [])
    .map((row) => mapMangaDexEntity(row, origin))
    .filter((item): item is RelayMangaItem => item !== null);
  const total = typeof json.total === 'number' ? json.total : items.length;
  return {
    items,
    total,
    hasMore: offset + items.length < total && items.length >= limit,
    source: 'mangadex',
  };
}

export function parseMangaPillCards(
  html: string,
  origin: string,
): { items: RelayMangaItem[]; hasNext: boolean } {
  const cards: RelayMangaItem[] = [];
  const seen = new Set<string>();
  const chunks = html.split(/(?=<a\s+href="\/manga\/[^"]+"[^>]*class="relative block")/i);

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i].slice(0, 2600);
    const linkMatch = chunk.match(
      /^<a\s+href="\/manga\/([^"]+)"[^>]*class="relative block"[^>]*>[\s\S]*?<img[^>]+data-src="([^"]+)"/i,
    );
    if (!linkMatch) continue;
    const slugPath = linkMatch[1]?.trim();
    const rawCover = decodeHtml(linkMatch[2]?.trim() ?? '');
    if (!slugPath || seen.has(slugPath)) continue;

    const titleMatch = chunk.match(/<div[^>]*class="[^"]*font-black[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const title = titleMatch ? stripTags(titleMatch[1]) : '';
    if (!title) continue;

    const coloredBadges = Array.from(
      chunk.matchAll(/<div[^>]*class="[^"]*bg-(?:purple|orange|green)-500[^"]*"[^>]*>([^<]+)<\/div>/gi),
    ).map((b) => stripTags(b[1]));
    const cardBadges = Array.from(
      chunk.matchAll(/<div[^>]*class="[^"]*bg-card[^"]*"[^>]*>([^<]+)<\/div>/gi),
    )
      .map((b) => stripTags(b[1]))
      .filter(Boolean);

    const statusWords = new Set(['publishing', 'finished', 'on hiatus', 'discontinued', 'not yet published']);
    const typeWords = new Set(['manga', 'manhwa', 'manhua', 'one-shot', 'novel', 'doujinshi']);

    const metaTokens = coloredBadges.length > 0 ? coloredBadges : cardBadges.slice(0, 3);
    const typeLabel = metaTokens.find((t) => typeWords.has(t.toLowerCase()))?.toLowerCase() ?? 'manga';
    const yearToken = metaTokens.find((t) => /^\d{4}$/.test(t));
    const yearNum = yearToken ? Number(yearToken) : null;
    const statusLabel =
      metaTokens.find((t) => statusWords.has(t.toLowerCase()))?.toLowerCase() || 'ongoing';

    const tags = cardBadges.filter(
      (t) =>
        !/^\d{4}$/.test(t) &&
        !typeWords.has(t.toLowerCase()) &&
        !statusWords.has(t.toLowerCase()),
    );

    if (tags.some((t) => BLOCKED_TAGS.has(t.toLowerCase()))) continue;

    seen.add(slugPath);
    const proxied = wrapProxyImageUrl(origin, rawCover);
    cards.push({
      id: `mp:${slugPath}`,
      title,
      description: `${title} (${typeLabel}${yearNum ? `, ${yearNum}` : ''})`,
      coverUrl: proxied,
      coverLargeUrl: proxied,
      status: statusLabel,
      year: yearNum,
      contentRating: 'safe',
      tags: tags.slice(0, 6),
      availableLanguages: ['en'],
    });
  }

  // Fallback parser for homepage chapter/compact grid if Trending cards didn't match
  if (cards.length === 0) {
    let m: RegExpExecArray | null;
    const recentRe =
      /<a\s+href="\/chapters\/[^"]+"[^>]*>\s*<img[^>]+data-src="([^"]+)"[\s\S]*?<a\s+href="\/manga\/([^"]+)"[^>]*>[\s\S]*?<div[^>]*>([\s\S]*?)<\/div>\s*<\/a>/gi;
    while ((m = recentRe.exec(html)) !== null) {
      const rawCover = decodeHtml(m[1]?.trim() ?? '');
      const slugPath = m[2]?.trim();
      const title = stripTags(m[3] ?? '');
      if (!slugPath || !title || seen.has(slugPath)) continue;
      seen.add(slugPath);
      const proxied = wrapProxyImageUrl(origin, rawCover);
      cards.push({
        id: `mp:${slugPath}`,
        title,
        description: `${title} — latest updated chapter available.`,
        coverUrl: proxied,
        coverLargeUrl: proxied,
        status: 'ongoing',
        year: null,
        contentRating: 'safe',
        tags: [],
        availableLanguages: ['en'],
      });
    }
  }

  const hasNext = /href="\/search\?[^"]*page=\d+"[^>]*>Next</i.test(html);
  return { items: cards, hasNext };
}

async function fetchMangaPillCatalog(
  params: {
    category: MangaCategoryId;
    query: string;
    page: number;
    limit: number;
    origin: string;
  },
  fetchFn: typeof fetch,
): Promise<{ items: RelayMangaItem[]; total: number; hasMore: boolean; source: 'mangapill' }> {
  const { category, query, page, limit, origin } = params;
  let targetUrl: string;
  let sliceLatestOnly = false;

  if (query) {
    targetUrl = `${MANGAPILL_BASE}/search?q=${encodeURIComponent(query)}&page=${page}`;
  } else if (category === 'popular' && page === 1) {
    targetUrl = `${MANGAPILL_BASE}/`;
  } else if (category === 'latest' && page === 1) {
    targetUrl = `${MANGAPILL_BASE}/`;
    sliceLatestOnly = true;
  } else {
    const qs = new URLSearchParams();
    qs.set('q', '');
    qs.set('type', category === 'topRated' || category === 'webtoon' ? 'manga' : '');
    qs.set('status', category === 'topRated' ? 'finished' : '');
    const genre = category === 'webtoon' ? 'Action' : MANGAPILL_GENRES[category];
    if (genre) qs.set('genre', genre);
    qs.set('page', String(page));
    targetUrl = `${MANGAPILL_BASE}/search?${qs.toString()}`;
  }

  const res = await fetchWithTimeout(
    targetUrl,
    {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
    },
    UPSTREAM_TIMEOUT_MS,
    fetchFn,
  );
  if (!res.ok) throw new Error(`MangaPill HTTP ${res.status}`);
  const html = await res.text();

  let segment = html;
  if (category === 'popular' && page === 1 && html.includes('Trending Mangas')) {
    segment = html.split('Trending Mangas')[1] ?? html;
  } else if (sliceLatestOnly && html.includes('Trending Mangas')) {
    segment = html.split('Trending Mangas')[0] ?? html;
  }

  const parsed = parseMangaPillCards(segment, origin);
  const sliced = parsed.items.slice(0, limit);
  return {
    items: sliced,
    total: parsed.items.length,
    hasMore: parsed.hasNext || (category === 'popular' && page === 1 && sliced.length > 0),
    source: 'mangapill',
  };
}

export async function getMangaCatalogRelay(
  opts: {
    category?: string | null;
    query?: string | null;
    page?: number;
    limit?: number;
    origin: string;
    _env?: Env;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ items: RelayMangaItem[]; total: number; hasMore: boolean; source: 'mangadex' | 'mangapill' }> {
  const validCategories = new Set<MangaCategoryId>([
    'popular',
    'topRated',
    'latest',
    'action',
    'fantasy',
    'adventure',
    'romance',
    'comedy',
    'sciFi',
    'horror',
    'webtoon',
    'isekai',
  ]);
  const category: MangaCategoryId =
    opts.category && validCategories.has(opts.category as MangaCategoryId)
      ? (opts.category as MangaCategoryId)
      : 'popular';
  const query = (opts.query ?? '').trim().slice(0, 120);
  const page = Math.max(1, Math.min(50, Math.floor(opts.page ?? 1)));
  const limit = Math.min(36, Math.max(6, Math.floor(opts.limit ?? 20)));

  try {
    const primary = await fetchMangaDexCatalog(
      { category, query, page, limit, origin: opts.origin },
      fetchFn,
    );
    if (primary.items.length > 0) return primary;
  } catch {
    // Fall through cleanly to MangaPill backup on timeout/block/rate-limit
  }

  return fetchMangaPillCatalog(
    { category, query, page, limit, origin: opts.origin },
    fetchFn,
  );
}

const isSafeMangaPillSlug = (slug: string): boolean =>
  !slug.includes('..') && /^\d+\/[a-z0-9._~%-]+$/i.test(slug);

const isSafeMangaPillChapterPath = (path: string): boolean =>
  !path.includes('..') && /^chapters\/[a-z0-9._~%-]+\/[a-z0-9._~%-]+$/i.test(path);

function parseMangaPillDetailAndChapters(
  slug: string,
  html: string,
  origin: string,
): { item: RelayMangaItem; chapters: RelayMangaChapter[] } {
  const titleMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : 'Untitled Manga';
  const coverMatch = html.match(
    /<img[^>]+data-src="(https:\/\/cdn\.readdetectiveconan\.com\/[^"]+)"/i,
  );
  const rawCover = coverMatch ? decodeHtml(coverMatch[1]) : undefined;
  const proxiedCover = wrapProxyImageUrl(origin, rawCover);

  const descMatch = html.match(/<p[^>]*class="text-sm text--secondary"[^>]*>([\s\S]*?)<\/p>/i);
  const description = descMatch
    ? stripTags(descMatch[1])
    : 'No synopsis available.';

  const labelVal = (label: string): string => {
    const re = new RegExp(`<label[^>]*>${label}</label>\\s*<div>([\\s\\S]*?)</div>`, 'i');
    const match = html.match(re);
    return match ? stripTags(match[1]) : '';
  };
  const status = (labelVal('Status') || 'ongoing').toLowerCase();
  const yearRaw = labelVal('Year');
  const year = /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : null;

  const tags = Array.from(
    html.matchAll(/<a[^>]+href="\/search\?genre=[^"]+"[^>]*>([^<]+)<\/a>/gi),
  )
    .map((m) => stripTags(m[1]))
    .filter(Boolean)
    .slice(0, 8);

  const chapterMatches = Array.from(
    html.matchAll(/<a[^>]+href="\/(chapters\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi),
  );
  const chapters: RelayMangaChapter[] = [];
  const seenChapters = new Set<string>();
  for (const row of chapterMatches) {
    const chPath = row[1]?.trim();
    const label = stripTags(row[2] ?? '');
    if (!chPath || seenChapters.has(chPath)) continue;
    seenChapters.add(chPath);
    const numMatch = label.match(/Chapter\s+([0-9]+(?:\.[0-9]+)?)/i);
    chapters.push({
      id: `mp:${chPath}`,
      chapter: numMatch?.[1] ?? null,
      volume: null,
      title: numMatch ? '' : label,
      translatedLanguage: 'en',
      pages: 1,
      externalUrl: null,
      readableAt: null,
    });
  }

  return {
    item: {
      id: `mp:${slug}`,
      title,
      description,
      coverUrl: proxiedCover,
      coverLargeUrl: proxiedCover,
      status,
      year,
      contentRating: 'safe',
      tags,
      availableLanguages: ['en'],
    },
    chapters,
  };
}

export async function getMangaTitleRelay(
  mangaId: string,
  origin: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ item: RelayMangaItem | null }> {
  const id = mangaId.trim();
  if (id.startsWith('mp:')) {
    const slug = id.slice(3);
    if (!isSafeMangaPillSlug(slug)) {
      throw new Error('Invalid manga identifier');
    }
    const res = await fetchWithTimeout(
      `${MANGAPILL_BASE}/manga/${slug}`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36',
          Accept: 'text/html',
        },
      },
      UPSTREAM_TIMEOUT_MS,
      fetchFn,
    );
    if (!res.ok) throw new Error(`MangaPill HTTP ${res.status}`);
    const parsed = parseMangaPillDetailAndChapters(slug, await res.text(), origin);
    return { item: parsed.item };
  }

  if (!/^[a-z0-9-]+$/i.test(id)) throw new Error('Invalid manga identifier');
  const qs = new URLSearchParams();
  qs.append('includes[]', 'cover_art');
  qs.append('includes[]', 'author');
  qs.append('includes[]', 'artist');
  const res = await fetchWithTimeout(
    `${MANGADEX_API}/manga/${encodeURIComponent(id)}?${qs.toString()}`,
    { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } },
    UPSTREAM_TIMEOUT_MS,
    fetchFn,
  );
  if (!res.ok) throw new Error(`MangaDex HTTP ${res.status}`);
  const json = (await res.json()) as { data?: RawMangaDexEntity };
  return { item: json.data ? mapMangaDexEntity(json.data, origin) : null };
}

const normalizeCompareTitle = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

async function findMangaPillMatch(
  titles: string[],
  origin: string,
  fetchFn: typeof fetch,
): Promise<RelayMangaItem | null> {
  const candidates = titles
    .map((t) => t.trim())
    .filter((t, i, arr) => t.length >= 2 && arr.indexOf(t) === i);

  for (const query of candidates) {
    try {
      const qs = new URLSearchParams({ q: query, type: 'manga', page: '1' });
      const res = await fetchWithTimeout(
        `${MANGAPILL_BASE}/search?${qs.toString()}`,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36',
            Accept: 'text/html',
          },
        },
        UPSTREAM_TIMEOUT_MS,
        fetchFn,
      );
      if (!res.ok) continue;
      const parsed = parseMangaPillCards(await res.text(), origin);
      if (parsed.items.length === 0) continue;
      const normTarget = normalizeCompareTitle(query);
      const nonNovel = parsed.items.filter((i) => !/\bnovel\b/i.test(i.title));
      const pool = nonNovel.length > 0 ? nonNovel : parsed.items;
      const exact = pool.find((i) => normalizeCompareTitle(i.title) === normTarget);
      if (exact) return exact;
      const contains = pool.find(
        (i) =>
          normalizeCompareTitle(i.title).includes(normTarget) ||
          normTarget.includes(normalizeCompareTitle(i.title)),
      );
      if (contains) return contains;
      if (pool.length === 1) return pool[0];
    } catch {
      // Ignore individual backup lookup failures
    }
  }
  return null;
}

export async function getMangaChaptersRelay(
  opts: {
    mangaId: string;
    language?: string;
    order?: 'asc' | 'desc';
    offset?: number;
    limit?: number;
    title?: string;
    altTitle?: string;
    origin: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ chapters: RelayMangaChapter[]; total: number; hasMore: boolean }> {
  const id = opts.mangaId.trim();
  const order = opts.order === 'desc' ? 'desc' : 'asc';
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const limit = Math.min(100, Math.max(10, Math.floor(opts.limit ?? 80)));

  if (id.startsWith('mp:')) {
    const slug = id.slice(3);
    if (!isSafeMangaPillSlug(slug)) throw new Error('Invalid manga identifier');
    const res = await fetchWithTimeout(
      `${MANGAPILL_BASE}/manga/${slug}`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36',
          Accept: 'text/html',
        },
      },
      UPSTREAM_TIMEOUT_MS,
      fetchFn,
    );
    if (!res.ok) throw new Error(`MangaPill HTTP ${res.status}`);
    const parsed = parseMangaPillDetailAndChapters(slug, await res.text(), opts.origin);
    // MangaPill renders chapters newest -> oldest on the page
    const ordered = order === 'asc' ? [...parsed.chapters].reverse() : parsed.chapters;
    const sliced = ordered.slice(offset, offset + limit);
    return {
      chapters: sliced,
      total: ordered.length,
      hasMore: offset + sliced.length < ordered.length,
    };
  }

  if (!/^[a-z0-9-]+$/i.test(id)) throw new Error('Invalid manga identifier');
  const lang = (opts.language ?? 'en').trim() || 'en';
  const qs = new URLSearchParams();
  qs.set('limit', String(limit));
  qs.set('offset', String(offset));
  qs.append('translatedLanguage[]', lang);
  qs.append('includes[]', 'scanlation_group');
  qs.set('order[volume]', order);
  qs.set('order[chapter]', order);
  qs.append('contentRating[]', 'safe');
  qs.append('contentRating[]', 'suggestive');

  let chapters: RelayMangaChapter[] = [];
  let total = 0;
  let dataCount = 0;
  try {
    const res = await fetchWithTimeout(
      `${MANGADEX_API}/manga/${encodeURIComponent(id)}/feed?${qs.toString()}`,
      { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } },
      UPSTREAM_TIMEOUT_MS,
      fetchFn,
    );
    if (res.ok) {
      const json = (await res.json()) as {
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
          relationships?: Array<{ type?: string; attributes?: { name?: string } }>;
        }>;
        total?: number;
      };
      dataCount = json.data?.length ?? 0;
      for (const row of json.data ?? []) {
        if (!row.id || !row.attributes) continue;
        const ext =
          typeof row.attributes.externalUrl === 'string' &&
          /^https:\/\//i.test(row.attributes.externalUrl.trim())
            ? row.attributes.externalUrl.trim()
            : null;
        const pages = typeof row.attributes.pages === 'number' ? row.attributes.pages : 0;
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
      total = typeof json.total === 'number' ? json.total : chapters.length;
    }
  } catch {
    // Fall through to title backup if MangaDex feed failed
  }

  const hasReadable = chapters.some((c) => c.pages > 0 && !c.externalUrl);
  if (!hasReadable && lang === 'en' && (opts.title || opts.altTitle)) {
    const backup = await findMangaPillMatch(
      [opts.altTitle ?? '', opts.title ?? ''],
      opts.origin,
      fetchFn,
    );
    if (backup) {
      const backupRes = await getMangaChaptersRelay(
        {
          mangaId: backup.id,
          language: lang,
          order,
          offset,
          limit,
          origin: opts.origin,
        },
        fetchFn,
      );
      if (backupRes.chapters.length > 0) {
        return backupRes;
      }
    }
  }

  return {
    chapters,
    total,
    hasMore: offset + dataCount < total,
  };
}

export async function getMangaPagesRelay(
  opts: { chapterId: string; dataSaver?: boolean; origin: string },
  fetchFn: typeof fetch = fetch,
): Promise<{ chapterId: string; pages: string[]; dataSaver: boolean }> {
  const chapterId = opts.chapterId.trim();
  const dataSaver = opts.dataSaver ?? true;

  if (chapterId.startsWith('mp:')) {
    const chPath = chapterId.slice(3).replace(/^\/+/, '');
    if (!isSafeMangaPillChapterPath(chPath)) throw new Error('Invalid chapter identifier');
    const res = await fetchWithTimeout(
      `${MANGAPILL_BASE}/${chPath}`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36',
          Accept: 'text/html',
        },
      },
      UPSTREAM_TIMEOUT_MS,
      fetchFn,
    );
    if (!res.ok) throw new Error(`MangaPill HTTP ${res.status}`);
    const html = await res.text();
    const rawPages = Array.from(
      html.matchAll(/<img[^>]+class="[^"]*js-page[^"]*"[^>]+data-src="([^"]+)"/gi),
    ).map((m) => decodeHtml(m[1]?.trim() ?? ''));
    const pages = rawPages
      .map((u) => wrapProxyImageUrl(opts.origin, u))
      .filter((u): u is string => Boolean(u));
    return { chapterId, pages, dataSaver: false };
  }

  if (!/^[a-z0-9-]+$/i.test(chapterId)) throw new Error('Invalid chapter identifier');
  const res = await fetchWithTimeout(
    `${MANGADEX_API}/at-home/server/${encodeURIComponent(chapterId)}`,
    { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } },
    UPSTREAM_TIMEOUT_MS,
    fetchFn,
  );
  if (!res.ok) throw new Error(`MangaDex HTTP ${res.status}`);
  const json = (await res.json()) as {
    baseUrl?: string;
    chapter?: { hash?: string; data?: string[]; dataSaver?: string[] };
  };
  const baseUrl = typeof json.baseUrl === 'string' ? json.baseUrl.replace(/\/+$/, '') : '';
  const hash = json.chapter?.hash ?? '';
  if (!/^https:\/\//i.test(baseUrl) || !hash) {
    throw new Error('Could not load chapter pages');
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
    .map((file) => wrapProxyImageUrl(opts.origin, `${baseUrl}/${modeSegment}/${hash}/${encodeURIComponent(file)}`))
    .filter((u): u is string => Boolean(u));

  return { chapterId, pages, dataSaver };
}

export async function proxyMangaImage(
  rawUrlParam: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const parsed = isAllowedMangaImageUrl(rawUrlParam);
  if (!parsed) {
    return new Response('Invalid or disallowed image URL', { status: 400 });
  }

  let edgeCache: Cache | undefined;
  try {
    edgeCache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  } catch {
    edgeCache = undefined;
  }
  const cacheKey = new Request(parsed.toString(), { method: 'GET' });
  if (edgeCache) {
    try {
      const hit = await edgeCache.match(cacheKey);
      if (hit) return hit;
    } catch {
      // Ignore edge cache lookup failures
    }
  }

  const headers: Record<string, string> = {
    'User-Agent':
      parsed.hostname.toLowerCase() === 'cdn.readdetectiveconan.com'
        ? 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36'
        : USER_AGENT,
    Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5',
  };
  if (parsed.hostname.toLowerCase() === 'cdn.readdetectiveconan.com') {
    headers.Referer = `${MANGAPILL_BASE}/`;
  }

  const upstream = await fetchWithTimeout(parsed.toString(), { headers }, UPSTREAM_TIMEOUT_MS, fetchFn);
  if (!upstream.ok || !upstream.body) {
    return new Response(`Upstream image error (${upstream.status})`, {
      status: upstream.status >= 400 ? upstream.status : 502,
    });
  }
  const contentType = upstream.headers.get('content-type') ?? 'image/jpeg';
  if (!/^image\//i.test(contentType)) {
    return new Response('Upstream response is not an image', { status: 502 });
  }

  const out = new Response(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=86400',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    },
  });
  if (edgeCache) {
    try {
      await edgeCache.put(cacheKey, out.clone());
    } catch {
      // Cache API put failure must never break image delivery
    }
  }
  return out;
}
