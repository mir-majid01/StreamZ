import { memo } from 'react';
import { Text, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import type { StreamingProvider } from '@/src/config/streamingProviders';
import { Focusable } from '@/src/components/Focusable';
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
import { TV_FOCUS_BORDER_CLASSNAME, isTV } from '@/src/utils/tv';

interface ProviderCardProps {
  provider: StreamingProvider;
  tmdbLogoUrl?: string;
  contentCount?: number | null;
  width: number;
  hasTVPreferredFocus?: boolean;
  onPress: (provider: StreamingProvider) => void;
}

/**
 * Directory card rendered in the responsive two-column grid on
 * `ExplorePlatformsScreen`. Enforces uniform card height, authentic aspect
 * ratios, category badges, and Android TV D-pad focus rings.
 */
export const ProviderCard = memo(function ProviderCard({
  provider,
  tmdbLogoUrl,
  contentCount,
  width,
  hasTVPreferredFocus,
  onPress,
}: ProviderCardProps) {
  const countLabel = formatProviderCount(contentCount);
  const isMusic = provider.category === 'music';

  return (
    <Focusable
      accessibilityLabel={`${provider.name}, ${provider.categoryLabel}${
        countLabel ? `, ${countLabel}` : ''
      }`}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onPress={() => onPress(provider)}
      className="rounded-2xl"
      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
      style={{ width }}
    >
      {(focused) => (
        <View
          style={{
            width,
            minHeight: 152,
            borderRadius: RADIUS.lg,
            backgroundColor: isTV && focused ? SURFACE.high : SURFACE.low,
            borderWidth: isTV && focused ? 2 : 1,
            borderColor: isTV && focused ? BRAND_COLOR.primary : BORDER_COLOR.subtle,
            padding: SPACE.md,
            justifyContent: 'space-between',
            gap: SPACE.md,
          }}
        >
          <View
            style={{
              height: 66,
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

          <View style={{ gap: 4 }}>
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
                  lineHeight: 18,
                  letterSpacing: -0.1,
                }}
              >
                {provider.name}
              </Text>
              <ChevronRight
                size={15}
                color={focused ? TEXT_COLOR.primary : TEXT_COLOR.tertiary}
              />
            </View>

            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: SPACE.xs,
              }}
            >
              <Text
                numberOfLines={1}
                style={{
                  color: isMusic ? BRAND_COLOR.bright : TEXT_COLOR.secondary,
                  fontFamily: isMusic ? FONT.bodyMedium : FONT.body,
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
                  }}
                >
                  {countLabel}
                </Text>
              ) : null}
            </View>
          </View>
        </View>
      )}
    </Focusable>
  );
});
