/**
 * Behavioral & component regression tests for Stage 4: VIP provider presentation.
 *
 * Covers:
 *   - All existing `ADULT_PROVIDERS` entries render with unique IDs/queries.
 *   - `VipProviderCard` renders honest monogram fallback via `ProviderLogo` when
 *     no verified logo asset is provided, or when a URL is invalid / fails to load.
 *   - Selected state, pressed state callback, accessibility role/state/label,
 *     long provider names, and zero invented counts/availability.
 *   - Real `AdultVaultScreen` Filters & Sort sheet renders every provider card,
 *     toggles selection (`effectiveVideoQuery`), resets via "All Studios", filters
 *     via search input, and computes responsive 2-col vs 3-col card widths.
 *
 * Note: mocks `FEATURES.adultVault = true` strictly inside this test module;
 * shipped `src/config/features.ts` remains `adultVault: false`.
 */
import * as React from 'react';
import { Image } from 'react-native';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer: any = require('react-test-renderer');
const act: (fn: () => void | Promise<void>) => Promise<void> =
  TestRenderer.act ?? (React as any).act;

let mockWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
const mockFetchAdultVideos = jest.fn(async (..._args: any[]) => ({
  items: [],
  page: 1,
  totalPages: 1,
}));

const RN = require('react-native');
jest.spyOn(RN, 'useWindowDimensions').mockImplementation(() => mockWindow);

jest.mock('react-native/Libraries/Modal/Modal', () => {
  const R = require('react');
  const MockModal = ({ visible, children }: any) =>
    visible ? R.createElement('MockModal', null, children) : null;
  return { __esModule: true, default: MockModal };
});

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
  fetchVipCatalogConfig: jest.fn(async () => ({ enabled: false, title: 'VIP', playlistUrl: null })),
  getStoredVipKey: jest.fn(async () => null),
  getVipRequireKeyEachTime: jest.fn(async () => false),
  setVipRequireKeyEachTime: jest.fn(async () => undefined),
  validateVipAccess: jest.fn(async () => ({ active: true, expiresAt: Date.now() + 86_400_000 })),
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

// Keep real ADULT_PROVIDERS untouched while mocking only network fetch
jest.mock('@/src/services/AdultCatalogService', () => {
  const actual = jest.requireActual('@/src/services/AdultCatalogService');
  return {
    ...actual,
    fetchAdultVideos: (...args: any[]) => mockFetchAdultVideos(...args),
    loadVipCustomFeed: jest.fn(async () => ({ configured: false, title: 'Streams', items: [] })),
  };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ADULT_PROVIDERS } = require('@/src/services/AdultCatalogService') as typeof import('@/src/services/AdultCatalogService');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { VipProviderCard } = require('@/src/components/providers/VipProviderCard') as typeof import('@/src/components/providers/VipProviderCard');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AdultVaultScreen } = require('@/src/screens/AdultVaultScreen') as {
  AdultVaultScreen: React.ComponentType<any>;
};

const flush = async (rounds = 8) => {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) await Promise.resolve();
  });
};

describe('VipProviderCard component', () => {
  it('renders honest monogram fallback when no verified logo is supplied, and never invents counts or availability', () => {
    const onPress = jest.fn();
    let renderer: any;
    act(() => {
      renderer = TestRenderer.create(
        React.createElement(VipProviderCard, {
          provider: { id: 'p-digital-playground', label: 'Digital Playground', query: 'digital playground' },
          selected: false,
          width: 170,
          onPress,
        }),
      );
    });

    const json = JSON.stringify(renderer.toJSON());
    expect(json).toContain('DP');
    expect(json).toContain('Digital Playground');
    expect(json).not.toContain('Studio filter');
    expect(json).not.toContain('Active filter');
    expect(json).not.toMatch(/videos|available|live|rating|★/i);
    expect(renderer.root.findAllByType(Image)).toHaveLength(0);
    // Flat horizontal card: ProviderLogo sits directly inside Pressable without a nested box wrapper
    const tree = renderer.toJSON();
    expect(tree.props.style.flexDirection).toBe('row');
    expect(tree.children).toHaveLength(2);

    const btn = renderer.root.findByProps({ accessibilityRole: 'button' });
    expect(btn.props.accessibilityState).toEqual({ selected: false });
    expect(btn.props.accessibilityLabel).toBe('Digital Playground, studio filter');
    act(() => {
      btn.props.onPress();
    });
    expect(onPress).toHaveBeenCalledWith({
      id: 'p-digital-playground',
      label: 'Digital Playground',
      query: 'digital playground',
    });
  });

  it('rejects insecure logo URLs and falls back to monogram when an authorized remote logo errors', () => {
    let insecure: any;
    act(() => {
      insecure = TestRenderer.create(
        React.createElement(VipProviderCard, {
          provider: { id: 'p-brazzers', label: 'Brazzers', query: 'brazzers' },
          selected: true,
          width: 170,
          logoUrl: 'http://insecure.example.com/logo.png',
          onPress: jest.fn(),
        }),
      );
    });
    expect(insecure.root.findAllByType(Image)).toHaveLength(0);
    expect(JSON.stringify(insecure.toJSON())).toContain('BR');
    expect(JSON.stringify(insecure.toJSON())).not.toContain('Active filter');
    expect(insecure.toJSON().children).toHaveLength(3);
    expect(insecure.root.findByProps({ accessibilityRole: 'button' }).props.accessibilityState).toEqual({
      selected: true,
    });

    let remote: any;
    act(() => {
      remote = TestRenderer.create(
        React.createElement(VipProviderCard, {
          provider: { id: 'p-reality-kings', label: 'Reality Kings', query: 'reality kings' },
          selected: false,
          width: 170,
          logoUrl: 'https://cdn.example.com/rk-logo.png',
          onPress: jest.fn(),
        }),
      );
    });
    const img = remote.root.findByType(Image);
    expect(img.props.source).toEqual({ uri: 'https://cdn.example.com/rk-logo.png' });
    expect(img.props.resizeMode).toBe('contain');
    act(() => {
      img.props.onError();
    });
    expect(remote.root.findAllByType(Image)).toHaveLength(0);
    expect(JSON.stringify(remote.toJSON())).toContain('RK');
  });

  it('supports long provider names with bounded wrapping', () => {
    const longName = 'International Studio Entertainment Collective';
    let renderer: any;
    act(() => {
      renderer = TestRenderer.create(
        React.createElement(VipProviderCard, {
          provider: { id: 'p-long', label: longName, query: 'long' },
          selected: false,
          width: 150,
          onPress: jest.fn(),
        }),
      );
    });
    const labelNode = renderer.root.findByProps({ children: longName });
    expect(labelNode.props.numberOfLines).toBe(2);
    expect(JSON.stringify(renderer.toJSON())).toContain('IS');
  });
});

describe('AdultVaultScreen VIP provider directory integration', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('renders all unique ADULT_PROVIDERS entries, preserves selection/reset/search, and scales columns responsively', async () => {
    const ids = ADULT_PROVIDERS.map((p) => p.id);
    const queries = ADULT_PROVIDERS.map((p) => p.query);
    expect(new Set(ids).size).toBe(ADULT_PROVIDERS.length);
    expect(new Set(queries).size).toBe(ADULT_PROVIDERS.length);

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
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    await flush();

    // Open Filters & Sort modal
    const openBtn = renderer.root.findByProps({ accessibilityLabel: 'Open filters and sort options' });
    await act(async () => {
      openBtn.props.onPress();
    });

    const findProviderCards = () =>
      renderer.root.findAll(
        (n: any) =>
          typeof n.type === 'function' &&
          n.type.name === 'VipProviderCard' &&
          Boolean(n.props?.provider?.id),
      );

    // Every provider entry renders with unique ID and phone 2-column width
    const cardsPhone = findProviderCards();
    expect(cardsPhone).toHaveLength(ADULT_PROVIDERS.length);
    expect(cardsPhone.map((c: any) => c.props.provider.id)).toEqual(ids);
    const phoneCardWidth = cardsPhone[0].props.width;
    expect(phoneCardWidth).toBe(Math.floor((390 - 38 - 8) / 2));

    // Selecting Brazzers passes its unchanged query into fetchAdultVideos
    mockFetchAdultVideos.mockClear();
    const brazzersBtn = renderer.root.findByProps({ accessibilityLabel: 'Brazzers, studio filter' });
    await act(async () => {
      brazzersBtn.props.onPress();
    });
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    await flush();
    expect(mockFetchAdultVideos).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'brazzers' }),
    );
    expect(
      renderer.root.findByProps({ accessibilityLabel: 'Brazzers, studio filter, selected' }),
    ).toBeDefined();

    // Resetting via "All Studios" clears the provider filter
    mockFetchAdultVideos.mockClear();
    await act(async () => {
      renderer.root.findByProps({ accessibilityLabel: 'All Studios' }).props.onPress();
    });
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    await flush();
    expect(mockFetchAdultVideos).toHaveBeenCalledWith(
      expect.objectContaining({ query: undefined }),
    );

    // Search filters provider cards and handles zero matches honestly
    const filterInput = renderer.root.findByProps({ placeholder: 'Filter categories or studios…' });
    await act(async () => {
      filterInput.props.onChangeText('digital');
    });
    expect(findProviderCards().map((c: any) => c.props.provider.id)).toEqual([
      'p-digital-playground',
    ]);
    await act(async () => {
      filterInput.props.onChangeText('nonexistent-studio-xyz');
    });
    expect(findProviderCards()).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).toContain('No matching studios.');

    // Tablet layout switches to 3 columns
    await act(async () => {
      filterInput.props.onChangeText('');
      mockWindow = { width: 768, height: 1024, scale: 2, fontScale: 1 };
      renderer.update(
        React.createElement(AdultVaultScreen, {
          route: { key: 'av', name: 'AdultVault' },
          navigation: { goBack: jest.fn(), navigate: jest.fn(), push: jest.fn() },
        }),
      );
    });
    const cardsTablet = findProviderCards();
    expect(cardsTablet[0].props.width).toBe(Math.floor((768 - 38 - 16) / 3));

    await act(async () => {
      renderer.unmount();
    });
  });
});
