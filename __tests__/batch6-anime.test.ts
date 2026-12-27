jest.mock('@/src/config/env', () => ({
  FLIXQUEST_CONFIG: { enabled: true, url: 'https://fq.example' },
}));

import { StreamflixService } from '@/src/services/StreamflixService';
import {
  FlixQuestService,
  orderServersForAnime,
} from '@/src/services/FlixQuestService';
import { computeAbsoluteEpisode } from '@/src/utils/animeIdentity';
import { rankSources, type RankableSource } from '@/src/utils/sourceRanking';

const make = (
  over: Partial<RankableSource> & Pick<RankableSource, 'id' | 'extractor'>,
): RankableSource => ({ kind: 'hls', uri: '', subtitles: [], ...over });

describe('batch6 anime ranking', () => {
  const directEnglish = make({
    id: 'vidrock-en',
    extractor: 'vidrock',
    language: 'English',
    uri: 'https://cdn.example/en.m3u8',
    subtitles: [{ label: 'English', file: 'https://cdn.example/en.vtt' }],
  });
  const directUndeclared = make({
    id: 'hexa-x',
    extractor: 'hexa',
    uri: 'https://cdn.example/x.m3u8',
  });
  const tooniboy = make({
    id: 'tooniboy-hindi',
    extractor: 'tooniboy',
    language: 'Hindi',
    extractUrl: 'https://tooniboy.example/search/all?q=Doraemon',
  });
  const meowHindi = make({
    id: 'meowtv-hindi',
    extractor: 'meowtv',
    language: 'Hindi',
    extractUrl: 'https://api.example/streams?s=hindi',
  });

  it('without anime context the Tooniboy stub scores ~372 behind declared directs', () => {
    const ranked = rankSources([tooniboy, directUndeclared, directEnglish]);
    const stub = ranked.find((r) => r.source.id === 'tooniboy-hindi')!;
    expect(stub.score.total).toBe(372);
    expect(stub.score.anime.points).toBe(0);
    expect(ranked[0].source.id).toBe('vidrock-en');
  });

  it('with isAnime, Tooniboy/Hindi stubs jump ahead of undeclared directs into early batches', () => {
    const ranked = rankSources(
      [directUndeclared, tooniboy, meowHindi, directEnglish],
      { isAnime: true },
    );
    const ids = ranked.map((r) => r.source.id);
    expect(ids.indexOf('tooniboy-hindi')).toBeLessThan(ids.indexOf('hexa-x'));
    expect(ids.indexOf('meowtv-hindi')).toBeLessThan(ids.indexOf('hexa-x'));
    // Still within the first candidate batch (concurrency 4) overall.
    expect(ids.indexOf('tooniboy-hindi')).toBeLessThan(4);
    expect(
      ranked.find((r) => r.source.id === 'tooniboy-hindi')!.score.anime.points,
    ).toBeGreaterThan(0);
  });

  it('anime-tagged FlixQuest content is boosted only for anime', () => {
    const fqAnime = make({
      id: 'fq-anime',
      extractor: 'flixquest',
      uri: 'https://fq.example/a.m3u8',
      content: 'anime',
    });
    const fqPlain = make({
      id: 'fq-plain',
      extractor: 'flixquest',
      uri: 'https://fq.example/b.m3u8',
      content: 'movies',
    });
    const ranked = rankSources([fqPlain, fqAnime], { isAnime: true });
    expect(ranked[0].source.id).toBe('fq-anime');
  });
});

describe('batch6 absolute episode', () => {
  const seasons = [
    { season_number: 0, episode_count: 3 },
    { season_number: 1, episode_count: 24 },
    { season_number: 2, episode_count: 26 },
  ];
  it('sums earlier regular seasons, excludes specials', () => {
    expect(computeAbsoluteEpisode(seasons, 2, 5)).toBe(29);
    expect(computeAbsoluteEpisode(seasons, 1, 7)).toBe(7);
    expect(computeAbsoluteEpisode(seasons, 3, 1)).toBe(51);
  });
  it('undefined when a prior count is unknown or season is specials', () => {
    expect(
      computeAbsoluteEpisode([{ season_number: 1 }], 2, 5),
    ).toBeUndefined();
    expect(computeAbsoluteEpisode(seasons, 0, 1)).toBeUndefined();
    expect(computeAbsoluteEpisode(null, 2, 5)).toBeUndefined();
    expect(computeAbsoluteEpisode(seasons, undefined, 5)).toBeUndefined();
  });
});

describe('batch6 FlixQuest content preservation + server order', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('orderServersForAnime puts anime FlixQuest first, stable otherwise', () => {
    const servers = [
      { id: 'streamflix', resolver: 'streamflix' },
      { id: 'fq-movies', resolver: 'flixquest', scraperContent: 'movies' },
      { id: 'fq-anime', resolver: 'flixquest', scraperContent: 'Anime' },
    ];
    expect(orderServersForAnime(servers, true).map((s) => s.id)).toEqual([
      'fq-anime',
      'streamflix',
      'fq-movies',
    ]);
    expect(orderServersForAnime(servers, false).map((s) => s.id)).toEqual([
      'streamflix',
      'fq-movies',
      'fq-anime',
    ]);
  });

  it('listSources carries provider content onto sources', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        links: [{ url: 'https://cdn.example/a.m3u8', quality: '720p' }],
      }),
    })) as unknown as typeof fetch;
    const sources = await FlixQuestService.listSources({
      providerId: 'animeprov',
      tmdbId: 1,
      mediaType: 'tv',
      season: 1,
      episode: 1,
      content: 'anime',
    });
    expect(sources[0].content).toBe('anime');
  });
});

describe('batch6 Tooniboy absolute fallback + alternates', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    StreamflixService.resetTransientCaches();
  });

  it('tries SxE then 1x{absolute}, year disambiguates, Vidmoly returned as alternate', async () => {
    const requested: string[] = [];
    const html = (url: string, body: string) => ({
      ok: true,
      status: 200,
      url,
      headers: { get: (): string => 'text/html' },
      text: async (): Promise<string> => body,
      json: async () => JSON.parse(body),
      body: { cancel: async () => {} },
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.includes('tooniboy.xyz/search/all')) {
        return html(
          url,
          JSON.stringify({
            data: [
              { title: 'Doraemon (1979)', type: 'series', url: '/series/doraemon-1979' },
              { title: 'Doraemon (2005)', type: 'series', url: '/series/doraemon' },
            ],
          }),
        );
      }
      if (url.includes('/series/doraemon/season/') || url.endsWith('/series/doraemon')) {
        return html(url, '<html>no episode links</html>');
      }
      if (url.includes('/episode/doraemon-2x5/')) {
        return html(url, '<html>no embeds</html>');
      }
      if (url.includes('/episode/doraemon-1x29/')) {
        return html(
          url,
          '<html>https://rubystm.com/e/ABC123.html https://vidmoly.to/embed-XYZ789.html</html>',
        );
      }
      if (url.includes('rubystm.com/e/')) return html(url, '<html>embed</html>');
      if (url.endsWith('rubystm.com/dl')) {
        return html(
          url,
          "sources: [{file: 'https://ruby.example/master.m3u8'}]",
        );
      }
      if (url.includes('ruby.example/master.m3u8')) {
        return html(
          url,
          '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Hindi",LANGUAGE="hi",DEFAULT=YES,URI="hi.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nv.m3u8\n',
        );
      }
      if (url.includes('vidmoly.to/embed-')) {
        return html(url, "sources: [{file: 'https://vm.example/master.m3u8'}]");
      }
      if (url.includes('vm.example/master.m3u8')) {
        return html(url, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n');
      }
      return { ok: false, status: 404, url, headers: { get: (): string => '' }, text: async (): Promise<string> => '', body: { cancel: async () => {} } };
    }) as unknown as typeof fetch;

    const listed = await StreamflixService.listSources({
      tmdbId: 123,
      mediaType: 'tv',
      season: 2,
      episode: 5,
      title: 'Doraemon',
      year: '2005',
      isAnime: true,
      absoluteEpisode: 29,
    }).catch(() => []);
    // listSources also hits other listers (mocked 404); find the stub.
    const stub = listed.find((s) => s.extractor === 'tooniboy');
    expect(stub).toBeTruthy();
    expect(stub!.extractUrl).toContain('absoluteEpisode=29');
    expect(stub!.extractUrl).toContain('year=2005');

    const resolved = await StreamflixService.resolveSource(stub!);
    expect(resolved?.uri).toBe('https://ruby.example/master.m3u8');
    expect(resolved?.language).toBe('Hindi');
    expect(resolved?.alternateSources).toHaveLength(1);
    expect(resolved?.alternateSources?.[0].uri).toBe(
      'https://vm.example/master.m3u8',
    );
    expect(resolved?.alternateSources?.[0].id).toBe('tooniboy-hindi-alt1');
    // Vidmoly audio unproven: no Hindi claim on the alternate.
    expect(resolved?.alternateSources?.[0].language).toBeUndefined();
    expect(requested.some((u) => u.includes('/episode/doraemon-2x5/'))).toBe(true);
    expect(requested.some((u) => u.includes('/episode/doraemon-1x29/'))).toBe(true);
    expect(requested.some((u) => u.includes('doraemon-1979'))).toBe(false);
  });
});
