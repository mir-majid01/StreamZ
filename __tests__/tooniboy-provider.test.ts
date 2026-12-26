import { StreamflixService } from '@/src/services/StreamflixService';
import { DEFAULT_EXTRACTABLE_EXTRACTORS } from '@/src/utils/sourceRanking';

const searchUrl = (query: string, mediaType: 'tv' | 'movie', season?: number, episode?: number) => {
  const params = new URLSearchParams();
  params.set('q', query);
  params.set('mediaType', mediaType);
  if (season != null) params.set('season', String(season));
  if (episode != null) params.set('episode', String(episode));
  return `https://tooniboy.xyz/search/all?${params.toString()}`;
};

const tooniboySource = (query: string, mediaType: 'tv' | 'movie' = 'tv', season = 1, episode = 1) => ({
  id: 'tooniboy-hindi',
  name: 'Hindi (Tooniboy)',
  language: 'Hindi',
  kind: 'hls' as const,
  uri: '',
  headers: {},
  subtitles: [],
  extractor: 'tooniboy' as const,
  extractUrl:
    mediaType === 'tv'
      ? searchUrl(query, mediaType, season, episode)
      : searchUrl(query, mediaType),
});

const HINDI_MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio0",NAME="हिन्दी",LANGUAGE="hi",AUTOSELECT=YES,DEFAULT=YES,CHANNELS="2",URI="https://cdn.example/audio-hi.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio0",NAME="English",LANGUAGE="en",AUTOSELECT=NO,DEFAULT=NO,CHANNELS="2",URI="https://cdn.example/audio-en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=2191593,RESOLUTION=1456x1080,CODECS="avc1.64002a,mp4a.40.2",AUDIO="audio0"
https://cdn.example/1080.m3u8
`;

const ENGLISH_ONLY_MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio0",NAME="English",LANGUAGE="en",AUTOSELECT=YES,DEFAULT=YES,CHANNELS="2",URI="https://cdn.example/audio-en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=2191593,RESOLUTION=1456x1080,CODECS="avc1.64002a,mp4a.40.2",AUDIO="audio0"
https://cdn.example/1080.m3u8
`;

const DL_HTML = `<script>
jwplayer("vplayer").setup({
  sources: [{file:"https://cdn.example/master.m3u8"}],
  tracks: [{file: "https://cdn.example/sli.vtt", kind: "thumbnails"},
{file: "https://cdn.example/eng.vtt", label: "English", kind: "captions","default": true}]
});
</script>`;

// What rubystm.com/dl actually returns today: a share/registration interstitial
// with no `sources` block and no m3u8.
const RUBY_INTERSTITIAL = `<html><body>
<input type="checkbox" name="sr-earn-mode">
<a href="https://streamruby.com/?op=registration">Sign up</a>
</body></html>`;

const VIDMOLY_HTML = `<script>jwplayer("v").setup({
  sources: [{file:"https://vid.example/master.m3u8"}]
});</script>`;

type MockRoute = (url: string, init?: RequestInit) => unknown;

const mockFetch = (routes: Record<string, MockRoute>) => {
  const fn = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const key = Object.keys(routes).find((needle) => url.includes(needle));
    if (!key) return { ok: false, status: 404, text: async () => 'not found' };
    return routes[key](url, init);
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
};

const textResponse = (text: string, url = '') => ({
  ok: true,
  status: 200,
  url,
  text: async () => text,
});

const htmlRoute = (html: string, url = '') => () => textResponse(html, url);

const happyRoutes = (master: string) => ({
  '/search/all?q=Naruto+Shippuden': () =>
    textResponse(
      JSON.stringify({
        count: 1,
        data: [
          {
            title: 'Naruto Shippūden',
            type: 'series',
            url: '/series/naruto-shippuden-hindi-dub',
          },
        ],
      }),
      'https://tooniboy.xyz/search/all?q=Naruto+Shippuden',
    ),
  '/series/naruto-shippuden-hindi-dub/season/1': htmlRoute(
    '<a href="/episode/naruto-shippuden-1x1/">1</a>',
  ),
  '/episode/naruto-shippuden-1x1/': htmlRoute(
    '<a data-src="https://rubystm.com/e/xoqjn1xk4pkj.html">Ruby</a>',
  ),
  'rubystm.com/e/xoqjn1xk4pkj.html': () =>
    textResponse('<form action="/dl"></form>', 'https://nuvorel.top/e/xoqjn1xk4pkj.html'),
  'nuvorel.top/dl': htmlRoute(DL_HTML),
  'cdn.example/master.m3u8': () => textResponse(master, 'https://cdn.example/master.m3u8'),
});

describe('Tooniboy Hindi dub provider', () => {
  // Batch 12B: definitive misses are negative-cached per title+episode;
  // isolate tests that reuse the same title.
  beforeEach(() => StreamflixService.resetTransientCaches());
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is registered as an extractable source in the ranker', () => {
    expect(DEFAULT_EXTRACTABLE_EXTRACTORS).toContain('tooniboy');
  });

  it('lists a Hindi stub unless the request is explicitly marked non-anime', async () => {
    mockFetch({});
    const anime = await StreamflixService.listSources({
      tmdbId: 1,
      mediaType: 'tv',
      season: 1,
      episode: 1,
      title: 'Naruto Shippuden',
      isAnime: true,
    });
    const stub = anime.find((s) => s.extractor === 'tooniboy');
    expect(stub).toMatchObject({
      id: 'tooniboy-hindi',
      language: 'Hindi',
      name: 'Hindi (Tooniboy)',
    });
    expect(stub?.extractUrl).toBe(searchUrl('Naruto Shippuden', 'tv', 1, 1));

    // Search/Home/History leave the tri-state flag unset; the provider must
    // still be attempted so anime outside the catalog tab get their Hindi dub.
    const unspecified = await StreamflixService.listSources({
      tmdbId: 1,
      mediaType: 'tv',
      season: 1,
      episode: 1,
      title: 'Naruto Shippuden',
    });
    expect(unspecified.some((s) => s.extractor === 'tooniboy')).toBe(true);

    const movie = await StreamflixService.listSources({
      tmdbId: 550,
      mediaType: 'movie',
      title: 'Fight Club',
      isAnime: false,
    });
    expect(movie.some((s) => s.extractor === 'tooniboy')).toBe(false);
  });

  it('resolves a verified default-Hindi HLS stream with subtitles', async () => {
    mockFetch(happyRoutes(HINDI_MASTER));
    const resolved = await StreamflixService.resolveSource(
      tooniboySource('Naruto Shippuden'),
    );
    expect(resolved).toMatchObject({
      uri: 'https://cdn.example/master.m3u8',
      kind: 'hls',
      language: 'Hindi',
      quality: '1080p',
      resolution: 1080,
      subtitles: [{ label: 'English', file: 'https://cdn.example/eng.vtt' }],
    });
    expect(resolved?.headers).toMatchObject({
      Referer: 'https://nuvorel.top/',
      Origin: 'https://nuvorel.top',
    });
  });

  it('refuses a source whose HLS master has no default Hindi audio track', async () => {
    mockFetch(happyRoutes(ENGLISH_ONLY_MASTER));
    const resolved = await StreamflixService.resolveSource(
      tooniboySource('Naruto Shippuden'),
    );
    expect(resolved).toBeNull();
  });

  it('does not match a movie result for a TV request or a wrong title', async () => {
    const fetchMock = mockFetch({
      '/search/all?q=Naruto+Shippuden': () =>
        textResponse(
          JSON.stringify({
            data: [
              { title: 'Naruto Shippuden the Movie', type: 'movie', url: '/movies/x' },
            ],
          }),
        ),
    });
    const resolved = await StreamflixService.resolveSource(
      tooniboySource('Naruto Shippuden'),
    );
    expect(resolved).toBeNull();
    // Search is always called; fallback direct-URL attempts may add more calls
    // when no series candidate exists, but all fail without a match.
    expect(fetchMock).toHaveBeenCalled();
  });

  describe('Vidmoly fallback when the StreamRuby chain yields no master', () => {
    const episodeWith = (embeds: string) =>
      htmlRoute(`<a data-src="${embeds}">x</a>`);

    const vidmolyRoutes = (master: string) => ({
      ...happyRoutes(master),
      '/episode/naruto-shippuden-1x1/': episodeWith(
        'https://rubystm.com/e/xoqjn1xk4pkj.html https://vidmoly.net/embed-abc123.html',
      ),
      'nuvorel.top/dl': htmlRoute(RUBY_INTERSTITIAL),
      'vidmoly.net/embed-abc123.html': () =>
        textResponse(VIDMOLY_HTML, 'https://vidmoly.net/embed-abc123.html'),
      'vid.example/master.m3u8': () =>
        textResponse(master, 'https://vid.example/master.m3u8'),
    });

    it('follows Vidmoly and claims Hindi when the manifest proves it', async () => {
      mockFetch(vidmolyRoutes(HINDI_MASTER));
      const resolved = await StreamflixService.resolveSource(
        tooniboySource('Naruto Shippuden'),
      );
      expect(resolved).toMatchObject({
        uri: 'https://vid.example/master.m3u8',
        kind: 'hls',
        language: 'Hindi',
        quality: '1080p',
        resolution: 1080,
      });
    });

    it('never claims Hindi for a Vidmoly master with no Hindi track', async () => {
      mockFetch(vidmolyRoutes(ENGLISH_ONLY_MASTER));
      const resolved = await StreamflixService.resolveSource(
        tooniboySource('Naruto Shippuden'),
      );
      // The stream is playable, so it is still returned - but it must carry
      // neither the Hindi language nor a "Hindi" name, or the Audio drawer and
      // the ranker would offer a dub that was never verified.
      expect(resolved?.uri).toBe('https://vid.example/master.m3u8');
      expect(resolved?.language).toBeUndefined();
      expect(resolved?.name).not.toMatch(/hindi/i);
    });

    it('returns nothing when neither StreamRuby nor Vidmoly yields a master', async () => {
      mockFetch({
        ...happyRoutes(ENGLISH_ONLY_MASTER),
        '/episode/naruto-shippuden-1x1/': episodeWith(
          'https://rubystm.com/e/xoqjn1xk4pkj.html https://vidmoly.net/embed-abc123.html',
        ),
        'nuvorel.top/dl': htmlRoute(RUBY_INTERSTITIAL),
        'vidmoly.net/embed-abc123.html': () =>
          textResponse('<html>no sources here</html>', 'https://vidmoly.net/embed-abc123.html'),
      });
      const resolved = await StreamflixService.resolveSource(
        tooniboySource('Naruto Shippuden'),
      );
      expect(resolved).toBeNull();
    });
  });
});
