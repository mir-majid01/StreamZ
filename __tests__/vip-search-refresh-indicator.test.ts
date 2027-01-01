/**
 * Behavioral regression test: removes the red "Loading catalog…" banner box in
 * AdultVaultScreen while searching/loading and rotates the refresh feed icon
 * slowly via Animated.loop instead.
 *
 * Note: mocks FEATURES.adultVault = true strictly inside this test module to
 * exercise AdultVaultScreenInner while shipped `src/config/features.ts` remains
 * `adultVault: false`.
 */
import * as React from 'react';
import { Animated } from 'react-native';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer: any = require('react-test-renderer');
const act: (fn: () => void | Promise<void>) => Promise<void> =
  TestRenderer.act ?? (React as any).act;

let resolvePendingFetch: ((val: any) => void) | null = null;
const mockFetchAdultVideos = jest.fn(
  (..._args: any[]) =>
    new Promise((resolve) => {
      resolvePendingFetch = resolve;
    }),
);

jest.mock('react-native/Libraries/Lists/FlatList', () => {
  const R = require('react');
  const MockFlatList = ({ data = [], renderItem, ListHeaderComponent, ListEmptyComponent, ListFooterComponent }: any) =>
    R.createElement(
      'MockFlatList',
      null,
      ListHeaderComponent ?? null,
      data.length === 0
        ? ListEmptyComponent ?? null
        : data.map((item: any, index: number) =>
            R.createElement(R.Fragment, { key: item?.id ?? index }, renderItem({ item, index })),
          ),
      ListFooterComponent ?? null,
    );
  return { __esModule: true, default: MockFlatList };
});

jest.mock('lucide-react-native', () => {
  const R = require('react');
  const icon = (name: string) => (props: any) => R.createElement(name, props);
  return {
    ArrowLeft: icon('ArrowLeft'),
    Check: icon('Check'),
    Download: icon('Download'),
    Cloud: icon('Cloud'),
    Grid: icon('Grid'),
    Play: icon('Play'),
    Radio: icon('Radio'),
    RefreshCw: icon('RefreshCw'),
    Search: icon('Search'),
    Send: icon('Send'),
    Settings: icon('Settings'),
    ShieldCheck: icon('ShieldCheck'),
    SlidersHorizontal: icon('SlidersHorizontal'),
    Star: icon('Star'),
    Trash2: icon('Trash2'),
    X: icon('X'),
  };
});

jest.mock('@/src/config/features', () => ({
  FEATURES: { adultVault: true, liveTv: true, watchParty: false, tvLayout: false, updateChecker: true },
}));
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
    removeItem: jest.fn(async () => undefined),
  },
}));
jest.mock('@/src/firebase/vip/api', () => ({
  clearCachedVipSession: jest.fn(async () => undefined),
  getStoredVipKey: jest.fn(async () => null),
  getVipRequireKeyEachTime: jest.fn(async () => false),
  setVipRequireKeyEachTime: jest.fn(async () => undefined),
  validateVipAccess: jest.fn(async () => ({ active: true, expiresAt: Date.now() + 86_400_000 })),
}));
jest.mock('@/src/services/AdultCatalogService', () => ({
  ADULT_CATEGORIES: [{ id: 'mixed', label: 'Mixed Feed', query: '__mixed__' }],
  ADULT_CATEGORY_GROUPS: [{ id: 'mixed', label: 'Mixed Feed', query: '__mixed__' }],
  ADULT_DURATION_OPTIONS: [{ id: 'any', label: 'Any' }],
  ADULT_PROVIDERS: [],
  ADULT_QUALITY_OPTIONS: [{ id: 'any', label: 'Any' }],
  ADULT_SORT_OPTIONS: [{ id: 'latest', label: 'Newest' }],
  fetchAdultVideos: (...args: any[]) => mockFetchAdultVideos(...args),
  filterAdultVideos: (items: any[]) => items,
  loadVipCustomFeed: jest.fn(async () => ({ configured: false, title: 'Streams', items: [] })),
  resolveAdultVideoStreams: jest.fn(),
}));
jest.mock('@/src/services/VipDownloadService', () => ({
  deleteVipDownload: jest.fn(async () => undefined),
  downloadVipVideo: jest.fn(async () => undefined),
  listVipDownloads: jest.fn(async () => []),
  subscribeVipDownloads: jest.fn(() => () => {}),
}));
jest.mock('@/src/services/VipFavoritesService', () => ({
  listVipFavorites: jest.fn(async () => []),
  subscribeVipFavorites: jest.fn(() => () => {}),
  toggleVipFavorite: jest.fn(async () => undefined),
}));
jest.mock('@/src/services/VipExtraSourcesService', () => ({
  createVipSectionLoadGuard: () => ({ run: async (fn: any) => fn(() => true) }),
  formatVipDiagnosticsForShare: () => '',
  formatVipSourceDiagnosticLine: () => '',
  loadTelegramFeed: jest.fn(async () => ({ items: [], errors: [], diagnostics: null })),
  loadTeraboxFeed: jest.fn(async () => ({ items: [], errors: [], diagnostics: null })),
  loadVipExtraSources: jest.fn(async () => ({
    telegramChannels: [],
    telegramStored: [],
    telegramOrigins: {},
    teraboxLinks: [],
    teraboxStored: [],
    teraboxOrigins: {},
    configDiagnostics: null,
    configError: null,
  })),
  maskTeraboxSurl: () => '',
  parseTeraboxLink: () => null,
  vipEmptyStateText: (_t: string, _q: string, d: string) => d,
}));
const uiStub = (name: string) => {
  const R = require('react');
  return (props: any) => R.createElement(name, props, props.children);
};
jest.mock('@/components/ui/hstack', () => ({ HStack: uiStub('HStack') }));
jest.mock('@/components/ui/vstack', () => ({ VStack: uiStub('VStack') }));
jest.mock('@/components/ui/text', () => ({ Text: uiStub('Text') }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AdultVaultScreen } = require('@/src/screens/AdultVaultScreen') as {
  AdultVaultScreen: React.ComponentType<any>;
};

const flush = async (rounds = 8) => {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) await Promise.resolve();
  });
};

describe('AdultVaultScreen search/loading indicator', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    resolvePendingFetch = null;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('omits the red "Loading catalog…" banner box and slowly rotates the refresh icon while searching', async () => {
    const startSpy = jest.fn();
    const stopSpy = jest.fn();
    const loopSpy = jest.spyOn(Animated, 'loop').mockReturnValue({
      start: startSpy,
      stop: stopSpy,
      reset: jest.fn(),
    } as any);
    const timingSpy = jest.spyOn(Animated, 'timing');

    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(AdultVaultScreen, {
          route: { key: 'av', name: 'AdultVault' },
          navigation: { goBack: jest.fn(), navigate: jest.fn(), push: jest.fn() },
        }),
      );
    });
    await flush();
    // Flush the 0ms debounce timer that starts the initial Mixed feed load
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    await flush();

    // Initial load finishes with one video so subsequent search keeps the list mounted
    await act(async () => {
      resolvePendingFetch?.({
        items: [
          {
            id: 'v1',
            title: 'Sample Video',
            thumbUrl: 'https://cdn.example.com/1.jpg',
            durationSec: 600,
            durationLabel: '10:00',
            views: 100,
            rating: '4.5',
            tags: [],
            embedUrl: 'https://www.eporner.com/embed/v1/',
            source: 'eporner',
          },
        ],
        page: 1,
        totalPages: 1,
      });
    });
    await flush();
    expect(stopSpy).toHaveBeenCalled();
    startSpy.mockClear();
    loopSpy.mockClear();
    timingSpy.mockClear();

    // Trigger a search query; keep request pending to inspect loading state
    const input = renderer.root.findByProps({ placeholder: 'Search titles, studios, tags…' });
    await act(async () => {
      input.props.onChangeText('studio');
    });
    await act(async () => {
      jest.advanceTimersByTime(400);
    });
    await flush();

    // Red "Loading catalog…" banner box must NOT render while searching
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Loading catalog');
    // Refresh icon must spin slowly via Animated.loop (duration >= 1200ms) with native driver
    expect(loopSpy).toHaveBeenCalledTimes(1);
    expect(startSpy).toHaveBeenCalledTimes(1);
    const timingCall = timingSpy.mock.calls.find(
      ([, cfg]: any) => cfg && typeof cfg.duration === 'number' && cfg.duration >= 1200,
    );
    expect(timingCall).toBeDefined();
    expect(timingCall?.[1]).toMatchObject({ useNativeDriver: true, toValue: 1 });
    // Search-active rotating icon renders beside the clear button
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Searching feed' }).length).toBeGreaterThanOrEqual(1);

    // Completing the search stops the rotation loop cleanly
    stopSpy.mockClear();
    await act(async () => {
      resolvePendingFetch?.({ items: [], page: 1, totalPages: 1 });
    });
    await flush();
    expect(stopSpy).toHaveBeenCalled();

    await act(async () => {
      renderer.unmount();
    });
  });
});
