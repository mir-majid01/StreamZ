import { Pressable, Text, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import type { StreamingProvider } from '@/src/config/streamingProviders';
import { formatProviderCount } from '@/src/services/providerDiscovery';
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

interface ProviderCardProps {
  provider: StreamingProvider;
  tmdbLogoUrl?: string;
  contentCount?: number | null;
  width: number;
  onPress: (provider: StreamingProvider) => void;
}

/**
 * Directory card rendered in the responsive two-column grid on
 * `ExplorePlatformsScreen`. Uses a restrained dark editorial surface so each
 * official brand mark stands out naturally without flashy neon borders.
 */
export const ProviderCard = ({
  provider,
  tmdbLogoUrl,
  contentCount,
  width,
  onPress,
}: ProviderCardProps) => {
  const countLabel = formatProviderCount(contentCount);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${provider.name}, ${provider.categoryLabel}${
        countLabel ? `, ${countLabel}` : ''
      }`}
      onPress={() => onPress(provider)}
      style={({ pressed }) => ({
        width,
        borderRadius: RADIUS.lg,
        backgroundColor: pressed ? SURFACE.high : SURFACE.low,
        borderWidth: 1,
        borderColor: pressed ? BRAND_COLOR.primary : BORDER_COLOR.subtle,
        padding: SPACE.md,
        gap: SPACE.md,
        transform: [{ scale: pressed ? 0.985 : 1 }],
      })}
    >
      <View
        style={{
          height: 64,
          borderRadius: RADIUS.md,
          backgroundColor: SURFACE.mid,
          borderWidth: 1,
          borderColor: BORDER_COLOR.subtle,
          alignItems: 'center',
          justifyContent: 'center',
          paddingHorizontal: 14,
          paddingVertical: 12,
        }}
      >
        <ProviderLogo
          name={provider.name}
          logoAsset={provider.logoAsset}
          logoUrl={tmdbLogoUrl}
          isSquareIcon={provider.isSquareIcon}
          width={Math.max(60, width - 56)}
          height={provider.isSquareIcon ? 40 : 34}
          borderRadius={8}
        />
      </View>

      <View style={{ gap: 3 }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: SPACE.xs,
          }}
        >
          <Text
            numberOfLines={2}
            style={{
              flex: 1,
              color: TEXT_COLOR.primary,
              fontFamily: FONT.bodySemiBold,
              fontSize: 14,
              letterSpacing: -0.1,
            }}
          >
            {provider.name}
          </Text>
          <ChevronRight size={15} color={TEXT_COLOR.tertiary} />
        </View>

        <Text
          numberOfLines={1}
          style={{
            color: TEXT_COLOR.secondary,
            fontFamily: FONT.body,
            fontSize: 12,
          }}
        >
          {provider.categoryLabel}
        </Text>

        {countLabel ? (
          <Text
            numberOfLines={1}
            style={{
              color: TEXT_COLOR.tertiary,
              fontFamily: FONT.bodyMedium,
              fontSize: 11,
              marginTop: 2,
            }}
          >
            {countLabel}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
};
