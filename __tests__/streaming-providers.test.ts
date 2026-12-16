import { existsSync, readFileSync } from 'fs';
import path from 'path';
import {
  ACTIVE_STREAMING_PROVIDERS,
  STREAMING_PROVIDERS,
  getProviderById,
  getProviderDestinationKind,
  getProvidersByCategory,
  getVideoProviders,
} from '@/src/config/streamingProviders';
import {
  buildProviderOverviewData,
  buildTitleProviderLinks,
  filterProviders,
  formatAvailabilityLabel,
  formatProviderCount,
  isoDateDaysAgo,
  isSafeHttpsUrl,
  matchRegistryProviderForTmdbEntry,
  matchesProviderInTitleWatch,
  normalizeProviderName,
  primaryBadgeForItem,
  resolveProviderForRegion,
  tagItemsWithProvider,
} from '@/src/services/providerDiscovery';
import type { MediaItem, WatchProviderEntry } from '@/src/types';

const ROOT = path.resolve(__dirname, '..');

const movie = (id: number, title: string, popularity = 10): MediaItem => ({
  id,
  title,
  overview: '',
  poster_path: `/p${id}.jpg`,
  backdrop_path: `/b${id}.jpg`,
  release_date: '2025-05-01',
  vote_average: 7.5,
  popularity,
  media_type: 'movie',
});

const tv = (id: number, name: string, popularity = 10): MediaItem => ({
  id,
  name,
  overview: '',
  poster_path: `/t${id}.jpg`,
  backdrop_path: `/tb${id}.jpg`,
  first_air_date: '2025-04-01',
  vote_average: 8.1,
  popularity,
  media_type: 'tv',
});

describe('streamingProviders registry & authentic bundled assets', () => {
  it('registers all 15 required platforms with unique stable IDs and HTTPS URLs', () => {
    const expectedIds = [
      'netflix',
      'prime_video',
      'apple_tv_plus',
      'disney_plus',
      'jiohotstar',
      'zee5',
      'sony_liv',
      'aha',
      'sun_nxt',
      'hoichoi',
      'manorama_max',
      'etv_win',
      'spotify',
      'youtube_music',
      'apple_music',
    ];
    expect(STREAMING_PROVIDERS.map((p) => p.id)).toEqual(expectedIds);
    expect(new Set(STREAMING_PROVIDERS.map((p) => p.id)).size).toBe(15);

    for (const provider of STREAMING_PROVIDERS) {
      expect(isSafeHttpsUrl(provider.externalUrl)).toBe(true);
      const assetPath = path.join(ROOT, 'assets', 'providers', `${provider.id}.png`);
      expect(existsSync(assetPath)).toBe(true);
    }
  });

  it('separates video OTT/regional platforms from music platforms', () => {
    const video = getVideoProviders();
    const music = getProvidersByCategory('music');
    expect(video.length).toBe(12);
    expect(music.map((m) => m.id)).toEqual(['spotify', 'youtube_music', 'apple_music']);
    expect(music.every((m) => m.supportsVideoCatalog === false)).toBe(true);
    expect(video.every((v) => v.supportsVideoCatalog === true)).toBe(true);
    expect(getProvidersByCategory('regional').map((r) => r.id)).toEqual([
      'hoichoi',
      'manorama_max',
      'etv_win',
    ]);
  });
});

describe('providerDiscovery filtering, search & matching', () => {
  it('supports case-insensitive partial search combined with category filter', () => {
    expect(filterProviders(ACTIVE_STREAMING_PROVIDERS, { query: 'prime' }).map((p) => p.id)).toEqual([
      'prime_video',
    ]);
    expect(filterProviders(ACTIVE_STREAMING_PROVIDERS, { query: 'APPLE', category: 'music' }).map((p) => p.id)).toEqual([
      'apple_music',
    ]);
    expect(filterProviders(ACTIVE_STREAMING_PROVIDERS, { query: 'APPLE', category: 'ott' }).map((p) => p.id)).toEqual([
      'apple_tv_plus',
    ]);
    expect(filterProviders(ACTIVE_STREAMING_PROVIDERS, { query: 'HOTSTAR' }).map((p) => p.id)).toEqual([
      'jiohotstar',
    ]);
    expect(filterProviders(ACTIVE_STREAMING_PROVIDERS, { query: 'nonexistent-ott-xyz' })).toEqual([]);
  });

  it('resolves regional TMDB provider IDs dynamically with fallback region support', () => {
    const usEntries: WatchProviderEntry[] = [
      { provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.png' },
      { provider_id: 9, provider_name: 'Amazon Prime Video', logo_path: '/pv.png' },
    ];
    const inEntries: WatchProviderEntry[] = [
      { provider_id: 119, provider_name: 'Amazon Prime Video', logo_path: '/pv-in.png' },
      { provider_id: 2336, provider_name: 'JioHotstar', logo_path: '/jh.png' },
      { provider_id: 232, provider_name: 'Zee5', logo_path: '/z5.png' },
    ];

    const primeUs = resolveProviderForRegion(getProviderById('prime_video')!, 'US', usEntries, inEntries, 'IN');
    expect(primeUs.tmdbProviderId).toBe(9);
    expect(primeUs.queryRegion).toBe('US');
    expect(primeUs.tmdbVerified).toBe(true);

    const jioFromUs = resolveProviderForRegion(getProviderById('jiohotstar')!, 'US', usEntries, inEntries, 'IN');
    expect(jioFromUs.tmdbProviderId).toBe(2336);
    expect(jioFromUs.queryRegion).toBe('IN');
    expect(jioFromUs.tmdbVerified).toBe(true);
    expect(jioFromUs.tmdbLogoUrl).toBe('https://image.tmdb.org/t/p/w185/jh.png');

    // Music platforms never map to video TMDB watch providers
    const spotify = resolveProviderForRegion(getProviderById('spotify')!, 'US', usEntries, inEntries, 'IN');
    expect(spotify.tmdbProviderId).toBeUndefined();
    expect(spotify.tmdbVerified).toBe(false);

    // Unindexed regional platform stays honest (no fabricated ID)
    const etv = resolveProviderForRegion(getProviderById('etv_win')!, 'US', usEntries, inEntries, 'IN');
    expect(etv.tmdbProviderId).toBeUndefined();
    expect(etv.tmdbVerified).toBe(false);

    expect(normalizeProviderName('Disney+')).toBe('disney plus');
    expect(matchRegistryProviderForTmdbEntry({ provider_id: 232, provider_name: 'Zee5', logo_path: null })?.id).toBe('zee5');
  });

  it('builds verified external availability links and never fabricates missing regions', () => {
    const links = buildTitleProviderLinks(
      {
        id: 100,
        results: {
          IN: {
            flatrate: [
              { provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.png' },
              { provider_id: 2336, provider_name: 'JioHotstar', logo_path: '/jh.png' },
              { provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.png' },
            ],
            free: [{ provider_id: 99999, provider_name: 'Other Free', logo_path: null }],
          },
        },
      },
      'US',
      ['IN'],
    );

    expect(links.length).toBe(3);
    expect(links[0]).toMatchObject({
      providerId: 'netflix',
      availability: 'external',
      verified: true,
      region: 'IN',
    });
    expect(links[1].providerId).toBe('jiohotstar');
    expect(links[2].providerId).toBe('tmdb_99999');

    expect(buildTitleProviderLinks({ id: 101, results: {} }, 'US')).toEqual([]);
    expect(buildTitleProviderLinks(null, 'US')).toEqual([]);
  });

  it('supports multiple providers on one title without duplicates', () => {
    const base = [movie(1, 'Sample Film')];
    const withNetflix = tagItemsWithProvider(base, 'netflix', 'US', 8);
    const withBoth = tagItemsWithProvider(withNetflix, 'prime_video', 'US', 9);
    const withDup = tagItemsWithProvider(withBoth, 'netflix', 'US', 8);
    expect(withDup[0].providers?.map((p) => p.providerId)).toEqual(['netflix', 'prime_video']);
    expect(withDup[0].providers?.every((p) => p.availability === 'external' && p.verified)).toBe(true);
  });

  it('deduplicates titles across Overview sections and omits empty sections', () => {
    const m1 = movie(1, 'Shared Movie', 99);
    const m2 = movie(2, 'Second Movie', 80);
    const t1 = tv(1, 'Same Numeric ID TV', 95); // different media_type than movie 1
    const t2 = tv(2, 'Second TV', 70);

    const overview = buildProviderOverviewData({
      trending: [m1, t1],
      movies: [m1, m2],
      tv: [t1, t2],
    });

    expect(overview.featured?.id).toBe(1);
    expect(overview.featured?.media_type).toBe('movie');
    // m1 is featured so shouldn't duplicate inside trending/movies; t1 is in trending so not in tv
    expect(overview.sections.find((s) => s.id === 'trending')?.items.map((i) => `${i.media_type}-${i.id}`)).toEqual(['tv-1']);
    expect(overview.sections.find((s) => s.id === 'movies')?.items.map((i) => i.id)).toEqual([2]);
    expect(overview.sections.find((s) => s.id === 'tv')?.items.map((i) => i.id)).toEqual([2]);
    expect(overview.sections.find((s) => s.id === 'more')).toBeUndefined();

    const emptyOverview = buildProviderOverviewData({ trending: [], movies: [], tv: [] });
    expect(emptyOverview.featured).toBeNull();
    expect(emptyOverview.sections).toEqual([]);
  });

  it('formats availability labels, counts, dates, and validates HTTPS URLs safely', () => {
    expect(formatAvailabilityLabel('in_app', true)).toBe('Available in StreamZ');
    expect(formatAvailabilityLabel('external', true)).toBe('External platform');
    expect(formatAvailabilityLabel('external', false)).toBe('Unverified availability');
    expect(formatAvailabilityLabel('unverified', true)).toBe('Unverified availability');

    expect(formatProviderCount(0)).toBeNull();
    expect(formatProviderCount(null)).toBeNull();
    expect(formatProviderCount(1)).toBe('1 title');
    expect(formatProviderCount(42)).toBe('42 titles');
    expect(formatProviderCount(1450)).toBe('1.5k titles');

    expect(isoDateDaysAgo(10, new Date('2026-12-15T00:00:00Z'))).toBe('2026-12-05');

    expect(isSafeHttpsUrl('https://www.netflix.com/')).toBe(true);
    expect(isSafeHttpsUrl('http://www.netflix.com/')).toBe(false);
    expect(isSafeHttpsUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpsUrl('')).toBe(false);
  });
});

describe('navigation & HomeScreen placement wiring', () => {
  it('registers ExplorePlatforms and ProviderDetail in AppNavigator and types', () => {
    const navTypes = readFileSync(path.join(ROOT, 'src/navigation/types.ts'), 'utf8');
    const navigator = readFileSync(path.join(ROOT, 'src/navigation/AppNavigator.tsx'), 'utf8');
    expect(navTypes).toContain('ExplorePlatforms: undefined;');
    expect(navTypes).toContain('ProviderDetail: { providerId: StreamingProviderId };');
    expect(navigator).toContain('name="ExplorePlatforms"');
    expect(navigator).toContain('name="ProviderDetail"');
  });

  it('places StreamingPlatformsRow below HeroCarousel and above GenreGrid on HomeScreen', () => {
    const home = readFileSync(path.join(ROOT, 'src/screens/HomeScreen.tsx'), 'utf8');
    const heroIdx = home.indexOf('<HeroCarousel');
    const platformsIdx = home.indexOf('<StreamingPlatformsRow');
    const genresIdx = home.indexOf('<GenreGrid');
    expect(heroIdx).toBeGreaterThan(-1);
    expect(platformsIdx).toBeGreaterThan(heroIdx);
    expect(genresIdx).toBeGreaterThan(platformsIdx);
  });

  it('isolates music experience from video catalog and wires DetailScreen watch providers', () => {
    const providerDetail = readFileSync(
      path.join(ROOT, 'src/screens/ProviderDetailScreen.tsx'),
      'utf8',
    );
    const musicView = readFileSync(
      path.join(ROOT, 'src/components/providers/MusicProviderView.tsx'),
      'utf8',
    );
    const detailScreen = readFileSync(
      path.join(ROOT, 'src/screens/DetailScreen.tsx'),
      'utf8',
    );
    const useDetail = readFileSync(
      path.join(ROOT, 'src/hooks/useDetailData.ts'),
      'utf8',
    );
    expect(providerDetail).toContain('!provider.supportsVideoCatalog');
    expect(providerDetail).toContain('<MusicProviderView');
    expect(musicView).toContain('API Pending');
    expect(musicView).toContain('fetchMusicCatalog');
    expect(musicView).not.toContain('ContentCard');
    expect(useDetail).toContain('getTitleWatchProviders');
    expect(detailScreen).toContain('<TitleProvidersSection');
  });

  it('keeps music API keys out of client source and pins music/artwork domains to HTTPS', () => {
    const musicService = readFileSync(
      path.join(ROOT, 'src/services/MusicCatalogService.ts'),
      'utf8',
    );
    const netsec = readFileSync(
      path.join(ROOT, 'android/app/src/main/res/xml/network_security_config.xml'),
      'utf8',
    );
    expect(musicService).toContain('/music/catalog');
    expect(musicService).toContain('isSafeHttpsUrl');
    expect(musicService).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
    for (const host of [
      'apple.com',
      'mzstatic.com',
      'youtube.com',
      'ytimg.com',
      'ggpht.com',
      'spotify.com',
      'scdn.co',
      'spotifycdn.com',
      'workers.dev',
    ]) {
      expect(netsec).toContain(`<domain includeSubdomains="true">${host}</domain>`);
    }
  });

  it('routes providers deterministically by capability, preserves honest verification, and supports TV D-pad focus', () => {
    for (const p of ACTIVE_STREAMING_PROVIDERS) {
      expect(getProviderDestinationKind(p)).toBe(
        p.category === 'music' ? 'music_discovery' : 'video_catalog',
      );
    }

    const fallbackTagged = tagItemsWithProvider([movie(9, 'Fallback')], 'zee5', 'IN', 232, {
      verified: false,
      availability: 'unverified',
    });
    expect(fallbackTagged[0].providers?.[0]).toMatchObject({
      providerId: 'zee5',
      verified: false,
      availability: 'unverified',
    });
    expect(primaryBadgeForItem(fallbackTagged[0])).toBeUndefined();

    const multiTagged = tagItemsWithProvider(
      tagItemsWithProvider([movie(10, 'Multi')], 'netflix', 'IN', 8),
      'prime_video',
      'IN',
      119,
    );
    expect(primaryBadgeForItem(multiTagged[0])).toMatchObject({
      providerId: 'netflix',
      extraCount: 1,
    });

    const logoSrc = readFileSync(
      path.join(ROOT, 'src/components/providers/ProviderLogo.tsx'),
      'utf8',
    );
    expect(logoSrc).toContain('isSafeHttpsUrl');

    const detailTv = readFileSync(
      path.join(ROOT, 'src/components/tv/DetailScreenTV.tsx'),
      'utf8',
    );
    expect(detailTv).toContain('<TitleProvidersSection');

    for (const rel of [
      'src/components/providers/StreamingPlatformsRow.tsx',
      'src/components/providers/ProviderCard.tsx',
      'src/components/providers/ProviderBadge.tsx',
      'src/screens/ExplorePlatformsScreen.tsx',
      'src/screens/ProviderDetailScreen.tsx',
      'src/components/providers/MusicProviderView.tsx',
    ]) {
      const src = readFileSync(path.join(ROOT, rel), 'utf8');
      expect(src).toContain('Focusable');
      expect(src).toContain('TV_FOCUS_BORDER_CLASSNAME');
    }
  });

  it('confirms per-platform title availability honestly via TMDB watch/providers', () => {
    const netflix = getProviderById('netflix')!;
    const hotstar = getProviderById('jiohotstar')!;
    const response = {
      id: 100,
      results: {
        IN: {
          flatrate: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.jpg' }],
        },
      },
    };
    expect(matchesProviderInTitleWatch(response, netflix, 'IN')).toBe(true);
    expect(matchesProviderInTitleWatch(response, hotstar, 'IN')).toBe(false);
    expect(matchesProviderInTitleWatch(response, netflix, 'US')).toBe(false);
  });
});
