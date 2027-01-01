import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, useWindowDimensions } from 'react-native';
import {
  NavigationContainer,
  DarkTheme,
  createNavigationContainerRef,
} from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackNavigationOptions,
} from '@react-navigation/native-stack';
import { SplashScreen } from '@/src/screens/SplashScreen';
import { LoginScreen } from '@/src/screens/LoginScreen';
import { SubscriptionScreen } from '@/src/screens/SubscriptionScreen';
import { BlockedScreen } from '@/src/screens/BlockedScreen';
import { MaintenanceScreen } from '@/src/screens/MaintenanceScreen';
import { SearchScreen } from '@/src/screens/SearchScreen';
import { AiAssistantScreen } from '@/src/screens/AiAssistantScreen';
import { DownloadsScreen } from '@/src/screens/DownloadsScreen';
import { DetailScreen } from '@/src/screens/DetailScreen';
import { AdultVaultScreen } from '@/src/screens/AdultVaultScreen';
import { VipDetailScreen } from '@/src/screens/VipDetailScreen';
import { FEATURES } from '@/src/config/features';
import { PlayerScreen } from '@/src/screens/PlayerScreen';
import { LivePlayerScreen } from '@/src/screens/LivePlayerScreen';
import { ViewMoreScreen } from '@/src/screens/ViewMoreScreen';
import { ExplorePlatformsScreen } from '@/src/screens/ExplorePlatformsScreen';
import { ProviderDetailScreen } from '@/src/screens/ProviderDetailScreen';
import { MangaHomeScreen } from '@/src/screens/MangaHomeScreen';
import { MangaDetailScreen } from '@/src/screens/MangaDetailScreen';
import { MangaReaderScreen } from '@/src/screens/MangaReaderScreen';
import { AudioSettingsScreen } from '@/src/screens/AudioSettingsScreen';
import { SubtitleSettingsScreen } from '@/src/screens/SubtitleSettingsScreen';
import { ServerSettingsScreen } from '@/src/screens/ServerSettingsScreen';
import { VideoQualitySettingsScreen } from '@/src/screens/VideoQualitySettingsScreen';
import { VideoAspectSettingsScreen } from '@/src/screens/VideoAspectSettingsScreen';
import { RegionSettingsScreen } from '@/src/screens/RegionSettingsScreen';
import { PlaybackPerformanceScreen } from '@/src/screens/PlaybackPerformanceScreen';
import { DisclaimerScreen } from '@/src/screens/DisclaimerScreen';
import { CreditsScreen } from '@/src/screens/CreditsScreen';
import { FinishedMoviesScreen } from '@/src/screens/FinishedMoviesScreen';
import { HistoryScreen } from '@/src/screens/HistoryScreen';
import { MyListScreen } from '@/src/screens/MyListScreen';
import { TabNavigator } from './TabNavigator';
import { TVNavigator } from './TVNavigator';
import { JoinPartyScreen } from '@/src/screens/JoinPartyScreen';
import { PartyLinkHandler } from '@/src/components/party/PartyLinkHandler';
import { FreeKeyLinkHandler } from '@/src/components/FreeKeyLinkHandler';
import { PartySessionBar } from '@/src/components/party/PartySessionBar';
import { PushNotificationHandler } from '@/src/components/PushNotificationHandler';
import { isTVLayout } from '@/src/utils/tv';
import { isTablet } from '@/src/utils/responsive';
import { BACKGROUND, BORDER_COLOR, BRAND_COLOR, TEXT_COLOR } from '@/src/theme/tokens';
import { usePrefersReducedMotion } from '@/src/components/streamz';
import { useSession } from '@/src/firebase/auth/SessionProvider';
import { gateResetFor } from '@/src/firebase/subscriptions/gate';
import { handoffAnimation, type HandoffAnimation } from '@/src/utils/startupSequence';
import { setSecureScreenEnabled } from '@/src/utils/apkIntegrity';
import { isPrivateVipRoute } from '@/src/utils/vipPrivacy';
import type { RootStackParamList } from './types';

const Stack = createNativeStackNavigator<RootStackParamList>();
const navigationRef = createNavigationContainerRef<RootStackParamList>();

/**
 * Keeps the stack honest against the session gate (PRD §34). Splash performs the
 * first handoff; from then on, whenever the gate's route changes — sign-in, key
 * activation, a live revocation while the app is open — the stack follows. A
 * negative verdict ejects to Blocked from anywhere; nothing may bypass the gate,
 * and no screen navigates itself.
 *
 * `currentRouteName` is the stack's own settled route, not a pull against `navigationRef`, for
 * two reasons. A gate verdict that lands before the container reports ready used to be dropped
 * and never re-examined, because nothing about the container becoming ready could wake this
 * effect; and reading the route after the fact is what let a verdict compare itself against a
 * route that had already moved on.
 */
const GateSync = ({ currentRouteName }: { currentRouteName: string | undefined }) => {
  const { route: sessionRoute, decision } = useSession();

  useEffect(() => {
    if (decision === 'bootstrapping') return;
    if (!navigationRef.isReady()) return;
    if (currentRouteName === undefined) return;

    const resetTo = gateResetFor(sessionRoute, currentRouteName);
    if (resetTo) navigationRef.reset({ index: 0, routes: [{ name: resetTo }] });
  }, [sessionRoute, decision, currentRouteName]);

  return null;
};

// The player is always landscape, on every form factor.
const playerOrientation = 'landscape';

const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: BACKGROUND.base,
    card: BACKGROUND.base,
    primary: BRAND_COLOR.primary,
    text: TEXT_COLOR.primary,
    border: BORDER_COLOR.subtle,
  },
};

/**
 * One short crossfade for every handoff the gate owns, or no animation at all when the user
 * has asked for reduced motion.
 *
 * `Main` used to fall through to the stack's `slide_from_right` default, so the single most
 * common thing a user does — arrive — was a full-screen horizontal shove of the tab navigator
 * while `Splash -> Login` was a crossfade. Two different transitions out of the same splash for
 * reasons the user cannot see or care about.
 */
const useGateScreenOptions = (reduced: boolean) =>
  useMemo(
    () => ({ animation: handoffAnimation(reduced) as HandoffAnimation }),
    [reduced],
  );

export const AppNavigator = () => {
  const [routeName, setRouteName] = useState<string | undefined>();
  const reduced = usePrefersReducedMotion();
  const gateOptions = useGateScreenOptions(reduced);
  const { width, height } = useWindowDimensions();
  // Phones are locked to portrait everywhere; only the Player screen may rotate
  // to landscape. Tablets, TVs, and Mac Catalyst windows are free to rotate
  // (`default`) since they can be resized/oriented arbitrarily.
  //
  // Read from the live window, not from a module-scope `isTablet()`: a module-scope value is
  // frozen at bundle evaluation, so a foldable unfolding or a resizable window joining
  // multi-window never changed which orientation contract the stack offered. `isTVLayout` stays
  // module-scope because it is a build flag against a fixed device class.
  const appOrientation = isTVLayout || isTablet(width, height) ? 'default' : 'portrait';
  const screenOptions = useMemo<NativeStackNavigationOptions>(
    () => ({
      headerShown: false,
      animation: 'slide_from_right' as const,
      orientation: appOrientation,
      // Blurred stack screens (Main behind Search/Detail, Detail behind Player)
      // stop reconciling; react-native-screens resumes them on back.
      freezeOnBlur: true,
    }),
    [appOrientation],
  );
  // FLAG_SECURE is held for the whole VIP surface — the Vault, the portrait detail
  // screen and VIP playback — so Android's recent-apps thumbnail, screenshots and
  // screen recordings never contain private catalog artwork or video. It is only
  // cleared once the app is active again on a non-private route; leaving it set while
  // backgrounded is what keeps the recents card black after the stack resets home.
  const appActiveRef = useRef(AppState.currentState === 'active');
  const secureRef = useRef(false);
  const applySecure = (enabled: boolean) => {
    if (secureRef.current === enabled) return;
    secureRef.current = enabled;
    void setSecureScreenEnabled(enabled).then((ok) => {
      if (!ok) secureRef.current = false;
    });
  };
  const syncRoute = () => {
    if (!navigationRef.isReady()) return;
    const current = navigationRef.getCurrentRoute();
    const next = current?.name;
    setRouteName((prev) => (prev === next ? prev : next));
    // Never clear FLAG_SECURE while backgrounded, even after the stack resets to Main.
    if (appActiveRef.current) {
      applySecure(isPrivateVipRoute(current));
    } else if (isPrivateVipRoute(current)) {
      applySecure(true);
    }
  };

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      const active = nextState === 'active';
      appActiveRef.current = active;
      if (!navigationRef.isReady()) return;
      const current = navigationRef.getCurrentRoute();
      if (!active) {
        if (isPrivateVipRoute(current)) {
          applySecure(true);
          navigationRef.reset({ index: 0, routes: [{ name: 'Main' }] });
        }
        return;
      }
      applySecure(isPrivateVipRoute(navigationRef.getCurrentRoute()));
    });
    return () => {
      sub.remove();
      applySecure(false);
    };
  }, []);

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={navTheme}
      onReady={syncRoute}
      onStateChange={syncRoute}
    >
      <PartyLinkHandler />
      <FreeKeyLinkHandler />
      <PushNotificationHandler routeName={routeName} />
      <GateSync currentRouteName={routeName} />
      <PartySessionBar routeName={routeName} />
      <Stack.Navigator
        initialRouteName="Splash"
        screenOptions={screenOptions}
      >
        <Stack.Screen name="Splash" component={SplashScreen} options={gateOptions} />
        <Stack.Screen name="Login" component={LoginScreen} options={gateOptions} />
        <Stack.Screen name="Subscription" component={SubscriptionScreen} options={gateOptions} />
        <Stack.Screen name="Blocked" component={BlockedScreen} options={gateOptions} />
        <Stack.Screen name="Maintenance" component={MaintenanceScreen} options={gateOptions} />
        <Stack.Screen name="Main" component={isTVLayout ? TVNavigator : TabNavigator} options={gateOptions} />
        {/* Search and Downloads left the tab bar (search now lives in the Home
            header, downloads under Settings), so they need stack entries of
            their own. TV renders both inside its side-rail shell instead. */}
        <Stack.Screen name="Search" component={SearchScreen} />
        <Stack.Screen name="AiAssistant" component={AiAssistantScreen} />
        <Stack.Screen name="Downloads" component={DownloadsScreen} />
        <Stack.Screen
          name="Detail"
          component={DetailScreen}
          options={{ animation: 'slide_from_bottom' }}
          // Identity is media_type:id (TMDB ids collide across movie/TV), so
          // navigating to a different title mounts a fresh Detail instead of
          // reusing the previous title's screen state, while re-opening the
          // same title reuses its screen. Items that arrive without
          // media_type fall back to the same title/name discriminant
          // `isMovie` uses, so they still get a stable, type-scoped id.
          getId={({ params }) =>
            params?.item
              ? `${params.item.media_type ?? ('title' in params.item ? 'movie' : 'tv')}:${params.item.id}`
              : undefined
          }
        />
        <Stack.Screen name="ViewMore" component={ViewMoreScreen} />
        <Stack.Screen name="ExplorePlatforms" component={ExplorePlatformsScreen} />
        <Stack.Screen name="ProviderDetail" component={ProviderDetailScreen} />
        <Stack.Screen name="MangaHome" component={MangaHomeScreen} />
        <Stack.Screen name="MangaDetail" component={MangaDetailScreen} />
        <Stack.Screen name="MangaReader" component={MangaReaderScreen} />
        <Stack.Screen name="AudioSettings" component={AudioSettingsScreen} />
        <Stack.Screen
          name="SubtitleSettings"
          component={SubtitleSettingsScreen}
        />
        <Stack.Screen name="ServerSettings" component={ServerSettingsScreen} />
        <Stack.Screen
          name="VideoQualitySettings"
          component={VideoQualitySettingsScreen}
        />
        <Stack.Screen
          name="VideoAspectSettings"
          component={VideoAspectSettingsScreen}
        />
        <Stack.Screen name="RegionSettings" component={RegionSettingsScreen} />
        <Stack.Screen
          name="PlaybackPerformance"
          component={PlaybackPerformanceScreen}
        />
        <Stack.Screen name="Disclaimer" component={DisclaimerScreen} />
        <Stack.Screen name="Credits" component={CreditsScreen} />
        <Stack.Screen name="FinishedMovies" component={FinishedMoviesScreen} />
        <Stack.Screen name="WatchHistory" component={HistoryScreen} />
        <Stack.Screen name="MyList" component={MyListScreen} />
        {FEATURES.adultVault ? (
          <Stack.Screen name="AdultVault" component={AdultVaultScreen} />
        ) : null}
        {FEATURES.adultVault ? (
          <Stack.Screen
            name="VipDetail"
            component={VipDetailScreen}
            options={{ orientation: 'portrait' }}
          />
        ) : null}
        <Stack.Screen name="JoinParty" component={JoinPartyScreen} />
        <Stack.Screen
          name="Player"
          component={PlayerScreen}
          options={{ animation: 'fade', orientation: playerOrientation }}
        />
        <Stack.Screen
          name="LivePlayer"
          component={LivePlayerScreen}
          options={{ animation: 'fade', orientation: playerOrientation }}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
};
