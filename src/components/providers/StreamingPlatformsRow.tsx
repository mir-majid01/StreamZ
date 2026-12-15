import { FlatList, Pressable, Text, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import {
  ACTIVE_STREAMING_PROVIDERS,
  type StreamingProvider,
} from '@/src/config/streamingProviders';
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

interface StreamingPlatformsRowProps {
  deviceKind: DeviceKind;
  onSelectProvider: (provider: StreamingProvider) => void;
  onViewAll: () => void;
}

/**
 * Home-screen horizontal discovery rail placed directly beneath the Hero
 * carousel and above Genres.
 */
export const StreamingPlatformsRow = ({
  deviceKind,
  onSelectProvider,
  onViewAll,
}: StreamingPlatformsRowProps) => {
  const padding = getHorizontalPadding(deviceKind);
  const isTv = deviceKind === 'tv';
  const cardWidth = isTv ? 156 : 124;
  const cardHeight = isTv ? 78 : 66;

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

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="View all streaming platforms"
          hitSlop={10}
          onPress={onViewAll}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 2,
            paddingVertical: 4,
            opacity: pressed ? 0.65 : 1,
          })}
        >
          <Text
            style={{
              color: TEXT_COLOR.secondary,
              fontFamily: FONT.bodyMedium,
              fontSize: 13,
            }}
          >
            View All
          </Text>
          <ChevronRight size={15} color={TEXT_COLOR.secondary} />
        </Pressable>
      </View>

      <FlatList
        horizontal
        data={ACTIVE_STREAMING_PROVIDERS}
        keyExtractor={(item) => item.id}
        showsHorizontalScrollIndicator={false}
        initialNumToRender={6}
        windowSize={5}
        contentContainerStyle={{
          paddingHorizontal: padding,
          gap: 10,
        }}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.name}, ${item.categoryLabel}`}
            onPress={() => onSelectProvider(item)}
            style={({ pressed }) => ({
              width: cardWidth,
              height: cardHeight,
              borderRadius: RADIUS.md,
              backgroundColor: pressed ? SURFACE.high : SURFACE.low,
              borderWidth: 1,
              borderColor: pressed ? BRAND_COLOR.primary : BORDER_COLOR.subtle,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 14,
              paddingVertical: 10,
              transform: [{ scale: pressed ? 0.97 : 1 }],
            })}
          >
            <ProviderLogo
              name={item.name}
              logoAsset={item.logoAsset}
              isSquareIcon={item.isSquareIcon}
              width={cardWidth - 28}
              height={item.isSquareIcon ? cardHeight - 24 : cardHeight - 28}
              borderRadius={8}
            />
          </Pressable>
        )}
      />
    </View>
  );
};
