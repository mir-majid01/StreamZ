import { useEffect, useState, type ReactNode } from 'react';
import {
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from 'react-native';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { usePrefersReducedMotion } from '@/src/components/streamz';
import {
  BRAND_COLOR,
  FONT,
  RADIUS,
  TEXT_COLOR,
} from '@/src/theme/tokens';
import { getLayoutSize, isTablet } from '@/src/utils/responsive';

export const FLOATING_TAB_BAR_HEIGHT = 60;
export const FLOATING_TAB_BAR_MARGIN = 10;
export const FLOATING_TAB_BAR_INNER_PADDING = 5;
/** Vertical space from screen bottom reserved on tab scroll views so items never sit behind the island. */
export const FLOATING_TAB_BAR_CLEARANCE = 90;

interface FloatingTabBarProps extends BottomTabBarProps {
  /** Optional contextual bar rendered directly above the floating island (e.g. active Watch Party). */
  accessoryAbove?: ReactNode;
}

/**
 * Shared floating pill-shaped island bottom navigation used across mobile and
 * tablet tab screens. Automatically clears gesture navigation / 3-button bars,
 * animates an active-tab capsule smoothly without overshoot, and hides while a
 * software keyboard is visible. Android TV keeps `TVSideNav` separately.
 */
export const FloatingTabBar = ({
  state,
  descriptors,
  navigation,
  insets,
  accessoryAbove,
}: FloatingTabBarProps) => {
  const { width, height } = useWindowDimensions();
  const layout = getLayoutSize(width, height);
  const tablet = isTablet(width, height);
  const reducedMotion = usePrefersReducedMotion();

  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [trackWidth, setTrackWidth] = useState(0);
  const keyboardOpacity = useSharedValue(1);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const setHidden = (hidden: boolean) => {
      setKeyboardVisible(hidden);
      keyboardOpacity.value = reducedMotion
        ? (hidden ? 0 : 1)
        : withTiming(hidden ? 0 : 1, {
            duration: 140,
            easing: Easing.out(Easing.cubic),
          });
    };
    const showSub = Keyboard.addListener(showEvent, () => setHidden(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setHidden(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [keyboardOpacity, reducedMotion]);

  const tabCount = Math.max(state.routes.length, 1);
  const slotWidth = trackWidth > 0 ? trackWidth / tabCount : 0;

  const activeIndex = useSharedValue(state.index);
  const slotWidthShared = useSharedValue(slotWidth);

  useEffect(() => {
    slotWidthShared.value = slotWidth;
  }, [slotWidth, slotWidthShared]);

  useEffect(() => {
    if (reducedMotion) {
      activeIndex.value = state.index;
    } else {
      activeIndex.value = withTiming(state.index, {
        duration: 220,
        easing: Easing.out(Easing.cubic),
      });
    }
  }, [state.index, reducedMotion, activeIndex]);

  const indicatorStyle = useAnimatedStyle(() => {
    const w = slotWidthShared.value;
    return {
      width: w,
      opacity: w > 0 ? 1 : 0,
      transform: [{ translateX: activeIndex.value * w }],
    };
  });

  // Hide the island while the IME is up by fading this same view rather than
  // returning null from the component. Unmounting it on `keyboardDidShow` tore
  // down the native island + Reanimated worklets in the middle of Search <->
  // Home transitions (with adjustResize also mutating window metrics), only to
  // remount the full tree when `keyboardDidHide` fired during the pop transition.
  const keyboardHideStyle = useAnimatedStyle(() => ({
    opacity: keyboardOpacity.value,
  }));

  const onTrackLayout = (e: LayoutChangeEvent) => {
    const nextWidth = e.nativeEvent.layout.width;
    if (nextWidth > 0 && nextWidth !== trackWidth) {
      setTrackWidth(nextWidth);
    }
  };

  const bottomPadding = Math.max(insets.bottom, 8) + FLOATING_TAB_BAR_MARGIN;
  const horizontalMargin = 18;
  const islandWidth = Math.min(
    Math.max(240, layout.width - horizontalMargin * 2),
    tablet ? 404 : 376,
  );

  return (
    <Animated.View
      pointerEvents={keyboardVisible ? 'none' : 'box-none'}
      accessibilityElementsHidden={keyboardVisible}
      importantForAccessibility={keyboardVisible ? 'no-hide-descendants' : 'auto'}
      style={[
        styles.overlayRoot,
        keyboardHideStyle,
        {
          paddingBottom: bottomPadding,
          paddingLeft: Math.max(insets.left, 0),
          paddingRight: Math.max(insets.right, 0),
        },
      ]}
    >
      {accessoryAbove ? (
        <View style={[styles.accessoryWrap, { width: islandWidth }]}>
          {accessoryAbove}
        </View>
      ) : null}

      <View
        accessibilityRole="tablist"
        style={[
          styles.island,
          {
            width: islandWidth,
            height: FLOATING_TAB_BAR_HEIGHT,
          },
        ]}
      >
        <View style={styles.track} onLayout={onTrackLayout}>
          <Animated.View
            pointerEvents="none"
            style={[styles.activeCapsule, indicatorStyle]}
          >
            <View style={styles.activeTopDash} />
          </Animated.View>

          {state.routes.map((route, index) => {
            const { options } = descriptors[route.key];
            const rawLabel =
              options.tabBarLabel !== undefined
                ? options.tabBarLabel
                : options.title !== undefined
                  ? options.title
                  : route.name;
            const label = typeof rawLabel === 'string' ? rawLabel : route.name;
            const isFocused = state.index === index;

            const onPress = () => {
              const event = navigation.emit({
                type: 'tabPress',
                target: route.key,
                canPreventDefault: true,
              });
              if (!isFocused && !event.defaultPrevented) {
                navigation.navigate(route.name, route.params);
              }
            };

            const onLongPress = () => {
              navigation.emit({
                type: 'tabLongPress',
                target: route.key,
              });
            };

            const iconColor = isFocused ? BRAND_COLOR.bright : TEXT_COLOR.tertiary;
            const renderedIcon = options.tabBarIcon?.({
              focused: isFocused,
              color: iconColor,
              size: 19,
            });

            return (
              <Pressable
                key={route.key}
                accessibilityRole="tab"
                accessibilityState={isFocused ? { selected: true } : {}}
                accessibilityLabel={options.tabBarAccessibilityLabel ?? label}
                testID={options.tabBarButtonTestID}
                onPress={onPress}
                onLongPress={onLongPress}
                style={({ pressed }) => [
                  styles.tabButton,
                  { opacity: pressed ? 0.76 : 1 },
                ]}
              >
                {renderedIcon}
                <Text
                  numberOfLines={1}
                  style={[
                    styles.tabLabel,
                    {
                      color: isFocused ? TEXT_COLOR.primary : TEXT_COLOR.tertiary,
                      fontFamily: isFocused ? FONT.bodySemiBold : FONT.bodyMedium,
                    },
                  ]}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  overlayRoot: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
  },
  accessoryWrap: {
    marginBottom: 8,
  },
  island: {
    borderRadius: RADIUS.pill,
    backgroundColor: '#0D0D11',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.09)',
    padding: FLOATING_TAB_BAR_INNER_PADDING,
    ...Platform.select({
      android: {
        elevation: 14,
      },
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.55,
        shadowRadius: 18,
      },
      default: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.5,
        shadowRadius: 16,
      },
    }),
  },
  track: {
    flex: 1,
    flexDirection: 'row',
    position: 'relative',
  },
  activeCapsule: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: RADIUS.pill,
    backgroundColor: 'rgba(229, 9, 20, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(229, 9, 20, 0.36)',
    alignItems: 'center',
  },
  activeTopDash: {
    width: 18,
    height: 2,
    borderRadius: RADIUS.pill,
    backgroundColor: BRAND_COLOR.primary,
    marginTop: 2,
  },
  tabButton: {
    flex: 1,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2.5,
    paddingHorizontal: 8,
  },
  tabLabel: {
    fontSize: 10.5,
    lineHeight: 13,
    letterSpacing: 0.1,
  },
});
