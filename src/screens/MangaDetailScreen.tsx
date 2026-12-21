import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  Text,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowDownUp,
  ArrowLeft,
  Bookmark,
  BookOpen,
  ExternalLink,
} from 'lucide-react-native';
import { Focusable } from '@/src/components/Focusable';
import {
  StreamZEmptyState,
  StreamZErrorState,
} from '@/src/components/streamz';
import { useMangaLibrary } from '@/src/hooks/useMangaLibrary';
import {
  fetchMangaChapters,
  fetchMangaDetail,
  formatChapterTitle,
  type MangaChapter,
  type MangaItem,
} from '@/src/services/MangaService';
import { TV_FOCUS_BORDER_CLASSNAME, isTV } from '@/src/utils/tv';
import {
  BORDER_COLOR,
  BRAND_COLOR,
  FONT,
  GRADIENT,
  RADIUS,
  SPACE,
  SURFACE,
  TEXT_COLOR,
} from '@/src/theme/tokens';
import type { RootStackScreenProps } from '@/src/navigation/types';

export const MangaDetailScreen = ({
  route,
  navigation,
}: RootStackScreenProps<'MangaDetail'>) => {
  const { mangaId, initialManga } = route.params;
  const insets = useSafeAreaInsets();
  const { isBookmarked, toggleBookmark, progressFor } = useMangaLibrary();

  const [manga, setManga] = useState<MangaItem | null>(initialManga ?? null);
  const [chapters, setChapters] = useState<MangaChapter[]>([]);
  const [language, setLanguage] = useState<string>('en');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [loading, setLoading] = useState(true);
  const [chaptersLoading, setChaptersLoading] = useState(true);
  const [chaptersError, setChaptersError] = useState(false);
  const chaptersGenRef = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [synopsisExpanded, setSynopsisExpanded] = useState(false);

  const saved = isBookmarked(mangaId);
  const progress = progressFor(mangaId);

  useEffect(() => {
    const controller = new AbortController();
    fetchMangaDetail(mangaId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && res) {
          setManga(res);
          if (
            res.availableLanguages.length > 0 &&
            !res.availableLanguages.includes('en')
          ) {
            setLanguage(res.availableLanguages[0]);
          }
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted && !initialManga) {
          setError(
            err instanceof Error ? err.message : 'Unable to load manga details.',
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [mangaId, initialManga]);

  const loadChapters = useCallback(async () => {
    // Language/sort/title changes retrigger this; a slow earlier response
    // must not overwrite the newer list.
    const generation = ++chaptersGenRef.current;
    setChaptersLoading(true);
    try {
      const res = await fetchMangaChapters(mangaId, {
        language,
        order: sortOrder,
        limit: 100,
        title: manga?.title,
        altTitle: manga?.altTitle,
      });
      if (generation !== chaptersGenRef.current) return;
      setChaptersError(false);
      setChapters(res.chapters);
    } catch {
      if (generation !== chaptersGenRef.current) return;
      // Error is not "no chapters": keep any loaded list, offer retry.
      setChaptersError(true);
    } finally {
      if (generation === chaptersGenRef.current) setChaptersLoading(false);
    }
  }, [mangaId, language, sortOrder, manga?.title, manga?.altTitle]);

  useEffect(() => {
    void loadChapters();
  }, [loadChapters]);

  const readableChapters = useMemo(
    () => chapters.filter((c) => c.pages > 0 && !c.externalUrl),
    [chapters],
  );

  const openChapter = useCallback(
    (chapter: MangaChapter) => {
      if (chapter.externalUrl && chapter.pages <= 0) {
        void Linking.openURL(chapter.externalUrl).catch(() => {});
        return;
      }
      const list = readableChapters.length > 0 ? readableChapters : chapters;
      const idx = Math.max(
        0,
        list.findIndex((c) => c.id === chapter.id),
      );
      navigation.navigate('MangaReader', {
        mangaId,
        mangaTitle: manga?.title ?? 'Manga',
        coverUrl: manga?.coverUrl,
        chapterId: chapter.id,
        chapterLabel: formatChapterTitle(chapter),
        chapters: list,
        chapterIndex: idx,
      });
    },
    [chapters, readableChapters, manga?.coverUrl, manga?.title, mangaId, navigation],
  );

  const primaryChapter = useMemo(() => {
    if (progress) {
      const found = chapters.find((c) => c.id === progress.chapterId);
      if (found) return found;
    }
    return readableChapters[0] ?? chapters[0] ?? null;
  }, [progress, chapters, readableChapters]);

  if (loading && !manga) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: '#050505',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ActivityIndicator size="large" color={BRAND_COLOR.primary} />
      </View>
    );
  }

  if (error && !manga) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: '#050505',
          paddingTop: insets.top,
        }}
      >
        <StreamZErrorState
          title="Could not open manga"
          message={error}
          actionLabel="Go Back"
          onAction={() => navigation.goBack()}
        />
      </View>
    );
  }

  const languageOptions = manga?.availableLanguages?.slice(0, 6) ?? ['en'];

  return (
    <View style={{ flex: 1, backgroundColor: '#050505' }}>
      <FlatList
        data={chapters}
        keyExtractor={(ch) => ch.id}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: insets.bottom + 36 }}
        ListHeaderComponent={
          <View>
            {/* Hero Header */}
            <View style={{ height: 280 + insets.top, overflow: 'hidden' }}>
              {manga?.coverLargeUrl || manga?.coverUrl ? (
                <Image
                  source={{ uri: manga.coverLargeUrl ?? manga.coverUrl }}
                  resizeMode="cover"
                  blurRadius={18}
                  style={{
                    position: 'absolute',
                    width: '100%',
                    height: '100%',
                    opacity: 0.45,
                  }}
                />
              ) : null}
              <LinearGradient
                colors={GRADIENT.scrim}
                style={{ position: 'absolute', inset: 0 }}
              />

              {/* Top Bar */}
              <View
                style={{
                  paddingTop: insets.top + SPACE.sm,
                  paddingHorizontal: SPACE.lg,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <Focusable
                  accessibilityLabel="Go back"
                  hitSlop={10}
                  onPress={() => navigation.goBack()}
                  className="rounded-full"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <View
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: RADIUS.pill,
                      backgroundColor: 'rgba(10,10,14,0.82)',
                      borderWidth: 1,
                      borderColor: BORDER_COLOR.subtle,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <ArrowLeft size={20} color={TEXT_COLOR.primary} />
                  </View>
                </Focusable>

                {manga ? (
                  <Focusable
                    accessibilityLabel={saved ? 'Remove bookmark' : 'Save manga'}
                    hitSlop={10}
                    onPress={() => toggleBookmark(manga)}
                    className="rounded-full"
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <View
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: RADIUS.pill,
                        backgroundColor: saved
                          ? BRAND_COLOR.primary
                          : 'rgba(10,10,14,0.82)',
                        borderWidth: 1,
                        borderColor: saved
                          ? BRAND_COLOR.primary
                          : BORDER_COLOR.subtle,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Bookmark
                        size={18}
                        color={TEXT_COLOR.primary}
                        fill={saved ? TEXT_COLOR.primary : 'transparent'}
                      />
                    </View>
                  </Focusable>
                ) : null}
              </View>

              {/* Cover + Metadata */}
              <View
                style={{
                  flex: 1,
                  flexDirection: 'row',
                  alignItems: 'flex-end',
                  paddingHorizontal: SPACE.lg,
                  paddingBottom: SPACE.lg,
                  gap: SPACE.md,
                }}
              >
                <View
                  style={{
                    width: 108,
                    height: 158,
                    borderRadius: RADIUS.md,
                    overflow: 'hidden',
                    backgroundColor: SURFACE.low,
                    borderWidth: 1,
                    borderColor: BORDER_COLOR.strong,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {manga?.coverLargeUrl || manga?.coverUrl ? (
                    <Image
                      source={{ uri: manga.coverLargeUrl ?? manga.coverUrl }}
                      resizeMode="cover"
                      style={{ width: '100%', height: '100%' }}
                    />
                  ) : (
                    <BookOpen size={28} color={TEXT_COLOR.tertiary} />
                  )}
                </View>

                <View style={{ flex: 1, gap: 6 }}>
                  <Text
                    numberOfLines={2}
                    style={{
                      color: TEXT_COLOR.primary,
                      fontFamily: FONT.display,
                      fontSize: 20,
                      lineHeight: 24,
                    }}
                  >
                    {manga?.title ?? 'Manga'}
                  </Text>
                  {manga?.author ? (
                    <Text
                      numberOfLines={1}
                      style={{
                        color: TEXT_COLOR.secondary,
                        fontFamily: FONT.bodyMedium,
                        fontSize: 13,
                      }}
                    >
                      By {manga.author}
                    </Text>
                  ) : null}
                  <Text
                    style={{
                      color: TEXT_COLOR.tertiary,
                      fontFamily: FONT.bodyMedium,
                      fontSize: 12,
                      textTransform: 'capitalize',
                    }}
                  >
                    {[manga?.status, manga?.year ? String(manga.year) : '', manga?.demographic]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </View>
            </View>

            {/* Primary CTA + Synopsis + Tags */}
            <View style={{ paddingHorizontal: SPACE.lg, gap: SPACE.md }}>
              {primaryChapter ? (
                <Focusable
                  accessibilityLabel={progress ? 'Continue reading' : 'Start reading'}
                  onPress={() => openChapter(primaryChapter)}
                  className="rounded-xl"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: SPACE.sm,
                      paddingVertical: 14,
                      borderRadius: RADIUS.md,
                      backgroundColor: BRAND_COLOR.primary,
                    }}
                  >
                    <BookOpen size={18} color={TEXT_COLOR.primary} />
                    <Text
                      style={{
                        color: TEXT_COLOR.primary,
                        fontFamily: FONT.bodySemiBold,
                        fontSize: 15,
                      }}
                    >
                      {progress
                        ? `Continue · ${progress.chapterLabel}`
                        : `Start Reading · ${formatChapterTitle(primaryChapter)}`}
                    </Text>
                  </View>
                </Focusable>
              ) : null}

              {manga?.tags.length ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {manga.tags.map((tag) => (
                    <View
                      key={tag}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: RADIUS.pill,
                        backgroundColor: SURFACE.low,
                        borderWidth: 1,
                        borderColor: BORDER_COLOR.subtle,
                      }}
                    >
                      <Text
                        style={{
                          color: TEXT_COLOR.secondary,
                          fontFamily: FONT.body,
                          fontSize: 11,
                        }}
                      >
                        {tag}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}

              {manga?.description ? (
                <Focusable
                  onPress={() => setSynopsisExpanded((s) => !s)}
                  className="rounded-lg"
                >
                  <View style={{ gap: 4 }}>
                    <Text
                      numberOfLines={synopsisExpanded ? undefined : 3}
                      style={{
                        color: TEXT_COLOR.secondary,
                        fontFamily: FONT.body,
                        fontSize: 13,
                        lineHeight: 19,
                      }}
                    >
                      {manga.description}
                    </Text>
                    <Text
                      style={{
                        color: BRAND_COLOR.bright,
                        fontFamily: FONT.bodyMedium,
                        fontSize: 12,
                      }}
                    >
                      {synopsisExpanded ? 'Show less' : 'Read more'}
                    </Text>
                  </View>
                </Focusable>
              ) : null}

              {/* Chapters Header + Sort & Language */}
              <View
                style={{
                  marginTop: SPACE.sm,
                  paddingTop: SPACE.md,
                  borderTopWidth: 1,
                  borderTopColor: BORDER_COLOR.subtle,
                  gap: SPACE.sm,
                }}
              >
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <Text
                    style={{
                      color: TEXT_COLOR.primary,
                      fontFamily: FONT.displayMedium,
                      fontSize: 17,
                    }}
                  >
                    Chapters ({chapters.length})
                  </Text>
                  <Focusable
                    accessibilityLabel="Toggle chapter sort order"
                    onPress={() => setSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'))}
                    className="rounded-full"
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: RADIUS.pill,
                        backgroundColor: SURFACE.low,
                        borderWidth: 1,
                        borderColor: BORDER_COLOR.subtle,
                      }}
                    >
                      <ArrowDownUp size={13} color={TEXT_COLOR.secondary} />
                      <Text
                        style={{
                          color: TEXT_COLOR.secondary,
                          fontFamily: FONT.bodyMedium,
                          fontSize: 12,
                        }}
                      >
                        {sortOrder === 'asc' ? 'Ch. 1 First' : 'Latest First'}
                      </Text>
                    </View>
                  </Focusable>
                </View>

                {languageOptions.length > 1 ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {languageOptions.map((code) => {
                      const active = code === language;
                      return (
                        <Focusable
                          key={code}
                          onPress={() => setLanguage(code)}
                          className="rounded-full"
                        >
                          <View
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 4,
                              borderRadius: RADIUS.pill,
                              backgroundColor: active
                                ? BRAND_COLOR.primary
                                : SURFACE.low,
                              borderWidth: 1,
                              borderColor: active
                                ? BRAND_COLOR.primary
                                : BORDER_COLOR.subtle,
                            }}
                          >
                            <Text
                              style={{
                                color: active
                                  ? TEXT_COLOR.primary
                                  : TEXT_COLOR.secondary,
                                fontFamily: FONT.bodyMedium,
                                fontSize: 11,
                                textTransform: 'uppercase',
                              }}
                            >
                              {code}
                            </Text>
                          </View>
                        </Focusable>
                      );
                    })}
                  </View>
                ) : null}
              </View>
            </View>
          </View>
        }
        renderItem={({ item: ch }) => {
          const isCurrent = progress?.chapterId === ch.id;
          const external = Boolean(ch.externalUrl && ch.pages <= 0);
          return (
            <View style={{ paddingHorizontal: SPACE.lg, paddingTop: SPACE.sm }}>
              <Focusable
                accessibilityLabel={formatChapterTitle(ch)}
                onPress={() => openChapter(ch)}
                className="rounded-xl"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                {(focused) => (
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      paddingHorizontal: SPACE.md,
                      paddingVertical: 12,
                      borderRadius: RADIUS.md,
                      backgroundColor: isCurrent
                        ? 'rgba(229, 9, 20, 0.14)'
                        : isTV && focused
                          ? SURFACE.high
                          : SURFACE.low,
                      borderWidth: 1,
                      borderColor: isCurrent
                        ? BRAND_COLOR.primary
                        : BORDER_COLOR.subtle,
                    }}
                  >
                    <View style={{ flex: 1, gap: 2, paddingRight: SPACE.md }}>
                      <Text
                        numberOfLines={1}
                        style={{
                          color: isCurrent
                            ? BRAND_COLOR.bright
                            : TEXT_COLOR.primary,
                          fontFamily: FONT.bodySemiBold,
                          fontSize: 14,
                        }}
                      >
                        {formatChapterTitle(ch)}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={{
                          color: TEXT_COLOR.tertiary,
                          fontFamily: FONT.body,
                          fontSize: 11,
                        }}
                      >
                        {external
                          ? 'External official reader'
                          : `${ch.pages} pages${ch.scanlationGroup ? ` · ${ch.scanlationGroup}` : ''}`}
                      </Text>
                    </View>
                    {external ? (
                      <ExternalLink size={15} color={TEXT_COLOR.tertiary} />
                    ) : isCurrent ? (
                      <Text
                        style={{
                          color: BRAND_COLOR.bright,
                          fontFamily: FONT.bodySemiBold,
                          fontSize: 11,
                        }}
                      >
                        Reading
                      </Text>
                    ) : null}
                  </View>
                )}
              </Focusable>
            </View>
          );
        }}
        ListEmptyComponent={
          chaptersLoading ? (
            <View style={{ paddingVertical: 32, alignItems: 'center' }}>
              <ActivityIndicator color={BRAND_COLOR.primary} />
            </View>
          ) : chaptersError ? (
            <StreamZErrorState
              title="Could not load chapters"
              message="Check your connection and try again."
              actionLabel="Try again"
              onAction={() => void loadChapters()}
            />
          ) : (
            <StreamZEmptyState
              title="No readable chapters in this language"
              message="Try switching the chapter language above or check back later."
            />
          )
        }
      />
    </View>
  );
};
