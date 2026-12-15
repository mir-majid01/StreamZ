import { Linking, Text, View } from 'react-native';
import { ExternalLink, ChevronRight } from 'lucide-react-native';
import { Focusable } from '@/src/components/Focusable';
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
import { TV_FOCUS_BORDER_CLASSNAME, isTV } from '@/src/utils/tv';
import type { ContentProviderLink } from '@/src/types';

export interface ProviderBadgeInfo {
  providerId: string;
  name: string;
  isSquareIcon?: boolean;
  logoUrl?: string;
  extraCount?: number;
}

/**
 * Subtle corner pill for `ContentCard` displaying the primary verified
 * streaming provider without competing with poster artwork.
 */
export const CardProviderBadge = ({ info }: { info: ProviderBadgeInfo }) => {
  const provider = getProviderById(info.providerId);
  const label = provider?.shortName ?? info.name;
  const extraLabel =
    info.extraCount && info.extraCount > 0 ? `+${info.extraCount}` : null;

  return (
    <View
      pointerEvents="none"
      accessibilityLabel={`Listed on ${label}${
        extraLabel ? ` and ${info.extraCount} more` : ''
      }`}
      style={{
        position: 'absolute',
        top: 6,
        left: 6,
        maxWidth: '84%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        backgroundColor: 'rgba(8,8,10,0.88)',
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.16)',
        borderRadius: RADIUS.sm,
        paddingHorizontal: 6,
        paddingVertical: 3.5,
      }}
    >
      {provider || isSafeHttpsUrl(info.logoUrl) ? (
        <ProviderLogo
          name={provider?.name ?? info.name}
          logoAsset={provider?.logoAsset}
          logoUrl={info.logoUrl}
          isSquareIcon={provider?.isSquareIcon ?? true}
          width={provider && !provider.isSquareIcon ? 32 : 13}
          height={13}
          borderRadius={3}
        />
      ) : (
        <Text
          numberOfLines={1}
          style={{
            color: TEXT_COLOR.primary,
            fontFamily: FONT.bodySemiBold,
            fontSize: 9.5,
            letterSpacing: 0.2,
          }}
        >
          {label}
        </Text>
      )}
      {extraLabel ? (
        <Text
          numberOfLines={1}
          style={{
            color: TEXT_COLOR.secondary,
            fontFamily: FONT.bodySemiBold,
            fontSize: 9,
            letterSpacing: 0.1,
          }}
        >
          {extraLabel}
        </Text>
      ) : null}
    </View>
  );
};

interface TitleProvidersSectionProps {
  providers: readonly ContentProviderLink[];
  regionLabel?: string;
  onOpenProvider: (providerId: string) => void;
}

/**
 * Verified watch-provider section rendered on `DetailScreen` / `DetailScreenTV`.
 * Explicitly distinguishes external platform listings from in-app StreamZ
 * streams and unverified associations, and never implies StreamZ hosts external services.
 */
export const TitleProvidersSection = ({
  providers,
  regionLabel,
  onOpenProvider,
}: TitleProvidersSectionProps) => {
  const verified = providers.filter((p) => p.verified);
  if (verified.length === 0) return null;
  const hasExternalOnly = verified.every((p) => p.availability !== 'in_app');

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
          Where to Watch
        </Text>
        <Text
          style={{
            color: TEXT_COLOR.tertiary,
            fontFamily: FONT.body,
            fontSize: 11,
          }}
        >
          {regionLabel ? `${regionLabel} · Verified external` : 'Verified external'}
        </Text>
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm }}>
        {verified.map((link) => {
          const reg = getProviderById(link.providerId);
          const displayName = reg?.name ?? link.tmdbProviderName ?? link.providerId;
          const availabilityText = formatAvailabilityLabel(link.availability, link.verified);
          const canOpenInApp = Boolean(reg);
          const externalHref = link.externalUrl ?? reg?.externalUrl;
          const isInApp = link.verified && link.availability === 'in_app';
          const statusDotColor = !link.verified
            ? TEXT_COLOR.tertiary
            : isInApp
              ? BRAND_COLOR.bright
              : '#94A3B8';

          return (
            <Focusable
              key={link.providerId}
              accessibilityLabel={`${displayName} — ${availabilityText}`}
              onPress={() => {
                if (canOpenInApp && reg) {
                  onOpenProvider(reg.id);
                } else if (isSafeHttpsUrl(externalHref)) {
                  void Linking.openURL(externalHref).catch(() => {});
                }
              }}
              className="rounded-lg"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              {(focused) => (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: SPACE.sm,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: RADIUS.sm,
                    backgroundColor: isTV && focused ? SURFACE.high : SURFACE.mid,
                    borderWidth: isTV && focused ? 2 : 1,
                    borderColor:
                      isTV && focused ? BRAND_COLOR.primary : BORDER_COLOR.strong,
                  }}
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
                  <View style={{ gap: 1 }}>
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
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <View
                        style={{
                          width: 5,
                          height: 5,
                          borderRadius: 99,
                          backgroundColor: statusDotColor,
                        }}
                      />
                      <Text
                        numberOfLines={1}
                        style={{
                          color: isInApp ? BRAND_COLOR.bright : TEXT_COLOR.tertiary,
                          fontFamily: FONT.body,
                          fontSize: 10,
                        }}
                      >
                        {availabilityText}
                      </Text>
                    </View>
                  </View>
                  {canOpenInApp ? (
                    <ChevronRight size={13} color={TEXT_COLOR.tertiary} />
                  ) : isSafeHttpsUrl(externalHref) ? (
                    <ExternalLink size={12} color={TEXT_COLOR.tertiary} />
                  ) : null}
                </View>
              )}
            </Focusable>
          );
        })}
      </View>

      {hasExternalOnly ? (
        <Text
          style={{
            color: TEXT_COLOR.tertiary,
            fontFamily: FONT.body,
            fontSize: 10.5,
            lineHeight: 15,
          }}
        >
          Platform badges indicate external catalogue availability via TMDB and do not
          imply direct hosting inside StreamZ.
        </Text>
      ) : null}
    </View>
  );
};
