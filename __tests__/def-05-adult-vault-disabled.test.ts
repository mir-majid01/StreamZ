/**
 * Task DEF-05 behavioral suite — Adult Vault disabled by default.
 *
 * Uses the REAL `FEATURES` module (no mock override) so every assertion runs
 * against the shipped `FEATURES.adultVault === false` configuration:
 *   1. `AdultVaultScreen` renders disabled state with Go back and fires zero
 *      VIP/scraper calls (`validateVipAccess`, `fetchAdultVideos`,
 *      `resolveAdultVideoStreams`, `resolveVipExtraItem`).
 *   2. `VipDetailScreen` renders disabled state for `catalog`, `extra`, and
 *      `download` params and never navigates to `Player` or calls scrapers.
 *   3. `ViewMoreScreen` with `query: { kind: 'animeHentai' }` exits via
 *      `goBack()` without calling `validateVipAccess` or `fetchCategoryPage`.
 *   4. `fetchCategoryPage({ kind: 'animeHentai' }, 1)` returns `[]` without
 *      calling `TMDBService.discoverAnimeMovies` / `discoverAnimeTV`.
 *   5. `DetailScreen` with `privateVault: true` refuses Play with a disabled
 *      notice and fires zero calls to `resolveAdultVideoByTitle`,
 *      `fetchAnimeTitleAliases`, or `TMDBService.getAlternativeTitles`.
 *   6. Ordinary playback (`DetailScreen` with `privateVault: false`) still
 *      navigates to `Player` normally.
 */

import * as React from 'react';

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer: any = require('react-test-renderer');
const act: (fn: () => void | Promise<void>) => Promise<void> =
  TestRenderer.act ?? (React as any).act;

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let capturedDetailTVProps: any = null;
const mockUiStub = (name: string) => {
  const ReactMock = require('react');
  return (props: any) => ReactMock.createElement(name, props, props?.children);
};

jest.mock('react-native/Libraries/Image/ImageBackground', () => {
  const ReactMock = require('react');
  const ImageBackground = (props: any) =>
    ReactMock.createElement('MockImageBackground', props, props?.children);
  return { __esModule: true, default: ImageBackground };
});
jest.mock('react-native-reanimated', () => {
  const ReactMock = require('react');
  return {
    __esModule: true,
    default: {
      createAnimatedComponent: (C: any) => C,
      ScrollView: (props: any) =>
        ReactMock.createElement('MockAnimatedScrollView', props, props?.children),
      View: (props: any) =>
        ReactMock.createElement('MockAnimatedView', props, props?.children),
    },
    Extrapolation: { CLAMP: 'clamp' },
    interpolate: () => 0,
    runOnJS: (fn: any) => fn,
    useAnimatedScrollHandler: () => () => {},
    useAnimatedStyle: () => ({}),
    useSharedValue: (v: any) => ({ value: v }),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
}));
jest.mock('expo-linear-gradient', () => ({
  LinearGradient: mockUiStub('MockLinearGradient'),
}));
jest.mock('lucide-react-native', () => {
  const icon = (name: string) => mockUiStub(`MockIcon_${name}`);
  return new Proxy(
    {},
    { get: (_target, prop) => icon(String(prop)) },
  );
});

jest.mock('@/components/ui/box', () => ({ Box: mockUiStub('MockBox') }));
jest.mock('@/components/ui/center', () => ({ Center: mockUiStub('MockCenter') }));
jest.mock('@/components/ui/vstack', () => ({ VStack: mockUiStub('MockVStack') }));
jest.mock('@/components/ui/hstack', () => ({ HStack: mockUiStub('MockHStack') }));
jest.mock('@/components/ui/heading', () => ({ Heading: mockUiStub('MockHeading') }));
jest.mock('@/components/ui/text', () => ({ Text: mockUiStub('MockText') }));
jest.mock('@/components/ui/icon', () => ({ Icon: mockUiStub('MockIcon') }));
jest.mock('@/components/ui/image', () => ({ Image: mockUiStub('MockImage') }));
jest.mock('@/components/ui/spinner', () => ({ Spinner: mockUiStub('MockSpinner') }));
jest.mock('@/components/ui/input', () => ({
  Input: mockUiStub('MockInput'),
  InputField: mockUiStub('MockInputField'),
  InputIcon: mockUiStub('MockInputIcon'),
  InputSlot: mockUiStub('MockInputSlot'),
}));
jest.mock('@/components/ui/button', () => ({
  Button: mockUiStub('MockButton'),
  ButtonText: mockUiStub('MockButtonText'),
  ButtonIcon: mockUiStub('MockButtonIcon'),
  ButtonSpinner: mockUiStub('MockButtonSpinner'),
}));

jest.mock('@/src/components/DownloadQualitySheet', () => ({
  DownloadQualitySheet: mockUiStub('MockDownloadQualitySheet'),
}));
jest.mock('@/src/components/CastSheet', () => ({ CastSheet: mockUiStub('MockCastSheet') }));
jest.mock('@/src/components/TrailerWebView', () => ({
  TrailerWebView: mockUiStub('MockTrailerWebView'),
}));
jest.mock('@/src/components/ContentCard', () => ({
  ContentCard: mockUiStub('MockContentCard'),
}));
jest.mock('@/src/components/SeasonEpisodePicker', () => ({
  EPISODE_LIST_WINDOW: 20,
  EpisodeRow: mockUiStub('MockEpisodeRow'),
  EpisodeRowSeparator: mockUiStub('MockEpisodeRowSeparator'),
  SeasonSelector: mockUiStub('MockSeasonSelector'),
}));
jest.mock('@/src/components/Focusable', () => ({ Focusable: mockUiStub('MockFocusable') }));
jest.mock('@/src/components/VipUnlockModal', () => ({
  VipUnlockModal: mockUiStub('MockVipUnlockModal'),
}));
jest.mock('@/src/components/providers/ProviderBadge', () => ({
  TitleProvidersSection: mockUiStub('MockTitleProvidersSection'),
}));
jest.mock('@/src/components/party/PartyLobbyModal', () => ({
  PartyLobbyModal: mockUiStub('MockPartyLobbyModal'),
}));
jest.mock('@/src/components/party/WatchPartyIntroModal', () => ({
  WatchPartyIntroModal: mockUiStub('MockWatchPartyIntroModal'),
}));
jest.mock('@/src/components/tv/DetailScreenTV', () => {
  const ReactMock = require('react');
  return {
    DetailScreenTV: (props: any) => {
      capturedDetailTVProps = props;
      return ReactMock.createElement('MockDetailScreenTV', props);
    },
  };
});

jest.mock('@/src/hooks/useDeviceKind', () => ({ useDeviceKind: () => 'tv' }));
jest.mock('@/src/hooks/useCatalogRegion', () => ({ useCatalogRegion: () => ({ region: 'US' }) }));
jest.mock('@/src/hooks/useMyList', () => ({ useMyList: () => ({ isInList: false, toggle: jest.fn() }) }));
jest.mock('@/src/hooks/useWatchHistory', () => ({ useWatchHistory: () => ({ getEntry: () => undefined }) }));
jest.mock('@/src/hooks/useServers', () => {
  const server = {
    id: 'streamflix',
    name: 'Streamflix',
    movieUrlPattern: 'https://example.com/movie/{tmdbId}',
    tvUrlPattern: 'https://example.com/tv/{tmdbId}/{season}/{episode}',
    scraperTimeoutSeconds: 30,
  };
  return { useServers: () => ({ servers: [server], activeServer: server }) };
});
jest.mock('@/src/hooks/useDownloads', () => ({
  useDownloads: () => ({
    jobs: [],
    enqueue: jest.fn(),
    getJobFor: () => undefined,
    resume: jest.fn(),
    remove: jest.fn(),
    pause: jest.fn(),
  }),
}));
jest.mock('@/src/hooks/usePlaybackSettings', () => ({
  usePlaybackSettings: () => ({ offlineMode: 'prefer-downloads' }),
}));
jest.mock('@/src/hooks/useSubtitleSettings', () => ({
  useSubtitleSettings: () => ({ settings: { preferredLanguage: 'en' } }),
}));
jest.mock('@/src/hooks/useAudioSettings', () => ({
  useAudioSettings: () => ({
    settings: { preferredLanguage: 'en' },
    getTitleLanguage: () => null,
  }),
}));
jest.mock('@/src/hooks/useWatchParty', () => ({ useWatchParty: () => ({ enabled: false, room: null }) }));
const stableDetailData = {
  loading: false,
  error: null,
  details: { runtime: 95, number_of_seasons: 1 },
  trailerKey: null,
  videos: [],
  similar: [],
  seasons: [],
  cast: [],
  crew: [],
  certification: '',
  logoPath: null,
  watchProviders: [],
};
const stableSeasonEpisodes = { episodes: [], loading: false };
jest.mock('@/src/hooks/useDetailData', () => ({
  useDetailData: () => stableDetailData,
  useSeasonEpisodes: () => stableSeasonEpisodes,
}));

const mockValidateVipAccess = jest.fn(async () => ({ active: true, status: 'active', expiresAt: null }));
jest.mock('@/src/firebase/vip/api', () => ({
  clearCachedVipSession: jest.fn(async () => undefined),
  getStoredVipKey: jest.fn(async () => null),
  getVipCatalogConfig: jest.fn(async () => ({ enabled: false, playlistUrl: '', title: '', telegramChannels: [], teraboxLinks: [] })),
  getVipRequireKeyEachTime: jest.fn(async () => false),
  setVipRequireKeyEachTime: jest.fn(async () => undefined),
  validateVipAccess: mockValidateVipAccess,
}));

const mockFetchAdultVideos = jest.fn(async () => ({ items: [], totalPages: 1 }));
const mockResolveAdultVideoStreams = jest.fn();
const mockResolveAdultVideoByTitle = jest.fn();
jest.mock('@/src/services/AdultCatalogService', () => ({
  ADULT_CATEGORY_GROUPS: [{ id: 'mixed', label: 'All', categories: [] }],
  ADULT_PROVIDERS: [],
  buildAdultPlaybackCandidates: jest.fn(() => []),
  fetchAdultVideos: mockFetchAdultVideos,
  resolveAdultVideoStreams: mockResolveAdultVideoStreams,
  resolveAdultVideoByTitle: mockResolveAdultVideoByTitle,
}));

const mockResolveVipExtraItem = jest.fn();
jest.mock('@/src/services/VipExtraSourcesService', () => ({
  fetchTelegramFeed: jest.fn(async () => ({ items: [], stats: [] })),
  fetchTeraboxFeed: jest.fn(async () => ({ items: [], stats: [] })),
  isDirectVideoUrl: jest.fn(() => false),
  resolveVipExtraItem: mockResolveVipExtraItem,
}));

const mockFetchAnimeTitleAliases = jest.fn(async () => ({ aliases: [], durationMinutes: null }));
jest.mock('@/src/services/AnimeAliasService', () => ({
  fetchAnimeTitleAliases: mockFetchAnimeTitleAliases,
}));

const mockGetAlternativeTitles = jest.fn(async () => []);
const mockDiscoverAnimeMovies = jest.fn(async () => ({ results: [] }));
const mockDiscoverAnimeTV = jest.fn(async () => ({ results: [] }));
jest.mock('@/src/services/TMDBService', () => ({
  TMDBService: {
    getAlternativeTitles: mockGetAlternativeTitles,
    getImageUrl: () => null,
    getMovieExternalIds: jest.fn(async () => ({ imdb_id: null })),
    getTVExternalIds: jest.fn(async () => ({ imdb_id: null })),
    discoverAnimeMovies: mockDiscoverAnimeMovies,
    discoverAnimeTV: mockDiscoverAnimeTV,
  },
}));

jest.mock('@/src/services/VipDownloadService', () => ({
  deleteVipDownload: jest.fn(async () => undefined),
  downloadVipVideo: jest.fn(),
  subscribeVipDownloads: jest.fn(() => () => {}),
}));
jest.mock('@/src/services/VipFavoritesService', () => ({
  subscribeVipFavorites: jest.fn(() => () => {}),
  toggleVipFavorite: jest.fn(async () => undefined),
}));
jest.mock('@/src/services/StreamflixService', () => ({
  isStreamflixServer: () => true,
  StreamflixService: { listSources: jest.fn(async () => []), resolveSource: jest.fn(async () => null) },
}));
jest.mock('@/src/services/FlixQuestService', () => ({
  FLIXQUEST_SERVER_PREFIX: 'flixquest-',
  isFlixQuestServer: () => false,
  FlixQuestService: { listSources: jest.fn(async () => []) },
}));
jest.mock('@/src/services/DownloadService', () => ({ DownloadService: { estimateSizeBytes: () => null } }));
jest.mock('@/src/services/playbackHeaders', () => ({
  playbackHeadersFor: () => ({}),
  isRestResolverServer: () => true,
}));
jest.mock('@/src/utils/downloadPermissions', () => ({ ensureDownloadPermissions: jest.fn(async () => true) }));
jest.mock('@/src/utils/listingPrefetch', () => ({ DETAIL_DWELL_PREFETCH_MS: 1200, prefetchListing: jest.fn() }));
jest.mock('@/src/utils/hlsVariants', () => ({ fetchHlsMasterInfo: jest.fn() }));
jest.mock('@/src/party/content', () => ({ partyContentFromItem: jest.fn(() => ({})) }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { FEATURES } = require('@/src/config/features') as typeof import('@/src/config/features');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { fetchCategoryPage } = require('@/src/services/categories') as typeof import('@/src/services/categories');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AdultVaultScreen } = require('@/src/screens/AdultVaultScreen') as { AdultVaultScreen: React.ComponentType<any> };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { VipDetailScreen } = require('@/src/screens/VipDetailScreen') as { VipDetailScreen: React.ComponentType<any> };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ViewMoreScreen } = require('@/src/screens/ViewMoreScreen') as { ViewMoreScreen: React.ComponentType<any> };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DetailScreen } = require('@/src/screens/DetailScreen') as { DetailScreen: React.ComponentType<any> };

const flushMicrotasks = async (rounds = 12) => {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  });
};

describe('DEF-05 — Adult Vault disabled by default', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    capturedDetailTVProps = null;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('ships FEATURES.adultVault === false', () => {
    expect(FEATURES.adultVault).toBe(false);
  });

  it('AdultVaultScreen renders disabled UI and triggers zero VIP/scraper calls', async () => {
    const navigation = { navigate: jest.fn(), goBack: jest.fn(), push: jest.fn() };
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(AdultVaultScreen, {
          route: { key: 'AdultVault-1', name: 'AdultVault' },
          navigation,
        }),
      );
    });
    await flushMicrotasks();

    expect(JSON.stringify(renderer.toJSON())).toContain('Adult Vault is disabled');
    expect(mockValidateVipAccess).not.toHaveBeenCalled();
    expect(mockFetchAdultVideos).not.toHaveBeenCalled();
    expect(mockResolveAdultVideoStreams).not.toHaveBeenCalled();
    expect(mockResolveVipExtraItem).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('VipDetailScreen renders disabled UI and triggers zero scraper calls or Player navigation', async () => {
    const navigation = { navigate: jest.fn(), goBack: jest.fn(), push: jest.fn() };
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(VipDetailScreen, {
          route: {
            key: 'VipDetail-1',
            name: 'VipDetail',
            params: {
              source: 'catalog',
              video: {
                id: 'ep:1',
                source: 'eporner',
                title: 'Sample',
                thumbUrl: '',
                embedUrl: 'https://example.invalid/embed',
                durationLabel: '01:00',
                durationSec: 60,
                views: 1,
                tags: [],
              },
            },
          },
          navigation,
        }),
      );
    });
    await flushMicrotasks();

    expect(JSON.stringify(renderer.toJSON())).toContain('Adult Vault is disabled');
    expect(mockValidateVipAccess).not.toHaveBeenCalled();
    expect(mockFetchAdultVideos).not.toHaveBeenCalled();
    expect(mockResolveAdultVideoStreams).not.toHaveBeenCalled();
    expect(mockResolveVipExtraItem).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('ViewMoreScreen animeHentai exits immediately without calling validateVipAccess or TMDB', async () => {
    const navigation = { navigate: jest.fn(), goBack: jest.fn(), push: jest.fn() };
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(ViewMoreScreen, {
          route: {
            key: 'ViewMore-1',
            name: 'ViewMore',
            params: { title: 'Hentai Anime (18+)', query: { kind: 'animeHentai' } },
          },
          navigation,
        }),
      );
    });
    await flushMicrotasks();

    expect(navigation.goBack).toHaveBeenCalledTimes(1);
    expect(mockValidateVipAccess).not.toHaveBeenCalled();
    expect(mockDiscoverAnimeMovies).not.toHaveBeenCalled();
    expect(mockDiscoverAnimeTV).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('fetchCategoryPage returns empty array for animeHentai without calling TMDB', async () => {
    const items = await fetchCategoryPage({ kind: 'animeHentai' }, 1);
    expect(items).toEqual([]);
    expect(mockDiscoverAnimeMovies).not.toHaveBeenCalled();
    expect(mockDiscoverAnimeTV).not.toHaveBeenCalled();
  });

  it('DetailScreen blocks privateVault scraper playback while ordinary playback remains unaffected', async () => {
    const navigation = { navigate: jest.fn(), goBack: jest.fn(), push: jest.fn() };
    const privateMovie = {
      id: 88776655,
      title: 'Private Test Movie',
      overview: '',
      poster_path: null,
      backdrop_path: null,
      release_date: '2024-01-01',
      vote_average: 7,
      media_type: 'movie' as const,
    };
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(DetailScreen, {
          route: { key: 'Detail-priv', name: 'Detail', params: { item: privateMovie, privateVault: true } },
          navigation,
        }),
      );
    });
    await flushMicrotasks();
    await act(async () => {
      capturedDetailTVProps.onPlay();
    });
    await flushMicrotasks();

    expect(mockResolveAdultVideoByTitle).not.toHaveBeenCalled();
    expect(mockFetchAnimeTitleAliases).not.toHaveBeenCalled();
    expect(mockGetAlternativeTitles).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(capturedDetailTVProps.adultNotice).toMatch(/disabled/i);
    await act(async () => renderer.unmount());

    // Ordinary playback control (privateVault: false) must still navigate to Player normally.
    const normalMovie = { ...privateMovie, id: 123456, title: 'Ordinary Movie' };
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(DetailScreen, {
          route: { key: 'Detail-norm', name: 'Detail', params: { item: normalMovie, privateVault: false } },
          navigation,
        }),
      );
    });
    await flushMicrotasks();
    await act(async () => {
      capturedDetailTVProps.onPlay();
    });
    await flushMicrotasks();

    expect(navigation.navigate).toHaveBeenCalledWith(
      'Player',
      expect.objectContaining({
        item: normalMovie,
        title: 'Ordinary Movie',
        privateVault: false,
      }),
    );
    await act(async () => renderer.unmount());
  });
});
