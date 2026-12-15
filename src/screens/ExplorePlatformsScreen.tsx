import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, RefreshCw, Search, X } from 'lucide-react-native';
import { Focusable } from '@/src/components/Focusable';
import {
  ACTIVE_STREAMING_PROVIDERS,
  PROVIDER_FILTER_OPTIONS,
  type ProviderFilterCategory,
  type StreamingProvider,
} from '@/src/config/streamingProviders';
import { ProviderCard } from '@/src/components/providers/ProviderCard';
import { StreamZEmptyState } from '@/src/components/streamz';
import { useWatchProviders } from '@/src/hooks/useWatchProviders';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { filterProviders } from '@/src/services/providerDiscovery';
import { getHorizontalPadding, getLayoutSize } from '@/src/utils/responsive';
import { TV_FOCUS_BORDER_CLASSNAME, isTV } from '@/src/utils/tv';
import {
  BORDER_COLOR,
  BRAND_COLOR,
  FONT,
  HEADER,
  RADIUS,
  SPACE,
  SURFACE,
  TEXT_COLOR,
} from '@/src/theme/tokens';
import type { RootStackScreenProps } from '@/src/navigation/types';

export const ExplorePlatformsScreen = ({
  navigation,
}: RootStackScreenProps<'ExplorePlatforms'>) => {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const deviceKind = useDeviceKind();
  const layout = getLayoutSize(width, height);
  const padding = getHorizontalPadding(deviceKind);
  const { loading, error, resolve, retry } = useWatchProviders();

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ProviderFilterCategory>('all');

  const filtered = useMemo(
    () => filterProviders(ACTIVE_STREAMING_PROVIDERS, { query, category }),
    [query, category],
  );

  const columns = deviceKind === 'tv' ? 4 : deviceKind === 'tablet' ? 3 : 2;
  const gap = 12;
  const cardWidth = Math.floor(
    (layout.width - padding * 2 - gap * (columns - 1)) / columns,
  );

  const openProvider = (provider: StreamingProvider) => {
    navigation.navigate('ProviderDetail', { providerId: provider.id });
  };

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: '#050505',
        paddingTop: insets.top,
      }}
    >
      {/* Header */}
      <View
        style={{
          paddingHorizontal: padding,
          paddingTop: SPACE.sm,
          paddingBottom: SPACE.md,
          gap: SPACE.xs,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: SPACE.md,
            minHeight: HEADER.actionTarget,
          }}
        >
          <Focusable
            accessibilityLabel="Go back"
            hitSlop={10}
            onPress={() => navigation.goBack()}
            className="rounded-full"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            {(focused) => (
              <View
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: RADIUS.pill,
                  backgroundColor: isTV && focused ? SURFACE.high : SURFACE.low,
                  borderWidth: isTV && focused ? 2 : 1,
                  borderColor:
                    isTV && focused ? BRAND_COLOR.primary : BORDER_COLOR.subtle,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <ArrowLeft size={20} color={TEXT_COLOR.primary} />
              </View>
            )}
          </Focusable>

          <View style={{ flex: 1 }}>
            <Text
              accessibilityRole="header"
              style={{
                color: TEXT_COLOR.primary,
                fontFamily: FONT.displayMedium,
                fontSize: 22,
                letterSpacing: -0.3,
              }}
            >
              Explore Platforms
            </Text>
          </View>

          {loading ? (
            <ActivityIndicator size="small" color={BRAND_COLOR.primary} />
          ) : null}
        </View>

        <Text
          style={{
            color: TEXT_COLOR.secondary,
            fontFamily: FONT.body,
            fontSize: 13,
            lineHeight: 19,
            marginTop: 2,
          }}
        >
          Explore entertainment across your favourite streaming platforms.
        </Text>
      </View>

      {/* Search */}
      <View style={{ paddingHorizontal: padding, marginBottom: SPACE.md }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: SPACE.sm,
            minHeight: 46,
            borderRadius: RADIUS.md,
            backgroundColor: SURFACE.low,
            borderWidth: 1,
            borderColor: BORDER_COLOR.strong,
            paddingHorizontal: SPACE.md,
            paddingVertical: 8,
          }}
        >
          <Search size={18} color={TEXT_COLOR.tertiary} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search platforms…"
            placeholderTextColor={TEXT_COLOR.tertiary}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            accessibilityLabel="Search streaming platforms"
            style={{
              flex: 1,
              color: TEXT_COLOR.primary,
              fontFamily: FONT.body,
              fontSize: 14,
              paddingVertical: 0,
            }}
          />
          {query.length > 0 ? (
            <Focusable
              accessibilityLabel="Clear search"
              hitSlop={10}
              onPress={() => setQuery('')}
              className="rounded-full p-1"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <X size={17} color={TEXT_COLOR.secondary} />
            </Focusable>
          ) : null}
        </View>
      </View>

      {/* Category Filter Chips */}
      <View style={{ marginBottom: SPACE.md }}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: padding,
            gap: SPACE.sm,
          }}
        >
          {PROVIDER_FILTER_OPTIONS.map((opt) => {
            const selected = category === opt.key;
            return (
              <Focusable
                key={opt.key}
                accessibilityLabel={`${opt.label} category`}
                onPress={() => setCategory(opt.key)}
                className="rounded-full"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                {(focused) => (
                  <View
                    style={{
                      minHeight: 36,
                      paddingHorizontal: 16,
                      paddingVertical: 8,
                      borderRadius: RADIUS.pill,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: selected
                        ? BRAND_COLOR.primary
                        : isTV && focused
                          ? SURFACE.high
                          : SURFACE.mid,
                      borderWidth: isTV && focused ? 2 : 1,
                      borderColor:
                        isTV && focused
                          ? BRAND_COLOR.bright
                          : selected
                            ? BRAND_COLOR.primary
                            : BORDER_COLOR.subtle,
                    }}
                  >
                    <Text
                      style={{
                        color: selected ? TEXT_COLOR.primary : TEXT_COLOR.secondary,
                        fontFamily: selected ? FONT.bodySemiBold : FONT.bodyMedium,
                        fontSize: 13,
                      }}
                    >
                      {opt.label}
                    </Text>
                  </View>
                )}
              </Focusable>
            );
          })}
        </ScrollView>
      </View>

      {/* Non-blocking network metadata notice */}
      {error ? (
        <View
          style={{
            marginHorizontal: padding,
            marginBottom: SPACE.md,
            paddingHorizontal: SPACE.md,
            paddingVertical: 10,
            borderRadius: RADIUS.md,
            backgroundColor: SURFACE.low,
            borderWidth: 1,
            borderColor: BORDER_COLOR.strong,
            flexDirection: 'row',
            alignItems: 'center',
            gap: SPACE.sm,
          }}
        >
          <Text
            numberOfLines={2}
            style={{
              flex: 1,
              color: TEXT_COLOR.secondary,
              fontFamily: FONT.body,
              fontSize: 12,
              lineHeight: 16,
            }}
          >
            Live region metadata unavailable. Showing curated platform directory.
          </Text>
          <Focusable
            accessibilityLabel="Retry loading live platform metadata"
            hitSlop={8}
            onPress={retry}
            className="rounded-lg"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            {(focused) => (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 4,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: RADIUS.sm,
                  backgroundColor: isTV && focused ? BRAND_COLOR.primary : SURFACE.high,
                }}
              >
                <RefreshCw size={12} color={TEXT_COLOR.primary} />
                <Text
                  style={{
                    color: TEXT_COLOR.primary,
                    fontFamily: FONT.bodyMedium,
                    fontSize: 12,
                  }}
                >
                  Retry
                </Text>
              </View>
            )}
          </Focusable>
        </View>
      ) : null}

      {/* Result Count */}
      <View
        style={{
          paddingHorizontal: padding,
          marginBottom: SPACE.sm,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Text
          style={{
            color: TEXT_COLOR.tertiary,
            fontFamily: FONT.bodyMedium,
            fontSize: 12,
          }}
        >
          {filtered.length} platform{filtered.length === 1 ? '' : 's'}
          {query.trim() ? ` matching “${query.trim()}”` : ''}
        </Text>
      </View>

      {/* Grid */}
      <FlatList
        data={filtered}
        key={`providers-cols-${columns}`}
        numColumns={columns}
        keyExtractor={(item) => item.id}
        initialNumToRender={8}
        maxToRenderPerBatch={6}
        windowSize={5}
        removeClippedSubviews
        keyboardShouldPersistTaps="handled"
        onScrollBeginDrag={Keyboard.dismiss}
        showsVerticalScrollIndicator={false}
        columnWrapperStyle={columns > 1 ? { gap } : undefined}
        contentContainerStyle={{
          paddingHorizontal: padding,
          paddingBottom: insets.bottom + SPACE.xxl,
          gap,
          flexGrow: filtered.length === 0 ? 1 : undefined,
        }}
        renderItem={({ item, index }) => {
          const resolved = resolve(item);
          return (
            <ProviderCard
              provider={item}
              tmdbLogoUrl={resolved.tmdbLogoUrl}
              width={cardWidth}
              hasTVPreferredFocus={isTV && index === 0}
              onPress={openProvider}
            />
          );
        }}
        ListEmptyComponent={
          query.trim() ? (
            <StreamZEmptyState
              title="No matching platforms"
              message={`We could not find any platform matching “${query.trim()}”.`}
              actionLabel="Clear search"
              onAction={() => setQuery('')}
            />
          ) : (
            <StreamZEmptyState
              title="No platforms in this category"
              message="Try switching back to All to browse every available streaming service."
              actionLabel="Show all"
              onAction={() => setCategory('all')}
            />
          )
        }
      />
    </View>
  );
};
