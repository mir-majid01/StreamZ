import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  decodeGreenMotors,
  parseHubcloudGenerator,
  rankMediaCandidates,
  resolveCatalogChain,
} from '@/src/services/catalog/extractors';
import {
  parseSearchHitsFromHtml,
  CATALOG_PROVIDERS,
  CATALOG_DELISTED_IDS,
  CATALOG_LISTED_PROVIDERS,
  CATALOG_EXTRACTOR_IDS,
  scoreCatalogHit,
} from '@/src/services/catalog/providers';
import {
  buildCatalogSearchUrl,
  extractCatalogSource,
  listCatalogSources,
  parseCatalogSearchUrl,
} from '@/src/services/catalog/CatalogSourcesService';
import { resetCatalogDomainCache } from '@/src/services/catalog/domains';
import {
  DEFAULT_EXTRACTABLE_EXTRACTORS,
  rankSources,
} from '@/src/utils/sourceRanking';
import { selectDubDiscoveryCandidates } from '@/src/utils/dubEvidence';
import {
  budgetForExtractor,
  capCatalogCandidates,
  dedupeCandidates,
  CATALOG_FALLBACK_MAX_CANDIDATES,
  FIRST_CONTACT_BUDGET_MS,
} from '@/src/utils/sourceResolution';

const fixture = (name: string): string =>
  readFileSync(join(process.cwd(), '__tests__', 'fixtures', 'catalog', name), 'utf8');

const okResponse = (body: string, url: string): Response =>
  ({
    ok: true,
    status: 200,
    url,
    headers: new Headers({ 'content-type': 'text/html' }),
    text: async () => body,
    json: async () => JSON.parse(body),
  }) as unknown as Response;

type Route = { match: RegExp; body: (url: string) => string };

const installFetchMock = (routes: Route[]) => {
  const calls: string[] = [];
  const mock = jest.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push(url);
    for (const route of routes) {
      if (route.match.test(url)) {
        return okResponse(route.body(url), url);
      }
    }
    return {
      ok: false,
      status: 404,
      url,
      headers: new Headers(),
      text: async () => '',
      json: async () => ({}),
    } as unknown as Response;
  });
  (globalThis as unknown as { fetch: typeof fetch }).fetch =
    mock as unknown as typeof fetch;
  return { mock, calls };
};

const domainsRoute: Route = {
  match: /domains\.json/,
  body: () => fixture('domains.json'),
};

beforeEach(() => {
  resetCatalogDomainCache();
  jest.restoreAllMocks();
});

afterEach(() => {
  resetCatalogDomainCache();
});

describe('catalog extractor primitives', () => {
  it('decodes the greenmotors redirect chain to the archive URL', () => {
    expect(decodeGreenMotors(fixture('green.html'))).toBe(
      'https://hblinks.lol/archives/124598',
    );
  });

  it('extracts signed R2 mirrors and the hidden PixelDrain alternate', () => {
    const html = fixture('hubcloud-generator.html');
    const candidates = parseHubcloudGenerator(html, 'https://gamerxyt.com/hubcloud.php?id=x', {
      quality: '1080p',
      resolution: 1080,
      language: 'Hindi',
    });
    expect(candidates.length).toBeGreaterThan(0);
    const r2 = candidates.filter((c) => /r2\.cloudflarestorage\.com/.test(c.url));
    expect(r2.length).toBeGreaterThan(0);
    expect(r2[0].quality).toBe('1080p');
    expect(r2[0].resolution).toBe(1080);
    expect(r2[0].url).toContain('X-Amz-Signature');
    const pixel = candidates.find((c) => c.url.includes('pixeldrain.dev/api/file/'));
    expect(pixel).toBeTruthy();
    expect(pixel!.url).toMatch(/\?download$/);
    // Direct CDN URLs carry a UA; signed R2 does not need a page referer.
    expect(r2[0].headers?.['User-Agent']).toMatch(/Mozilla/);
    expect(r2[0].headers?.Referer).toBeUndefined();
  });

  it('ranks higher resolution first and faster hosts on ties', () => {
    const ranked = rankMediaCandidates([
      { url: 'https://pixeldrain.dev/api/file/abc?download', resolution: 720 },
      { url: 'https://cdn.example/1080.mkv', resolution: 1080, hostScore: 10 },
      { url: 'https://x.r2.cloudflarestorage.com/file.mkv?X-Amz=1', resolution: 1080, hostScore: 100 },
    ]);
    expect(ranked[0].url).toContain('r2.cloudflarestorage.com');
    expect(ranked[1].url).toBe('https://cdn.example/1080.mkv');
    expect(ranked[2].resolution).toBe(720);
  });

  it('unwraps GDFlix direct mirrors (instant, R2 wrapper, PixelDrain, worker)', async () => {
    installFetchMock([
      { match: /gdflix\.dev\/file\/abc/, body: () => fixture('gdflix.html') },
    ]);
    const candidates = await resolveCatalogChain('https://gdflix.dev/file/abc', {
      quality: '1080p',
      resolution: 1080,
    });
    const urls = candidates.map((c) => c.url);
    expect(urls.some((u) => u.includes('fastserver.instadl.rest/'))).toBe(true);
    expect(urls.some((u) => u.includes('r2.dev/') && !u.includes('pages.dev'))).toBe(true);
    expect(urls).toContain('https://pixeldrain.dev/api/file/H4B5x1BU?download');
    expect(urls.some((u) => u.includes('workers.dev/'))).toBe(true);
    expect(urls.some((u) => /telegram|filesgram/.test(u))).toBe(false);
    expect(candidates.every((c) => c.quality === '1080p')).toBe(true);
  });

  it('follows the vcloud atob(atob(...)) token hop to signed R2 + PixelDrain', async () => {
    const tokenUrl = 'https://vcloud.my/-tokenpage';
    const encoded = Buffer.from(Buffer.from(tokenUrl).toString('base64')).toString('base64');
    const { calls } = installFetchMock([
      {
        match: /vcloud\.my\/-abc/,
        body: () =>
          `<html><body><script>var url = atob(atob('${encoded}'));</script></body></html>`,
      },
      { match: /vcloud\.my\/-tokenpage/, body: () => fixture('vcloud-token.html') },
    ]);
    const candidates = await resolveCatalogChain('https://vcloud.my/-abc', {
      quality: '1080p',
      resolution: 1080,
    });
    expect(calls.some((url) => url === tokenUrl)).toBe(true);
    const urls = candidates.map((c) => c.url);
    expect(urls.some((u) => u.includes('r2.dev/'))).toBe(true);
    expect(urls).toContain('https://pixeldrain.dev/api/file/negn6f?download');
  });

  it('follows the HubCloud landing page to its generator and direct mirrors', async () => {
    const generator = fixture('hubcloud-generator.html');
    installFetchMock([
      {
        match: /hubcloud\.mov\/drive\/abc123/,
        body: () =>
          `<html><body><script>var url = 'https://gamerxyt.com/hubcloud.php?host=hubcloud&id=abc123';</script></body></html>`,
      },
      { match: /gamerxyt\.com\/hubcloud\.php/, body: () => generator },
    ]);
    const candidates = await resolveCatalogChain('https://hubcloud.mov/drive/abc123', {
      quality: '1080p',
      resolution: 1080,
    });
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates[0].url).toContain('r2.cloudflarestorage.com');
    expect(candidates[0].quality).toBe('1080p');
  });
});

describe('catalog provider search', () => {
  it('matches 4KHDHub HTML search results by title and year', () => {
    const html = fixture('search-4khdhub.html');
    const hits = parseSearchHitsFromHtml(
      html,
      'https://4khdhub.lol/?s=avengers',
      { title: 'Avengers: Doomsday', year: 2026, mediaType: 'movie' },
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].url).toContain('/doomsday-avengers-movie-8844/');
    expect(hits[0].score).toBeGreaterThanOrEqual(80);
  });

  it('matches ZinkMovies HTML search results', () => {
    const html = fixture('search-zinkmovies.html');
    const hits = parseSearchHitsFromHtml(
      html,
      'https://new3.zinkmovies.casa/?s=avengers',
      { title: 'Avengers: Doomsday', year: 2026, mediaType: 'movie' },
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].url).toContain('/avengers-doomsday-2026/');
  });

  it('never fuzzy-matches a single-token title into a longer containing title', () => {
    // No year to cross-check (the TV path): "Up" must not extract "Up in the Air".
    const query = { title: 'Up', mediaType: 'tv' as const, season: 1, episode: 1 };
    expect(
      scoreCatalogHit(
        query,
        'Up in the Air S01E01 1080p',
        'https://site.example/up-in-the-air-s01e01/',
      ),
    ).toBe(0);
    // The exact page still matches.
    expect(
      scoreCatalogHit(
        query,
        'Up S01E01 1080p',
        'https://site.example/up-s01e01/',
      ),
    ).toBeGreaterThanOrEqual(90);
  });

  it('rejects remakes with a different year and accepts the matching year', () => {
    expect(
      scoreCatalogHit(
        { title: 'The Lion King', year: 1994, mediaType: 'movie' },
        'The Lion King (2019) 1080p',
        'https://site.example/the-lion-king-2019/',
      ),
    ).toBe(0);
    expect(
      scoreCatalogHit(
        { title: 'The Lion King', year: 1994, mediaType: 'movie' },
        'The Lion King (1994) 1080p',
        'https://site.example/the-lion-king-1994/',
      ),
    ).toBeGreaterThanOrEqual(90);
  });

  it('uses the Movies4u lookup JSON search', async () => {
    installFetchMock([
      domainsRoute,
      { match: /lookup\.php\?q=/, body: () => fixture('movies4u-lookup.json') },
    ]);
    const provider = CATALOG_PROVIDERS.find((p) => p.id === 'movies4u')!;
    const hits = await provider.search('https://new11.movies4u.garden', {
      title: 'Avengers: Doomsday',
      year: 2026,
      mediaType: 'movie',
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].url).toContain(
      'https://new11.movies4u.garden/avengers-doomsday-2026-multi-audio-full-movie/',
    );
  });

  it('uses the MoviesDrive and Vegamovies Typesense JSON searches', async () => {
    installFetchMock([
      domainsRoute,
      { match: /search\.php\?q=/, body: () => fixture('moviesdrive-search.json') },
      { match: /ts-search\.php\?q=/, body: () => fixture('vegamovies-search.json') },
    ]);
    const drive = CATALOG_PROVIDERS.find((p) => p.id === 'moviesdrive')!;
    const driveHits = await drive.search('https://new6.moviesdrive.cyou', {
      title: 'Avengers: Doomsday',
      year: 2026,
      mediaType: 'movie',
    });
    expect(driveHits[0].url).toContain('new6.moviesdrive.cyou/avengers-doomsday-2026');
    const vega = CATALOG_PROVIDERS.find((p) => p.id === 'vegamovies')!;
    const vegaHits = await vega.search('https://vegamoviez.cv', {
      title: 'Avengers: Doomsday',
      year: 2026,
      mediaType: 'movie',
    });
    expect(vegaHits.length).toBeGreaterThan(0);
    expect(vegaHits[0].url).toContain('https://vegamoviez.cv/');
  });
});

describe('catalog source lister and extraction', () => {
  it('lists network-free stubs for movies and skips series without S/E', () => {
    const { mock } = installFetchMock([]);
    const movie = listCatalogSources({
      title: 'Avengers: Doomsday',
      year: '2026',
      mediaType: 'movie',
    });
    // Batch 13C: only providers with observed probe-ok yield are listed;
    // the nine zero-yield providers stay registered but unlisted.
    expect(movie.length).toBe(CATALOG_LISTED_PROVIDERS.length);
    expect(movie.map((stub) => stub.extractor).sort()).toEqual(
      ['hdhub4u', 'khdhub', 'movies4u', 'moviesdrive', 'vegamovies'].sort(),
    );
    for (const stub of movie) {
      expect(CATALOG_DELISTED_IDS.has(stub.extractor as never)).toBe(false);
    }
    expect(CATALOG_PROVIDERS.length).toBe(
      CATALOG_LISTED_PROVIDERS.length + CATALOG_DELISTED_IDS.size,
    );
    expect(mock).not.toHaveBeenCalled();
    for (const stub of movie) {
      expect(stub.uri).toBe('');
      expect(stub.skipDubProbe).toBe(true);
      expect(DEFAULT_EXTRACTABLE_EXTRACTORS).toContain(stub.extractor);
      const parsed = parseCatalogSearchUrl(stub.extractUrl);
      expect(parsed?.providerId).toBe(stub.extractor);
      expect(parsed?.query.title).toBe('Avengers: Doomsday');
      expect(parsed?.query.year).toBe(2026);
    }
    expect(
      listCatalogSources({ title: 'Some Series', mediaType: 'tv' }),
    ).toEqual([]);
    const tv = listCatalogSources({
      title: 'Some Series',
      mediaType: 'tv',
      season: 2,
      episode: 3,
    });
    const parsedTv = parseCatalogSearchUrl(tv[0].extractUrl);
    expect(parsedTv?.query).toMatchObject({
      mediaType: 'tv',
      season: 2,
      episode: 3,
    });
    expect(tv[0].extractUrl).toBe(
      buildCatalogSearchUrl(tv[0].extractor as never, {
        title: 'Some Series',
        mediaType: 'tv',
        season: 2,
        episode: 3,
      }),
    );
  });

  it('keeps catalog stubs out of background dub probing and off the patient budget', () => {
    const stubs = listCatalogSources({
      title: 'Avengers: Doomsday',
      year: '2026',
      mediaType: 'movie',
    });
    expect(selectDubDiscoveryCandidates(stubs)).toEqual([]);
    // Fallback wave only: first-contact budget, never patient (qa-2 regression).
    expect(budgetForExtractor('hdhub4u', 0, 12_000)).toBe(FIRST_CONTACT_BUDGET_MS);
    // Batch14: Tooniboy is not a catalog stub and is the only Hindi-anime
    // extractor — its 4-hop chain needs the patient budget up front.
    expect(budgetForExtractor('tooniboy', 0, 12_000)).toBe(12_000);
  });

  it('ranks every non-catalog candidate ahead of catalog stubs and caps the wave', () => {
    const stubs = listCatalogSources({
      title: 'Avengers: Doomsday',
      year: '2026',
      mediaType: 'movie',
    });
    const fast = {
      id: 'vidrock-1',
      name: 'Nova (Vidrock)',
      kind: 'hls' as const,
      uri: 'https://example.com/master.m3u8',
      extractor: 'vidrock',
      language: 'English',
      headers: {},
      subtitles: [],
    };
    const ranked = rankSources([fast, ...stubs], {
      preferredAudioLanguages: ['hi', 'en'],
    }).map((entry) => entry.source.extractor);
    expect(ranked[0]).toBe('vidrock');
    const capped = capCatalogCandidates([fast, ...stubs]);
    expect(capped.filter((s) => s.extractor !== 'vidrock')).toHaveLength(
      CATALOG_FALLBACK_MAX_CANDIDATES,
    );
    // Dedupe mirrors of the same file before probing.
    const mirror = { ...fast, id: 'vidrock-2', uri: 'https://example.com/master.m3u8?token=abc' };
    expect(dedupeCandidates([fast, mirror])).toEqual([fast]);
    expect(dedupeCandidates([fast, mirror], 'vidrock-2')).toHaveLength(2);
    // An explicit user pick is never capped away.
    const picked = stubs[stubs.length - 1];
    expect(capCatalogCandidates(stubs, picked.id)).toContain(picked);
  });

  it('ranks the better catalog providers above weaker mirrors while keeping every extractor extractable', () => {
    const stubs = listCatalogSources({
      title: 'Avengers: Doomsday',
      year: '2026',
      mediaType: 'movie',
    });
    const ranked = rankSources(stubs).map((entry) => entry.source.extractor);
    expect(ranked.indexOf('hdhub4u')).toBeLessThan(ranked.indexOf('moviesdrive'));
    expect(ranked.indexOf('moviesdrive')).toBeLessThan(ranked.indexOf('vegamovies'));
    // Delisted zero-yield providers are not listed at all (Batch 13C).
    expect(ranked).not.toContain('skymovieshd');
    for (const id of CATALOG_EXTRACTOR_IDS) {
      expect(DEFAULT_EXTRACTABLE_EXTRACTORS).toContain(id);
    }
  });

  it('extracts a Movies4u page through HubCloud to signed R2 + PixelDrain candidates', async () => {
    const moviePage = `
      <html><head><title>Avengers: Doomsday (2026) Dual Audio Hindi-English</title></head><body>
      <div class="download-links-div">
        <h4>720p [1.5 GB]</h4>
        <a href="https://pixeldrain.dev/u/abc123">Download</a>
        <h4>1080p [3.2 GB]</h4>
        <a href="https://hubcloud.mov/drive/high1080">Download HubCloud</a>
      </div></body></html>`;
    const generator = fixture('hubcloud-generator.html');
    const { calls } = installFetchMock([
      domainsRoute,
      { match: /lookup\.php\?q=/, body: () => fixture('movies4u-lookup.json') },
      {
        match: /new11\.movies4u\.garden\/avengers-doomsday-2026-multi-audio-full-movie\//,
        body: () => moviePage,
      },
      {
        match: /hubcloud\.mov\/drive\/high1080/,
        body: () =>
          `<html><body><script>var url = 'https://gamerxyt.com/hubcloud.php?host=hubcloud&id=high1080';</script></body></html>`,
      },
      { match: /gamerxyt\.com\/hubcloud\.php/, body: () => generator },
    ]);
    const [stub] = listCatalogSources({
      title: 'Avengers: Doomsday',
      year: '2026',
      mediaType: 'movie',
    }).filter((s) => s.extractor === 'movies4u');
    const resolved = await extractCatalogSource(stub);
    expect(resolved).toBeTruthy();
    expect(resolved!.uri).toMatch(/r2\.cloudflarestorage\.com/);
    expect(resolved!.quality).toBe('1080p');
    expect(resolved!.resolution).toBe(1080);
    expect(resolved!.kind).toBe('file');
    expect(resolved!.language).toContain('Hindi');
    expect(resolved!.alternateSources?.length).toBeGreaterThan(0);
    const allUris = [resolved!.uri, ...(resolved!.alternateSources ?? []).map((s) => s.uri)];
    expect(allUris.some((uri) => uri.includes('pixeldrain.dev/api/file/abc123?download'))).toBe(true);
    expect(calls.some((url) => url.includes('hubcloud.mov/drive/high1080'))).toBe(true);
  });

  it('filters series download links to the requested episode', async () => {
    const searchPage = `
      <html><body>
        <a href="/avengers-series/">Avengers: Doomsday Season 1 (2026) Dual Audio</a>
      </body></html>`;
    const seriesPage = `
      <html><head><title>Avengers: Doomsday Season 1</title></head><body>
        <h5>Episode 1</h5>
        <a href="https://pixeldrain.dev/u/episode1">1080p [1.2 GB]</a>
        <h5>Episode 2</h5>
        <a href="https://pixeldrain.dev/u/episode2">1080p [1.3 GB]</a>
      </body></html>`;
    installFetchMock([
      domainsRoute,
      { match: /new18\.hdhub4u\.cl\/search\//, body: () => searchPage },
      { match: /new18\.hdhub4u\.cl\/avengers-series\//, body: () => seriesPage },
    ]);
    const [stub] = listCatalogSources({
      title: 'Avengers: Doomsday',
      mediaType: 'tv',
      season: 1,
      episode: 2,
    }).filter((s) => s.extractor === 'hdhub4u');
    const resolved = await extractCatalogSource(stub);
    expect(resolved).toBeTruthy();
    expect(resolved!.uri).toContain('/api/file/episode2?download');
    expect(resolved!.uri).not.toContain('episode1');
    expect(resolved!.quality).toBe('1080p');
  });

  it('demotes sample/trailer-labelled candidates below the full movie', () => {
    const ranked = rankMediaCandidates([
      {
        url: 'https://x.r2.cloudflarestorage.com/doomsday-teaser-4k.mkv?X-Amz=1',
        resolution: 2160,
        size: '300MB',
        label: 'Doomsday Teaser 4K',
      },
      {
        url: 'https://x.r2.cloudflarestorage.com/doomsday-full-1080.mkv?X-Amz=2',
        resolution: 1080,
        size: '2.4GB',
        label: 'Doomsday 1080p',
      },
    ]);
    expect(ranked[0].label).toBe('Doomsday 1080p');
    expect(ranked[1].label).toBe('Doomsday Teaser 4K');
  });

  it('demotes files far smaller than the largest sibling even without labels', () => {
    const ranked = rankMediaCandidates([
      {
        url: 'https://x.r2.cloudflarestorage.com/movie-part-sample.mkv',
        resolution: 1080,
        size: '400MB',
      },
      {
        url: 'https://x.r2.cloudflarestorage.com/movie-full.mkv',
        resolution: 1080,
        size: '2.4GB',
      },
    ]);
    expect(ranked[0].url).toContain('movie-full');
  });

  it('returns null when the title has no matching hit on the provider', async () => {
    installFetchMock([
      domainsRoute,
      {
        match: /lookup\.php\?q=/,
        body: () => JSON.stringify({ ok: true, hits: [] }),
      },
    ]);
    const [stub] = listCatalogSources({
      title: 'A Title That Does Not Exist',
      year: '2026',
      mediaType: 'movie',
    }).filter((s) => s.extractor === 'movies4u');
    await expect(extractCatalogSource(stub)).resolves.toBeNull();
  });
});
