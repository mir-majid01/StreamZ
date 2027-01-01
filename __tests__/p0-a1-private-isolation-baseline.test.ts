/**
 * Batch P0-A1 behavioral regression suite (DEF-01, DEF-07).
 *
 * Exercises all 4 `{privateVault, directPlayback}` combinations against the
 * real `PlayerScreen` via `react-test-renderer` (no `readFileSync` source
 * checks):
 *   - (true,  true)  Hentai / VIP direct playback
 *   - (true,  false) Private route without direct URL
 *   - (false, true)  Non-private direct URL (e.g. PlaybackPerformanceScreen)
 *   - (false, false) Normal VOD TV show (control)
 *
 * Also verifies:
 *   - Season 2+ anime absolute-episode TMDB rescue stays off in private/direct
 *   - Direct primary candidate identity mismatch / missing TV episode refused
 *   - Direct fallback candidates missing/conflicting TV episode skipped while
 *     matching fallback preserves `kind: 'hls'` -> `type: 'm3u8'`
 *   - Retry (`Try again`) refuses to replay Episode 1 under Episode 2 metadata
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

const mockSessionState: { decision: string; integrityTampered: boolean } = {
  decision: 'ready',
  integrityTampered: false,
};

const mockPlayerCoreProps: any[] = [];
const mockWebViewProps: any[] = [];

const mockUiStub = (hostName: string) => () => {
  const ReactMock = require('react');
  return (props: any) => ReactMock.createElement(hostName, props, props?.children);
};

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));
jest.mock('expo-keep-awake', () => ({ useKeepAwake: jest.fn() }));
jest.mock('lucide-react-native', () => {
  const ReactMock = require('react');
  const icon = (name: string) => (props: any) => ReactMock.createElement(name, props);
  return {
    ArrowLeft: icon('MockArrowLeftIcon'),
    Download: icon('MockDownloadIcon'),
    RefreshCw: icon('MockRefreshCwIcon'),
    VideoOff: icon('MockVideoOffIcon'),
    WifiOff: icon('MockWifiOffIcon'),
  };
});

jest.mock('@/components/ui/box', () => ({ Box: mockUiStub('MockBox')() }));
jest.mock('@/components/ui/center', () => ({ Center: mockUiStub('MockCenter')() }));
jest.mock('@/components/ui/hstack', () => ({ HStack: mockUiStub('MockHStack')() }));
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

jest.mock('@/src/components/Focusable', () => ({ Focusable: mockUiStub('MockFocusable')() }));
jest.mock('@/src/components/player/PlaybackLoader', () => ({
  PlaybackLoader: mockUiStub('MockPlaybackLoader')(),
}));
jest.mock('@/src/components/player/PlayerCore', () => {
  const ReactMock = require('react');
  return {
    PlayerCore: (props: any) => {
      mockPlayerCoreProps.push(props);
      return ReactMock.createElement('MockPlayerCore', props);
    },
  };
});
jest.mock('@/src/components/player/ServerLoadingSideNav', () => ({
  ServerLoadingSideNav: mockUiStub('MockServerLoadingSideNav')(),
}));
jest.mock('@/src/components/player/WebViewScraper', () => {
  const ReactMock = require('react');
  return {
    WebViewScraper: (props: any) => {
      mockWebViewProps.push(props);
      return ReactMock.createElement('MockWebViewScraper', props);
    },
  };
});
jest.mock('@/src/components/player/useImmersivePlayerChrome', () => ({
  useImmersivePlayerChrome: jest.fn(),
}));

jest.mock('@/src/hooks/useServers', () => {
  const server = {
    id: 'streamflix',
    name: 'Streamflix',
    movieUrlPattern: 'https://example.com/movie/{tmdbId}',
    tvUrlPattern: 'https://example.com/tv/{tmdbId}/{season}/{episode}',
    scraperTimeoutSeconds: 30,
  };
  const value = { servers: [server], activeServer: server, loaded: true, setActive: jest.fn() };
  return { DEFAULT_SCRAPER_TIMEOUT_SECONDS: 30, useServers: () => value };
});

jest.mock('@/src/hooks/useDownloads', () => ({
  useDownloads: () => ({
    jobs: [],
    getJob: jest.fn(() => undefined),
    getJobFor: jest.fn(() => undefined),
    prepareLocalPlayback: jest.fn(async () => null),
    stopLocalPlayback: jest.fn(async () => undefined),
  }),
}));

jest.mock('@/src/hooks/useWatchParty', () => ({
  useWatchParty: () => ({
    role: null,
    send: jest.fn(),
    subscribe: jest.fn(() => jest.fn()),
    leaveRoom: jest.fn(),
    room: null,
    rtc: { leaveCall: jest.fn() },
  }),
}));

jest.mock('@/src/hooks/useAudioSettings', () => ({
  useAudioSettings: () => ({
    settings: { preferredLanguage: 'en' },
    loaded: true,
    getTitleLanguage: () => null,
    rememberTitleLanguage: () => {},
  }),
}));

jest.mock('@/src/hooks/usePlayerDebugSettings', () => ({
  usePlayerDebugSettings: () => ({ scraperDebugEnabled: false, smartPlayEnabled: false }),
}));

jest.mock('@/src/hooks/usePlaybackSettings', () => ({
  usePlaybackSettings: () => ({
    deviceTotalMemory: null,
    recommendedForwardBufferSeconds: 30,
    forwardBufferSeconds: null,
    effectiveForwardBufferSeconds: 30,
    setForwardBufferSeconds: jest.fn(),
    offlineMode: 'prefer-downloads',
    setOfflineMode: jest.fn(),
  }),
}));

jest.mock('@/src/firebase/auth/SessionProvider', () => ({
  useSession: () => mockSessionState,
}));

jest.mock('@/src/utils/playbackTelemetry', () => ({
  endPlaybackSession: jest.fn(),
  markPlayback: jest.fn(),
  recordPlaybackError: jest.fn(),
  recordPlaybackFailover: jest.fn(),
  startPlaybackSession: jest.fn(),
}));

jest.mock('@/src/utils/issueReport', () => ({ LONG_BUFFERING_STARTUP_MS: 15_000 }));
jest.mock('@/src/services/IssueReportingService', () => ({ reportIssueNow: jest.fn() }));

const mockGetMovieDetails = jest.fn(async () => ({ runtime: 24 }));
const mockGetSeasonDetails = jest.fn(async () => ({
  episodes: [{ episode_number: 1, runtime: 24 }, { episode_number: 2, runtime: 24 }],
}));
const mockGetCachedSeasonDetails = jest.fn(() => null);
const mockGetMovieExternalIds = jest.fn(async () => ({ imdb_id: 'tt0000001' }));
const mockGetTVExternalIds = jest.fn(async () => ({ imdb_id: 'tt0000002' }));

jest.mock('@/src/services/TMDBService', () => ({
  TMDBService: {
    getMovieDetails: mockGetMovieDetails,
    getSeasonDetails: mockGetSeasonDetails,
    getCachedSeasonDetails: mockGetCachedSeasonDetails,
    getMovieExternalIds: mockGetMovieExternalIds,
    getTVExternalIds: mockGetTVExternalIds,
  },
}));

const mockListSources = jest.fn<Promise<any[]>, any[]>(async () => []);
const mockResolveSourceWithReason = jest.fn<Promise<any>, any[]>(async () => ({
  source: null,
  reason: 'no_source',
}));
jest.mock('@/src/services/StreamflixService', () => ({
  STREAMFLIX_SERVER_ID: 'streamflix',
  isStreamflixServer: () => true,
  StreamflixService: {
    flattenAlternates: (sources: any[]) => sources,
    isExtractorUnavailable: () => false,
    listSources: mockListSources,
    probeLanguageDubs: jest.fn(async () => []),
    probeStreamUrl: jest.fn(async () => ({
      status: 'ok',
      stage: 'master',
      httpStatus: 200,
      host: 'vod.example.invalid',
      contentType: 'application/vnd.apple.mpegurl',
      container: 'hls',
    })),
    resetTransientCaches: jest.fn(),
    resolveSource: jest.fn(async () => null),
    resolveSourceWithReason: mockResolveSourceWithReason,
  },
}));

const mockFlixQuestList = jest.fn(async () => []);
jest.mock('@/src/services/FlixQuestService', () => ({
  FLIXQUEST_SERVER_PREFIX: 'flixquest-',
  friendlyScraperError: (error: unknown) => String(error),
  isFlixQuestServer: () => false,
  FlixQuestService: { listSources: mockFlixQuestList },
}));

jest.mock('@/src/services/playbackHeaders', () => ({
  hostOfUri: (uri: string) => {
    try { return new URL(uri).hostname.toLowerCase(); } catch { return null; }
  },
  mergePlaybackHeaders: (base?: Record<string, string>, extra?: Record<string, string>) => ({
    ...(base ?? {}),
    ...(extra ?? {}),
  }),
  playbackHeadersFor: () => ({ Referer: 'https://example.com/', Origin: 'https://example.com' }),
}));
jest.mock('@/src/utils/reopenResume', () => ({ clearReopenResume: jest.fn(async () => undefined) }));
jest.mock('@/src/hooks/useWatchNextRecommendation', () => ({
  resolveFirstAiredEpisode: jest.fn(async () => null),
}));
jest.mock('@/src/party/content', () => ({
  mediaItemFromPartyContent: jest.fn(async () => null),
  partyContentFromItem: jest.fn(() => ({})),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PlayerScreen } = require('@/src/screens/PlayerScreen') as {
  PlayerScreen: React.ComponentType<any>;
};

const EP1_URL = 'https://cdn.example.invalid/ep1.mp4';
const EP2_MATCHED_HLS = 'https://cdn.example.invalid/ep2-stream';
const EP2_BAD_UNMARKED = 'https://cdn.example.invalid/ep2-unmarked.mp4';
const EP1_WRONG_FALLBACK = 'https://cdn.example.invalid/ep1-fallback.mp4';

const makeProps = (overrides: Record<string, unknown> = {}) => ({
  route: {
    key: 'Player-p0a1',
    name: 'Player',
    params: {
      item: {
        id: 99123456,
        name: 'Private Test Series',
        title: 'Private Test Series',
        overview: '',
        poster_path: null,
        backdrop_path: null,
        first_air_date: '2024-01-01',
        vote_average: 7,
        media_type: 'tv',
      },
      title: 'Private Test Series',
      season: 1,
      episode: 1,
      videoUrl: EP1_URL,
      ...overrides,
    },
  },
  navigation: {
    goBack: jest.fn(),
    replace: jest.fn(),
    isFocused: () => true,
    addListener: jest.fn(() => jest.fn()),
  },
});

const flushMicrotasks = async (rounds = 24) => {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  });
};

const lastPlayerProps = () => mockPlayerCoreProps[mockPlayerCoreProps.length - 1];

describe('P0-A1 — DEF-01 & DEF-07 ({privateVault, directPlayback} matrix)', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockSessionState.decision = 'ready';
    mockPlayerCoreProps.length = 0;
    mockWebViewProps.length = 0;
    mockListSources.mockResolvedValue([]);
    mockResolveSourceWithReason.mockResolvedValue({ source: null, reason: 'no_source' });
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    consoleError.mockRestore();
  });

  it('(true, true) disables onSelectEpisode and renders no WebViewScraper', async () => {
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(PlayerScreen, makeProps({ privateVault: true, directPlayback: true })),
      );
    });
    await flushMicrotasks();
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(1);
    expect(lastPlayerProps()?.onSelectEpisode).toBeUndefined();
    expect(lastPlayerProps()?.onSelectServer).toBeUndefined();
    expect(lastPlayerProps()?.onSelectStreamflixSource).toBeUndefined();
    expect(mockWebViewProps).toHaveLength(0);
    await act(async () => renderer.unmount());
  });

  it('(true, true) makes zero TMDB and zero Streamflix/FlixQuest calls, including S2 anime (DEF-07)', async () => {
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(
          PlayerScreen,
          makeProps({
            privateVault: true,
            directPlayback: true,
            isAnime: true,
            season: 2,
            episode: 1,
          }),
        ),
      );
    });
    await flushMicrotasks();
    expect(mockGetMovieDetails).not.toHaveBeenCalled();
    expect(mockGetSeasonDetails).not.toHaveBeenCalled();
    expect(mockGetCachedSeasonDetails).not.toHaveBeenCalled();
    expect(mockGetMovieExternalIds).not.toHaveBeenCalled();
    expect(mockGetTVExternalIds).not.toHaveBeenCalled();
    expect(mockListSources).not.toHaveBeenCalled();
    expect(mockFlixQuestList).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('(false, true) disables onSelectEpisode and avoids TMDB/Streamflix calls on non-private direct playback', async () => {
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(
          PlayerScreen,
          makeProps({
            privateVault: false,
            directPlayback: true,
            item: {
              id: -1,
              title: 'Controlled HLS Asset',
              overview: '',
              poster_path: null,
              backdrop_path: null,
              media_type: 'movie',
            },
            season: undefined,
            episode: undefined,
          }),
        ),
      );
    });
    await flushMicrotasks();
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(1);
    expect(lastPlayerProps()?.onSelectEpisode).toBeUndefined();
    expect(mockGetMovieDetails).not.toHaveBeenCalled();
    expect(mockGetMovieExternalIds).not.toHaveBeenCalled();
    expect(mockListSources).not.toHaveBeenCalled();
    expect(mockWebViewProps).toHaveLength(0);
    await act(async () => renderer.unmount());
  });

  it('(true, false) isolates private route without directUrl and settles to retry screen without hanging', async () => {
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(
          PlayerScreen,
          makeProps({ privateVault: true, directPlayback: false, videoUrl: undefined }),
        ),
      );
    });
    await flushMicrotasks();
    expect(mockGetMovieDetails).not.toHaveBeenCalled();
    expect(mockGetSeasonDetails).not.toHaveBeenCalled();
    expect(mockGetTVExternalIds).not.toHaveBeenCalled();
    expect(mockListSources).not.toHaveBeenCalled();
    expect(mockFlixQuestList).not.toHaveBeenCalled();
    expect(mockWebViewProps).toHaveLength(0);
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(0);
    // Retrying a private route without direct playback must NOT fall through to Streamflix.
    const retryButtons = renderer.root.findAllByType('MockFocusable');
    expect(retryButtons.length).toBeGreaterThan(0);
    await act(async () => {
      retryButtons[0].props.onPress();
    });
    await flushMicrotasks();
    expect(mockListSources).not.toHaveBeenCalled();
    expect(mockFlixQuestList).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('(false, false) control: normal VOD TV show invokes TMDB/Streamflix and wires onSelectEpisode', async () => {
    const candidate = {
      id: 'sf-ep1',
      name: 'Normal VOD Source',
      extractor: 'vidrock',
      kind: 'hls',
      uri: 'https://vod.example.invalid/ep1.m3u8',
      language: 'en',
    };
    mockListSources.mockResolvedValue([candidate]);
    mockResolveSourceWithReason.mockResolvedValue({ source: candidate, reason: 'ok' });

    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(PlayerScreen, makeProps({ privateVault: false, directPlayback: false, videoUrl: undefined })),
      );
    });
    await flushMicrotasks();
    expect(mockGetSeasonDetails).toHaveBeenCalled();
    expect(mockGetTVExternalIds).toHaveBeenCalled();
    expect(mockListSources).toHaveBeenCalled();
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(1);
    expect(typeof lastPlayerProps()?.onSelectEpisode).toBe('function');
    // Normal VOD episode switch remains functional.
    mockListSources.mockClear();
    await act(async () => {
      lastPlayerProps().onSelectEpisode(1, { episode_number: 2, name: 'Ep 2' });
    });
    await flushMicrotasks();
    expect(lastPlayerProps()?.episode).toBe(2);
    expect(mockListSources).toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('DEF-01 refuses to mount primary Ep 1 URL under Ep 2 metadata and refuses Retry replay', async () => {
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(
          PlayerScreen,
          makeProps({
            privateVault: true,
            directPlayback: true,
            season: 1,
            episode: 2,
            subtitle: 'S1 E2',
            directPrimaryIdentity: {
              itemId: 99123456,
              mediaType: 'tv',
              season: 1,
              episode: 1,
            },
          }),
        ),
      );
    });
    await flushMicrotasks();
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(0);

    const retryButtons = renderer.root.findAllByType('MockFocusable');
    expect(retryButtons.length).toBeGreaterThan(0);
    await act(async () => {
      retryButtons[0].props.onPress();
    });
    await flushMicrotasks();
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(0);
    expect(mockListSources).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('DEF-01 refuses primary TV candidate when directPrimaryIdentity omits episode', async () => {
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(
          PlayerScreen,
          makeProps({
            privateVault: true,
            directPlayback: true,
            season: 1,
            episode: 2,
            subtitle: 'S1 E2',
            directPrimaryIdentity: {
              itemId: 99123456,
              mediaType: 'tv',
              season: 1,
            },
          }),
        ),
      );
    });
    await flushMicrotasks();
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(0);
    expect(mockListSources).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('DEF-01 skips fallbacks with missing/conflicting episode identity and preserves kind on matching fallback', async () => {
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(
          PlayerScreen,
          makeProps({
            privateVault: true,
            directPlayback: true,
            season: 1,
            episode: 2,
            subtitle: 'S1 E2',
            directPrimaryKind: 'mp4',
            directPrimaryIdentity: {
              itemId: 99123456,
              mediaType: 'tv',
              season: 1,
              episode: 2,
            },
            directFallbacks: [
              // Missing identity metadata -> must be skipped
              { url: EP2_BAD_UNMARKED, label: 'unmarked', kind: 'mp4' },
              // Conflicting episode (Ep 1) -> must be skipped
              {
                url: EP1_WRONG_FALLBACK,
                label: 'wrong-ep',
                kind: 'mp4',
                itemId: 99123456,
                mediaType: 'tv',
                season: 1,
                episode: 1,
              },
              // Matching identity with extensionless HLS kind -> must mount as m3u8
              {
                url: EP2_MATCHED_HLS,
                label: 'matched-hls',
                kind: 'hls',
                itemId: 99123456,
                mediaType: 'tv',
                season: 1,
                episode: 2,
              },
            ],
          }),
        ),
      );
    });
    await flushMicrotasks();
    expect(lastPlayerProps()?.source?.uri).toBe(EP1_URL);

    // Fail primary candidate: unmarked and Ep 1 fallbacks must be skipped,
    // advancing directly to the matching Ep 2 HLS fallback with type 'm3u8'.
    await act(async () => {
      lastPlayerProps().onPlaybackFailed(0, 'http_403');
    });
    await flushMicrotasks();
    expect(lastPlayerProps()?.source?.uri).toBe(EP2_MATCHED_HLS);
    expect(lastPlayerProps()?.source?.type).toBe('m3u8');
    await act(async () => renderer.unmount());
  });
});
