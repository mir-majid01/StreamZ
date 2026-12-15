import { Linking, Pressable, Text, View } from 'react-native';
import { ExternalLink, ChevronRight } from 'lucide-react-native';
import { getProviderById } from '@/src/config/streamingProviders';
import { formatAvailabilityLabel, isSafeHttpsUrl } from '@/src/services/providerDiscovery';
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
import type { ContentProviderLink } from '@/src/types';

export interface ProviderBadgeInfo {
  providerId: string;
  name: string;
  isSquareIcon?: boolean;
  logoUrl?: string;
}

/**
 * Subtle corner pill for `ContentCard` displaying the primary verified
 * streaming provider without competing with poster artwork.
 */
export const CardProviderBadge = ({ info }: { info: ProviderBadgeInfo }) => {
  const provider = getProviderById(info.providerId);
  const label = provider?.shortName ?? info.name;

  return (
    <View
      pointerEvents="none"
      accessibilityLabel={`Listed on ${label}`}
      style={{
        position: 'absolute',
        top: 6,
        left: 6,
        maxWidth: '82%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        backgroundColor: 'rgba(10,10,12,0.84)',
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.12)',
        borderRadius: RADIUS.sm,
        paddingHorizontal: 5,
        paddingVertical: 3,
      }}
    >
      {provider ? (
        <ProviderLogo
          name={provider.name}
          logoAsset={provider.logoAsset}
          logoUrl={info.logoUrl}
          isSquareIcon={provider.isSquareIcon}
          width={provider.isSquareIcon ? 12 : 30}
          height={12}
          borderRadius={3}
        />
      ) : (
        <Text
          numberOfLines={1}
          style={{
            color: TEXT_COLOR.primary,
            fontFamily: FONT.bodySemiBold,
            fontSize: 9,
            letterSpacing: 0.2,
          }}
        >
          {label}
        </Text>
      )}
    </View>
  );
};

interface TitleProvidersSectionProps {
  providers: readonly ContentProviderLink[];
  regionLabel?: string;
  onOpenProvider: (providerId: string) => void;
}

/**
 * Verified watch-provider section rendered on `DetailScreen`.
 * Explicitly distinguishes external platform listings from in-app StreamZ
 * streams and unverified associations.
 */
export const TitleProvidersSection = ({
  providers,
  regionLabel,
  onOpenProvider,
}: TitleProvidersSectionProps) => {
  const verified = providers.filter((p) => p.verified);
  if (verified.length === 0) return null;

  return (
    <View
      style={{
        marginTop: SPACE.xs,
        padding: SPACE.md,
        borderRadius: RADIUS.md,
        backgroundColor: SURFACE.low,
        borderWidth: 1,
        borderColor: BORDER_COLOR.subtle,
        gap: SPACE.sm,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: SPACE.sm,
        }}
      >
        <Text
          style={{
            color: TEXT_COLOR.primary,
            fontFamily: FONT.bodySemiBold,
            fontSize: 13,
            letterSpacing: 0.2,
          }}
        >
          Available on
        </Text>
        <Text
          style={{
            color: TEXT_COLOR.tertiary,
            fontFamily: FONT.body,
            fontSize: 11,
          }}
        >
          {regionLabel ? `${regionLabel} · External listings` : 'External platform listings'}
        </Text>
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm }}>
        {verified.map((link) => {
          const reg = getProviderById(link.providerId);
          const displayName = reg?.name ?? link.tmdbProviderName ?? link.providerId;
          const availabilityText = formatAvailabilityLabel(link.availability, link.verified);
          const canOpenInApp = Boolean(reg);
          const externalHref = link.externalUrl ?? reg?.externalUrl;

          return (
            <Pressable
              key={link.providerId}
              accessibilityRole="button"
              accessibilityLabel={`${displayName} — ${availabilityText}`}
              onPress={() => {
                if (canOpenInApp && reg) {
                  onOpenProvider(reg.id);
                } else if (isSafeHttpsUrl(externalHref)) {
                  void Linking.openURL(externalHref).catch(() => {});
                }
              }}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: SPACE.sm,
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: RADIUS.sm,
                backgroundColor: SURFACE.mid,
                borderWidth: 1,
                borderColor: pressed ? BRAND_COLOR.primary : BORDER_COLOR.strong,
                opacity: pressed ? 0.8 : 1,
              })}
            >
              <ProviderLogo
                name={displayName}
                logoAsset={reg?.logoAsset}
                logoUrl={link.logoUrl}
                isSquareIcon={reg?.isSquareIcon ?? true}
                width={reg && !reg.isSquareIcon ? 42 : 22}
                height={20}
                borderRadius={4}
              />
              <View>
                <Text
                  numberOfLines={1}
                  style={{
                    color: TEXT_COLOR.primary,
                    fontFamily: FONT.bodyMedium,
                    fontSize: 12,
                  }}
                >
                  {reg?.shortName ?? displayName}
                </Text>
                <Text
                  numberOfLines={1}
                  style={{
                    color:
                      link.availability === 'in_app'
                        ? BRAND_COLOR.bright
                        : TEXT_COLOR.tertiary,
                    fontFamily: FONT.body,
                    fontSize: 10,
                  }}
                >
                  {availabilityText}
                </Text>
              </View>
              {canOpenInApp ? (
                <ChevronRight size={13} color={TEXT_COLOR.tertiary} />
              ) : isSafeHttpsUrl(externalHref) ? (
                <ExternalLink size={12} color={TEXT_COLOR.tertiary} />
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
};
