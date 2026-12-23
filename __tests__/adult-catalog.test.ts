jest.mock('@/src/firebase/vip/api', () => ({
  fetchVipCatalogConfig: jest.fn(),
}));

import {
  ADULT_CATEGORIES,
  buildAdultPlaybackCandidates,
  epornerDurationMatches,
  epornerPayloadIdentity,
  ADULT_CATEGORY_GROUPS,
  epornerHexHashToBase36,
  extractEpornerHashFromHtml,
  fetchAdultVideos,
  interleaveAdultFeeds,
  resolveAdultVideoByTitle,
  tokenizeAdultTitle,
  parseVipPlaylistPayload,
  resolveAdultVideoStreams,
  type AdultVideoItem,
} from '@/src/services/AdultCatalogService';
import { vipDebugHost, vipDebugLog } from '@/src/utils/vipDebug';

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

  it('keeps the vault chip row short and unambiguous', () => {
    expect(ADULT_CATEGORY_GROUPS.length).toBeLessThanOrEqual(10);
    expect(ADULT_CATEGORY_GROUPS[0].id).toBe('mixed');
    expect(ADULT_CATEGORY_GROUPS[0].query).toBe('__mixed__');
    const ids = new Set(ADULT_CATEGORY_GROUPS.map((c) => c.id));
    expect(ids.size).toBe(ADULT_CATEGORY_GROUPS.length);
    // Every group shares the AdultCategory shape the screen already consumes.
    for (const group of ADULT_CATEGORY_GROUPS) {
      expect(typeof group.label).toBe('string');
      expect(group.label.length).toBeGreaterThan(0);
      expect(typeof group.query).toBe('string');
    }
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

  it('prefers the player assignment over an earlier related-video hash', () => {
    // An embed page can carry related-video hashes anywhere in the markup; the
    // generic first-match used to grab one of those and play a different movie.
    const html = `
      <script>var related = { hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1' };</script>
      <script>EP.video.player.hash = 'ce914a2f38a085e39220ed1001698243';</script>
      <script>var other = { hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2' };</script>`;
    expect(extractEpornerHashFromHtml(html)).toBe(
      'ce914a2f38a085e39220ed1001698243',
    );
  });

  it('accepts a generic hash only when the whole page agrees on it', () => {
    const agreeing = `
      <script>a.hash = 'ce914a2f38a085e39220ed1001698243';</script>
      <script>b["hash"] = "CE914A2F38A085E39220ED1001698243";</script>`;
    expect(extractEpornerHashFromHtml(agreeing)).toBe(
      'ce914a2f38a085e39220ed1001698243',
    );
    // Several distinct hashes and no player assignment: ambiguous, refuse.
    const ambiguous = `
      <script>a.hash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1';</script>
      <script>b.hash = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2';</script>`;
    expect(extractEpornerHashFromHtml(ambiguous)).toBeNull();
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

describe('fetchAdultVideos empty-result fallback', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const epornerEmpty = () =>
    ({
      ok: true,
      json: async () => ({ total_pages: 1, videos: [] }),
    }) as unknown as Response;

  const epornerItem = (id: string) =>
    ({
      ok: true,
      json: async () => ({
        total_pages: 2,
        videos: [
          {
            id,
            title: `${id} title`,
            keywords: 'hd',
            views: 10,
            rate: '4.50',
            length_sec: 60,
            length_min: '1:00',
            embed: `https://www.eporner.com/embed/${id}/`,
            default_thumb: { src: 'https://cdn.example.com/t.jpg' },
          },
        ],
      }),
    }) as unknown as Response;

  const redTubeEmpty = () =>
    ({
      ok: true,
      json: async () => ({ count: 0, videos: [] }),
    }) as unknown as Response;

  const redTubeItem = () =>
    ({
      ok: true,
      json: async () => ({
        count: 20,
        videos: [
          {
            video: {
              video_id: '42',
              title: 'RedTube fallback item',
              duration: '1:00',
              views: 10,
              rating: '80',
              default_thumb: 'https://cdn.example.com/rt.jpg',
              embed_url: 'https://embed.redtube.com/?id=42',
            },
          },
        ],
      }),
    }) as unknown as Response;

  const isRedTube = (input: RequestInfo | URL) =>
    String(input).includes('api.redtube.com');

  it('mixed feed: empty Eporner success still falls back to RedTube', async () => {
    const fetchMock = jest.fn(async (input: RequestInfo | URL) =>
      isRedTube(input) ? redTubeItem() : epornerEmpty(),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await fetchAdultVideos({ categoryQuery: '__mixed__', page: 1 });

    // Same RedTube item from all three streams is deduped by interleaving.
    expect(res.items.map((i) => i.id)).toEqual(['rt:42']);
    expect(fetchMock.mock.calls.some(([input]) => isRedTube(input))).toBe(true);
  });

  it('mixed feed: one non-empty Eporner stream is enough, no RedTube call', async () => {
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      if (isRedTube(input)) return redTubeItem();
      const query = new URL(String(input)).searchParams.get('query');
      return query === 'all' ? epornerItem('ep1') : epornerEmpty();
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await fetchAdultVideos({ page: 1 });

    expect(res.items.map((i) => i.id)).toEqual(['ep1']);
    expect(fetchMock.mock.calls.some(([input]) => isRedTube(input))).toBe(false);
  });

  it('single category: empty Eporner success falls back to RedTube', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) =>
      isRedTube(input) ? redTubeItem() : epornerEmpty(),
    ) as unknown as typeof fetch;

    const res = await fetchAdultVideos({ categoryQuery: 'milf', page: 1 });

    expect(res.items.map((i) => i.id)).toEqual(['rt:42']);
  });

  it('hentai multi-feed: all feeds empty falls back to RedTube', async () => {
    const fetchMock = jest.fn(async (input: RequestInfo | URL) =>
      isRedTube(input) ? redTubeItem() : epornerEmpty(),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await fetchAdultVideos({ categoryQuery: 'hentai 18+', page: 1 });

    expect(res.items.map((i) => i.id)).toEqual(['rt:42']);
    expect(fetchMock.mock.calls.some(([input]) => isRedTube(input))).toBe(true);
  });

  it('all sources empty: throws aggregate error with per-source reasons', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) =>
      isRedTube(input) ? redTubeEmpty() : epornerEmpty(),
    ) as unknown as typeof fetch;

    await expect(
      fetchAdultVideos({ categoryQuery: 'milf', page: 1 }),
    ).rejects.toThrow(/Eporner: no results · RedTube: no results/);
  });

  it('all sources fail: aggregate error keeps sanitized reasons, no URLs', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (isRedTube(input)) {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }
      return { ok: false, status: 403, json: async () => ({}) } as unknown as Response;
    }) as unknown as typeof fetch;

    const err = (await fetchAdultVideos({ categoryQuery: 'milf', page: 1 }).catch(
      (e: unknown) => e as Error,
    )) as Error;
    expect(err.message).toMatch(/Eporner: HTTP 403 · RedTube: timeout/);
    expect(err.message).not.toMatch(/https?:\/\//);
  });

  it('mixed feed all fail: aggregate error instead of generic message', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) =>
      isRedTube(input)
        ? redTubeEmpty()
        : ({ ok: false, status: 503, json: async () => ({}) } as unknown as Response),
    ) as unknown as typeof fetch;

    await expect(fetchAdultVideos({ page: 1 })).rejects.toThrow(
      /Eporner: HTTP 503 · RedTube: no results/,
    );
  });
});

describe('VIP vault explore/streams error states (source guards)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { resolve } = require('node:path') as typeof import('node:path');
  const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

  it('explore error/loading branches key off displayedVideos so extras stay visible', () => {
    const screen = read('src/screens/AdultVaultScreen.tsx');
    expect(screen).toContain('loadingVideos && displayedVideos.length === 0');
    expect(screen).toContain('error && displayedVideos.length === 0');
    expect(screen).not.toContain('error && videos.length === 0');
    // Error banner + retry above the merged list, and retry reloads extras too.
    expect(screen).toContain('void loadTelegramSection();');
    expect(screen).toContain('void loadTeraboxSection();');
    expect(screen).toContain("'No videos returned by the catalog'");
  });

  it('grouped category chips lead the VIP entry screen, Browse All kept', () => {
    const screen = read('src/screens/AdultVaultScreen.tsx');
    // VIP opens on the Explore ('videos') tab with a group selected.
    expect(screen).toContain("useState<VaultTab>('videos')");
    expect(screen).toContain('useState(ADULT_CATEGORY_GROUPS[0])');
    // Categories render before SORT BY in the feed header (they used to sit
    // below it in a sideways-scrolling row, so the grouping was invisible
    // on entry), and wrap so every group shows at once.
    const header = screen.slice(screen.indexOf('const feedHeader'));
    expect(header.indexOf('CATEGORIES')).toBeGreaterThan(-1);
    expect(header.indexOf('CATEGORIES')).toBeLessThan(header.indexOf('SORT BY'));
    expect(header).toContain('ADULT_CATEGORY_GROUPS.map');
    expect(header).toContain('styles.catGroupGrid');
    expect(screen).toMatch(/catGroupGrid:\s*\{[^}]*flexWrap: 'wrap'/);
    // Granular Browse All stays, and a granular pick surfaces as a chip.
    expect(header).toContain('Browse All ({ADULT_CATEGORIES.length})');
    expect(screen).toContain('{ADULT_CATEGORIES.map((cat) => {');
    expect(header).toContain(
      '!ADULT_CATEGORY_GROUPS.some((g) => g.id === selectedCategory.id)',
    );
  });

  it('streams tab distinguishes load error from not-configured', () => {
    const screen = read('src/screens/AdultVaultScreen.tsx');
    expect(screen).toContain('streamsError');
    expect(screen).toContain("Couldn't load VIP playlist");
    expect(screen).toContain('No custom VIP playlist configured');
  });

  it('vip catalog config read is time-bounded', () => {
    const api = read('src/firebase/vip/api.ts');
    expect(api).toContain('VIP catalog config timed out');
    expect(api).toContain('8_000');
  });
});

describe('Batch 12-C VIP playback candidates + identity + debug log', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('orders HLS first, then MP4 nearest 720p (never 2160p first)', async () => {
    const mp4 = [2160, 1080, 720, 480, 360].map((h) => ({
      label: `${h}p`,
      url: `https://cdn.example.com/${h}.mp4`,
      height: h,
    }));
    const candidates = buildAdultPlaybackCandidates(
      'https://cdn.example.com/master.m3u8',
      mp4,
    );
    expect(candidates.map((c) => c.label)).toEqual([
      'Auto (HLS)',
      '720p',
      '480p',
      '1080p',
      '360p',
      '2160p',
    ]);
    // No HLS: MP4 chain still starts at 720p; dupes collapse.
    expect(
      buildAdultPlaybackCandidates(null, [...mp4, mp4[2]]).map((c) => c.label),
    ).toEqual(['720p', '480p', '1080p', '360p', '2160p']);
  });

  it('identity guard accepts any matching id field, rejects only all-mismatch', async () => {
    expect(epornerPayloadIdentity({ vid: 'AbC123' }, 'abc123')).toBe(true);
    // Internal numeric id first, catalog id in vid: must not false-reject.
    expect(epornerPayloadIdentity({ id: 98765, vid: 'abc123' }, 'abc123')).toBe(true);
    expect(epornerPayloadIdentity({ vid: 'other' }, 'abc123')).toBe(false);
    expect(epornerPayloadIdentity({}, 'abc123')).toBeNull();
  });

  it('duration guard refuses a resolved stream far off the searched length', () => {
    // Live-verified: the xhr duration equals the search length_sec exactly.
    expect(epornerDurationMatches(415, 415)).toBe(true);
    expect(epornerDurationMatches(1209, 1209)).toBe(true);
    // 20% tolerance absorbs rounding and encoder differences.
    expect(epornerDurationMatches(480, 415)).toBe(true);
    // A trailer/sample resolved for a feature: refuse.
    expect(epornerDurationMatches(1200, 7200)).toBe(false);
    expect(epornerDurationMatches(7200, 1200)).toBe(false);
    // Missing or unusable duration on either side: no verdict, never blocks.
    expect(epornerDurationMatches(undefined, 415)).toBeNull();
    expect(epornerDurationMatches(0, 415)).toBeNull();
    expect(epornerDurationMatches(415, undefined)).toBeNull();
  });

  it('resolved streams carry the failover candidate chain', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          `EP.video.player.vid = 'vid123'; EP.video.player.hash = 'ce914a2f38a085e39220ed1001698243';`,
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          available: true,
          vid: 'vid123',
          sources: {
            mp4: {
              '1080p': { labelShort: '1080p', src: 'https://cdn.example.com/1080.mp4' },
              '720p': { labelShort: '720p', src: 'https://cdn.example.com/720.mp4' },
            },
            hls: { auto: { src: 'https://cdn.example.com/master.m3u8?hash=x&ip=y' } },
          },
        }),
      } as unknown as Response);
    const resolved = await resolveAdultVideoStreams('vid123');
    expect(resolved.playbackCandidates.map((c) => c.kind)).toEqual([
      'hls',
      'mp4',
      'mp4',
    ]);
    expect(resolved.playbackCandidates[1].label).toBe('720p');
  });

  it('refuses when the embed page names a different video', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        `EP.video.player.vid = 'someone-else'; EP.video.player.hash = 'ce914a2f38a085e39220ed1001698243';`,
    } as unknown as Response);
    await expect(resolveAdultVideoStreams('vid123')).rejects.toThrow(
      /identity mismatch/i,
    );
  });

  it('retries a transient embed failure once', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          `EP.video.player.hash = 'ce914a2f38a085e39220ed1001698243';`,
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          available: true,
          vid: 'vid123',
          sources: {
            mp4: { '720p': { labelShort: '720p', src: 'https://cdn.example.com/720.mp4' } },
            hls: {},
          },
        }),
      } as unknown as Response);
    const resolved = await resolveAdultVideoStreams('vid123');
    expect(resolved.bestPlaybackUrl).toBe('https://cdn.example.com/720.mp4');
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it('tokenizes catalog titles without season/episode noise', () => {
    expect(tokenizeAdultTitle('Some Name The Animation Season 2 Episode 3')).toEqual(
      expect.arrayContaining(['some', 'name', 'animation']),
    );
    expect(
      tokenizeAdultTitle('Some Name The Animation Season 2 Episode 3'),
    ).not.toContain('season');
    // Single-letter words drop by design (they match nothing useful).
    expect(tokenizeAdultTitle('A: B! C?')).toEqual([]);
  });

  it('resolves a title only when a search hit covers enough of it', async () => {
    const searchResponse = {
      ok: true,
      json: async () => ({
        total_pages: 1,
        videos: [
          {
            id: 'goodmatch',
            title: 'Some Name The Animation Uncensored',
            length_sec: 1500,
            length_min: '25:00',
            views: 10,
            embed: 'https://www.eporner.com/embed/goodmatch/',
            default_thumb: { src: 'https://cdn.example.com/t.jpg' },
          },
          {
            id: 'otherclip',
            title: 'Totally Different Show Parody',
            length_sec: 600,
            views: 9000,
            embed: 'https://www.eporner.com/embed/otherclip/',
            default_thumb: { src: 'https://cdn.example.com/t.jpg' },
          },
        ],
      }),
    };
    const embedResponse = {
      ok: true,
      text: async () =>
        `EP.video.player.vid = 'goodmatch'; EP.video.player.hash = 'ce914a2f38a085e39220ed1001698243';`,
    };
    const xhrResponse = {
      ok: true,
      json: async () => ({
        available: true,
        vid: 'goodmatch',
        duration: 1500,
        sources: { mp4: { auto: { src: 'https://cdn.example.com/v.mp4' } } },
      }),
    };
    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/video/search/')) return searchResponse;
      if (url.includes('/embed/goodmatch/')) return embedResponse;
      if (url.includes('/xhr/video/')) return xhrResponse;
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;

    const match = await resolveAdultVideoByTitle({
      title: 'Some Name The Animation Season 1 Episode 2',
      expectedRuntimeMinutes: 25,
    });
    expect(match.streams.videoId).toBe('goodmatch');
    expect(match.matchedTitle).toContain('Some Name');
    expect(match.score).toBeGreaterThanOrEqual(0.6);
  });

  it('refuses when no search hit covers the title tokens', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        total_pages: 1,
        videos: [
          {
            id: 'otherclip',
            title: 'Totally Different Show Parody',
            length_sec: 600,
            views: 9000,
            embed: 'https://www.eporner.com/embed/otherclip/',
            default_thumb: { src: 'https://cdn.example.com/t.jpg' },
          },
        ],
      }),
    } as unknown as Response);
    await expect(
      resolveAdultVideoByTitle({ title: 'Some Name The Animation' }),
    ).rejects.toThrow(/closely enough|carries this title/);
  });

  it('refuses full-movie compilations for episode-length titles', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        total_pages: 1,
        videos: [
          {
            id: 'compilation',
            title: 'Some Name The Animation Complete Collection',
            length_sec: 14400,
            views: 9000,
            embed: 'https://www.eporner.com/embed/compilation/',
            default_thumb: { src: 'https://cdn.example.com/t.jpg' },
          },
        ],
      }),
    } as unknown as Response);
    await expect(
      resolveAdultVideoByTitle({
        title: 'Some Name The Animation Episode 3',
        expectedRuntimeMinutes: 24,
      }),
    ).rejects.toThrow(/closely enough|carries this title/);
  });

  it('vipDebugLog redacts URLs, query secrets and long hex', async () => {
    const spy = jest.spyOn(console, 'log').mockImplementation(() => {});
    vipDebugLog('resolve:sources', {
      host: vipDebugHost('https://dash.example.com/a/b.m3u8?hash=secret&ip=1.2.3.4'),
      reason: 'failed https://x.example.com/?hash=ce914a2f38a085e39220ed1001698243',
      candidates: 3,
    });
    if ((globalThis as { __DEV__?: boolean }).__DEV__) {
      const logged = JSON.stringify(spy.mock.calls);
      expect(logged).toContain('dash.example.com');
      expect(logged).not.toContain('secret');
      expect(logged).not.toContain('1.2.3.4');
      expect(logged).not.toContain('ce914a2f');
    } else {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
