/**
 * Batch 21 regression tests:
 *  1. UI/Header/Category polish:
 *     - BrowseChips uses explicit loaded Inter fonts + uniform height + numberOfLines (fixes 'Anim' clip)
 *     - GenreGrid Movies/TV toggles and tile labels use explicit Inter fonts + uniform pill height
 *     - SearchScreen media filter pills use explicit Inter fonts + uniform pill height
 *     - ViewMoreScreen uses 40dp circular back surface + HEADER.rowHeight + displayMedium font
 *     - AdultVaultScreen removes maxHeight: 48 tab clipping, unifies 34dp pill tabs/chips,
 *       pins All (N) pill at left edge, renders feedHeader outside FlatList padding,
 *       uses bottom-sheet Filters & Sort modal, and cleans dead styles
 *  2. Hentai 18+ alias priority, matching, fallback, and refusal diagnostics:
 *     - Non-Latin TMDB alt titles / kanji originalTitle never crowd out AniList romaji aliases
 *     - RedTube & Eporner fallback both query the Latin romaji alias
 *     - Eporner LQ fallback (`lq=1`) runs only after strict `lq=0` yields no accepted match
 *     - "The Animation" / OVA / Uncensored format noise stripped cleanly in matching
 *     - Japanese particles stripped in long romaji titles; long distinctive titles allow ≥75% + prefix match
 *     - Token-span compact matching: "Kuroinu" matches "Kuro Inu" and "Boku no Pico" matches "Bokuno Pico",
 *       while "Overflow" does NOT false-match "Buffer Overflowing"
 *     - Clear duration-mismatch refusal message distinguishes runtime mismatch from missing title
 *     - AnimeAliasService prefers isAdult entries and falls back to originalTitle on miss
 *     - DetailScreen orders AniList aliases ahead of TMDB alts and passes workTitle cleanly
 */
jest.mock('@/src/firebase/vip/api', () => ({
  fetchVipCatalogConfig: jest.fn(),
}));

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  coreAdultTitleTokens,
  isLatinSearchableTitle,
  resolveAdultVideoByTitle,
  scoreAdultTitleCandidates,
  stripAdultFormatNoise,
  stripSubtitleSuffix,
  tokenizeAdultTitle,
  type AdultVideoItem,
} from '@/src/services/AdultCatalogService';
import {
  clearAnimeAliasCacheForTest,
  fetchAnimeTitleAliases,
} from '@/src/services/AnimeAliasService';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const videoItem = (over: Partial<AdultVideoItem>): AdultVideoItem => ({
  id: 'ep1',
  title: 'Sample Title',
  thumbUrl: 'https://cdn.example.com/t.jpg',
  durationSec: 1500,
  durationLabel: '25:00',
  views: 500,
  rating: '4.5',
  tags: [],
  embedUrl: 'https://www.eporner.com/embed/ep1/',
  ...over,
});

describe('Batch 21: header, tab, and category UI fixes', () => {
  it('uses explicit loaded Inter fonts and numberOfLines on BrowseChips to prevent Android glyph clipping', () => {
    const src = read('src/components/BrowseChips.tsx');
    expect(src).toContain('FONT.bodySemiBold');
    expect(src).toContain('FONT.bodyMedium');
    expect(src).toContain('includeFontPadding: false');
    expect(src).toContain('numberOfLines={1}');
    expect(src).toContain('minHeight: 36');
  });

  it('aligns GenreGrid toggles, SearchScreen pills, and ViewMoreScreen header with design tokens', () => {
    const genre = read('src/components/GenreGrid.tsx');
    expect(genre).toContain('minHeight: 32');
    expect(genre).toContain('FONT.bodySemiBold');
    expect(genre).toContain('FONT.bodyMedium');
    expect(genre).toContain('FONT.displayMedium');

    const search = read('src/screens/SearchScreen.tsx');
    expect(search).toContain('minHeight: 34');
    expect(search).toContain('FONT.bodySemiBold');
    expect(search).toContain('includeFontPadding: false');

    const viewMore = read('src/screens/ViewMoreScreen.tsx');
    expect(viewMore).toContain('HEADER.rowHeight');
    expect(viewMore).toContain('width: 40');
    expect(viewMore).toContain('FONT.displayMedium');
  });

  it('removes tab clipping, horizontal feedHeader jump, mismatched pill heights, and dead styles in AdultVaultScreen', () => {
    const vault = read('src/screens/AdultVaultScreen.tsx');
    expect(vault).not.toContain('maxHeight: 48');
    expect(vault).toContain('style={styles.tabStrip}');
    expect(vault).toContain('flexGrow: 0');
    expect(vault).toContain('headerIconBtn');
    expect(vault).toContain('headerSubtitle');
    expect(vault).toContain('sheetBackdrop');
    expect(vault).toContain('sheetHandle');
    expect(vault).toContain('includeFontPadding: false');
    // feedHeader is rendered once right inside the videos branch, above loading/error/FlatList.
    const videosBranch = vault.slice(vault.lastIndexOf("{tab === 'videos' ? ("));
    expect(videosBranch.slice(0, 120)).toContain('{feedHeader}');
    // Leftover dead styles are gone.
    expect(vault).not.toContain('feedHeaderWrap:');
    expect(vault).not.toContain('spaciousChipRow:');
    expect(vault).not.toContain('favBtnActive:');
    expect(vault).not.toContain('sectionBar:');
    expect(vault).not.toContain('topRightIconBtn:');
    // Double margin on header buttons removed.
    expect(vault).not.toContain('marginLeft: 6,');
  });
});

describe('Batch 21: hentai alias priority, matching, and diagnostics', () => {
  const origFetch = global.fetch;
  afterEach(() => {
    global.fetch = origFetch;
    clearAnimeAliasCacheForTest();
  });

  it('strips format noise and Japanese particles cleanly for matching while preserving tokenizeAdultTitle API', () => {
    expect(isLatinSearchableTitle('黒獣')).toBe(false);
    expect(isLatinSearchableTitle('Kuroinu')).toBe(true);
    expect(stripSubtitleSuffix('Kuroinu 〜気高き聖女〜')).toBe('Kuroinu');
    expect(stripAdultFormatNoise('Discipline: The Animation OVA Uncensored')).toBe('discipline');
    expect(coreAdultTitleTokens('Boku no Pico The Animation')).toEqual(['boku', 'pico']);
    expect(coreAdultTitleTokens('Kuroinu Kedakaki Seijo wa Hakudaku ni Somaru')).toEqual([
      'kuroinu',
      'kedakaki',
      'seijo',
      'hakudaku',
      'somaru',
    ]);
    // Public tokenizeAdultTitle contract unchanged.
    expect(tokenizeAdultTitle('Some Name The Animation Season 2 Episode 3')).toContain('animation');
  });

  it('matches "The Animation" titles against uploads without "The Animation", and handles spaceless romaji safely', () => {
    const animHits = scoreAdultTitleCandidates(
      [videoItem({ id: 'disc1', title: 'Discipline Episode 1 Uncensored', durationSec: 1620 })],
      tokenizeAdultTitle('Discipline: The Animation'),
      1680,
      'discipline the animation',
      { episode: 1 },
    );
    expect(animHits.map((h) => h.item.id)).toEqual(['disc1']);
    expect(animHits[0].phraseMatch).toBe(true);

    const splitRomaji = scoreAdultTitleCandidates(
      [videoItem({ id: 'kuro', title: 'Kuro Inu Episode 01', durationSec: 1600 })],
      tokenizeAdultTitle('Kuroinu'),
      1600,
      'kuroinu',
    );
    expect(splitRomaji.map((h) => h.item.id)).toEqual(['kuro']);

    const joinedRomaji = scoreAdultTitleCandidates(
      [videoItem({ id: 'boku', title: 'Bokuno Pico Ep 1', durationSec: 1800 })],
      tokenizeAdultTitle('Boku no Pico'),
      1800,
      'boku no pico',
    );
    expect(joinedRomaji.map((h) => h.item.id)).toEqual(['boku']);

    // Guard: short/single-word titles must NOT false-match unrelated substrings.
    const falseSub = scoreAdultTitleCandidates(
      [videoItem({ id: 'bad', title: 'Buffer Overflowing Tech Clip', durationSec: 1500 })],
      tokenizeAdultTitle('Overflow'),
      1500,
      'overflow',
    );
    expect(falseSub).toEqual([]);
  });

  it('does not let kanji/Cyrillic TMDB alt titles crowd out AniList romaji aliases on Eporner or RedTube', async () => {
    const seenUrls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes('/api/v2/video/search/')) {
        return { ok: true, json: async () => ({ total_pages: 1, videos: [] }) };
      }
      if (url.includes('api.redtube.com')) {
        const parsed = new URL(url);
        const search = parsed.searchParams.get('search') ?? '';
        if (search.toLowerCase().includes('kuroinu')) {
          return {
            ok: true,
            json: async () => ({
              count: 1,
              videos: [
                {
                  video: {
                    video_id: '777',
                    title: 'Kuroinu Episode 01 Uncensored',
                    duration: '28:00',
                    views: 5000,
                    rating: '90',
                    default_thumb: 'https://cdn.example.com/rt.jpg',
                    embed_url: 'https://embed.redtube.com/?id=777',
                  },
                },
              ],
            }),
          };
        }
        return { ok: true, json: async () => ({ count: 0, videos: [] }) };
      }
      if (url.includes('redtube.com/777')) {
        return {
          ok: true,
          text: async () => `mediaDefinition: [{"format":"mp4","videoUrl":"/media/mp4?id=777"}],\n`,
        };
      }
      if (url.includes('redtube.com/media/mp4?id=777')) {
        return {
          ok: true,
          json: async () => [{ quality: '720', videoUrl: 'https://cdn.example.com/kuroinu.mp4' }],
        };
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;

    const match = await resolveAdultVideoByTitle({
      title: 'Dark Beast Maidens',
      originalTitle: '黒獣 〜気高き聖女は白濁に染まる〜',
      altTitles: [
        '黑獸',
        'Чёрный зверь',
        '검은 짐승',
        'สัตว์ร้ายสีดำ',
        'الوحش الأسود',
        'Kuroinu',
      ],
      episode: 1,
      expectedRuntimeMinutes: 28,
    });
    expect(match.streams.videoId).toBe('rt:777');
    expect(seenUrls.some((u) => u.includes('kuroinu'))).toBe(true);
    expect(seenUrls.some((u) => u.includes('api.redtube.com') && u.includes('kuroinu'))).toBe(true);
  });

  it('tries Eporner lq=1 fallback only when strict lq=0 searches find no accepted match', async () => {
    const seenUrls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes('/api/v2/video/search/')) {
        const lq = new URL(url).searchParams.get('lq');
        if (lq === '1') {
          return {
            ok: true,
            json: async () => ({
              total_pages: 1,
              videos: [
                {
                  id: 'classic-ova',
                  title: 'Night Shift Nurses Episode 1',
                  length_sec: 1600,
                  length_min: '26:40',
                  views: 800,
                  embed: 'https://www.eporner.com/embed/classic-ova/',
                  default_thumb: { src: 'https://cdn.example.com/c.jpg' },
                },
              ],
            }),
          };
        }
        return { ok: true, json: async () => ({ total_pages: 1, videos: [] }) };
      }
      if (url.includes('api.redtube.com')) {
        return { ok: true, json: async () => ({ count: 0, videos: [] }) };
      }
      if (url.includes('/embed/classic-ova/')) {
        return {
          ok: true,
          text: async () =>
            `EP.video.player.vid = 'classic-ova'; EP.video.player.hash = 'ce914a2f38a085e39220ed1001698243';`,
        };
      }
      if (url.includes('/xhr/video/')) {
        return {
          ok: true,
          json: async () => ({
            available: true,
            vid: 'classic-ova',
            duration: 1600,
            sources: { mp4: { '480p': { labelShort: '480p', src: 'https://cdn.example.com/c.mp4' } } },
          }),
        };
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;

    const match = await resolveAdultVideoByTitle({
      title: 'Night Shift Nurses',
      expectedRuntimeMinutes: 27,
    });
    expect(match.streams.videoId).toBe('classic-ova');
    expect(seenUrls.some((u) => u.includes('lq=0'))).toBe(true);
    expect(seenUrls.some((u) => u.includes('lq=1'))).toBe(true);
  });

  it('reports runtime mismatch explicitly instead of generic "not close enough"', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/video/search/')) {
        return {
          ok: true,
          json: async () => ({
            total_pages: 1,
            videos: [
              {
                id: 'comp',
                title: 'Kuroinu Complete OVA',
                length_sec: 4800,
                length_min: '80:00',
                views: 5000,
                embed: 'https://www.eporner.com/embed/comp/',
                default_thumb: { src: 'https://cdn.example.com/c.jpg' },
              },
            ],
          }),
        };
      }
      return { ok: true, json: async () => ({ count: 0, videos: [] }) };
    }) as unknown as typeof fetch;

    await expect(
      resolveAdultVideoByTitle({
        title: 'Kuroinu',
        expectedRuntimeMinutes: 25,
      }),
    ).rejects.toThrow(/expected ~25m runtime \(closest: 80m\)/);
  });

  it('prefers isAdult AniList hits and falls back to originalTitle when English search misses', async () => {
    const queries: string[] = [];
    global.fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { variables?: { search?: string } };
      const search = body.variables?.search ?? '';
      queries.push(search);
      if (search === 'Black Maiden') {
        return new Response(
          JSON.stringify({
            data: {
              Page: {
                media: [
                  {
                    title: { romaji: 'SFW Maiden', english: 'Black Maiden' },
                    isAdult: false,
                    duration: 24,
                    startDate: { year: 2012 },
                  },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            Page: {
              media: [
                {
                  title: { romaji: 'Kuroinu', english: 'Black Maiden', native: '黒獣' },
                  synonyms: ['Kuroinu: Kedakaki Seijo'],
                  isAdult: true,
                  duration: 28,
                  startDate: { year: 2012 },
                },
              ],
            },
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const result = await fetchAnimeTitleAliases({
      title: 'Black Maiden',
      originalTitle: '黒獣',
      year: 2012,
      preferAdult: true,
    });
    expect(queries).toEqual(['Black Maiden', '黒獣']);
    expect(result.aliases).toEqual(['Kuroinu', 'Kuroinu: Kedakaki Seijo']);
    expect(result.durationMinutes).toBe(28);
  });

  it('orders AniList aliases before TMDB alts and passes clean workTitle in DetailScreen', () => {
    const detail = read('src/screens/DetailScreen.tsx');
    expect(detail).toContain('preferAdult: true');
    expect(detail).toContain('originalTitle,');
    const aniIdx = detail.indexOf("aniListRes.status === 'fulfilled' ? aniListRes.value.aliases");
    const tmdbIdx = detail.indexOf("tmdbAltsRes.status === 'fulfilled' ? tmdbAltsRes.value");
    expect(aniIdx).toBeGreaterThan(0);
    expect(tmdbIdx).toBeGreaterThan(aniIdx);
    expect(detail).toContain('title: workTitle,');
  });
});
