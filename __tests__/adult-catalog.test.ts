jest.mock('@/src/firebase/vip/api', () => ({
  fetchVipCatalogConfig: jest.fn(),
}));

import {
  ADULT_CATEGORIES,
  epornerHexHashToBase36,
  extractEpornerHashFromHtml,
  fetchAdultVideos,
  interleaveAdultFeeds,
  parseVipPlaylistPayload,
  resolveAdultVideoStreams,
  type AdultVideoItem,
} from '@/src/services/AdultCatalogService';

describe('AdultCatalogService', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('provides at least 20 distinct adult categories', () => {
    expect(ADULT_CATEGORIES.length).toBeGreaterThanOrEqual(20);
    const ids = new Set(ADULT_CATEGORIES.map((c) => c.id));
    expect(ids.size).toBe(ADULT_CATEGORIES.length);
    const labels = ADULT_CATEGORIES.map((c) => c.label);
    expect(labels).toEqual(
      expect.arrayContaining(['Hentai 18+']),
    );
  });

  it('merges sibling hentai/3D feeds round-robin and dedupes repeated videos', async () => {
    const requested: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const query = url.searchParams.get('query') ?? '';
      requested.push(query);
      return {
        ok: true,
        json: async () => ({
          total_pages: 4,
          videos: [
            {
              id: `${query}-one`,
              title: `${query} one`,
              keywords: 'hentai, 3d',
              views: 100,
              rate: '4.40',
              length_sec: 300,
              length_min: '5:00',
              embed: 'https://www.eporner.com/embed/x/',
              default_thumb: { src: 'https://cdn.example.com/t.jpg' },
            },
            {
              // Repeated across feeds to prove dedupe after interleaving.
              id: 'shared-item',
              title: 'Shared',
              keywords: 'hentai',
              views: 200,
              rate: '4.80',
              length_sec: 400,
              length_min: '6:40',
              embed: 'https://www.eporner.com/embed/y/',
              default_thumb: { src: 'https://cdn.example.com/t2.jpg' },
            },
          ],
        }),
      } as unknown as Response;
    });

    const res = await fetchAdultVideos({
      categoryQuery: 'hentai 18+',
      order: 'top-weekly',
      page: 1,
    });

    expect(requested).toEqual(
      expect.arrayContaining([
        'hentai',
        '3d hentai',
        'hentai animation',
        'anime hentai',
        'hentai parody',
        'cartoon hentai',
        'sfm hentai',
        'blender hentai',
        'hentai cosplay',
        'cosplay hentai',
        'cosplay adult',
        'anime cosplay',
        'pov hentai',
        'hentai pov',
        'vr hentai',
        'first person hentai',
        'hentai uncensored',
        'uncensored hentai',
        'hentai english sub',
        'hentai rule 34',
        'anime porn',
        'animated adult',
      ]),
    );
    expect(requested.length).toBeGreaterThanOrEqual(6);
    // First round is one item from each distinct feed, in request order.
    expect(res.items.slice(0, requested.length).map((item) => item.id)).toEqual(
      requested.map((q) => `${q}-one`),
    );
    // Shared item appears once, after the first round.
    expect(res.items.filter((item) => item.id === 'shared-item')).toHaveLength(1);
    expect(res.totalPages).toBe(4);
  });

  it('converts 32-char Eporner hex hashes to base36 in 8-char chunks', () => {
    expect(epornerHexHashToBase36('ce914a2f38a085e39220ed1001698243')).toBe(
      '1lbcfu7fpmqqr14jmyvke3sqr',
    );
    expect(() => epornerHexHashToBase36('short')).toThrow();
  });

  it('extracts Eporner player hash from embed HTML', () => {
    const html = `<script>EP.video.player = {}; hash = 'ce914a2f38a085e39220ed1001698243';</script>`;
    expect(extractEpornerHashFromHtml(html)).toBe('ce914a2f38a085e39220ed1001698243');
    expect(extractEpornerHashFromHtml('<html>no hash</html>')).toBeNull();
  });

  it('fetches and maps 18+ videos from Eporner API v2', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        total_pages: 12,
        videos: [
          {
            id: 'abc123',
            title: 'Sample 18+ Clip',
            keywords: 'milf, hd, pov',
            views: 42000,
            rate: '4.60',
            length_sec: 900,
            length_min: '15:00',
            embed: 'https://www.eporner.com/embed/abc123/',
            default_thumb: { src: 'https://cdn.example.com/thumb.jpg' },
          },
        ],
      }),
    } as unknown as Response);

    const res = await fetchAdultVideos({ categoryQuery: 'milf', order: 'top-rated', page: 2 });
    expect(res.totalPages).toBe(12);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      id: 'abc123',
      title: 'Sample 18+ Clip',
      durationLabel: '15:00',
      rating: '4.60',
    });
  });

  it('resolves sorted MP4 qualities and HLS stream for a video', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        text: async () => `hash = 'ce914a2f38a085e39220ed1001698243'`,
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          available: true,
          sources: {
            mp4: {
              '360p': { labelShort: '360p', src: 'https://cdn.example.com/360.mp4' },
              '1080p': { labelShort: '1080p', src: 'https://cdn.example.com/1080.mp4' },
              '480p': { labelShort: '480p', src: 'https://cdn.example.com/480.mp4' },
            },
            hls: {
              auto: { src: 'https://cdn.example.com/master.m3u8' },
            },
          },
        }),
      } as unknown as Response);

    const resolved = await resolveAdultVideoStreams('7MMM8vxABhn');
    expect(resolved.hlsUrl).toBe('https://cdn.example.com/master.m3u8');
    expect(resolved.bestPlaybackUrl).toBe('https://cdn.example.com/master.m3u8');
    expect(resolved.mp4Qualities.map((q) => q.label)).toEqual(['1080p', '480p', '360p']);
  });

  it('interleaves diverse feeds in round-robin order without duplicates', () => {
    const mk = (id: string): AdultVideoItem => ({
      id,
      title: id,
      thumbUrl: 'https://cdn.example.com/t.jpg',
      durationSec: 60,
      durationLabel: '1:00',
      views: 10,
      rating: '4.5',
      tags: [],
      embedUrl: 'https://www.eporner.com/embed/1/',
    });
    const mixed = interleaveAdultFeeds([
      [mk('a1'), mk('a2')],
      [mk('b1'), mk('a1')],
      [mk('c1')],
    ]);
    expect(mixed.map((x) => x.id)).toEqual(['a1', 'b1', 'c1', 'a2']);
  });

  it('parses custom JSON VIP playlists', () => {
    const entries = parseVipPlaylistPayload(
      JSON.stringify([
        { id: '1', title: 'Private Stream', url: 'https://vip.example.com/stream.m3u8', isLive: true },
      ]),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].isLive).toBe(true);
  });
});
