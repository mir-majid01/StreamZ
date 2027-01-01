/**
 * Batch P0-B behavioral VipDetailScreen test (DEF-37).
 *
 * Mounts the real `VipDetailScreen` via `react-test-renderer` (no
 * `readFileSync` source checks) and exercises pressing Play on:
 *   1. completed local download (`source: 'download'`) -> passes
 *      `isLocalDownload: true`, `directPlayback: true`, `privateVault: true`
 *   2. direct stream (`source: 'stream'`) -> does NOT pass `isLocalDownload: true`
 *   3. incomplete local download (`status: 'failed'`) -> refuses playback
 *      without navigating to `Player`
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
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
}));
jest.mock('lucide-react-native', () => {
  const icon = (name: string) => mockUiStub(`MockIcon_${name}`);
  return {
    ArrowLeft: icon('ArrowLeft'),
    Check: icon('Check'),
    Clock: icon('Clock'),
    Download: icon('Download'),
    Eye: icon('Eye'),
    Play: icon('Play'),
    ShieldCheck: icon('ShieldCheck'),
    Star: icon('Star'),
    Trash2: icon('Trash2'),
    X: icon('X'),
  };
});

jest.mock('@/components/ui/hstack', () => ({ HStack: mockUiStub('MockHStack') }));
jest.mock('@/components/ui/vstack', () => ({ VStack: mockUiStub('MockVStack') }));
jest.mock('@/components/ui/text', () => ({ Text: mockUiStub('MockText') }));

jest.mock('@/src/firebase/vip/api', () => ({
  clearCachedVipSession: jest.fn(async () => undefined),
  validateVipAccess: jest.fn(async () => ({ active: true })),
}));
jest.mock('@/src/services/AdultCatalogService', () => ({
  buildAdultPlaybackCandidates: jest.fn(() => []),
  fetchAdultVideos: jest.fn(async () => ({ items: [] })),
  resolveAdultVideoStreams: jest.fn(),
}));
jest.mock('@/src/services/VipDownloadService', () => ({
  deleteVipDownload: jest.fn(async () => undefined),
  downloadVipVideo: jest.fn(),
  subscribeVipDownloads: jest.fn((cb: (items: any[]) => void) => {
    cb([]);
    return () => {};
  }),
}));
jest.mock('@/src/services/VipFavoritesService', () => ({
  subscribeVipFavorites: jest.fn((cb: (items: any[]) => void) => {
    cb([]);
    return () => {};
  }),
  toggleVipFavorite: jest.fn(async () => undefined),
}));
jest.mock('@/src/services/VipExtraSourcesService', () => ({
  isDirectVideoUrl: jest.fn(() => true),
  resolveVipExtraItem: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { VipDetailScreen } = require('@/src/screens/VipDetailScreen') as {
  VipDetailScreen: React.ComponentType<any>;
};

const flushMicrotasks = async (rounds = 12) => {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  });
};

const findHeroPlayPressable = (renderer: any) => {
  const pressables = renderer.root.findAll(
    (node: any) =>
      typeof node.props?.onPress === 'function' &&
      node.props?.disabled === false &&
      Array.isArray(node.props?.style) &&
      node.props.style.some((s: any) => s && s.aspectRatio === 16 / 9),
  );
  if (!pressables.length) {
    throw new Error('Could not locate hero Play Pressable');
  }
  return pressables[0];
};

describe('P0-B MOCK — VipDetailScreen local download handoff (DEF-37)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('passes isLocalDownload: true when playing a completed VIP local download', async () => {
    const navigation = { navigate: jest.fn(), goBack: jest.fn(), push: jest.fn() };
    const localUri = 'file:///mock-docs/vip-vault/vip-1-720p.mp4';
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(VipDetailScreen, {
          route: {
            key: 'VipDetail-1',
            name: 'VipDetail',
            params: {
              source: 'download',
              download: {
                id: 'vip-1',
                title: 'Offline Test Video',
                thumbUrl: '',
                qualityLabel: '720p',
                durationLabel: '01:00',
                localUri,
                sizeBytes: 524_288,
                status: 'completed',
                createdAt: Date.now(),
              },
            },
          },
          navigation,
        }),
      );
    });
    await flushMicrotasks();

    await act(async () => {
      findHeroPlayPressable(renderer).props.onPress();
    });
    await flushMicrotasks();

    expect(navigation.navigate).toHaveBeenCalledWith(
      'Player',
      expect.objectContaining({
        title: 'Offline Test Video',
        videoUrl: localUri,
        directPlayback: true,
        isLocalDownload: true,
        privateVault: true,
      }),
    );
    await act(async () => renderer.unmount());
  });

  it('does not set isLocalDownload for non-download VIP stream playback', async () => {
    const navigation = { navigate: jest.fn(), goBack: jest.fn(), push: jest.fn() };
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(VipDetailScreen, {
          route: {
            key: 'VipDetail-2',
            name: 'VipDetail',
            params: {
              source: 'stream',
              stream: {
                id: 'vip-stream-1',
                title: 'Stream Test Video',
                streamUrl: 'https://cdn.example.invalid/stream.mp4',
                posterUrl: '',
                isLive: false,
              },
            },
          },
          navigation,
        }),
      );
    });
    await flushMicrotasks();

    await act(async () => {
      findHeroPlayPressable(renderer).props.onPress();
    });
    await flushMicrotasks();

    expect(navigation.navigate).toHaveBeenCalledWith(
      'Player',
      expect.objectContaining({
        videoUrl: 'https://cdn.example.invalid/stream.mp4',
        directPlayback: true,
        privateVault: true,
      }),
    );
    const payload = navigation.navigate.mock.calls[0][1];
    expect(payload.isLocalDownload).toBeUndefined();
    await act(async () => renderer.unmount());
  });

  it('refuses to launch Player for an incomplete/failed VIP download', async () => {
    const navigation = { navigate: jest.fn(), goBack: jest.fn(), push: jest.fn() };
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(VipDetailScreen, {
          route: {
            key: 'VipDetail-3',
            name: 'VipDetail',
            params: {
              source: 'download',
              download: {
                id: 'vip-bad',
                title: 'Failed Test Video',
                thumbUrl: '',
                qualityLabel: '720p',
                durationLabel: '01:00',
                localUri: 'file:///mock-docs/vip-vault/vip-bad-720p.mp4',
                sizeBytes: 0,
                status: 'failed',
                createdAt: Date.now(),
              },
            },
          },
          navigation,
        }),
      );
    });
    await flushMicrotasks();

    await act(async () => {
      findHeroPlayPressable(renderer).props.onPress();
    });
    await flushMicrotasks();

    expect(navigation.navigate).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });
});
