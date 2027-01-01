import { memo } from 'react';
import { Pressable, Text, type ImageSourcePropType } from 'react-native';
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
  const logoSize = Math.min(32, Math.max(28, width - 36));

  return (
    <Pressable
      onPress={() => onPress(provider)}
      accessibilityRole="button"
      accessibilityLabel={`${provider.label}, studio filter${selected ? ', selected' : ''}`}
      accessibilityState={{ selected }}
      style={({ pressed }) => ({
        width,
        minHeight: 54,
        borderRadius: RADIUS.md,
        backgroundColor: selected
          ? pressed
            ? 'rgba(229,9,20,0.20)'
            : 'rgba(229,9,20,0.14)'
          : pressed
            ? SURFACE.high
            : SURFACE.low,
        borderWidth: 1,
        borderColor: selected
          ? BRAND_COLOR.primary
          : pressed
            ? BORDER_COLOR.strong
            : BORDER_COLOR.subtle,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: SPACE.sm + 2,
        paddingVertical: SPACE.sm,
        gap: SPACE.sm,
        opacity: pressed ? 0.92 : 1,
      })}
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

      <Text
        numberOfLines={2}
        style={{
          flex: 1,
          color: TEXT_COLOR.primary,
          fontFamily: selected ? FONT.bodySemiBold : FONT.bodyMedium,
          fontSize: 13,
          lineHeight: 16,
          letterSpacing: -0.1,
          includeFontPadding: false,
        }}
      >
        {provider.label}
      </Text>

      {selected ? <Check size={14} color={BRAND_COLOR.bright} /> : null}
    </Pressable>
  );
});
