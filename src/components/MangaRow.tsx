import { memo, useCallback, useEffect, useState } from 'react';
import { FlatList, Image, Text, View } from 'react-native';
import { BookOpen, ChevronRight } from 'lucide-react-native';
import { Focusable } from '@/src/components/Focusable';
import { browseManga, type MangaItem } from '@/src/services/MangaService';
import { TV_FOCUS_BORDER_CLASSNAME, isTV } from '@/src/utils/tv';
import {
  getCardWidth,
  getHorizontalPadding,
  type DeviceKind,
} from '@/src/utils/responsive';
import {
  BORDER_COLOR,
  BRAND_COLOR,
  FONT,
  RADIUS,
  SPACE,
  SURFACE,
  TEXT_COLOR,
} from '@/src/theme/tokens';

interface MangaCardProps {
  item: MangaItem;
  width: number;
  onPress: (item: MangaItem) => void;
}

export const MangaPosterCard = memo(function MangaPosterCard({
  item,
  width,
  onPress,
}: MangaCardProps) {
  const height = Math.round(width * 1.48);
  const [failed, setFailed] = useState(false);

  return (
    <Focusable
      accessibilityLabel={`Read manga ${item.title}`}
      onPress={() => onPress(item)}
      className="rounded-xl"
      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
      style={{ width }}
    >
      {(focused) => (
        <View style={{ width, gap: 6 }}>
          <View
            style={{
              width,
              height,
              borderRadius: RADIUS.md,
              overflow: 'hidden',
              backgroundColor: SURFACE.low,
              borderWidth: isTV && focused ? 2 : 1,
              borderColor:
                isTV && focused ? BRAND_COLOR.primary : BORDER_COLOR.subtle,
            }}
          >
            {item.coverUrl && !failed ? (
              <Image
                source={{ uri: item.coverUrl }}
                resizeMode="cover"
                onError={() => setFailed(true)}
                style={{ width: '100%', height: '100%' }}
              />
            ) : (
              <View
                style={{
                  flex: 1,
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 10,
                  gap: 6,
                }}
              >
                <BookOpen size={24} color={TEXT_COLOR.tertiary} />
                <Text
                  numberOfLines={2}
                  style={{
                    color: TEXT_COLOR.tertiary,
                    fontFamily: FONT.body,
                    fontSize: 11,
                    textAlign: 'center',
                  }}
                >
                  {item.title}
                </Text>
              </View>
            )}
            <View
              style={{
                position: 'absolute',
                top: 6,
                left: 6,
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: RADIUS.sm,
                backgroundColor: 'rgba(10, 10, 14, 0.85)',
                borderWidth: 1,
                borderColor: 'rgba(229, 9, 20, 0.5)',
              }}
            >
              <Text
                style={{
                  color: TEXT_COLOR.primary,
                  fontFamily: FONT.bodySemiBold,
                  fontSize: 9,
                  letterSpacing: 0.4,
                  textTransform: 'uppercase',
                }}
              >
                Manga
              </Text>
            </View>
          </View>
          <Text
            numberOfLines={2}
            style={{
              color: TEXT_COLOR.primary,
              fontFamily: FONT.bodyMedium,
              fontSize: 12,
              lineHeight: 16,
            }}
          >
            {item.title}
          </Text>
        </View>
      )}
    </Focusable>
  );
});

interface MangaRowProps {
  deviceKind: DeviceKind;
  screenWidth: number;
  onSelectManga: (manga: MangaItem) => void;
  onViewAll: () => void;
}

/**
 * Editorial "Manga · Stories & Comics" shelf embedded on Home so users can jump
 * directly into popular manga or open the full Manga library & reader.
 */
export const MangaRow = memo(function MangaRow({
  deviceKind,
  screenWidth,
  onSelectManga,
  onViewAll,
}: MangaRowProps) {
  const padding = getHorizontalPadding(deviceKind);
  const cardWidth = getCardWidth(deviceKind, screenWidth);
  const [items, setItems] = useState<MangaItem[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const load = (attempt: number) => {
      browseManga({ category: 'popular', page: 1, limit: 12 }, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted && res.items.length > 0) {
            setItems(res.items);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted && attempt < 1) {
            retryTimer = setTimeout(() => load(attempt + 1), 2000);
          }
        });
    };
    load(0);
    return () => {
      controller.abort();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, []);

  const renderItem = useCallback(
    ({ item }: { item: MangaItem }) => (
      <MangaPosterCard item={item} width={cardWidth} onPress={onSelectManga} />
    ),
    [cardWidth, onSelectManga],
  );

  if (items.length === 0) return null;

  return (
    <View style={{ marginBottom: SPACE.xl, gap: SPACE.md }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: padding,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}>
          <View
            style={{
              width: 3,
              height: 16,
              borderRadius: RADIUS.pill,
              backgroundColor: BRAND_COLOR.primary,
            }}
          />
          <Text
            style={{
              color: TEXT_COLOR.primary,
              fontFamily: FONT.displayMedium,
              fontSize: 18,
            }}
          >
            Manga & Comics
          </Text>
        </View>
        <Focusable
          accessibilityLabel="See all Manga"
          hitSlop={8}
          onPress={onViewAll}
          className="rounded-md px-2 py-1"
          focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
            <Text
              style={{
                color: TEXT_COLOR.secondary,
                fontFamily: FONT.bodyMedium,
                fontSize: 13,
              }}
            >
              See all
            </Text>
            <ChevronRight size={15} color={TEXT_COLOR.secondary} />
          </View>
        </Focusable>
      </View>

      <FlatList
        horizontal
        data={items}
        keyExtractor={(item) => item.id}
        showsHorizontalScrollIndicator={false}
        initialNumToRender={4}
        maxToRenderPerBatch={4}
        windowSize={3}
        removeClippedSubviews
        contentContainerStyle={{ paddingHorizontal: padding, gap: 12 }}
        renderItem={renderItem}
      />
    </View>
  );
});
