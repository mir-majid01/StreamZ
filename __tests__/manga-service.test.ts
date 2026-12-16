import {
  browseManga,
  clearMangaServiceCache,
  fetchChapterPages,
  fetchMangaChapters,
  formatChapterTitle,
  mapRawMangaEntity,
  searchManga,
} from '@/src/services/MangaService';

describe('MangaService (Worker relay + direct MangaDex fallback, search, chapters & reader pages)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    clearMangaServiceCache();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('maps MangaDex entities cleanly with cover URLs and sanitized descriptions', () => {
    const mapped = mapRawMangaEntity({
      id: 'manga-1',
      attributes: {
        title: { en: 'Solo Leveling' },
        altTitles: [{ 'ja-ro': 'Ore Dake Level Up' }],
        description: { en: 'Arise! [Read more](https://example.com)' },
        status: 'completed',
        year: 2018,
        publicationDemographic: 'shounen',
        contentRating: 'safe',
        availableTranslatedLanguages: ['en', 'ja'],
        tags: [{ id: 't1', attributes: { name: { en: 'Action' } } }],
      },
      relationships: [
        { type: 'cover_art', attributes: { fileName: 'cover.jpg' } },
        { type: 'author', attributes: { name: 'Chugong' } },
      ],
    });

    expect(mapped).toMatchObject({
      id: 'manga-1',
      title: 'Solo Leveling',
      altTitle: 'Ore Dake Level Up',
      description: 'Arise! Read more',
      author: 'Chugong',
      status: 'completed',
      coverUrl: 'https://uploads.mangadex.org/covers/manga-1/cover.jpg.256.jpg',
      coverLargeUrl: 'https://uploads.mangadex.org/covers/manga-1/cover.jpg.512.jpg',
    });
  });

  it('falls back to direct MangaDex with safe/suggestive ratings when Worker gateway is unavailable', async () => {
    const requestedUrls: string[] = [];
    global.fetch = jest.fn(async (url) => {
      const s = String(url);
      if (s.includes('/manga/catalog')) {
        return new Response('unavailable', { status: 503 });
      }
      requestedUrls.push(s);
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'm1',
              attributes: { title: { en: 'One Piece' }, contentRating: 'safe' },
              relationships: [],
            },
          ],
          total: 1,
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const browsed = await browseManga({ category: 'action', page: 1, limit: 10 });
    expect(browsed.items[0].title).toBe('One Piece');
    expect(requestedUrls[0]).toContain('contentRating%5B%5D=safe');
    expect(requestedUrls[0]).toContain('includedTags%5B%5D=391b0423-d847-456f-aff0-8b0cfc03066b');

    const searched = await searchManga('Naruto', 1, 10);
    expect(searched.items).toHaveLength(1);
    expect(requestedUrls[1]).toContain('title=Naruto');
  });

  it('filters unreadable empty chapters and constructs chapter page URLs safely', async () => {
    global.fetch = jest.fn(async (url) => {
      const s = String(url);
      if (s.includes('/manga/chapters') || s.includes('/manga/pages')) {
        return new Response('unavailable', { status: 503 });
      }
      if (s.includes('/feed?')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'ch-broken',
                attributes: { chapter: '0', pages: 0, externalUrl: null },
                relationships: [],
              },
              {
                id: 'ch-1',
                attributes: { chapter: '1', title: 'Beginnings', pages: 18, translatedLanguage: 'en' },
                relationships: [{ type: 'scanlation_group', attributes: { name: 'TeamA' } }],
              },
            ],
            total: 2,
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          baseUrl: 'https://cmd.mangadex.example',
          chapter: {
            hash: 'abc123',
            dataSaver: ['p1.jpg', 'p2.jpg'],
            data: ['p1.png', 'p2.png'],
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const feed = await fetchMangaChapters('manga-1');
    expect(feed.chapters).toHaveLength(1);
    expect(formatChapterTitle(feed.chapters[0])).toBe('Ch. 1 — Beginnings');

    const pages = await fetchChapterPages('ch-1', { dataSaver: true });
    expect(pages.pages).toEqual([
      'https://cmd.mangadex.example/data-saver/abc123/p1.jpg',
      'https://cmd.mangadex.example/data-saver/abc123/p2.jpg',
    ]);
  });

  it('uses the Cloudflare Worker manga gateway when healthy and translates Android cancel errors', async () => {
    global.fetch = jest.fn(async (url) => {
      const s = String(url);
      if (s.includes('/manga/catalog?')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'mp:1/berserk',
                title: 'Berserk',
                description: 'Dark fantasy.',
                coverUrl: 'https://worker.example/manga/img?url=cover',
                status: 'ongoing',
                year: 1989,
                contentRating: 'safe',
                tags: ['Action'],
                availableLanguages: ['en'],
              },
            ],
            total: 1,
            hasMore: false,
          }),
          { status: 200 },
        );
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    const catalog = await browseManga({ category: 'popular', page: 1, limit: 10 });
    expect(catalog.items).toHaveLength(1);
    expect(catalog.items[0].id).toBe('mp:1/berserk');

    clearMangaServiceCache();
    global.fetch = jest.fn(async () => {
      throw new Error('fetch failed: Fetch request has been canceled');
    }) as typeof fetch;

    await expect(browseManga({ category: 'action', page: 1, limit: 10 })).rejects.toThrow(
      'Manga catalog request timed out. Tap Try again.',
    );
  });
});
