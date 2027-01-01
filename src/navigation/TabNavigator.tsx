import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { View, useWindowDimensions } from 'react-native';
import {
  createBottomTabNavigator,
  type BottomTabBarProps,
  type BottomTabNavigationOptions,
} from '@react-navigation/bottom-tabs';
import {
  SafeAreaInsetsContext,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import {
  FloatingTabBar,
  FLOATING_TAB_BAR_CLEARANCE,
} from '@/src/components/navigation/FloatingTabBar';
import { PartySessionBar } from '@/src/components/party/PartySessionBar';
import { ReopenContinueToast } from '@/src/components/ReopenContinueToast';
import {
  Home as HomeIcon,
  Radio as LiveIcon,
  Settings as SettingsIcon,
} from 'lucide-react-native';
import { HomeScreen } from '@/src/screens/HomeScreen';
import { SettingsScreen } from '@/src/screens/SettingsScreen';
import { LiveTvScreen } from '@/src/screens/LiveTvScreen';
import { LIVE_TV_CONFIG } from '@/src/config/env';
import { StreamZErrorBoundary } from '@/src/components/StreamZErrorBoundary';
import { BRAND_COLOR, TEXT_COLOR } from '@/src/theme/tokens';
import { mark } from '@/src/utils/startupTiming';
import { holdVerticalInsets } from '@/src/utils/shellInsets';
import { isTablet } from '@/src/utils/responsive';
import { isTVLayout } from '@/src/utils/tv';

export type MainTabParamList = {
  Home: undefined;
  Live: undefined;
  Settings: undefined;
};

const Tab = createBottomTabNavigator<MainTabParamList>();

// Module-level screen wrappers keep component identity invariant across
// TabNavigator re-renders (window metric/inset updates, rotation transitions).
// Inline arrow functions in `Tab.Screen component={...}` caused React Navigation
// to unmount/remount HomeScreen and reset its FlatList scroll offset to 0.
const HomeTabScreen = () => (
  <StreamZErrorBoundary>
    <HomeScreen />
  </StreamZErrorBoundary>
);

const LiveTabScreen = () => (
  <StreamZErrorBoundary>
    <LiveTvScreen />
  </StreamZErrorBoundary>
);

const SettingsTabScreen = () => (
  <StreamZErrorBoundary>
    <SettingsScreen />
  </StreamZErrorBoundary>
);

const HOME_TAB_OPTIONS: BottomTabNavigationOptions = {
  tabBarIcon: ({ color, size }) => <HomeIcon color={color} size={size} />,
};

const LIVE_TAB_OPTIONS: BottomTabNavigationOptions = {
  tabBarIcon: ({ color, size }) => <LiveIcon color={color} size={size} />,
};

const SETTINGS_TAB_OPTIONS: BottomTabNavigationOptions = {
  tabBarIcon: ({ color, size }) => <SettingsIcon color={color} size={size} />,
};

/**
 * Keeps the tab shell laid out with the insets it has when it is actually on screen.
 *
 * The player hides both system bars, so for about a second after Back the shell
 * re-renders with zero vertical insets while it is already visible: the header slides
 * under the clock and the tab labels drop onto the gesture pill. `holdVerticalInsets`
 * keeps the last non-zero value for those edges.
 *
 * Scoped to phones on purpose. A tablet rotates freely, so its bottom inset really
 * does go to zero in landscape and must be allowed to; and scoping it here rather than
 * at the app root means the player, which legitimately runs immersive, still reads the
 * live values.
 */
const ShellInsetBoundary = ({ children }: { children: ReactNode }) => {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const held = useRef(insets);
  const stable = isTablet(width, height)
    ? insets
    : holdVerticalInsets(insets, held.current);
  held.current = stable;
  return (
    <SafeAreaInsetsContext.Provider value={stable}>
      {children}
    </SafeAreaInsetsContext.Provider>
  );
};

const ReopenToastOverlay = () => {
  const insets = useSafeAreaInsets();
  return (
    <ReopenContinueToast
      bottomOffset={FLOATING_TAB_BAR_CLEARANCE + Math.max(insets.bottom, 8)}
    />
  );
};

export const TabNavigator = () => {
  const { width, height } = useWindowDimensions();
  const phone = !isTVLayout && !isTablet(width, height);

  useEffect(() => {
    mark('main-mounted');
  }, []);

  const renderTabBar = useCallback(
    (props: BottomTabBarProps) => (
      <FloatingTabBar
        {...props}
        insets={phone ? { ...props.insets, left: 0, right: 0 } : props.insets}
        accessoryAbove={<PartySessionBar placement="tabs" />}
      />
    ),
    [phone],
  );

  const screenOptions = useMemo<BottomTabNavigationOptions>(
    () => ({
      headerShown: false,
      // Freeze blurred tabs so Home is not reconciled while Settings/Live/Search
      // is in front; enableFreeze(true) in index.ts arms react-freeze.
      freezeOnBlur: true,
      // Keep icons + labels stacked vertically on portrait-locked phones even during the
      // brief frames returning from landscape LivePlayer/Player before portrait metrics land.
      tabBarLabelPosition: phone ? 'below-icon' : undefined,
      tabBarActiveTintColor: BRAND_COLOR.primary,
      tabBarInactiveTintColor: TEXT_COLOR.tertiary,
    }),
    [phone],
  );

  return (
    <ShellInsetBoundary>
      <View style={{ flex: 1 }}>
      <Tab.Navigator
      tabBar={renderTabBar}
      screenOptions={screenOptions}
    >
      {/* Batch15: per-tab boundaries — a crash in one tab renders its own
          retry state instead of unmounting the whole navigator (the root
          boundary in App.tsx then never has to fire for these). */}
      <Tab.Screen
        name="Home"
        component={HomeTabScreen}
        options={HOME_TAB_OPTIONS}
      />
      {LIVE_TV_CONFIG.enabled ? (
        <Tab.Screen
          name="Live"
          component={LiveTabScreen}
          options={LIVE_TAB_OPTIONS}
        />
      ) : null}
      <Tab.Screen
        name="Settings"
        component={SettingsTabScreen}
        options={SETTINGS_TAB_OPTIONS}
      />
      </Tab.Navigator>
      <ReopenToastOverlay />
      </View>
    </ShellInsetBoundary>
  );
};
