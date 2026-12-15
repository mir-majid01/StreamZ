import { useState } from 'react';
import { Image, Text, View, type ImageSourcePropType, type StyleProp, type ViewStyle } from 'react-native';
import { FONT, SURFACE, TEXT_COLOR } from '@/src/theme/tokens';

interface ProviderLogoProps {
  name: string;
  logoAsset?: ImageSourcePropType;
  logoUrl?: string;
  isSquareIcon?: boolean;
  width: number;
  height: number;
  borderRadius?: number;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}

const initialsFor = (name: string): string => {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
};

/**
 * Renders authentic provider logo artwork with strict aspect preservation
 * (`resizeMode="contain"`). Falls back cleanly from local bundled PNG ->
 * remote TMDB logo URL -> styled monogram if neither loads.
 *
 * Failure tracking is keyed to the attempted source rather than a boolean so
 * recycled list cards never inherit a prior item's error state.
 */
export const ProviderLogo = ({
  name,
  logoAsset,
  logoUrl,
  isSquareIcon = false,
  width,
  height,
  borderRadius = 8,
  style,
  accessibilityLabel,
}: ProviderLogoProps) => {
  const [failedLocal, setFailedLocal] = useState<ImageSourcePropType | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const canUseLocal = Boolean(logoAsset && failedLocal !== logoAsset);
  const canUseRemote = Boolean(logoUrl && failedUrl !== logoUrl);

  const imageW = isSquareIcon ? Math.min(width, height) : width;
  const imageH = isSquareIcon ? Math.min(width, height) : height;

  if (!canUseLocal && !canUseRemote) {
    return (
      <View
        accessibilityLabel={accessibilityLabel ?? `${name} logo`}
        style={[
          {
            width: imageW,
            height: imageH,
            borderRadius,
            backgroundColor: SURFACE.high,
            alignItems: 'center',
            justifyContent: 'center',
          },
          style,
        ]}
      >
        <Text
          numberOfLines={1}
          style={{
            color: TEXT_COLOR.secondary,
            fontFamily: FONT.bodySemiBold,
            fontSize: Math.max(10, Math.min(18, Math.round(imageH * 0.42))),
            letterSpacing: 0.5,
          }}
        >
          {initialsFor(name)}
        </Text>
      </View>
    );
  }

  return (
    <View
      style={[
        {
          width: imageW,
          height: imageH,
          alignItems: 'center',
          justifyContent: 'center',
        },
        style,
      ]}
    >
      <Image
        source={canUseLocal ? logoAsset! : { uri: logoUrl! }}
        accessibilityLabel={accessibilityLabel ?? `${name} logo`}
        resizeMode="contain"
        onError={() => {
          if (canUseLocal && logoAsset) {
            setFailedLocal(logoAsset);
          } else if (logoUrl) {
            setFailedUrl(logoUrl);
          }
        }}
        style={{
          width: imageW,
          height: imageH,
          borderRadius: isSquareIcon ? Math.min(borderRadius, Math.round(imageH * 0.22)) : 0,
        }}
      />
    </View>
  );
};
