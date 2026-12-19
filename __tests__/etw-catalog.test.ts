import fs from 'fs';
import path from 'path';
import {
  buildEtwWebUrl,
  clearEtwCache,
  etwSlug,
  fetchEtwDetail,
  fetchEtwHome,
  normalizeEtwHome,
  normalizeEtwItem,
  normalizeEtwSearch,
  searchEtw,
} from '@/src/services/EtwCatalogService';

const rawItem = (over: Record<string, unknown> = {}) => ({
  contentId: 'T3X9OGJVtA',
  contentName: '#Balu Geetha',
  contentType: 'Videos',
  description: 'A story about Balu and Geetha.',
  duration: 7861,
  rating: 5,
  ageRating: 'U/A 13+',
  releasedAt: '2026-11-05',
  isPremium: true,
  genres: [{ genreId: 'g1', genreName: 'Love Story' }],
  languages: [{ languageId: 'l1', languageName: 'Telugu' }],
  images: [
    {
      imageType: 'horizontalWithoutTitle',
      imageUrl: 'https://dxkcfokobeg0u.cloudfront.net/v1/images/backdrop.jpg',
    },
    {
      imageType: 'image2x3WithTitle',
      imageUrl: 'https://dxkcfokobeg0u.cloudfront.net/v1/images/poster.jpg',
    },
    {
      imageType: 'image2x3WithTitleP1',
      imageUrl: 'https://dxkcfokobeg0u.cloudfront.net/v1/images/p1.jpg',
    },
    {
      imageType: 'verticalWithTitle',
      imageUrl: 'javascript:alert(1)',
    },
  ],
  ...over,
});

describe('ETV Win catalog service', () => {
  it('normalizes an ETV item and picks safe poster/backdrop images', () => {
    const item = normalizeEtwItem(rawItem());
    expect(item).toMatchObject({
      id: 'T3X9OGJVtA',
      title: '#Balu Geetha',
      contentType: 'Videos',
      posterUrl: 'https://dxkcfokobeg0u.cloudfront.net/v1/images/p1.jpg',
      backdropUrl: 'https://dxkcfokobeg0u.cloudfront.net/v1/images/backdrop.jpg',
      durationSeconds: 7861,
      rating: 5,
      ageRating: 'U/A 13+',
      releasedAt: '2026-11-05',
      isPremium: true,
      genres: ['Love Story'],
      languages: ['Telugu'],
    });
    expect(item?.webUrl).toBe(
      'https://www.etvwin.com/movies/balu-geetha/T3X9OGJVtA',
    );
  });

  it('drops items without an id or title and rejects non-https images', () => {
    expect(normalizeEtwItem(rawItem({ contentId: '' }))).toBeNull();
    expect(normalizeEtwItem(rawItem({ contentName: '  ' }))).toBeNull();
    expect(normalizeEtwItem(null)).toBeNull();

    const item = normalizeEtwItem(
      rawItem({
        images: [
          { imageType: 'image2x3WithTitle', imageUrl: 'http://insecure.example/x.jpg' },
          { imageType: 'image2x3WithoutTitle', imageUrl: 'javascript:alert(1)' },
        ],
      }),
    );
    expect(item?.posterUrl).toBeUndefined();
    expect(item?.backdropUrl).toBeUndefined();
  });

  it('normalizes the home payload into deduplicated shelves', () => {
    const sections = normalizeEtwHome({
      status: 200,
      data: [
        {
          layoutSectionId: 'LQgJUFr0Nc',
          layoutName: 'Banner',
          contents: [rawItem(), rawItem(), rawItem({ contentId: 'second' })],
        },
        {
          layoutSectionId: 'empty',
          layoutName: 'Empty Shelf',
          contents: [],
        },
        {
          layoutSectionId: 'live',
          layoutName: 'Live TV',
          contents: [
            rawItem({
              contentId: 'LRuTsOccN6',
              contentName: 'ETV Telugu',
              contentType: 'LiveTV',
            }),
          ],
        },
      ],
    });
    expect(sections).toHaveLength(2);
    expect(sections[0].title).toBe('Banner');
    expect(sections[0].items.map((item) => item.id)).toEqual([
      'T3X9OGJVtA',
      'second',
    ]);
    expect(sections[1].title).toBe('Live TV');
    expect(sections[1].items[0].contentType).toBe('LiveTV');
  });

  it('normalizes search results and total counts', () => {
    const result = normalizeEtwSearch(
      {
        status: 200,
        totalRecords: 693,
        data: [rawItem(), rawItem()],
      },
      2,
    );
    expect(result).toEqual({
      items: [expect.objectContaining({ id: 'T3X9OGJVtA' })],
      total: 693,
      page: 2,
    });
  });

  it('builds website URLs matching ETV Win routes', () => {
    expect(etwSlug('Gandhi Tatha Chettu')).toBe('gandhi-tatha-chettu');
    expect(etwSlug('& Friends!')).toBe('and-friends');
    expect(buildEtwWebUrl('Series', 'Tholubommalu', 'RiPVdy7Rdw')).toBe(
      'https://www.etvwin.com/series/tholubommalu/RiPVdy7Rdw',
    );
    expect(buildEtwWebUrl('Episodes', 'Kannamma', 'TfoF0AK88m')).toBe(
      'https://www.etvwin.com/episodes/kannamma/TfoF0AK88m',
    );
    expect(buildEtwWebUrl('LiveTV', 'ETV Telugu', 'LRuTsOccN6')).toBe(
      'https://www.etvwin.com/live-tv',
    );
  });

  it('fetches, caches and treats in-body 204 as empty data', async () => {
    clearEtwCache();
    const originalFetch = global.fetch;
    const fetchMock = jest.fn(async (url: string) => {
      if (url.includes('HomePage')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 200,
            data: [
              {
                layoutSectionId: 'home',
                layoutName: 'Trending Now',
                contents: [rawItem()],
              },
            ],
          }),
        } as unknown as Response;
      }
      if (url.includes('searchText=Empty')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 204, message: 'No Data Available' }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          data: rawItem({ casts: [{ castName: 'Sukriti Veni' }] }),
        }),
      } as unknown as Response;
    });
    (global as unknown as { fetch: typeof fetch }).fetch =
      fetchMock as unknown as typeof fetch;

    try {
      const home = await fetchEtwHome();
      expect(home).toHaveLength(1);
      expect(home[0].title).toBe('Trending Now');

      // Cached second call does not hit the network.
      const cached = await fetchEtwHome();
      expect(cached).toBe(home);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const empty = await searchEtw('Empty');
      expect(empty).toEqual({ items: [], total: 0, page: 1 });

      const detail = await fetchEtwDetail('T3X9OGJVtA');
      expect(detail?.casts).toEqual(['Sukriti Veni']);
    } finally {
      (global as unknown as { fetch: typeof fetch }).fetch = originalFetch;
      clearEtwCache();
    }
  });

  it('wires the dedicated ETV Win catalog into the provider screen', () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), 'src/screens/ProviderDetailScreen.tsx'),
      'utf8',
    );
    expect(source).toContain('<EtwCatalogView');
    expect(source).toContain("provider.id === 'etv_win'");
  });
});
