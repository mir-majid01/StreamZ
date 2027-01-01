/**
 * Behavioral regression tests for Stage 2 (remove VIP FLAG_SECURE screenshot blocker).
 *
 * Verifies with the real AppNavigator component that:
 *   1. Entering, leaving, and backgrounding private VIP routes never calls
 *      `ExpoApkIntegrity.setSecureScreen` (even if an older native binary still has it).
 *   2. Backgrounding while on a private VIP route still resets the stack to `Main`.
 *   3. Backgrounding while on a public route does not trigger a reset.
 *   4. `FEATURES.adultVault` stays `true` (explicitly re-enabled) and
 *      `AdultVault`/`VipDetail` routes are registered while screenshot blocking stays off.
 */
import * as React from 'react';
import { AppState, Platform } from 'react-native';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer: any = require('react-test-renderer');
const act: (fn: () => void | Promise<void>) => Promise<void> =
  TestRenderer.act ?? (React as any).act;

let mockCurrentRoute: { name: string; params?: any } | undefined = { name: 'Main' };
let mockAppStateHandler: ((state: string) => void) | null = null;
const mockReset = jest.fn();
const mockSetSecureScreen = jest.fn(async () => true);
let mockOnReady: (() => void) | undefined;
let mockOnStateChange: (() => void) | undefined;
let mockRegisteredScreens: string[] = [];
let mockPushRouteNames: Array<string | undefined> = [];

const stub = () => () => null;

jest.mock('expo-modules-core', () => {
  const actual = jest.requireActual('expo-modules-core');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name === 'ExpoApkIntegrity') {
        return { setSecureScreen: mockSetSecureScreen };
      }
      return actual.requireNativeModule(name);
    },
  };
});

jest.mock('@react-navigation/native', () => {
  const ReactActual = require('react');
  return {
    DarkTheme: { dark: true, colors: {} },
    createNavigationContainerRef: () => ({
      isReady: () => true,
      getCurrentRoute: () => mockCurrentRoute,
      reset: mockReset,
    }),
    NavigationContainer: ({ children, onReady, onStateChange }: any) => {
      mockOnReady = onReady;
      mockOnStateChange = onStateChange;
      return ReactActual.createElement('NavContainer', null, children);
    },
  };
});

jest.mock('@react-navigation/native-stack', () => {
  const ReactActual = require('react');
  return {
    createNativeStackNavigator: () => ({
      Navigator: ({ children }: any) => {
        const names: string[] = [];
        ReactActual.Children.forEach(children, (child: any) => {
          if (child?.props?.name) names.push(child.props.name);
        });
        mockRegisteredScreens = names;
        return ReactActual.createElement('StackNav', null, children);
      },
      Screen: () => null,
    }),
  };
});

jest.mock('@/src/screens/SplashScreen', () => ({ SplashScreen: stub() }));
jest.mock('@/src/screens/LoginScreen', () => ({ LoginScreen: stub() }));
jest.mock('@/src/screens/SubscriptionScreen', () => ({ SubscriptionScreen: stub() }));
jest.mock('@/src/screens/BlockedScreen', () => ({ BlockedScreen: stub() }));
jest.mock('@/src/screens/MaintenanceScreen', () => ({ MaintenanceScreen: stub() }));
jest.mock('@/src/screens/SearchScreen', () => ({ SearchScreen: stub() }));
jest.mock('@/src/screens/AiAssistantScreen', () => ({ AiAssistantScreen: stub() }));
jest.mock('@/src/screens/DownloadsScreen', () => ({ DownloadsScreen: stub() }));
jest.mock('@/src/screens/DetailScreen', () => ({ DetailScreen: stub() }));
jest.mock('@/src/screens/AdultVaultScreen', () => ({ AdultVaultScreen: stub() }));
jest.mock('@/src/screens/VipDetailScreen', () => ({ VipDetailScreen: stub() }));
jest.mock('@/src/screens/PlayerScreen', () => ({ PlayerScreen: stub() }));
jest.mock('@/src/screens/LivePlayerScreen', () => ({ LivePlayerScreen: stub() }));
jest.mock('@/src/screens/ViewMoreScreen', () => ({ ViewMoreScreen: stub() }));
jest.mock('@/src/screens/ExplorePlatformsScreen', () => ({ ExplorePlatformsScreen: stub() }));
jest.mock('@/src/screens/ProviderDetailScreen', () => ({ ProviderDetailScreen: stub() }));
jest.mock('@/src/screens/MangaHomeScreen', () => ({ MangaHomeScreen: stub() }));
jest.mock('@/src/screens/MangaDetailScreen', () => ({ MangaDetailScreen: stub() }));
jest.mock('@/src/screens/MangaReaderScreen', () => ({ MangaReaderScreen: stub() }));
jest.mock('@/src/screens/AudioSettingsScreen', () => ({ AudioSettingsScreen: stub() }));
jest.mock('@/src/screens/SubtitleSettingsScreen', () => ({ SubtitleSettingsScreen: stub() }));
jest.mock('@/src/screens/ServerSettingsScreen', () => ({ ServerSettingsScreen: stub() }));
jest.mock('@/src/screens/VideoQualitySettingsScreen', () => ({ VideoQualitySettingsScreen: stub() }));
jest.mock('@/src/screens/VideoAspectSettingsScreen', () => ({ VideoAspectSettingsScreen: stub() }));
jest.mock('@/src/screens/RegionSettingsScreen', () => ({ RegionSettingsScreen: stub() }));
jest.mock('@/src/screens/PlaybackPerformanceScreen', () => ({ PlaybackPerformanceScreen: stub() }));
jest.mock('@/src/screens/DisclaimerScreen', () => ({ DisclaimerScreen: stub() }));
jest.mock('@/src/screens/CreditsScreen', () => ({ CreditsScreen: stub() }));
jest.mock('@/src/screens/FinishedMoviesScreen', () => ({ FinishedMoviesScreen: stub() }));
jest.mock('@/src/screens/HistoryScreen', () => ({ HistoryScreen: stub() }));
jest.mock('@/src/screens/MyListScreen', () => ({ MyListScreen: stub() }));
jest.mock('@/src/screens/JoinPartyScreen', () => ({ JoinPartyScreen: stub() }));
jest.mock('@/src/navigation/TabNavigator', () => ({ TabNavigator: stub() }));
jest.mock('@/src/navigation/TVNavigator', () => ({ TVNavigator: stub() }));
jest.mock('@/src/components/party/PartyLinkHandler', () => ({ PartyLinkHandler: stub() }));
jest.mock('@/src/components/FreeKeyLinkHandler', () => ({ FreeKeyLinkHandler: stub() }));
jest.mock('@/src/components/party/PartySessionBar', () => ({ PartySessionBar: stub() }));
jest.mock('@/src/components/PushNotificationHandler', () => ({
  PushNotificationHandler: ({ routeName }: { routeName?: string }) => {
    mockPushRouteNames.push(routeName);
    return null;
  },
}));
jest.mock('@/src/components/streamz', () => ({
  usePrefersReducedMotion: () => false,
}));
jest.mock('@/src/firebase/auth/SessionProvider', () => ({
  useSession: () => ({ route: 'Main', decision: 'ready' }),
}));
jest.mock('@/src/firebase/subscriptions/gate', () => ({
  gateResetFor: () => null,
}));
jest.mock('@/src/utils/tv', () => ({ isTVLayout: false }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppNavigator } = require('@/src/navigation/AppNavigator') as typeof import('@/src/navigation/AppNavigator');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { FEATURES } = require('@/src/config/features') as typeof import('@/src/config/features');

describe('AppNavigator VIP screenshot blocker removal', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    (Platform as unknown as { OS: string }).OS = 'android';
    mockCurrentRoute = { name: 'Main' };
    mockAppStateHandler = null;
    mockOnReady = undefined;
    mockOnStateChange = undefined;
    mockRegisteredScreens = [];
    mockPushRouteNames = [];
    mockReset.mockClear();
    mockSetSecureScreen.mockClear();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler: any) => {
      mockAppStateHandler = handler;
      return { remove: jest.fn() } as any;
    });
  });

  afterEach(() => {
    (Platform as unknown as { OS: string }).OS = originalOS;
    jest.restoreAllMocks();
  });

  it('never calls native setSecureScreen across private routes and background transitions, while still resetting private routes to Main', () => {
    let renderer: any;
    act(() => {
      renderer = TestRenderer.create(React.createElement(AppNavigator));
    });

    expect(FEATURES.adultVault).toBe(true);
    expect(mockRegisteredScreens).toContain('AdultVault');
    expect(mockRegisteredScreens).toContain('VipDetail');
    expect(mockRegisteredScreens).toContain('Player');

    act(() => {
      mockOnReady?.();
    });

    // Visit private routes and public routes
    for (const route of [
      { name: 'AdultVault' },
      { name: 'VipDetail', params: { source: 'catalog' } },
      { name: 'Player', params: { privateVault: true } },
      { name: 'ViewMore', params: { query: { kind: 'animeHentai' } } },
      { name: 'Player', params: { privateVault: false } },
    ]) {
      act(() => {
        mockCurrentRoute = route;
        mockOnStateChange?.();
      });
    }

    // Backgrounding on a public route must NOT reset
    act(() => {
      mockAppStateHandler?.('background');
    });
    expect(mockReset).not.toHaveBeenCalled();

    // Backgrounding on a private VIP route MUST still reset to Main
    act(() => {
      mockCurrentRoute = { name: 'Player', params: { privateVault: true } };
      mockOnStateChange?.();
    });
    act(() => {
      mockAppStateHandler?.('background');
    });
    expect(mockReset).toHaveBeenCalledTimes(1);
    expect(mockReset).toHaveBeenCalledWith({ index: 0, routes: [{ name: 'Main' }] });

    // Returning active and settling on Main must also never invoke FLAG_SECURE
    act(() => {
      mockCurrentRoute = { name: 'Main' };
      mockAppStateHandler?.('active');
      mockOnStateChange?.();
    });

    expect(mockSetSecureScreen).not.toHaveBeenCalled();
    expect(mockPushRouteNames).toContain('Player');
    expect(mockPushRouteNames).toContain('Main');

    act(() => {
      renderer.unmount();
    });
    expect(mockSetSecureScreen).not.toHaveBeenCalled();
  });
});
