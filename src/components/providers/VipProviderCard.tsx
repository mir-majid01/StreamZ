import { memo } from 'react';
import { Pressable, Text, View, type ImageSourcePropType } from 'react-native';
import { Check } from 'lucide-react-native';
import type { AdultCategory } from '@/src/services/AdultCatalogService';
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

export interface VipProviderCardProps {
  provider: AdultCategory;
  selected: boolean;
  width: number;
  /** Optional verified & authorized official local logo asset. */
  logoAsset?: ImageSourcePropType;
  /** Optional verified & authorized official HTTPS logo URL. */
  logoUrl?: string;
  onPress: (provider: AdultCategory) => void;
}

/**
 * Compact studio/provider filter card for the VIP Filters & Sort directory.
 * Mirrors `ProviderCard`'s visual grammar using StreamZ design tokens and
 * `ProviderLogo` (which falls back honestly to a monogram when no verified
 * official logo asset is supplied). Never displays invented counts, ratings,
 * or availability claims.
 */
export const VipProviderCard = memo(function VipProviderCard({
  provider,
  selected,
  width,
  logoAsset,
  logoUrl,
  onPress,
}: VipProviderCardProps) {
  const logoSize = Math.min(36, Math.max(28, width - 36));

  return (
    <Pressable
      onPress={() => onPress(provider)}
      accessibilityRole="button"
      accessibilityLabel={`${provider.label}, studio filter${selected ? ', selected' : ''}`}
      accessibilityState={{ selected }}
      style={({ pressed }) => ({
        width,
        minHeight: 108,
        borderRadius: RADIUS.md,
        backgroundColor: selected
          ? pressed
            ? 'rgba(229,9,20,0.18)'
            : 'rgba(229,9,20,0.12)'
          : pressed
            ? SURFACE.high
            : SURFACE.low,
        borderWidth: 1,
        borderColor: selected
          ? BRAND_COLOR.primary
          : pressed
            ? BORDER_COLOR.strong
            : BORDER_COLOR.subtle,
        padding: SPACE.sm + 2,
        justifyContent: 'space-between',
        gap: SPACE.sm,
        opacity: pressed ? 0.92 : 1,
      })}
    >
      <View
        style={{
          height: 46,
          borderRadius: RADIUS.sm,
          backgroundColor: selected ? 'rgba(229,9,20,0.10)' : SURFACE.mid,
          borderWidth: 1,
          borderColor: selected ? 'rgba(229,9,20,0.35)' : BORDER_COLOR.subtle,
          alignItems: 'center',
          justifyContent: 'center',
          paddingHorizontal: SPACE.sm,
        }}
      >
        <ProviderLogo
          name={provider.label}
          logoAsset={logoAsset}
          logoUrl={logoUrl}
          isSquareIcon
          width={logoSize}
          height={logoSize}
          borderRadius={8}
        />
      </View>

      <View style={{ gap: 3 }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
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
              fontSize: 13,
              lineHeight: 16,
              letterSpacing: -0.1,
              includeFontPadding: false,
            }}
          >
            {provider.label}
          </Text>
          {selected ? (
            <Check size={13} color={BRAND_COLOR.bright} />
          ) : null}
        </View>

        <Text
          numberOfLines={1}
          style={{
            color: selected ? BRAND_COLOR.bright : TEXT_COLOR.tertiary,
            fontFamily: selected ? FONT.bodyMedium : FONT.body,
            fontSize: 11,
            includeFontPadding: false,
          }}
        >
          {selected ? 'Active filter' : 'Studio filter'}
        </Text>
      </View>
    </Pressable>
  );
});
