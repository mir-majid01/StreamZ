/**
 * Batch P0-A1 behavioral DetailScreen handoff test (DEF-01).
 *
 * Renders the real `DetailScreen` via `react-test-renderer` (no `readFileSync`
 * source checks) and triggers the `privateVault` play path to verify the exact
 * `navigation.navigate('Player', payload)` contract:
 *   - `season`, `episode`, `subtitle`
 *   - `directPrimaryKind`, `directPrimaryIdentity`
 *   - `directFallbacks[]` preserving each candidate's `kind` and canonical
 *     `(itemId, mediaType, season, episode)` identity
 */

import * as React from 'react';

jest.mock('@/src/config/features', () => ({
  FEATURES: {
    liveTv: true,
    watchParty: false,
    tvLayout: false,
    updateChecker: true,
    adultVault: true,
  },
}));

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
  const Animated = {
    createAnimatedComponent: (C: any) => C,
    ScrollView: (props: any) => ReactMock.createElement('MockAnimatedScrollView', props, props?.children),
    View: (props: any) => ReactMock.createElement('MockAnimatedView', props, props?.children),
  };
  return {
    __esModule: true,
    default: Animated,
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
jest.mock('expo-linear-gradient', () => ({ LinearGradient: mockUiStub('MockLinearGradient') }));
jest.mock('lucide-react-native', () => {
  const icon = (name: string) => mockUiStub(`MockIcon_${name}`);
  return {
    AlertCircle: icon('AlertCircle'),
    ArrowLeft: icon('ArrowLeft'),
    CalendarClock: icon('CalendarClock'),
    Check: icon('Check'),
    Download: icon('Download'),
    Play: icon('Play'),
    Plus: icon('Plus'),
    RefreshCw: icon('RefreshCw'),
    Share2: icon('Share2'),
    Users: icon('Users'),
    Volume2: icon('Volume2'),
    VolumeX: icon('VolumeX'),
  };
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
jest.mock('@/components/ui/button', () => ({
  Button: mockUiStub('MockButton'),
  ButtonText: mockUiStub('MockButtonText'),
  ButtonIcon: mockUiStub('MockButtonIcon'),
  ButtonSpinner: mockUiStub('MockButtonSpinner'),
}));

jest.mock('@/src/components/DownloadQualitySheet', () => ({
  DownloadQualitySheet: mockUiStub('MockDownloadQualitySheet'),
}));
jest.mock('@/src/components/CastSheet', () => ({
  CastSheet: mockUiStub('MockCastSheet'),
}));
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
jest.mock('@/src/hooks/useMyList', () => ({
  useMyList: () => ({ isInList: false, toggle: jest.fn() }),
}));
jest.mock('@/src/hooks/useWatchHistory', () => ({
  useWatchHistory: () => ({ getEntry: () => undefined }),
}));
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
jest.mock('@/src/hooks/useWatchParty', () => ({
  useWatchParty: () => ({ enabled: false, room: null }),
}));

let mockDetailData: any = {};
let mockSeasonEpisodes: any = { episodes: [], loading: false };
jest.mock('@/src/hooks/useDetailData', () => ({
  useDetailData: () => mockDetailData,
  useSeasonEpisodes: () => mockSeasonEpisodes,
}));

const mockResolveAdultVideoByTitle = jest.fn();
jest.mock('@/src/services/AdultCatalogService', () => ({
  resolveAdultVideoByTitle: mockResolveAdultVideoByTitle,
}));

const mockFetchAnimeTitleAliases = jest.fn(async () => ({
  aliases: ['Private Test Series'],
  durationMinutes: 24,
}));
jest.mock('@/src/services/AnimeAliasService', () => ({
  fetchAnimeTitleAliases: mockFetchAnimeTitleAliases,
}));

const mockGetAlternativeTitles = jest.fn(async () => ['Alt Title']);
const mockGetMovieExternalIds = jest.fn(async () => ({ imdb_id: 'tt0000001' }));
const mockGetTVExternalIds = jest.fn(async () => ({ imdb_id: 'tt0000002' }));
jest.mock('@/src/services/TMDBService', () => ({
  TMDBService: {
    getAlternativeTitles: mockGetAlternativeTitles,
    getImageUrl: () => null,
    getMovieExternalIds: mockGetMovieExternalIds,
    getTVExternalIds: mockGetTVExternalIds,
    getMovieSimilar: jest.fn(async () => ({ results: [], total_pages: 1 })),
    getTVSimilar: jest.fn(async () => ({ results: [], total_pages: 1 })),
  },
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
jest.mock('@/src/services/DownloadService', () => ({
  DownloadService: { estimateSizeBytes: () => null },
}));
jest.mock('@/src/services/playbackHeaders', () => ({
  playbackHeadersFor: () => ({}),
  isRestResolverServer: () => true,
}));
jest.mock('@/src/utils/downloadPermissions', () => ({
  ensureDownloadPermissions: jest.fn(async () => true),
}));
jest.mock('@/src/utils/listingPrefetch', () => ({
  DETAIL_DWELL_PREFETCH_MS: 1200,
  prefetchListing: jest.fn(),
}));
jest.mock('@/src/utils/hlsVariants', () => ({ fetchHlsMasterInfo: jest.fn() }));
jest.mock('@/src/party/content', () => ({ partyContentFromItem: jest.fn(() => ({})) }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DetailScreen } = require('@/src/screens/DetailScreen') as {
  DetailScreen: React.ComponentType<any>;
};

const flushMicrotasks = async (rounds = 16) => {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  });
};

const makeNavigation = () => ({
  navigate: jest.fn(),
  push: jest.fn(),
  goBack: jest.fn(),
});

describe('P0-A1 — DetailScreen privateVault navigation handoff (DEF-01)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    capturedDetailTVProps = null;
    mockDetailData = {
      loading: false,
      error: null,
      details: { runtime: 92, number_of_seasons: 2 },
      trailerKey: null,
      videos: [],
      similar: [],
      seasons: [{ season_number: 1 }, { season_number: 2 }],
      cast: [],
      crew: [],
      certification: '',
      logoPath: null,
      watchProviders: [],
    };
    mockSeasonEpisodes = {
      episodes: [
        { season_number: 1, episode_number: 1, name: 'Episode One', runtime: 22 },
        { season_number: 2, episode_number: 3, name: 'Episode Three', runtime: 25 },
      ],
      loading: false,
    };
  });

  it('passes explicit TV season, episode, subtitle, primary identity/kind, and fallback identities/kinds', async () => {
    const navigation = makeNavigation();
    const primaryUrl = 'https://cdn.example.invalid/s2e3-master';
    const mp4Fallback = 'https://cdn.example.invalid/s2e3-720.mp4';
    const hlsFallback = 'https://cdn.example.invalid/s2e3-alt';
    mockResolveAdultVideoByTitle.mockResolvedValue({
      streams: {
        bestPlaybackUrl: primaryUrl,
        headers: { Referer: 'https://cdn.example.invalid/' },
        playbackCandidates: [
          { url: primaryUrl, label: 'HLS Auto', kind: 'hls' },
          { url: mp4Fallback, label: '720p MP4', kind: 'mp4' },
          { url: hlsFallback, label: 'HLS Backup', kind: 'hls' },
        ],
      },
    });

    const item = {
      id: 99123456,
      name: 'Private Test Series',
      overview: '',
      poster_path: null,
      backdrop_path: null,
      first_air_date: '2024-01-01',
      vote_average: 7,
      media_type: 'tv' as const,
    };

    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(DetailScreen, {
          route: { key: 'Detail-1', name: 'Detail', params: { item, privateVault: true, isAnime: true } },
          navigation,
        }),
      );
    });
    await flushMicrotasks();

    await act(async () => {
      capturedDetailTVProps.onPlay({
        season: 2,
        episode: 3,
        label: 'Private Test Series — Episode Three',
      });
    });
    await flushMicrotasks();

    expect(mockResolveAdultVideoByTitle).toHaveBeenCalledWith(
      expect.objectContaining({
        season: 2,
        episode: 3,
        expectedRuntimeMinutes: 25,
      }),
    );
    expect(navigation.navigate).toHaveBeenCalledWith('Player', {
      item,
      title: 'Private Test Series — Episode Three',
      season: 2,
      episode: 3,
      subtitle: 'S2 E3',
      videoUrl: primaryUrl,
      customHeaders: { Referer: 'https://cdn.example.invalid/' },
      directPlayback: true,
      directPrimaryKind: 'hls',
      directPrimaryIdentity: {
        itemId: 99123456,
        mediaType: 'tv',
        season: 2,
        episode: 3,
      },
      directFallbacks: [
        {
          url: mp4Fallback,
          label: '720p MP4',
          kind: 'mp4',
          itemId: 99123456,
          mediaType: 'tv',
          season: 2,
          episode: 3,
        },
        {
          url: hlsFallback,
          label: 'HLS Backup',
          kind: 'hls',
          itemId: 99123456,
          mediaType: 'tv',
          season: 2,
          episode: 3,
        },
      ],
      privateVault: true,
      isAnime: true,
    });
    await act(async () => renderer.unmount());
  });

  it('defaults hero Play for privateVault TV to selectedSeason and firstEpisode with matching identity', async () => {
    const navigation = makeNavigation();
    const primaryUrl = 'https://cdn.example.invalid/s1e1-720.mp4';
    const fallbackUrl = 'https://cdn.example.invalid/s1e1-480.mp4';
    mockResolveAdultVideoByTitle.mockResolvedValue({
      streams: {
        bestPlaybackUrl: primaryUrl,
        headers: {},
        playbackCandidates: [
          { url: primaryUrl, label: '720p MP4', kind: 'mp4' },
          { url: fallbackUrl, label: '480p MP4', kind: 'mp4' },
        ],
      },
    });

    const item = {
      id: 99123456,
      name: 'Private Test Series',
      overview: '',
      poster_path: null,
      backdrop_path: null,
      first_air_date: '2024-01-01',
      vote_average: 7,
      media_type: 'tv' as const,
    };

    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(DetailScreen, {
          route: { key: 'Detail-2', name: 'Detail', params: { item, privateVault: true, isAnime: true } },
          navigation,
        }),
      );
    });
    await flushMicrotasks();

    await act(async () => {
      capturedDetailTVProps.onPlay();
    });
    await flushMicrotasks();

    expect(navigation.navigate).toHaveBeenCalledWith('Player', {
      item,
      title: 'Private Test Series',
      season: 1,
      episode: 1,
      subtitle: 'S1 E1',
      videoUrl: primaryUrl,
      customHeaders: {},
      directPlayback: true,
      directPrimaryKind: 'mp4',
      directPrimaryIdentity: {
        itemId: 99123456,
        mediaType: 'tv',
        season: 1,
        episode: 1,
      },
      directFallbacks: [
        {
          url: fallbackUrl,
          label: '480p MP4',
          kind: 'mp4',
          itemId: 99123456,
          mediaType: 'tv',
          season: 1,
          episode: 1,
        },
      ],
      privateVault: true,
      isAnime: true,
    });
    await act(async () => renderer.unmount());
  });

  it('passes movie identity (season/episode null, subtitle undefined) and preserves kinds for privateVault movie', async () => {
    const navigation = makeNavigation();
    mockDetailData = { ...mockDetailData, seasons: [] };
    mockSeasonEpisodes = { episodes: [], loading: false };
    const primaryUrl = 'https://cdn.example.invalid/movie-master';
    const fallbackUrl = 'https://cdn.example.invalid/movie-720.mp4';
    mockResolveAdultVideoByTitle.mockResolvedValue({
      streams: {
        bestPlaybackUrl: primaryUrl,
        headers: { Referer: 'https://cdn.example.invalid/' },
        playbackCandidates: [
          { url: primaryUrl, label: 'HLS Auto', kind: 'hls' },
          { url: fallbackUrl, label: '720p MP4', kind: 'mp4' },
        ],
      },
    });

    const item = {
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
          route: { key: 'Detail-3', name: 'Detail', params: { item, privateVault: true } },
          navigation,
        }),
      );
    });
    await flushMicrotasks();

    await act(async () => {
      capturedDetailTVProps.onPlay();
    });
    await flushMicrotasks();

    expect(navigation.navigate).toHaveBeenCalledWith('Player', {
      item,
      title: 'Private Test Movie',
      season: undefined,
      episode: undefined,
      subtitle: undefined,
      videoUrl: primaryUrl,
      customHeaders: { Referer: 'https://cdn.example.invalid/' },
      directPlayback: true,
      directPrimaryKind: 'hls',
      directPrimaryIdentity: {
        itemId: 88776655,
        mediaType: 'movie',
        season: null,
        episode: null,
      },
      directFallbacks: [
        {
          url: fallbackUrl,
          label: '720p MP4',
          kind: 'mp4',
          itemId: 88776655,
          mediaType: 'movie',
          season: null,
          episode: null,
        },
      ],
      privateVault: true,
      isAnime: true,
    });
    await act(async () => renderer.unmount());
  });
});

describe('P0-A1 — DetailScreen TMDB external-id guard (DEF-07)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    capturedDetailTVProps = null;
    mockDetailData = {
      loading: false,
      error: null,
      details: { runtime: 92, number_of_seasons: 1 },
      trailerKey: null,
      videos: [],
      similar: [],
      seasons: [{ season_number: 1 }],
      cast: [],
      crew: [],
      certification: '',
      logoPath: null,
      watchProviders: [],
    };
    mockSeasonEpisodes = {
      episodes: [{ season_number: 1, episode_number: 1, name: 'Episode One', runtime: 22 }],
      loading: false,
    };
    mockResolveAdultVideoByTitle.mockResolvedValue({
      streams: {
        bestPlaybackUrl: 'https://cdn.example.invalid/ep1.mp4',
        headers: {},
        playbackCandidates: [{ url: 'https://cdn.example.invalid/ep1.mp4', label: '720p MP4', kind: 'mp4' }],
      },
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('skips getTVExternalIds in privateVault TV mode while keeping getAlternativeTitles on play for adult alias matching', async () => {
    const navigation = makeNavigation();
    const item = {
      id: 99123456,
      name: 'Private Test Series',
      overview: '',
      poster_path: null,
      backdrop_path: null,
      first_air_date: '2024-01-01',
      vote_average: 7,
      media_type: 'tv' as const,
    };
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(DetailScreen, {
          route: { key: 'Detail-tmdb-1', name: 'Detail', params: { item, privateVault: true, isAnime: true } },
          navigation,
        }),
      );
    });
    await flushMicrotasks();
    expect(mockGetTVExternalIds).not.toHaveBeenCalled();
    expect(mockGetMovieExternalIds).not.toHaveBeenCalled();

    await act(async () => {
      capturedDetailTVProps.onPlay();
    });
    await flushMicrotasks();
    // External IDs stay suppressed even when playing; alternative titles are
    // passed directly into resolveAdultVideoByTitle until DEF-05 disables it.
    expect(mockGetTVExternalIds).not.toHaveBeenCalled();
    expect(mockGetMovieExternalIds).not.toHaveBeenCalled();
    expect(mockGetAlternativeTitles).toHaveBeenCalledWith('tv', 99123456);
    expect(mockResolveAdultVideoByTitle).toHaveBeenCalledWith(
      expect.objectContaining({ altTitles: expect.arrayContaining(['Alt Title']) }),
    );
    await act(async () => renderer.unmount());
  });

  it('skips getMovieExternalIds in privateVault movie mode', async () => {
    mockDetailData = { ...mockDetailData, seasons: [] };
    mockSeasonEpisodes = { episodes: [], loading: false };
    const navigation = makeNavigation();
    const item = {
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
          route: { key: 'Detail-tmdb-2', name: 'Detail', params: { item, privateVault: true } },
          navigation,
        }),
      );
    });
    await flushMicrotasks();
    expect(mockGetMovieExternalIds).not.toHaveBeenCalled();
    expect(mockGetTVExternalIds).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('retains getTVExternalIds for normal (privateVault: false) TV detail', async () => {
    const navigation = makeNavigation();
    const item = {
      id: 11223344,
      name: 'Normal Series',
      overview: '',
      poster_path: null,
      backdrop_path: null,
      first_air_date: '2024-01-01',
      vote_average: 7,
      media_type: 'tv' as const,
    };
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(DetailScreen, {
          route: { key: 'Detail-tmdb-3', name: 'Detail', params: { item, privateVault: false } },
          navigation,
        }),
      );
    });
    await flushMicrotasks();
    expect(mockGetTVExternalIds).toHaveBeenCalledWith(11223344);
    expect(mockGetMovieExternalIds).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('retains getMovieExternalIds for normal (privateVault: false) movie detail', async () => {
    mockDetailData = { ...mockDetailData, seasons: [] };
    mockSeasonEpisodes = { episodes: [], loading: false };
    const navigation = makeNavigation();
    const item = {
      id: 55667788,
      title: 'Normal Movie',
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
          route: { key: 'Detail-tmdb-4', name: 'Detail', params: { item, privateVault: false } },
          navigation,
        }),
      );
    });
    await flushMicrotasks();
    expect(mockGetMovieExternalIds).toHaveBeenCalledWith(55667788);
    expect(mockGetTVExternalIds).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });
});
