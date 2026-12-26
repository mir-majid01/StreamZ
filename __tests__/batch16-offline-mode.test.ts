/**
 * Batch 16: Offline playback mode (3-way preference).
 *
 * Covers:
 * - Pure policy/decision helpers in src/utils/offlinePlayback.ts
 * - Persistence isolation in PlaybackSettingsProvider (separate AsyncStorage key)
 * - PlayerScreen runtime gating for downloads-only, always-stream, explicit
 *   localSourceId, "Stream anyway (once)", "Open Downloads", and mode switch
 */

import * as React from 'react';

const mockStorage = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => mockStorage.get(key) ?? null),
    setItem: jest.fn(async (key: string, val: string) => {
      mockStorage.set(key, val);
    }),
  },
}));

jest.mock('expo-device', () => ({ totalMemory: 4 * 1024 * 1024 * 1024 }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer: any = require('react-test-renderer');
const act: (fn: () => void | Promise<void>) => Promise<void> =
  TestRenderer.act ?? (React as any).act;

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import {
  cycleOfflinePlaybackMode,
  DEFAULT_OFFLINE_PLAYBACK_MODE,
  getOfflinePlaybackLabel,
  OFFLINE_PLAYBACK_STORAGE_KEY,
  parseOfflinePlaybackMode,
  resolveOfflinePlaybackDecision,
  type OfflinePlaybackMode,
} from '@/src/utils/offlinePlayback';

// --- Mutable mocks for PlayerScreen runtime tests -----------------------------

const mockOfflineState: {
  mode: OfflinePlaybackMode;
  setOfflineMode: jest.Mock;
} = {
  mode: 'prefer-downloads',
  setOfflineMode: jest.fn((next: OfflinePlaybackMode) => {
    mockOfflineState.mode = next;
  }),
};

const mockDownloadState: {
  jobs: any[];
  getJob: jest.Mock;
  getJobFor: jest.Mock;
  prepareLocalPlayback: jest.Mock;
  stopLocalPlayback: jest.Mock;
} = {
  jobs: [],
  getJob: jest.fn(() => undefined),
  getJobFor: jest.fn(() => undefined),
  prepareLocalPlayback: jest.fn(async () => ({ uri: 'file:///offline.mp4' })),
  stopLocalPlayback: jest.fn(async () => undefined),
};

const mockTmdb = {
  getMovieDetails: jest.fn(async () => ({ runtime: 120 })),
  getSeasonDetails: jest.fn(async () => ({ episodes: [] })),
  getCachedSeasonDetails: jest.fn(() => null),
  getMovieExternalIds: jest.fn(async () => ({ imdb_id: 'tt0000001' })),
  getTVExternalIds: jest.fn(async () => ({ imdb_id: 'tt0000001' })),
};

const mockPlayerCoreProps: any[] = [];
const mockFocusableProps: any[] = [];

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

const mockUiStub = (hostName: string) => () => {
  const ReactMock = require('react');
  return (props: any) => ReactMock.createElement(hostName, props, props?.children);
};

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

jest.mock('@/src/components/Focusable', () => {
  const ReactMock = require('react');
  const Focusable = (props: any) => {
    mockFocusableProps.push(props);
    return ReactMock.createElement('MockFocusable', props, props?.children);
  };
  return { Focusable };
});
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

jest.mock('@/src/hooks/useDownloads', () => ({
  useDownloads: () => mockDownloadState,
}));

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
  const actual = jest.requireActual('@/src/hooks/usePlaybackSettings');
  return {
    ...actual,
    usePlaybackSettings: () => ({
      deviceTotalMemory: null,
      recommendedForwardBufferSeconds: 30,
      forwardBufferSeconds: null,
      effectiveForwardBufferSeconds: 30,
      setForwardBufferSeconds: jest.fn(),
      offlineMode: mockOfflineState.mode,
      setOfflineMode: mockOfflineState.setOfflineMode,
    }),
  };
});

jest.mock('@/src/firebase/auth/SessionProvider', () => ({
  useSession: () => ({ decision: 'ready', integrityTampered: false }),
}));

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
  TMDBService: mockTmdb,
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
  playbackHeadersFor: () => ({
    Referer: 'https://example.com/',
    Origin: 'https://example.com',
  }),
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

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PlayerScreen } = require('@/src/screens/PlayerScreen') as {
  PlayerScreen: React.ComponentType<any>;
};

const extractText = (node: any): string => {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join(' ');
  return extractText(node.props?.children ?? node.children);
};

const findFocusableByLabel = (label: string) =>
  mockFocusableProps.find((p) => extractText(p.children).includes(label));

const makePlayerElement = (overrides: Record<string, unknown> = {}) => {
  const navigation = {
    goBack: jest.fn(),
    navigate: jest.fn(),
    replace: jest.fn(),
    isFocused: () => true,
    addListener: jest.fn(() => jest.fn()),
  };
  return {
    navigation,
    element: React.createElement(PlayerScreen, {
      route: {
        key: 'Player-offline-test',
        name: 'Player',
        params: {
          item: {
            id: 42,
            title: 'Offline Test Movie',
            overview: '',
            poster_path: null,
            backdrop_path: null,
            release_date: '2025-01-01',
            vote_average: 8,
            media_type: 'movie',
          },
          title: 'Offline Test Movie',
          ...overrides,
        },
      },
      navigation,
    }),
  };
};

describe('offlinePlayback utils', () => {
  it('defaults invalid/missing values to prefer-downloads', () => {
    expect(DEFAULT_OFFLINE_PLAYBACK_MODE).toBe('prefer-downloads');
    expect(parseOfflinePlaybackMode(null)).toBe('prefer-downloads');
    expect(parseOfflinePlaybackMode(undefined)).toBe('prefer-downloads');
    expect(parseOfflinePlaybackMode('bogus')).toBe('prefer-downloads');
    expect(parseOfflinePlaybackMode('downloads-only')).toBe('downloads-only');
    expect(parseOfflinePlaybackMode('always-stream')).toBe('always-stream');
  });

  it('cycles through all three modes in order', () => {
    expect(cycleOfflinePlaybackMode('prefer-downloads')).toBe('downloads-only');
    expect(cycleOfflinePlaybackMode('downloads-only')).toBe('always-stream');
    expect(cycleOfflinePlaybackMode('always-stream')).toBe('prefer-downloads');
    expect(getOfflinePlaybackLabel('downloads-only')).toBe('Downloads only');
  });

  it('honors explicit localSourceId when completed even under always-stream', () => {
    expect(
      resolveOfflinePlaybackDecision({
        mode: 'always-stream',
        hasExplicitLocalSource: true,
        hasCompletedLocalJob: true,
        hasDirectPlayback: false,
        streamAnywayOnce: false,
      }),
    ).toEqual({
      useLocalDownload: true,
      blockStreaming: false,
      showDownloadedToast: false,
    });
  });

  it('prefers completed downloads in prefer-downloads and ignores them in always-stream', () => {
    expect(
      resolveOfflinePlaybackDecision({
        mode: 'prefer-downloads',
        hasExplicitLocalSource: false,
        hasCompletedLocalJob: true,
        hasDirectPlayback: false,
        streamAnywayOnce: false,
      }),
    ).toEqual({
      useLocalDownload: true,
      blockStreaming: false,
      showDownloadedToast: true,
    });

    expect(
      resolveOfflinePlaybackDecision({
        mode: 'always-stream',
        hasExplicitLocalSource: false,
        hasCompletedLocalJob: true,
        hasDirectPlayback: false,
        streamAnywayOnce: false,
      }),
    ).toEqual({
      useLocalDownload: false,
      blockStreaming: false,
      showDownloadedToast: false,
    });
  });

  it('blocks streaming under downloads-only unless completed download or streamAnywayOnce', () => {
    expect(
      resolveOfflinePlaybackDecision({
        mode: 'downloads-only',
        hasExplicitLocalSource: false,
        hasCompletedLocalJob: false,
        hasDirectPlayback: false,
        streamAnywayOnce: false,
      }),
    ).toEqual({
      useLocalDownload: false,
      blockStreaming: true,
      showDownloadedToast: false,
    });

    expect(
      resolveOfflinePlaybackDecision({
        mode: 'downloads-only',
        hasExplicitLocalSource: false,
        hasCompletedLocalJob: false,
        hasDirectPlayback: true,
        streamAnywayOnce: false,
      }),
    ).toEqual({
      useLocalDownload: false,
      blockStreaming: true,
      showDownloadedToast: false,
    });

    expect(
      resolveOfflinePlaybackDecision({
        mode: 'downloads-only',
        hasExplicitLocalSource: false,
        hasCompletedLocalJob: true,
        hasDirectPlayback: true,
        streamAnywayOnce: false,
      }),
    ).toEqual({
      useLocalDownload: true,
      blockStreaming: false,
      showDownloadedToast: true,
    });

    expect(
      resolveOfflinePlaybackDecision({
        mode: 'downloads-only',
        hasExplicitLocalSource: false,
        hasCompletedLocalJob: false,
        hasDirectPlayback: false,
        streamAnywayOnce: true,
      }),
    ).toEqual({
      useLocalDownload: false,
      blockStreaming: false,
      showDownloadedToast: false,
    });
  });
});

describe('PlaybackSettingsProvider offlineMode persistence', () => {
  it('hydrates and persists offlineMode on its own AsyncStorage key', async () => {
    mockStorage.clear();
    mockStorage.set('flick.playbackSettings', '45');
    mockStorage.set(OFFLINE_PLAYBACK_STORAGE_KEY, 'downloads-only');

    // Use the real hook inside the provider instead of the PlayerScreen mock.
    const realModule = jest.requireActual('@/src/hooks/usePlaybackSettings');
    let latest: any = null;
    const Probe = () => {
      latest = realModule.usePlaybackSettings();
      return null;
    };

    await act(async () => {
      TestRenderer.create(
        React.createElement(
          realModule.PlaybackSettingsProvider,
          null,
          React.createElement(Probe),
        ),
      );
    });

    expect(latest.forwardBufferSeconds).toBe(45);
    expect(latest.offlineMode).toBe('downloads-only');

    await act(async () => {
      latest.setOfflineMode('always-stream');
    });

    expect(latest.offlineMode).toBe('always-stream');
    expect(mockStorage.get(OFFLINE_PLAYBACK_STORAGE_KEY)).toBe('always-stream');
    expect(mockStorage.get('flick.playbackSettings')).toBe('45');
  });
});

describe('PlayerScreen offline mode integration', () => {
  const renderers: any[] = [];

  beforeEach(() => {
    jest.clearAllMocks();
    mockOfflineState.mode = 'prefer-downloads';
    mockDownloadState.jobs = [];
    mockDownloadState.getJob.mockReturnValue(undefined);
    mockDownloadState.getJobFor.mockReturnValue(undefined);
    mockDownloadState.prepareLocalPlayback.mockResolvedValue({
      uri: 'file:///offline.mp4',
    });
    mockPlayerCoreProps.length = 0;
    mockFocusableProps.length = 0;
  });

  afterEach(async () => {
    while (renderers.length > 0) {
      const r = renderers.pop();
      await act(async () => {
        r.unmount();
      });
    }
  });

  it('blocks scrapers and TMDB fetches in downloads-only mode until Stream anyway (once)', async () => {
    mockOfflineState.mode = 'downloads-only';
    const { element, navigation } = makePlayerElement();
    let renderer: any;

    await act(async () => {
      renderer = TestRenderer.create(element);
      renderers.push(renderer);
    });

    expect(renderer.root.findAllByType('MockWebViewScraper')).toHaveLength(0);
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(0);
    expect(mockTmdb.getMovieDetails).not.toHaveBeenCalled();
    expect(mockTmdb.getMovieExternalIds).not.toHaveBeenCalled();
    expect(extractText(renderer.toJSON())).toContain('Downloads only mode is on');

    // Open Downloads navigates cleanly.
    const openDownloads = findFocusableByLabel('Open Downloads');
    expect(openDownloads).toBeDefined();
    openDownloads.onPress();
    expect(navigation.navigate).toHaveBeenCalledWith('Downloads');

    // Switch to Prefer downloads updates the persisted preference.
    const switchBtn = findFocusableByLabel('Switch to Prefer downloads');
    expect(switchBtn).toBeDefined();
    switchBtn.onPress();
    expect(mockOfflineState.setOfflineMode).toHaveBeenCalledWith(
      'prefer-downloads',
    );

    // Reset mock mode back to downloads-only, then bypass once for this target.
    mockOfflineState.mode = 'downloads-only';
    const streamOnce = findFocusableByLabel('Stream anyway (once)');
    expect(streamOnce).toBeDefined();
    await act(async () => {
      streamOnce.onPress();
    });

    expect(renderer.root.findAllByType('MockWebViewScraper')).toHaveLength(1);
    expect(mockTmdb.getMovieDetails).toHaveBeenCalledWith(42);
  });

  it('plays completed local download even for directPlayback under downloads-only', async () => {
    mockOfflineState.mode = 'downloads-only';
    mockDownloadState.getJobFor.mockReturnValue({
      id: 'movie-42',
      status: 'completed',
    });

    const { element } = makePlayerElement({
      videoUrl: 'https://example.com/direct.mp4',
      directPlayback: true,
    });
    let renderer: any;

    await act(async () => {
      renderer = TestRenderer.create(element);
      renderers.push(renderer);
    });

    expect(mockDownloadState.prepareLocalPlayback).toHaveBeenCalledWith('movie-42');
    expect(renderer.root.findAllByType('MockPlayerCore')).toHaveLength(1);
    expect(mockPlayerCoreProps[0].isLocalDownload).toBe(true);
    expect(mockPlayerCoreProps[0].source.uri).toBe('file:///offline.mp4');
  });

  it('ignores auto-matched local downloads under always-stream, but honors explicit localSourceId', async () => {
    mockOfflineState.mode = 'always-stream';
    const completedJob = { id: 'movie-42', status: 'completed' };
    mockDownloadState.getJobFor.mockReturnValue(completedJob);
    mockDownloadState.getJob.mockReturnValue(completedJob);

    const autoCase = makePlayerElement();
    let autoRenderer: any;
    await act(async () => {
      autoRenderer = TestRenderer.create(autoCase.element);
      renderers.push(autoRenderer);
    });

    expect(mockDownloadState.prepareLocalPlayback).not.toHaveBeenCalled();
    expect(autoRenderer.root.findAllByType('MockWebViewScraper')).toHaveLength(1);

    const explicitCase = makePlayerElement({ localSourceId: 'movie-42' });
    let explicitRenderer: any;
    await act(async () => {
      explicitRenderer = TestRenderer.create(explicitCase.element);
      renderers.push(explicitRenderer);
    });

    expect(mockDownloadState.prepareLocalPlayback).toHaveBeenCalledWith('movie-42');
    expect(explicitRenderer.root.findAllByType('MockPlayerCore')).toHaveLength(1);
    expect(mockPlayerCoreProps[0].isLocalDownload).toBe(true);
  });
});
