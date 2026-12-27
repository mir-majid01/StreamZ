import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Bookmark, BookOpen, Search, X } from 'lucide-react-native';
import { Focusable } from '@/src/components/Focusable';
import { MangaPosterCard } from '@/src/components/MangaRow';
import {
  StreamZEmptyState,
  StreamZErrorState,
} from '@/src/components/streamz';
import { useDebounce } from '@/src/hooks/useDebounce';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { useMangaLibrary } from '@/src/hooks/useMangaLibrary';
import {
  browseManga,
  clearMangaServiceCache,
  MANGA_CATEGORIES,
  searchManga,
  type MangaCategoryId,
  type MangaItem,
} from '@/src/services/MangaService';
import {
  getGridColumns,
  getHorizontalPadding,
  getLayoutSize,
} from '@/src/utils/responsive';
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

type MangaFilterTab = MangaCategoryId | 'saved';

export const MangaHomeScreen = ({
  navigation,
}: RootStackScreenProps<'MangaHome'>) => {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const deviceKind = useDeviceKind();
  const layout = getLayoutSize(width, height);
  const padding = getHorizontalPadding(deviceKind);
  const { bookmarks, history } = useMangaLibrary();

  const [category, setCategory] = useState<MangaFilterTab>('popular');
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounce(query, 350);

  const [items, setItems] = useState<MangaItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const generationRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const [appendError, setAppendError] = useState(false);

  const loadPage = useCallback(
    async (
      targetPage: number,
      opts: { isRefresh?: boolean; append?: boolean } = {},
    ) => {
      if (category === 'saved' && !debouncedQuery.trim()) {
        setLoading(false);
        setRefreshing(false);
        setLoadingMore(false);
        setError(null);
        return;
      }

      if (opts.append) setLoadingMore(true);
      else if (opts.isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      setAppendError(false);
      if (opts.isRefresh) clearMangaServiceCache();

      const generation = ++generationRef.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const res = debouncedQuery.trim()
          ? await searchManga(debouncedQuery.trim(), targetPage, 20, controller.signal)
          : await browseManga(
              {
                category: category === 'saved' ? 'popular' : category,
                page: targetPage,
                limit: 20,
              },
              controller.signal,
            );
        if (generation !== generationRef.current) return;

        if (opts.append) {
          const fresh = res.items.filter((m) => !seenIdsRef.current.has(m.id));
          fresh.forEach((m) => seenIdsRef.current.add(m.id));
          setItems((prev) => [...prev, ...fresh]);
        } else {
          seenIdsRef.current = new Set(res.items.map((m) => m.id));
          setItems(res.items);
        }
        setPage(targetPage);
        setHasMore(res.hasMore);
      } catch (err) {
        if (generation !== generationRef.current) return;
        if (opts.append) {
          // Transient append failure: keep hasMore so the footer retry works.
          setAppendError(true);
        } else {
          setError(
            err instanceof Error ? err.message : 'Unable to load manga catalog.',
          );
          setItems([]);
          setHasMore(false);
        }
      } finally {
        if (generation === generationRef.current) {
          setLoading(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [category, debouncedQuery],
  );

  useEffect(() => {
    void loadPage(1);
  }, [loadPage]);

  const displayedItems = useMemo(() => {
    if (debouncedQuery.trim()) return items;
    if (category === 'saved') return bookmarks;
    return items;
  }, [category, bookmarks, debouncedQuery, items]);

  const openDetail = useCallback(
    (manga: MangaItem) => {
      navigation.navigate('MangaDetail', {
        mangaId: manga.id,
        initialManga: manga,
      });
    },
    [navigation],
  );

  const onEndReached = useCallback(() => {
    if (
      loading ||
      loadingMore ||
      refreshing ||
      !hasMore ||
      (category === 'saved' && !debouncedQuery.trim())
    ) {
      return;
    }
    void loadPage(page + 1, { append: true });
  }, [
    loading,
    loadingMore,
    refreshing,
    hasMore,
    category,
    debouncedQuery,
    loadPage,
    page,
  ]);

  const columns = getGridColumns(deviceKind);
  const gap = 12;
  const gridCardWidth = (layout.width - padding * 2 - gap * (columns - 1)) / columns;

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
              Manga & Comics
            </Text>
          </View>
        </View>

        <Text
          style={{
            color: TEXT_COLOR.secondary,
            fontFamily: FONT.body,
            fontSize: 13,
            lineHeight: 18,
          }}
        >
          Read anime stories, webtoons, and manga chapters right inside StreamZ.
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
            placeholder="Search manga, manhwa, stories…"
            placeholderTextColor={TEXT_COLOR.tertiary}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            accessibilityLabel="Search manga"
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

      {/* Category Filter Rail */}
      <View
        style={{
          borderBottomWidth: 1,
          borderBottomColor: BORDER_COLOR.subtle,
          marginBottom: SPACE.sm,
        }}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: padding,
            paddingBottom: SPACE.md,
            gap: SPACE.sm,
          }}
        >
          <Focusable
            accessibilityLabel="Saved Manga"
            onPress={() => setCategory('saved')}
            className="rounded-full"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            {(focused) => {
              const selected = category === 'saved' && !query.trim();
              return (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                    minHeight: 36,
                    paddingHorizontal: 14,
                    paddingVertical: 7,
                    borderRadius: RADIUS.pill,
                    backgroundColor: selected
                      ? BRAND_COLOR.primary
                      : isTV && focused
                        ? SURFACE.high
                        : SURFACE.mid,
                    borderWidth: 1,
                    borderColor: selected ? BRAND_COLOR.primary : BORDER_COLOR.subtle,
                  }}
                >
                  <Bookmark
                    size={13}
                    color={selected ? TEXT_COLOR.primary : TEXT_COLOR.secondary}
                  />
                  <Text
                    style={{
                      color: selected ? TEXT_COLOR.primary : TEXT_COLOR.secondary,
                      fontFamily: selected ? FONT.bodySemiBold : FONT.bodyMedium,
                      fontSize: 13,
                    }}
                  >
                    Saved ({bookmarks.length})
                  </Text>
                </View>
              );
            }}
          </Focusable>

          {MANGA_CATEGORIES.map((cat) => {
            const selected = category === cat.id && !query.trim();
            return (
              <Focusable
                key={cat.id}
                accessibilityLabel={`${cat.label} manga`}
                onPress={() => {
                  setQuery('');
                  setCategory(cat.id);
                }}
                className="rounded-full"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                {(focused) => (
                  <View
                    style={{
                      minHeight: 36,
                      paddingHorizontal: 15,
                      paddingVertical: 7,
                      borderRadius: RADIUS.pill,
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
                      {cat.label}
                    </Text>
                  </View>
                )}
              </Focusable>
            );
          })}
        </ScrollView>
      </View>

      {/* Content */}
      {loading && displayedItems.length === 0 ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator size="large" color={BRAND_COLOR.primary} />
        </View>
      ) : error && displayedItems.length === 0 ? (
        <StreamZErrorState
          title="Could not load manga"
          message={error}
          actionLabel="Try again"
          onAction={() => void loadPage(1)}
        />
      ) : (
        <FlatList
          data={displayedItems}
          key={`manga-grid-${columns}-${category}`}
          numColumns={columns}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          columnWrapperStyle={{ gap }}
          onEndReached={onEndReached}
          onEndReachedThreshold={0.45}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadPage(1, { isRefresh: true })}
              tintColor={BRAND_COLOR.primary}
            />
          }
          ListHeaderComponent={
            history.length > 0 && !debouncedQuery.trim() && category === 'popular' ? (
              <View style={{ marginBottom: SPACE.lg, gap: SPACE.sm }}>
                <Text
                  style={{
                    color: TEXT_COLOR.primary,
                    fontFamily: FONT.displayMedium,
                    fontSize: 16,
                  }}
                >
                  Continue Reading
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 10 }}
                >
                  {history.slice(0, 8).map((entry) => (
                    <Focusable
                      key={entry.mangaId}
                      accessibilityLabel={`Continue ${entry.title} ${entry.chapterLabel}`}
                      onPress={() =>
                        navigation.navigate('MangaDetail', {
                          mangaId: entry.mangaId,
                        })
                      }
                      className="rounded-xl"
                      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                    >
                      <View
                        style={{
                          width: 224,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 10,
                          padding: 8,
                          borderRadius: RADIUS.md,
                          backgroundColor: SURFACE.low,
                          borderWidth: 1,
                          borderColor: BORDER_COLOR.subtle,
                        }}
                      >
                        <View
                          style={{
                            width: 44,
                            height: 64,
                            borderRadius: 6,
                            overflow: 'hidden',
                            backgroundColor: SURFACE.mid,
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          {entry.coverUrl ? (
                            <Image
                              source={{ uri: entry.coverUrl }}
                              resizeMode="cover"
                              style={{ width: '100%', height: '100%' }}
                            />
                          ) : (
                            <BookOpen size={18} color={TEXT_COLOR.tertiary} />
                          )}
                        </View>
                        <View style={{ flex: 1, gap: 3 }}>
                          <Text
                            numberOfLines={1}
                            style={{
                              color: TEXT_COLOR.primary,
                              fontFamily: FONT.bodySemiBold,
                              fontSize: 13,
                            }}
                          >
                            {entry.title}
                          </Text>
                          <Text
                            numberOfLines={1}
                            style={{
                              color: BRAND_COLOR.bright,
                              fontFamily: FONT.bodyMedium,
                              fontSize: 11,
                            }}
                          >
                            {entry.chapterLabel}
                          </Text>
                          <Text
                            style={{
                              color: TEXT_COLOR.tertiary,
                              fontFamily: FONT.body,
                              fontSize: 11,
                            }}
                          >
                            Page {entry.pageIndex + 1}
                            {entry.totalPages > 0 ? ` of ${entry.totalPages}` : ''}
                          </Text>
                        </View>
                      </View>
                    </Focusable>
                  ))}
                </ScrollView>
              </View>
            ) : null
          }
          contentContainerStyle={{
            paddingHorizontal: padding,
            paddingTop: SPACE.sm,
            paddingBottom: insets.bottom + SPACE.xxl,
            gap,
            flexGrow: displayedItems.length === 0 ? 1 : undefined,
          }}
          renderItem={({ item }) => (
            <MangaPosterCard
              item={item}
              width={gridCardWidth}
              onPress={openDetail}
            />
          )}
          ListFooterComponent={
            appendError ? (
              <View style={{ paddingVertical: SPACE.lg, alignItems: 'center' }}>
                <Focusable onPress={() => void loadPage(page + 1, { append: true })}>
                  <Text style={{ color: BRAND_COLOR.primary, fontFamily: FONT.bodyMedium }}>
                    Could not load more — tap to retry
                  </Text>
                </Focusable>
              </View>
            ) : loadingMore ? (
              <View style={{ paddingVertical: SPACE.lg, alignItems: 'center' }}>
                <ActivityIndicator color={BRAND_COLOR.primary} />
              </View>
            ) : null
          }
          ListEmptyComponent={
            <StreamZEmptyState
              title={
                category === 'saved' && !debouncedQuery.trim()
                  ? 'No saved manga yet'
                  : 'No manga found'
              }
              message={
                category === 'saved' && !debouncedQuery.trim()
                  ? 'Bookmark any manga series to keep your favorite stories handy here.'
                  : debouncedQuery.trim()
                    ? `Nothing found matching “${debouncedQuery.trim()}”.`
                    : 'No titles returned for this category right now.'
              }
              actionLabel={debouncedQuery.trim() ? 'Clear search' : undefined}
              onAction={debouncedQuery.trim() ? () => setQuery('') : undefined}
            />
          }
        />
      )}
    </View>
  );
};
