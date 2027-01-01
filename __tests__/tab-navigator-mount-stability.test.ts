/**
 * Behavioral regression tests for Stage 1 (Home feed automatic scroll-to-top).
 *
 * Root cause in TabNavigator: inline arrow functions passed to `Tab.Screen`
 * `component={() => (...)}` produced fresh component identities on every
 * TabNavigator re-render (e.g., transient window/inset updates returning from
 * landscape Player/LivePlayer), causing React Navigation to unmount and
 * remount HomeScreen and reset its FlatList scroll offset to 0.
 */
import React, { useState } from 'react';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer: any = require('react-test-renderer');
const act: (fn: () => void | Promise<void>) => Promise<void> =
  TestRenderer.act ?? (React as any).act;

let mockWindow = { width: 408, height: 906, scale: 3, fontScale: 1 };
let mockInsets = { top: 39, bottom: 16, left: 0, right: 0 };

let mockHomeMountCount = 0;
let mockHomeUnmountCount = 0;
let mockHomeRenderScrollValues: number[] = [];
let mockSetHomeScrollOffsetExternal: ((y: number) => void) | null = null;

let mockLiveMountCount = 0;
let mockLiveShouldThrow = false;
let mockSettingsMountCount = 0;

let mockCapturedScreens: Array<{ name: string; component: React.ComponentType<any>; options: any }> = [];
let mockActiveTabName = 'Home';
let triggerTabNavRerender: (() => void) | null = null;

const RN = require('react-native');
jest.spyOn(RN, 'useWindowDimensions').mockImplementation(() => mockWindow);

jest.mock('react-native-safe-area-context', () => {
  const ReactActual = require('react');
  const Ctx = ReactActual.createContext({ top: 0, bottom: 0, left: 0, right: 0 });
  return {
    SafeAreaInsetsContext: Ctx,
    useSafeAreaInsets: () => mockInsets,
  };
});

jest.mock('@react-navigation/bottom-tabs', () => {
  const ReactActual = require('react');
  const Screen = (_props: any) => null;
  const Navigator = ({ children }: { children: React.ReactNode }) => {
    const screens: typeof mockCapturedScreens = [];
    ReactActual.Children.forEach(children, (child: any) => {
      if (!child || !child.props?.name) return;
      screens.push({
        name: child.props.name,
        component: child.props.component,
        options: child.props.options,
      });
    });
    mockCapturedScreens = screens;
    // Mirrors @react-navigation/bottom-tabs: keep each visited screen mounted
    // via its `component` prop type so identity changes unmount/remount it.
    return ReactActual.createElement(
      ReactActual.Fragment,
      null,
      screens.map((s) =>
        ReactActual.createElement(
          'ScreenHost',
          { key: s.name, name: s.name, active: s.name === mockActiveTabName },
          ReactActual.createElement(s.component),
        ),
      ),
    );
  };
  return {
    createBottomTabNavigator: () => ({ Navigator, Screen }),
  };
});

jest.mock('lucide-react-native', () => {
  const ReactActual = require('react');
  const icon = (name: string) => (props: any) => ReactActual.createElement(name, props);
  return {
    Home: icon('HomeIcon'),
    Radio: icon('RadioIcon'),
    Settings: icon('SettingsIcon'),
  };
});

jest.mock('@/src/components/navigation/FloatingTabBar', () => ({
  FloatingTabBar: () => null,
  FLOATING_TAB_BAR_CLEARANCE: 90,
}));
jest.mock('@/src/components/party/PartySessionBar', () => ({
  PartySessionBar: () => null,
}));
jest.mock('@/src/components/ReopenContinueToast', () => ({
  ReopenContinueToast: () => null,
}));
jest.mock('@/src/config/env', () => ({
  LIVE_TV_CONFIG: { enabled: true },
}));
jest.mock('@/src/utils/startupTiming', () => ({
  mark: jest.fn(),
}));
jest.mock('@/src/utils/tv', () => ({
  isTVLayout: false,
}));
jest.mock('@/src/components/streamz', () => {
  const ReactActual = require('react');
  return {
    StreamZErrorState: ({ title }: { title: string }) =>
      ReactActual.createElement('ErrorState', { title }),
  };
});
jest.mock('@/components/ui/box', () => {
  const ReactActual = require('react');
  return { Box: (props: any) => ReactActual.createElement('Box', props, props.children) };
});

jest.mock('@/src/screens/HomeScreen', () => {
  const ReactActual = require('react');
  return {
    HomeScreen: () => {
      const [scrollOffset, setScrollOffset] = ReactActual.useState(0);
      mockSetHomeScrollOffsetExternal = setScrollOffset;
      mockHomeRenderScrollValues.push(scrollOffset);
      ReactActual.useEffect(() => {
        mockHomeMountCount += 1;
        return () => {
          mockHomeUnmountCount += 1;
        };
      }, []);
      return ReactActual.createElement('HomeScreen', { scrollOffset });
    },
  };
});

jest.mock('@/src/screens/LiveTvScreen', () => {
  const ReactActual = require('react');
  return {
    LiveTvScreen: () => {
      ReactActual.useEffect(() => {
        mockLiveMountCount += 1;
      }, []);
      if (mockLiveShouldThrow) {
        throw new Error('boom in live tab');
      }
      return ReactActual.createElement('LiveTvScreen');
    },
  };
});

jest.mock('@/src/screens/SettingsScreen', () => {
  const ReactActual = require('react');
  return {
    SettingsScreen: () => {
      ReactActual.useEffect(() => {
        mockSettingsMountCount += 1;
      }, []);
      return ReactActual.createElement('SettingsScreen');
    },
  };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TabNavigator } = require('@/src/navigation/TabNavigator') as typeof import('@/src/navigation/TabNavigator');

const Host = () => {
  const [, setTick] = useState(0);
  triggerTabNavRerender = () => setTick((n) => n + 1);
  return React.createElement(TabNavigator);
};

describe('TabNavigator mount stability (Home scroll-to-top regression)', () => {
  beforeEach(() => {
    mockWindow = { width: 408, height: 906, scale: 3, fontScale: 1 };
    mockInsets = { top: 39, bottom: 16, left: 0, right: 0 };
    mockHomeMountCount = 0;
    mockHomeUnmountCount = 0;
    mockHomeRenderScrollValues = [];
    mockSetHomeScrollOffsetExternal = null;
    mockLiveMountCount = 0;
    mockLiveShouldThrow = false;
    mockSettingsMountCount = 0;
    mockCapturedScreens = [];
    mockActiveTabName = 'Home';
    triggerTabNavRerender = null;
  });

  it('keeps stable screen component references and preserves HomeScreen mount & scroll state across window/inset changes and tab switches', () => {
    let renderer: any;
    act(() => {
      renderer = TestRenderer.create(React.createElement(Host));
    });

    const initialComponents = new Map(mockCapturedScreens.map((s) => [s.name, s.component]));
    expect(mockHomeMountCount).toBe(1);
    expect(mockHomeUnmountCount).toBe(0);

    // Simulate user scrolling down on Home
    act(() => {
      mockSetHomeScrollOffsetExternal?.(840);
    });
    expect(mockHomeRenderScrollValues[mockHomeRenderScrollValues.length - 1]).toBe(840);

    // Simulate transient landscape window returning from Player + system bar inset dip
    act(() => {
      mockWindow = { width: 906, height: 408, scale: 3, fontScale: 1 };
      mockInsets = { top: 0, bottom: 0, left: 0, right: 0 };
      triggerTabNavRerender?.();
    });

    // Simulate portrait window settling back + switching tabs and returning
    act(() => {
      mockWindow = { width: 408, height: 906, scale: 3, fontScale: 1 };
      mockInsets = { top: 39, bottom: 16, left: 0, right: 0 };
      mockActiveTabName = 'Settings';
      triggerTabNavRerender?.();
    });
    act(() => {
      mockActiveTabName = 'Home';
      triggerTabNavRerender?.();
    });

    // Every screen must keep the exact same component reference
    for (const s of mockCapturedScreens) {
      expect(s.component).toBe(initialComponents.get(s.name));
    }

    // HomeScreen must never unmount/remount and must retain its scrolled state
    expect(mockHomeMountCount).toBe(1);
    expect(mockHomeUnmountCount).toBe(0);
    expect(mockLiveMountCount).toBe(1);
    expect(mockSettingsMountCount).toBe(1);
    const homeNode = renderer.root.findByType('HomeScreen' as any);
    expect(homeNode.props.scrollOffset).toBe(840);
  });

  it('keeps per-tab StreamZErrorBoundary isolation intact when another tab throws', () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockLiveShouldThrow = true;
    try {
      let renderer: any;
      act(() => {
        renderer = TestRenderer.create(React.createElement(Host));
      });

      act(() => {
        mockSetHomeScrollOffsetExternal?.(420);
      });

      // Live tab shows fallback error state while Home stays mounted with its state
      expect(renderer.root.findByType('ErrorState' as any).props.title).toBe(
        'Something went wrong',
      );
      expect(renderer.root.findByType('HomeScreen' as any).props.scrollOffset).toBe(420);
      expect(mockHomeMountCount).toBe(1);
      expect(mockHomeUnmountCount).toBe(0);
    } finally {
      errSpy.mockRestore();
    }
  });
});
