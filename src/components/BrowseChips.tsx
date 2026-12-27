import { memo, useMemo } from 'react';
import { Text as RNText } from 'react-native';
import { BookOpen, Globe } from 'lucide-react-native';
import { ScrollView } from '@/components/ui/scroll-view';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { Icon } from '@/components/ui/icon';
import { Focusable } from '@/src/components/Focusable';
import { buildBrowseChips } from '@/src/config/homeFeed';
import { getRegionName, useCatalogRegion } from '@/src/hooks/useCatalogRegion';
import type { CategoryQuery } from '@/src/services/categories';
import { FONT, RADIUS, TEXT_COLOR } from '@/src/theme/tokens';
import type { DeviceKind } from '@/src/utils/responsive';
import { getHorizontalPadding } from '@/src/utils/responsive';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface BrowseChipsProps {
  deviceKind: DeviceKind;
  onSelect: (title: string, query: CategoryQuery) => void;
  onRegionPress: () => void;
  onMangaPress?: () => void;
}

const CHIP_STYLE = {
  minHeight: 36,
  borderRadius: RADIUS.pill,
  paddingHorizontal: 14,
  paddingVertical: 7,
  justifyContent: 'center' as const,
  alignItems: 'center' as const,
};

const CHIP_TEXT_BASE = {
  color: TEXT_COLOR.primary,
  fontSize: 13,
  includeFontPadding: false,
};

export const BrowseChips = memo(function BrowseChips({
  deviceKind,
  onSelect,
  onRegionPress,
  onMangaPress,
}: BrowseChipsProps) {
  const padding = getHorizontalPadding(deviceKind);
  const { region } = useCatalogRegion();
  const chips = useMemo(() => buildBrowseChips(region), [region]);

  return (
    <Box className="mb-4">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: padding,
          gap: 8,
          flexDirection: 'row',
          alignItems: 'center',
        }}
      >
        <Focusable
          onPress={onRegionPress}
          className="border border-primary/40 bg-primary/20"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          style={CHIP_STYLE}
        >
          <HStack space="xs" className="items-center">
            <Icon as={Globe} size="sm" className="text-primary" />
            <RNText
              numberOfLines={1}
              style={[CHIP_TEXT_BASE, { fontFamily: FONT.bodySemiBold }]}
            >
              {getRegionName(region)}
            </RNText>
          </HStack>
        </Focusable>
        {onMangaPress ? (
          <Focusable
            onPress={onMangaPress}
            className="border border-primary/40 bg-card"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            style={CHIP_STYLE}
          >
            <HStack space="xs" className="items-center">
              <Icon as={BookOpen} size="sm" className="text-primary" />
              <RNText
                numberOfLines={1}
                style={[CHIP_TEXT_BASE, { fontFamily: FONT.bodySemiBold }]}
              >
                Manga
              </RNText>
            </HStack>
          </Focusable>
        ) : null}
        {chips.map((chip) => (
          <Focusable
            key={chip.label}
            onPress={() => onSelect(chip.label, chip.query)}
            className="border border-border bg-card"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            style={CHIP_STYLE}
          >
            <RNText
              numberOfLines={1}
              style={[CHIP_TEXT_BASE, { fontFamily: FONT.bodyMedium }]}
            >
              {chip.label}
            </RNText>
          </Focusable>
        ))}
      </ScrollView>
    </Box>
  );
});
