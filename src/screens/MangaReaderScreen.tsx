import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  StatusBar,
  Text,
  View,
  type ViewToken,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Columns,
  Rows3,
  Settings2,
} from 'lucide-react-native';
import { Focusable } from '@/src/components/Focusable';
import { StreamZErrorState } from '@/src/components/streamz';
import { useMangaLibrary } from '@/src/hooks/useMangaLibrary';
import {
  fetchChapterPages,
  formatChapterTitle,
} from '@/src/services/MangaService';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import {
  BORDER_COLOR,
  BRAND_COLOR,
  FONT,
  RADIUS,
  SPACE,
  SURFACE,
  TEXT_COLOR,
} from '@/src/theme/tokens';
import type { RootStackScreenProps } from '@/src/navigation/types';

const VerticalMangaPage = memo(function VerticalMangaPage({
  uri,
  width,
  onTap,
}: {
  uri: string;
  width: number;
  onTap: () => void;
}) {
  const [aspect, setAspect] = useState(1.42);
  const [failed, setFailed] = useState(false);
  // Batch15: failed loads were not cached by the image pipeline, but the old
  // retry only re-mounted the same <Image> with no feedback — a flaky page
  // looked permanently broken until the user backed out. Auto-retry twice
  // with backoff and a cache-busting query, then hand control to the user.
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const displayUri = useMemo(
    () => (attempt === 0 ? uri : `${uri}${uri.includes('?') ? '&' : '?'}rz=${attempt}`),
    [uri, attempt],
  );

  useEffect(() => {
    setAttempt(0);
    setFailed(false);
    setRetrying(false);
  }, [uri]);

  useEffect(() => {
    let active = true;
    Image.getSize(
      displayUri,
      (w, h) => {
        if (active && w > 0 && h > 0) {
          setAspect(Math.min(3.5, Math.max(0.5, h / w)));
        }
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [displayUri]);

  useEffect(
    () => () => {
      retryTimerRef.current && clearTimeout(retryTimerRef.current);
    },
    [],
  );

  const scheduleRetry = useCallback(() => {
    if (attempt >= 2) {
      setRetrying(false);
      setFailed(true);
      return;
    }
    setRetrying(true);
    retryTimerRef.current = setTimeout(() => {
      setAttempt((a) => a + 1);
      setRetrying(false);
    }, 700 * (attempt + 1));
  }, [attempt]);

  const height = Math.round(width * aspect);

  return (
    <Pressable onPress={onTap} style={{ width, height, backgroundColor: '#050505' }}>
      {failed ? (
        <View
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            backgroundColor: SURFACE.low,
          }}
        >
          <Text style={{ color: TEXT_COLOR.secondary, fontFamily: FONT.body, fontSize: 13 }}>
            Page image failed to load
          </Text>
          <Focusable
            onPress={() => {
              setFailed(false);
              // A fresh, never-requested URI forces a new fetch past any
              // negative cache the platform image stack may hold.
              setAttempt((a) => a + 101);
            }}
            className="rounded-full border border-border px-4 py-2"
          >
            <Text style={{ color: TEXT_COLOR.primary, fontFamily: FONT.bodyMedium, fontSize: 12 }}>
              Retry page
            </Text>
          </Focusable>
        </View>
      ) : (
        <>
          <Image
            source={{ uri: displayUri }}
            resizeMode="contain"
            onError={scheduleRetry}
            style={{ width, height }}
          />
          {retrying ? (
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                bottom: 12,
                alignSelf: 'center',
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 10,
                backgroundColor: 'rgba(0,0,0,0.6)',
              }}
            >
              <Text style={{ color: TEXT_COLOR.secondary, fontFamily: FONT.bodyMedium, fontSize: 11 }}>
                Retrying…
              </Text>
            </View>
          ) : null}
        </>
      )}
    </Pressable>
  );
});

export const MangaReaderScreen = ({
  route,
  navigation,
}: RootStackScreenProps<'MangaReader'>) => {
  const {
    mangaId,
    mangaTitle,
    coverUrl,
    chapterId: initialChapterId,
    chapterLabel: initialChapterLabel,
    chapters,
    chapterIndex: initialIndex,
  } = route.params;

  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const {
    readingMode,
    setReadingMode,
    dataSaver,
    setDataSaver,
    recordProgress,
  } = useMangaLibrary();

  const [chapterIndex, setChapterIndex] = useState(initialIndex);
  const currentChapter = chapters[chapterIndex] ?? null;
  const activeChapterId = currentChapter?.id ?? initialChapterId;
  const activeChapterLabel = currentChapter
    ? formatChapterTitle(currentChapter)
    : initialChapterLabel;

  const [pages, setPages] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const listRef = useRef<FlatList<string>>(null);
  // Sequence token for loadPages: jumping chapters (or toggling data-saver, or
  // tapping Retry) starts a new load while the previous fetch may still be in
  // flight. Only the latest load may write pages/error/loading — otherwise a
  // slow earlier chapter overwrites the chapter the reader is now on, and its
  // `finally` clears the spinner for a load that has not finished.
  const loadSeqRef = useRef(0);

  const loadPages = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const isCurrent = () => loadSeqRef.current === seq;
    setLoading(true);
    setError(null);
    setCurrentPage(0);
    try {
      const res = await fetchChapterPages(activeChapterId, { dataSaver });
      if (!isCurrent()) return;
      setPages(res.pages);
      if (res.pages.length === 0) {
        setError('This chapter has no readable pages.');
      }
    } catch (err) {
      if (!isCurrent()) return;
      setError(
        err instanceof Error ? err.message : 'Unable to load chapter pages.',
      );
      setPages([]);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [activeChapterId, dataSaver]);

  // Invalidate any in-flight load on unmount so it cannot write state after
  // the reader is gone.
  useEffect(
    () => () => {
      loadSeqRef.current += 1;
    },
    [],
  );

  useEffect(() => {
    void loadPages();
  }, [loadPages]);

  // Prefetch the next 3 pages smoothly.
  useEffect(() => {
    const upcoming = pages.slice(currentPage + 1, currentPage + 4);
    upcoming.forEach((uri) => {
      void Image.prefetch(uri).catch(() => {});
    });
  }, [pages, currentPage]);

  // Persist reading history & page position.
  useEffect(() => {
    if (!pages.length) return;
    recordProgress({
      mangaId,
      title: mangaTitle,
      coverUrl,
      chapterId: activeChapterId,
      chapterLabel: activeChapterLabel,
      pageIndex: currentPage,
      totalPages: pages.length,
    });
  }, [
    mangaId,
    mangaTitle,
    coverUrl,
    activeChapterId,
    activeChapterLabel,
    currentPage,
    pages.length,
    recordProgress,
  ]);

  const hasPrev = chapterIndex > 0;
  const hasNext = chapterIndex < chapters.length - 1;

  const jumpToChapter = useCallback(
    (nextIdx: number) => {
      if (nextIdx < 0 || nextIdx >= chapters.length) return;
      setChapterIndex(nextIdx);
      setSettingsOpen(false);
    },
    [chapters.length],
  );

  const onViewableItemsChanged = useMemo(
    () =>
      ({ viewableItems }: { viewableItems: Array<ViewToken> }) => {
        const first = viewableItems[0]?.index;
        if (typeof first === 'number') setCurrentPage(first);
      },
    [],
  );

  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 40 }).current;

  return (
    <View style={{ flex: 1, backgroundColor: '#000000' }}>
      <StatusBar hidden={!controlsVisible} />

      {loading ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 }}>
          <ActivityIndicator size="large" color={BRAND_COLOR.primary} />
          <Text style={{ color: TEXT_COLOR.secondary, fontFamily: FONT.body, fontSize: 13 }}>
            Loading {activeChapterLabel}…
          </Text>
        </View>
      ) : error ? (
        <View style={{ flex: 1, paddingTop: insets.top }}>
          <StreamZErrorState
            title="Could not load chapter"
            message={error}
            actionLabel="Retry"
            onAction={() => void loadPages()}
          />
        </View>
      ) : readingMode === 'vertical' ? (
        <FlatList
          ref={listRef}
          data={pages}
          key={`vertical-${activeChapterId}`}
          keyExtractor={(uri, idx) => `${activeChapterId}-p-${idx}-${uri}`}
          showsVerticalScrollIndicator={false}
          initialNumToRender={3}
          maxToRenderPerBatch={3}
          windowSize={5}
          onViewableItemsChanged={onViewableItemsChanged}
          viewabilityConfig={viewabilityConfig}
          renderItem={({ item: pageUri }) => (
            <VerticalMangaPage
              uri={pageUri}
              width={width}
              onTap={() => {
                setSettingsOpen(false);
                setControlsVisible((v) => !v);
              }}
            />
          )}
          ListFooterComponent={
            <View
              style={{
                padding: SPACE.xl,
                paddingBottom: insets.bottom + 84,
                gap: SPACE.md,
                alignItems: 'center',
                backgroundColor: '#08080A',
              }}
            >
              <Text
                style={{
                  color: TEXT_COLOR.secondary,
                  fontFamily: FONT.bodyMedium,
                  fontSize: 13,
                }}
              >
                Finished {activeChapterLabel}
              </Text>
              <View style={{ flexDirection: 'row', gap: SPACE.md }}>
                {hasPrev ? (
                  <Focusable
                    onPress={() => jumpToChapter(chapterIndex - 1)}
                    className="rounded-xl"
                  >
                    <View
                      style={{
                        paddingHorizontal: 16,
                        paddingVertical: 11,
                        borderRadius: RADIUS.md,
                        backgroundColor: SURFACE.low,
                        borderWidth: 1,
                        borderColor: BORDER_COLOR.subtle,
                      }}
                    >
                      <Text style={{ color: TEXT_COLOR.primary, fontFamily: FONT.bodyMedium }}>
                        Previous
                      </Text>
                    </View>
                  </Focusable>
                ) : null}
                {hasNext ? (
                  <Focusable
                    onPress={() => jumpToChapter(chapterIndex + 1)}
                    className="rounded-xl"
                  >
                    <View
                      style={{
                        paddingHorizontal: 20,
                        paddingVertical: 11,
                        borderRadius: RADIUS.md,
                        backgroundColor: BRAND_COLOR.primary,
                      }}
                    >
                      <Text style={{ color: TEXT_COLOR.primary, fontFamily: FONT.bodySemiBold }}>
                        Next Chapter
                      </Text>
                    </View>
                  </Focusable>
                ) : null}
              </View>
            </View>
          }
        />
      ) : (
        <FlatList
          ref={listRef}
          data={pages}
          horizontal
          pagingEnabled
          key={`paged-${activeChapterId}`}
          keyExtractor={(uri, idx) => `${activeChapterId}-paged-${idx}-${uri}`}
          showsHorizontalScrollIndicator={false}
          onViewableItemsChanged={onViewableItemsChanged}
          viewabilityConfig={viewabilityConfig}
          renderItem={({ item: pageUri }) => (
            <Pressable
              onPress={() => {
                setSettingsOpen(false);
                setControlsVisible((v) => !v);
              }}
              style={{ width, height, alignItems: 'center', justifyContent: 'center' }}
            >
              <Image
                source={{ uri: pageUri }}
                resizeMode="contain"
                style={{ width, height }}
              />
            </Pressable>
          )}
        />
      )}

      {/* Top Reader HUD */}
      {controlsVisible ? (
        <View
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            paddingTop: insets.top + 8,
            paddingBottom: 12,
            paddingHorizontal: SPACE.lg,
            backgroundColor: 'rgba(8, 8, 12, 0.88)',
            borderBottomWidth: 1,
            borderBottomColor: BORDER_COLOR.subtle,
            flexDirection: 'row',
            alignItems: 'center',
            gap: SPACE.md,
          }}
        >
          <Focusable
            accessibilityLabel="Exit reader"
            hitSlop={10}
            onPress={() => navigation.goBack()}
            className="rounded-full p-1"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <ArrowLeft size={22} color={TEXT_COLOR.primary} />
          </Focusable>
          <View style={{ flex: 1 }}>
            <Text
              numberOfLines={1}
              style={{
                color: TEXT_COLOR.primary,
                fontFamily: FONT.bodySemiBold,
                fontSize: 14,
              }}
            >
              {mangaTitle}
            </Text>
            <Text
              numberOfLines={1}
              style={{
                color: TEXT_COLOR.secondary,
                fontFamily: FONT.body,
                fontSize: 12,
              }}
            >
              {activeChapterLabel}
            </Text>
          </View>
          <Focusable
            accessibilityLabel="Reader settings"
            hitSlop={10}
            onPress={() => setSettingsOpen((v) => !v)}
            className="rounded-full p-2"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Settings2 size={20} color={TEXT_COLOR.primary} />
          </Focusable>
        </View>
      ) : null}

      {/* Settings Popover */}
      {controlsVisible && settingsOpen ? (
        <View
          style={{
            position: 'absolute',
            top: insets.top + 64,
            right: SPACE.lg,
            width: 248,
            borderRadius: RADIUS.lg,
            backgroundColor: SURFACE.low,
            borderWidth: 1,
            borderColor: BORDER_COLOR.strong,
            padding: SPACE.md,
            gap: SPACE.md,
            zIndex: 20,
          }}
        >
          <Text
            style={{
              color: TEXT_COLOR.primary,
              fontFamily: FONT.bodySemiBold,
              fontSize: 13,
            }}
          >
            Reader Options
          </Text>

          <View style={{ gap: 6 }}>
            <Text style={{ color: TEXT_COLOR.tertiary, fontFamily: FONT.body, fontSize: 11 }}>
              Reading layout
            </Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Focusable
                onPress={() => setReadingMode('vertical')}
                className="flex-1 rounded-lg"
              >
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    paddingVertical: 8,
                    borderRadius: RADIUS.md,
                    backgroundColor:
                      readingMode === 'vertical' ? BRAND_COLOR.primary : SURFACE.mid,
                  }}
                >
                  <Rows3 size={14} color={TEXT_COLOR.primary} />
                  <Text style={{ color: TEXT_COLOR.primary, fontSize: 12 }}>
                    Webtoon
                  </Text>
                </View>
              </Focusable>
              <Focusable
                onPress={() => setReadingMode('paged')}
                className="flex-1 rounded-lg"
              >
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    paddingVertical: 8,
                    borderRadius: RADIUS.md,
                    backgroundColor:
                      readingMode === 'paged' ? BRAND_COLOR.primary : SURFACE.mid,
                  }}
                >
                  <Columns size={14} color={TEXT_COLOR.primary} />
                  <Text style={{ color: TEXT_COLOR.primary, fontSize: 12 }}>
                    Paged
                  </Text>
                </View>
              </Focusable>
            </View>
          </View>

          <View style={{ gap: 6 }}>
            <Text style={{ color: TEXT_COLOR.tertiary, fontFamily: FONT.body, fontSize: 11 }}>
              Image quality
            </Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Focusable
                onPress={() => setDataSaver(true)}
                className="flex-1 rounded-lg"
              >
                <View
                  style={{
                    alignItems: 'center',
                    paddingVertical: 8,
                    borderRadius: RADIUS.md,
                    backgroundColor: dataSaver ? BRAND_COLOR.primary : SURFACE.mid,
                  }}
                >
                  <Text style={{ color: TEXT_COLOR.primary, fontSize: 12 }}>
                    Fast Saver
                  </Text>
                </View>
              </Focusable>
              <Focusable
                onPress={() => setDataSaver(false)}
                className="flex-1 rounded-lg"
              >
                <View
                  style={{
                    alignItems: 'center',
                    paddingVertical: 8,
                    borderRadius: RADIUS.md,
                    backgroundColor: !dataSaver ? BRAND_COLOR.primary : SURFACE.mid,
                  }}
                >
                  <Text style={{ color: TEXT_COLOR.primary, fontSize: 12 }}>
                    Original HD
                  </Text>
                </View>
              </Focusable>
            </View>
          </View>
        </View>
      ) : null}

      {/* Bottom Navigation Bar */}
      {controlsVisible ? (
        <View
          style={{
            position: 'absolute',
            bottom: 0,
            left: 0,
            right: 0,
            paddingTop: 10,
            paddingBottom: insets.bottom + 12,
            paddingHorizontal: SPACE.lg,
            backgroundColor: 'rgba(8, 8, 12, 0.90)',
            borderTopWidth: 1,
            borderTopColor: BORDER_COLOR.subtle,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <Focusable
            accessibilityLabel="Previous chapter"
            onPress={() => jumpToChapter(chapterIndex - 1)}
            disabled={!hasPrev}
            className="rounded-full p-2"
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, opacity: hasPrev ? 1 : 0.35 }}>
              <ChevronLeft size={18} color={TEXT_COLOR.primary} />
              <Text style={{ color: TEXT_COLOR.primary, fontFamily: FONT.bodyMedium, fontSize: 12 }}>
                Prev
              </Text>
            </View>
          </Focusable>

          <Text
            style={{
              color: TEXT_COLOR.secondary,
              fontFamily: FONT.bodySemiBold,
              fontSize: 12,
            }}
          >
            Page {Math.min(currentPage + 1, Math.max(pages.length, 1))} / {pages.length}
          </Text>

          <Focusable
            accessibilityLabel="Next chapter"
            onPress={() => jumpToChapter(chapterIndex + 1)}
            disabled={!hasNext}
            className="rounded-full p-2"
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, opacity: hasNext ? 1 : 0.35 }}>
              <Text style={{ color: TEXT_COLOR.primary, fontFamily: FONT.bodyMedium, fontSize: 12 }}>
                Next
              </Text>
              <ChevronRight size={18} color={TEXT_COLOR.primary} />
            </View>
          </Focusable>
        </View>
      ) : null}
    </View>
  );
};
