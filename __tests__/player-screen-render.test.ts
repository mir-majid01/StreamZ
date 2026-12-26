/**
 * PlayerScreen render test (hook-order regression guard, runtime edition).
 *
 * `player-hook-order.test.ts` guards the source layout statically; this suite
 * actually mounts the screen with react-test-renderer and walks it across its
 * early returns:
 *
 *   gate not authorized (`useSession` decision not ready)
 *     -> authorized + directPlayback source committed (`<PlayerCore/>`)
 *     -> gate revoked again
 *     -> authorized again
 *
 * Direct playback commits a source from an effect on the first mount, so the
 * authorized render takes the `if (source)` return immediately. That is the
 * exact path that crashed in Phase 1.3 with "Rendered fewer hooks than
 * expected" when a hook sat below an early return. Every hook in the screen
 * must run on every one of these renders, in the same order.
 *
 * Everything heavy or native is mocked: UI primitives, PlayerCore, the
 * WebView scraper, provider hooks, and the telemetry/issue/TMDB/source
 * services. Pure utils (playbackHandoff, sourceResolution, sourceRanking,
 * streamUrl, audioTracks, party protocol, types) stay real. No JSX here:
 * jest testMatch is `*.test.ts`, so elements are built with createElement.
 */

import * as React from 'react';

// PlayerScreen reads the last-successful source memory from AsyncStorage.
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

/** Mutable session gate the mocked `useSession` reads on every render. */
const mockSessionState: { decision: string; integrityTampered: boolean } = {
  decision: 'bootstrapping',
  integrityTampered: false,
};

/** Props PlayerCore was rendered with, in render order. */
const mockPlayerCoreProps: any[] = [];

// --- Native / platform modules ------------------------------------------------

jest.mock('react-native-safe-area-context', () => {
  const insets = { top: 0, left: 0, right: 0, bottom: 0 };
  return { useSafeAreaInsets: () => insets };
});

jest.mock('expo-keep-awake', () => ({ useKeepAwake: jest.fn() }));

jest.mock('lucide-react-native', () => {
  const ReactMock = require('react');
  const icon = (name: string) => (props: any) =>
    ReactMock.createElement(name, props);
  return {
    ArrowLeft: icon('MockArrowLeftIcon'),
    Download: icon('MockDownloadIcon'),
    RefreshCw: icon('MockRefreshCwIcon'),
    VideoOff: icon('MockVideoOffIcon'),
    WifiOff: icon('MockWifiOffIcon'),
  };
});

// --- UI primitives ------------------------------------------------------------

const mockUiStub = (hostName: string) => () => {
  const ReactMock = require('react');
  const Stub = (props: any) =>
    ReactMock.createElement(hostName, props, props?.children);
  return Stub;
};

jest.mock('@/components/ui/box', () => ({ Box: mockUiStub('MockBox')() }));
jest.mock('@/components/ui/center', () => ({
  Center: mockUiStub('MockCenter')(),
}));
jest.mock('@/components/ui/hstack', () => ({
  HStack: mockUiStub('MockHStack')(),
}));
jest.mock('@/components/ui/icon', () => ({ Icon: mockUiStub('MockIcon')() }));
jest.mock('@/components/ui/text', () => ({ Text: mockUiStub('MockText')() }));
jest.mock('@/components/ui/toast', () => {
  const toast = { show: jest.fn(), close: jest.fn(), closeAll: jest.fn() };
  return {
    Toast: mockUiStub('MockToast')(),
    ToastDescription: mockUiStub('MockToastDescription')(),
    ToastTitle: mockUiStub('MockToastTitle')(),
    useToast: () => toast,
  };
});

// --- Player components ----------------------------------------------------------

jest.mock('@/src/components/Focusable', () => ({
  Focusable: mockUiStub('MockFocusable')(),
}));
jest.mock('@/src/components/player/PlaybackLoader', () => ({
  PlaybackLoader: mockUiStub('MockPlaybackLoader')(),
}));
jest.mock('@/src/components/player/PlayerCore', () => {
  const ReactMock = require('react');
  const PlayerCore = (props: any) => {
    mockPlayerCoreProps.push(props);
    return ReactMock.createElement('MockPlayerCore', props);
  };
  return { PlayerCore };
});
jest.mock('@/src/components/player/ServerLoadingSideNav', () => ({
  ServerLoadingSideNav: mockUiStub('MockServerLoadingSideNav')(),
}));
jest.mock('@/src/components/player/WebViewScraper', () => ({
  WebViewScraper: mockUiStub('MockWebViewScraper')(),
}));
jest.mock('@/src/components/player/useImmersivePlayerChrome', () => ({
  useImmersivePlayerChrome: jest.fn(),
}));

// --- Provider hooks -------------------------------------------------------------

jest.mock('@/src/hooks/useServers', () => {
  const server = {
    id: 'mock-server',
    name: 'Mock Server',
    movieUrlPattern: 'https://example.com/movie/{tmdbId}',
    tvUrlPattern: 'https://example.com/tv/{tmdbId}/{season}/{episode}',
    scraperTimeoutSeconds: 30,
  };
  const value = {
    servers: [server],
    activeServer: server,
    loaded: true,
    setActive: jest.fn(),
  };
  return { DEFAULT_SCRAPER_TIMEOUT_SECONDS: 30, useServers: () => value };
});

jest.mock('@/src/hooks/useDownloads', () => {
  const value = {
    jobs: [],
    getJob: jest.fn(() => undefined),
    getJobFor: jest.fn(() => undefined),
    prepareLocalPlayback: jest.fn(async () => null),
    stopLocalPlayback: jest.fn(async () => undefined),
  };
  return { useDownloads: () => value };
});

jest.mock('@/src/hooks/useWatchParty', () => {
  const value = {
    role: null,
    send: jest.fn(),
    subscribe: jest.fn(() => jest.fn()),
    leaveRoom: jest.fn(),
    room: null,
    rtc: { leaveCall: jest.fn() },
  };
  return { useWatchParty: () => value };
});

jest.mock('@/src/hooks/useAudioSettings', () => {
  const value = {
    settings: { preferredLanguage: 'en' },
    loaded: true,
    getTitleLanguage: () => null,
    rememberTitleLanguage: () => {},
  };
  return { useAudioSettings: () => value };
});

jest.mock('@/src/hooks/usePlayerDebugSettings', () => {
  const value = { scraperDebugEnabled: false, smartPlayEnabled: false };
  return { usePlayerDebugSettings: () => value };
});

jest.mock('@/src/hooks/usePlaybackSettings', () => {
  const value = {
    deviceTotalMemory: null,
    recommendedForwardBufferSeconds: 30,
    forwardBufferSeconds: null,
    effectiveForwardBufferSeconds: 30,
    setForwardBufferSeconds: jest.fn(),
    offlineMode: 'prefer-downloads',
    setOfflineMode: jest.fn(),
  };
  return { usePlaybackSettings: () => value };
});

jest.mock('@/src/firebase/auth/SessionProvider', () => ({
  useSession: () => mockSessionState,
}));

// --- Services / side-effectful utils --------------------------------------------

jest.mock('@/src/utils/playbackTelemetry', () => ({
  endPlaybackSession: jest.fn(),
  markPlayback: jest.fn(),
  recordPlaybackError: jest.fn(),
  recordPlaybackFailover: jest.fn(),
  startPlaybackSession: jest.fn(),
}));

jest.mock('@/src/utils/issueReport', () => ({
  LONG_BUFFERING_STARTUP_MS: 15_000,
}));

jest.mock('@/src/services/IssueReportingService', () => ({
  reportIssueNow: jest.fn(),
}));

jest.mock('@/src/services/TMDBService', () => ({
  TMDBService: {
    getMovieDetails: jest.fn(async () => ({ runtime: 120 })),
    getSeasonDetails: jest.fn(async () => ({ episodes: [] })),
    getMovieExternalIds: jest.fn(async () => ({ imdb_id: 'tt0000001' })),
    getTVExternalIds: jest.fn(async () => ({ imdb_id: 'tt0000001' })),
  },
}));

jest.mock('@/src/services/StreamflixService', () => ({
  STREAMFLIX_SERVER_ID: 'streamflix',
  isStreamflixServer: () => false,
  StreamflixService: {
    flattenAlternates: (sources: any[]) => sources,
    isExtractorUnavailable: () => false,
    listSources: jest.fn(async () => []),
    probeLanguageDubs: jest.fn(async () => []),
    probeStreamUrl: jest.fn(async () => true),
    resetTransientCaches: jest.fn(),
    resolveSource: jest.fn(async () => null),
  },
}));

jest.mock('@/src/services/FlixQuestService', () => ({
  FLIXQUEST_SERVER_PREFIX: 'flixquest-',
  friendlyScraperError: (error: unknown) => String(error),
  isFlixQuestServer: () => false,
  FlixQuestService: { listSources: jest.fn(async () => []) },
}));

jest.mock('@/src/services/playbackHeaders', () => ({
  playbackHeadersFor: () => ({ Referer: 'https://example.com/', Origin: 'https://example.com' }),
}));

jest.mock('@/src/utils/reopenResume', () => ({
  clearReopenResume: jest.fn(async () => undefined),
}));

jest.mock('@/src/hooks/useWatchNextRecommendation', () => ({
  resolveFirstAiredEpisode: jest.fn(async () => null),
}));

jest.mock('@/src/party/content', () => ({
  mediaItemFromPartyContent: jest.fn(async () => null),
  partyContentFromItem: jest.fn(() => ({})),
}));

// Imported after the mocks above (jest hoists jest.mock regardless).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PlayerScreen } = require('@/src/screens/PlayerScreen') as {
  PlayerScreen: React.ComponentType<any>;
};

const DIRECT_URL = 'https://example.com/movie.mp4';

const makeElement = () =>
  React.createElement(PlayerScreen, {
    route: {
      key: 'Player-test',
      name: 'Player',
      params: {
        item: {
          id: 1,
          title: 'Test Movie',
          overview: '',
          poster_path: null,
          backdrop_path: null,
          release_date: '2024-01-01',
          vote_average: 7,
          media_type: 'movie',
        },
        title: 'Test Movie',
        videoUrl: DIRECT_URL,
        directPlayback: true,
      },
    },
    navigation: {
      goBack: jest.fn(),
      replace: jest.fn(),
      isFocused: () => true,
      addListener: jest.fn(() => jest.fn()),
    },
  });

const hookOrderErrors = (spy: jest.SpyInstance) =>
  spy.mock.calls
    .map((call) => call.map(String).join(' '))
    .filter((line) =>
      /Rendered (fewer|more) hooks|hook order|Rules of Hooks/i.test(line),
    );

describe('PlayerScreen render (directPlayback, early returns)', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    mockSessionState.decision = 'bootstrapping';
    mockSessionState.integrityTampered = false;
    mockPlayerCoreProps.length = 0;
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('rerenders not-ready -> ready -> not-ready -> ready without a hook-order crash', async () => {
    let renderer: any;
    // Gate closed on first mount: the `if (!gateAuthorized)` early return.
    // The direct-playback effect still commits the source underneath it.
    await act(async () => {
      renderer = TestRenderer.create(makeElement());
    });
    expect(renderer.root.findAllByType('MockBox')).toHaveLength(1);
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(0);

    // Gate opens: source already committed, so this render takes the
    // `if (source)` return straight into PlayerCore.
    mockSessionState.decision = 'ready';
    await act(async () => {
      renderer.update(makeElement());
    });
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(1);
    expect(mockPlayerCoreProps[mockPlayerCoreProps.length - 1]?.source?.uri).toBe(DIRECT_URL);
    expect(mockPlayerCoreProps[mockPlayerCoreProps.length - 1]?.title).toBe('Test Movie');

    // Gate revoked mid-playback: back to the black gate screen.
    mockSessionState.decision = 'needsServerContact';
    await act(async () => {
      renderer.update(makeElement());
    });
    expect(renderer.root.findAllByType('MockBox')).toHaveLength(1);
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(0);

    // Gate reopens: the retained source mounts PlayerCore again.
    mockSessionState.decision = 'offlineCached';
    await act(async () => {
      renderer.update(makeElement());
    });
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(1);
    expect(mockPlayerCoreProps[mockPlayerCoreProps.length - 1]?.source?.uri).toBe(DIRECT_URL);

    expect(hookOrderErrors(consoleError)).toEqual([]);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('mounts PlayerCore on a ready direct-playback launch', async () => {
    mockSessionState.decision = 'ready';
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(makeElement());
    });

    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(1);
    expect(mockPlayerCoreProps[mockPlayerCoreProps.length - 1]?.source?.uri).toBe(DIRECT_URL);
    // Direct playback offers no server/source switching.
    expect(mockPlayerCoreProps[mockPlayerCoreProps.length - 1]?.onSelectServer).toBeUndefined();
    expect(mockPlayerCoreProps[mockPlayerCoreProps.length - 1]?.streamflixSources).toEqual([]);
    expect(hookOrderErrors(consoleError)).toEqual([]);

    await act(async () => {
      renderer.unmount();
    });
  });
});
