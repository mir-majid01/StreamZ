import { memo, useCallback } from 'react';
import { FlatList, Text, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import {
  ACTIVE_STREAMING_PROVIDERS,
  type StreamingProvider,
} from '@/src/config/streamingProviders';
import { Focusable } from '@/src/components/Focusable';
import { ProviderLogo } from './ProviderLogo';
import {
  BORDER_COLOR,
  BRAND_COLOR,
  FONT,
  RADIUS,
  SPACE,
  SURFACE,
  TEXT_COLOR,
} from '@/src/theme/tokens';
import { getHorizontalPadding, type DeviceKind } from '@/src/utils/responsive';
import { TV_FOCUS_BORDER_CLASSNAME, isTV } from '@/src/utils/tv';

interface StreamingPlatformsRowProps {
  deviceKind: DeviceKind;
  onSelectProvider: (provider: StreamingProvider) => void;
  onViewAll: () => void;
}

const shortCategoryTag = (provider: StreamingProvider): string => {
  if (provider.category === 'music') return 'Music';
  if (provider.category === 'regional') return 'Regional';
  return provider.subCategory === 'indian' ? 'India' : 'OTT';
};

/**
 * Home-screen horizontal discovery rail placed directly beneath the Hero
 * carousel and above Genres. Pairs restrained dark OTT surfaces with official
 * logos, concise platform names, and TV D-pad focus support.
 */
const PLATFORM_GAP = 10;

export const StreamingPlatformsRow = memo(function StreamingPlatformsRow({
  deviceKind,
  onSelectProvider,
  onViewAll,
}: StreamingPlatformsRowProps) {
  const padding = getHorizontalPadding(deviceKind);
  const isTv = deviceKind === 'tv';
  const cardWidth = isTv ? 168 : 136;
  const cardHeight = isTv ? 98 : 84;
  const logoHeight = isTv ? 40 : 32;

  const keyExtractor = useCallback((item: StreamingProvider) => item.id, []);

  const getItemLayout = useCallback(
    (_data: ArrayLike<StreamingProvider> | null | undefined, index: number) => ({
      length: cardWidth + PLATFORM_GAP,
      offset: (cardWidth + PLATFORM_GAP) * index,
      index,
    }),
    [cardWidth],
  );

  const renderItem = useCallback(
    ({ item }: { item: StreamingProvider }) => {
      const isMusic = item.category === 'music';
      return (
        <Focusable
          accessibilityLabel={`${item.name}, ${item.categoryLabel}`}
          onPress={() => onSelectProvider(item)}
          className="rounded-xl"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          style={{
            width: cardWidth,
            height: cardHeight,
            borderRadius: RADIUS.md,
            overflow: 'hidden',
          }}
        >
          {(focused) => (
            <View
              style={{
                flex: 1,
                borderRadius: RADIUS.md,
                backgroundColor: isTV && focused ? SURFACE.high : SURFACE.low,
                borderWidth: isTV && focused ? 2 : 1,
                borderColor:
                  isTV && focused ? BRAND_COLOR.primary : BORDER_COLOR.subtle,
                justifyContent: 'space-between',
                paddingHorizontal: 10,
                paddingTop: 10,
                paddingBottom: 8,
              }}
            >
              <View
                style={{
                  flex: 1,
                  borderRadius: RADIUS.sm,
                  backgroundColor: SURFACE.mid,
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                }}
              >
                <ProviderLogo
                  name={item.name}
                  logoAsset={item.logoAsset}
                  isSquareIcon={item.isSquareIcon}
                  width={cardWidth - 38}
                  height={item.isSquareIcon ? logoHeight - 2 : logoHeight - 4}
                  borderRadius={7}
                />
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 4,
                  marginTop: 6,
                  paddingHorizontal: 2,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    color: TEXT_COLOR.primary,
                    fontFamily: FONT.bodyMedium,
                    fontSize: isTv ? 12 : 11,
                    letterSpacing: -0.1,
                  }}
                >
                  {item.shortName}
                </Text>
                <Text
                  numberOfLines={1}
                  style={{
                    color: isMusic ? BRAND_COLOR.bright : TEXT_COLOR.tertiary,
                    fontFamily: FONT.bodySemiBold,
                    fontSize: 9.5,
                    letterSpacing: 0.2,
                  }}
                >
                  {shortCategoryTag(item)}
                </Text>
              </View>
            </View>
          )}
        </Focusable>
      );
    },
    [cardWidth, cardHeight, logoHeight, isTv, onSelectProvider],
  );

  return (
    <View style={{ marginBottom: isTv ? SPACE.xxxl : SPACE.xxl }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: padding,
          marginBottom: SPACE.md,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}>
          <View
            style={{
              width: 3,
              height: 18,
              borderRadius: RADIUS.pill,
              backgroundColor: BRAND_COLOR.primary,
            }}
          />
          <Text
            accessibilityRole="header"
            style={{
              color: TEXT_COLOR.primary,
              fontFamily: FONT.displayMedium,
              fontSize: isTv ? 22 : 18,
              letterSpacing: -0.2,
            }}
          >
            Streaming Platforms
          </Text>
        </View>

        <Focusable
          accessibilityLabel="View all streaming platforms"
          hitSlop={10}
          onPress={onViewAll}
          className="rounded-full px-2 py-1"
          focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
        >
          {(focused) => (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 2,
              }}
            >
              <Text
                style={{
                  color: focused ? TEXT_COLOR.primary : TEXT_COLOR.secondary,
                  fontFamily: FONT.bodyMedium,
                  fontSize: 13,
                }}
              >
                View All
              </Text>
              <ChevronRight
                size={15}
                color={focused ? TEXT_COLOR.primary : TEXT_COLOR.secondary}
              />
            </View>
          )}
        </Focusable>
      </View>

      <FlatList
        horizontal
        data={ACTIVE_STREAMING_PROVIDERS}
        keyExtractor={keyExtractor}
        getItemLayout={getItemLayout}
        showsHorizontalScrollIndicator={false}
        initialNumToRender={5}
        maxToRenderPerBatch={4}
        windowSize={3}
        updateCellsBatchingPeriod={40}
        removeClippedSubviews
        contentContainerStyle={{
          paddingHorizontal: padding,
          gap: PLATFORM_GAP,
        }}
        renderItem={renderItem}
      />
    </View>
  );
});
