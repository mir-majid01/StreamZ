import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Check,
  Download,
  Lock,
  Play,
  Radio,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react-native';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import {
  clearCachedVipSession,
  getVipRequireKeyEachTime,
  setVipRequireKeyEachTime,
  validateVipAccess,
} from '@/src/firebase/vip/api';
import {
  ADULT_CATEGORIES,
  ADULT_SORT_OPTIONS,
  fetchAdultVideos,
  loadVipCustomFeed,
  resolveAdultVideoStreams,
  type AdultSortOrder,
  type AdultStreamQuality,
  type AdultVideoItem,
  type VipStreamEntry,
} from '@/src/services/AdultCatalogService';
import {
  deleteVipDownload,
  downloadVipVideo,
  subscribeVipDownloads,
  type VipDownloadEntry,
} from '@/src/services/VipDownloadService';
import type { RootStackScreenProps } from '@/src/navigation/types';
import type { MediaItem } from '@/src/types';

type VaultTab = 'videos' | 'streams' | 'downloads';

const formatBytes = (bytes: number): string => {
  if (bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
};

const syntheticMediaItem = (id: string, title: string, overview: string): MediaItem => ({
  id: Math.abs(id.split('').reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) | 0, 991)),
  title,
  overview,
  poster_path: null,
  backdrop_path: null,
  media_type: 'movie',
});

export const AdultVaultScreen = ({
  navigation,
}: RootStackScreenProps<'AdultVault'>) => {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  const [verifying, setVerifying] = useState(true);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [requireKeyEachTime, setRequireKeyState] = useState(false);

  const [tab, setTab] = useState<VaultTab>('videos');
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState(ADULT_CATEGORIES[0]);
  const [sortOrder, setSortOrder] = useState<AdultSortOrder>('top-weekly');

  const [videos, setVideos] = useState<AdultVideoItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loadingVideos, setLoadingVideos] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [streams, setStreams] = useState<VipStreamEntry[]>([]);
  const [streamsTitle, setStreamsTitle] = useState('VIP Streams');
  const [streamsConfigured, setStreamsConfigured] = useState(false);

  const [downloads, setDownloads] = useState<VipDownloadEntry[]>([]);
  const [qualityPicker, setQualityPicker] = useState<{
    video: AdultVideoItem;
    qualities: AdultStreamQuality[];
    headers: Record<string, string>;
  } | null>(null);

  const cols = width >= 900 ? 4 : width >= 600 ? 3 : 2;
  const gridGap = 10;
  const cardWidth = Math.floor((width - 32 - gridGap * (cols - 1)) / cols);

  const loadVideosPage = useCallback(
    async (targetPage: number, append: boolean, searchText: string, catQuery: string, order: AdultSortOrder) => {
      if (append) setLoadingMore(true);
      else setLoadingVideos(true);
      setError(null);
      try {
        const res = await fetchAdultVideos({
          query: searchText.trim() || undefined,
          categoryQuery: catQuery,
          order,
          page: targetPage,
        });
        setPage(res.page);
        setTotalPages(res.totalPages);
        setVideos((prev) => {
          if (!append) return res.items;
          const seen = new Set(prev.map((v) => v.id));
          return [...prev, ...res.items.filter((v) => !seen.has(v.id))];
        });
      } catch (e) {
        if (!append) setVideos([]);
        setError(e instanceof Error ? e.message : 'Unable to load 18+ catalog.');
      } finally {
        setLoadingVideos(false);
        setLoadingMore(false);
      }
    },
    [],
  );

  const verifyAndInit = useCallback(async () => {
    setVerifying(true);
    setError(null);
    try {
      const [verdict, lockPref] = await Promise.all([
        validateVipAccess(),
        getVipRequireKeyEachTime(),
      ]);
      if (!verdict.active) {
        await clearCachedVipSession();
        navigation.goBack();
        return;
      }
      setExpiresAt(verdict.expiresAt);
      setRequireKeyState(lockPref);
    } catch {
      navigation.goBack();
      return;
    } finally {
      setVerifying(false);
    }

    void loadVipCustomFeed()
      .then((feed) => {
        setStreams(feed.items);
        setStreamsTitle(feed.title);
        setStreamsConfigured(feed.configured);
      })
      .catch(() => {
        setStreams([]);
        setStreamsConfigured(false);
      });
  }, [navigation]);

  useEffect(() => {
    void verifyAndInit();
    return subscribeVipDownloads(setDownloads);
  }, [verifyAndInit]);

  useEffect(() => {
    if (verifying || tab !== 'videos') return;
    const timer = setTimeout(
      () => {
        void loadVideosPage(1, false, query, selectedCategory.query, sortOrder);
      },
      query.trim() ? 350 : 0,
    );
    return () => clearTimeout(timer);
  }, [verifying, tab, query, selectedCategory, sortOrder, loadVideosPage]);

  const handleToggleRequireKey = async (next: boolean) => {
    setRequireKeyState(next);
    await setVipRequireKeyEachTime(next);
  };

  const handlePlayVideo = async (video: AdultVideoItem) => {
    if (resolvingId) return;
    setResolvingId(video.id);
    try {
      const resolved = await resolveAdultVideoStreams(video.id);
      navigation.navigate('Player', {
        item: syntheticMediaItem(video.id, video.title, video.tags.join(' · ')),
        title: video.title,
        videoUrl: resolved.bestPlaybackUrl,
        customHeaders: resolved.headers,
        directPlayback: true,
        privateVault: true,
      });
    } catch (e) {
      Alert.alert('Playback unavailable', e instanceof Error ? e.message : 'Unable to load stream.');
    } finally {
      setResolvingId(null);
    }
  };

  const handleRequestDownload = async (video: AdultVideoItem) => {
    if (resolvingId) return;
    setResolvingId(video.id);
    try {
      const resolved = await resolveAdultVideoStreams(video.id);
      if (resolved.mp4Qualities.length === 0) {
        Alert.alert('Download unavailable', 'No downloadable MP4 source was found for this video.');
        return;
      }
      if (resolved.mp4Qualities.length === 1) {
        const only = resolved.mp4Qualities[0];
        void startDownload(video, only, resolved.headers);
        return;
      }
      setQualityPicker({
        video,
        qualities: resolved.mp4Qualities,
        headers: resolved.headers,
      });
    } catch (e) {
      Alert.alert('Download unavailable', e instanceof Error ? e.message : 'Unable to fetch download link.');
    } finally {
      setResolvingId(null);
    }
  };

  const startDownload = async (
    video: AdultVideoItem,
    quality: AdultStreamQuality,
    headers: Record<string, string>,
  ) => {
    setQualityPicker(null);
    setTab('downloads');
    try {
      await downloadVipVideo({
        id: video.id,
        title: video.title,
        thumbUrl: video.thumbUrl,
        mp4Url: quality.url,
        qualityLabel: quality.label,
        durationLabel: video.durationLabel,
        headers,
      });
    } catch (e) {
      Alert.alert('Download failed', e instanceof Error ? e.message : 'Could not save video.');
    }
  };

  const openOfflineDownload = (entry: VipDownloadEntry) => {
    if (entry.status !== 'completed') return;
    navigation.navigate('Player', {
      item: syntheticMediaItem(entry.id, entry.title, `Offline ${entry.qualityLabel}`),
      title: entry.title,
      videoUrl: entry.localUri,
      directPlayback: true,
      privateVault: true,
    });
  };

  const openCustomStream = (entry: VipStreamEntry) => {
    if (entry.isLive) {
      navigation.navigate('LivePlayer', {
        channel: {
          id: entry.id,
          name: entry.title,
          streamUrl: entry.streamUrl,
          logoUrl: entry.posterUrl,
          categories: entry.category ? [entry.category] : [streamsTitle],
          eventTitles: [],
          headers: entry.headers,
        },
        stream: {
          url: entry.streamUrl,
          headers: entry.headers ?? {},
          embedUrl: entry.streamUrl,
        },
        privateVault: true,
      });
      return;
    }

    navigation.navigate('Player', {
      item: syntheticMediaItem(entry.id, entry.title, entry.category ?? streamsTitle),
      title: entry.title,
      videoUrl: entry.streamUrl,
      customHeaders: entry.headers,
      directPlayback: true,
      privateVault: true,
    });
  };

  const displayedStreams = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return streams;
    return streams.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.category?.toLowerCase().includes(q) ?? false),
    );
  }, [streams, query]);

  const downloadedIds = useMemo(
    () => new Set(downloads.filter((d) => d.status === 'completed').map((d) => d.id)),
    [downloads],
  );

  if (verifying) {
    return (
      <View style={[styles.container, styles.centered]}>
        <ActivityIndicator color="#E50914" size="large" />
        <Text size="sm" style={{ color: '#9CA3AF', marginTop: 12 }}>
          Verifying VIP access…
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top + 8 }]}>
      <HStack className="items-center justify-between px-4 pb-2">
        <HStack space="sm" className="items-center">
          <Pressable onPress={() => navigation.goBack()} hitSlop={12} style={styles.backBtn}>
            <ArrowLeft size={20} color="#FFFFFF" />
          </Pressable>
          <VStack>
            <HStack space="xs" className="items-center">
              <Text size="lg" bold className="text-white">
                18+ VIP Vault
              </Text>
              <View style={styles.badge}>
                <Text size="2xs" bold style={{ color: '#E50914' }}>
                  VIP
                </Text>
              </View>
            </HStack>
            {expiresAt ? (
              <Text size="2xs" style={{ color: '#9CA3AF' }}>
                Valid until {new Date(expiresAt).toLocaleDateString()} · History off
              </Text>
            ) : (
              <Text size="2xs" style={{ color: '#9CA3AF' }}>
                Private mode · History disabled
              </Text>
            )}
          </VStack>
        </HStack>

        <Pressable onPress={() => navigation.goBack()} style={styles.lockBtn}>
          <Lock size={14} color="#FFFFFF" />
          <Text size="xs" bold className="text-white">
            Lock
          </Text>
        </Pressable>
      </HStack>

      <View style={styles.lockPrefCard}>
        <VStack style={{ flex: 1, paddingRight: 12 }}>
          <Text size="xs" bold className="text-white">
            Ask VIP Key Every Time
          </Text>
          <Text size="2xs" style={{ color: '#9CA3AF' }}>
            {requireKeyEachTime
              ? 'Locked: key required each time you enter.'
              : 'Unlocked: opens directly while your VIP pass is active.'}
          </Text>
        </VStack>
        <Switch
          value={requireKeyEachTime}
          onValueChange={(v) => void handleToggleRequireKey(v)}
          trackColor={{ false: '#374151', true: '#E50914' }}
          thumbColor="#FFFFFF"
        />
      </View>

      <View style={styles.searchWrap}>
        <Search size={16} color="#9CA3AF" />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search 18+ videos, tags, categories…"
          placeholderTextColor="#6B7280"
          style={styles.searchInput}
          autoCorrect={false}
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} hitSlop={10}>
            <X size={16} color="#9CA3AF" />
          </Pressable>
        ) : null}
      </View>

      <HStack space="sm" className="px-4 py-2">
        {(
          [
            ['videos', '18+ Videos'],
            ['streams', streamsTitle],
            ['downloads', `Downloads (${downloads.length})`],
          ] as [VaultTab, string][]
        ).map(([key, label]) => {
          const active = tab === key;
          return (
            <Pressable
              key={key}
              onPress={() => setTab(key)}
              style={[styles.tabPill, active && styles.tabPillActive]}
            >
              <Text size="xs" bold style={{ color: active ? '#FFFFFF' : '#9CA3AF' }}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </HStack>

      {tab === 'videos' ? (
        <View style={{ flex: 1 }}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipRow}
            style={{ maxHeight: 38 }}
          >
            {ADULT_SORT_OPTIONS.map((opt) => {
              const active = sortOrder === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => setSortOrder(opt.id)}
                  style={[styles.sortChip, active && styles.sortChipActive]}
                >
                  <Text size="2xs" bold style={{ color: active ? '#FFFFFF' : '#9CA3AF' }}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipRow}
            style={{ maxHeight: 42, marginTop: 4 }}
          >
            {ADULT_CATEGORIES.map((cat) => {
              const active = selectedCategory.id === cat.id && !query.trim();
              return (
                <Pressable
                  key={cat.id}
                  onPress={() => {
                    setQuery('');
                    setSelectedCategory(cat);
                  }}
                  style={[styles.catChip, active && styles.catChipActive]}
                >
                  <Text size="xs" bold style={{ color: active ? '#FFFFFF' : '#D1D5DB' }}>
                    {cat.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {loadingVideos ? (
            <View style={styles.centered}>
              <ActivityIndicator color="#E50914" size="large" />
            </View>
          ) : error ? (
            <View style={styles.centered}>
              <Text size="sm" style={{ color: '#FCA5A5', textAlign: 'center' }}>
                {error}
              </Text>
              <Pressable
                onPress={() =>
                  void loadVideosPage(1, false, query, selectedCategory.query, sortOrder)
                }
                style={[styles.tabPill, styles.tabPillActive, { marginTop: 12 }]}
              >
                <Text size="xs" bold className="text-white">
                  Retry
                </Text>
              </Pressable>
            </View>
          ) : (
            <FlatList
              key={`grid-${cols}`}
              data={videos}
              keyExtractor={(item) => item.id}
              numColumns={cols}
              contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
              columnWrapperStyle={{ gap: gridGap, marginBottom: 12 }}
              renderItem={({ item }) => {
                const isBusy = resolvingId === item.id;
                const isSaved = downloadedIds.has(item.id);
                return (
                  <View style={[styles.videoCard, { width: cardWidth }]}>
                    <Pressable onPress={() => void handlePlayVideo(item)}>
                      <View style={styles.thumbWrap}>
                        <Image source={{ uri: item.thumbUrl }} style={styles.thumbImg} />
                        <View style={styles.durationPill}>
                          <Text size="2xs" bold className="text-white">
                            {item.durationLabel}
                          </Text>
                        </View>
                        {isBusy ? (
                          <View style={styles.busyOverlay}>
                            <ActivityIndicator color="#FFFFFF" />
                          </View>
                        ) : (
                          <View style={styles.playBadge}>
                            <Play size={14} color="#FFFFFF" fill="#FFFFFF" />
                          </View>
                        )}
                      </View>
                    </Pressable>

                    <View style={styles.cardBody}>
                      <Pressable onPress={() => void handlePlayVideo(item)}>
                        <Text size="xs" bold numberOfLines={2} className="text-white">
                          {item.title}
                        </Text>
                      </Pressable>
                      <HStack className="items-center justify-between mt-2">
                        <HStack space="xs" className="items-center">
                          <Star size={11} color="#FBBF24" fill="#FBBF24" />
                          <Text size="2xs" style={{ color: '#9CA3AF' }}>
                            {item.rating}
                          </Text>
                        </HStack>
                        <Pressable
                          onPress={() => void handleRequestDownload(item)}
                          disabled={isBusy}
                          style={[styles.dlBtn, isSaved && styles.dlBtnSaved]}
                        >
                          {isSaved ? (
                            <Check size={12} color="#34D399" />
                          ) : (
                            <Download size={12} color="#FFFFFF" />
                          )}
                          <Text
                            size="2xs"
                            bold
                            style={{ color: isSaved ? '#34D399' : '#FFFFFF' }}
                          >
                            {isSaved ? 'Saved' : 'Save'}
                          </Text>
                        </Pressable>
                      </HStack>
                    </View>
                  </View>
                );
              }}
              ListEmptyComponent={
                <View style={styles.emptyBox}>
                  <Text size="sm" style={{ color: '#9CA3AF' }}>
                    No videos matched your search.
                  </Text>
                </View>
              }
              ListFooterComponent={
                page < totalPages ? (
                  <Pressable
                    onPress={() =>
                      void loadVideosPage(page + 1, true, query, selectedCategory.query, sortOrder)
                    }
                    disabled={loadingMore}
                    style={styles.loadMoreBtn}
                  >
                    {loadingMore ? (
                      <ActivityIndicator color="#FFFFFF" size="small" />
                    ) : (
                      <Text size="xs" bold className="text-white">
                        Load More Videos
                      </Text>
                    )}
                  </Pressable>
                ) : null
              }
            />
          )}
        </View>
      ) : tab === 'streams' ? (
        <FlatList
          data={displayedStreams}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Radio size={28} color="#6B7280" />
              <Text size="sm" bold className="text-white mt-3">
                {streamsConfigured ? 'No streams matched' : 'No custom VIP playlist configured'}
              </Text>
              <Text size="xs" style={{ color: '#9CA3AF', textAlign: 'center', marginTop: 6 }}>
                {streamsConfigured
                  ? 'Try clearing the search filter.'
                  : 'Admins can attach a custom 18+ M3U or JSON feed in StreamZ Admin → VIP Keys & Playlist.'}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable onPress={() => openCustomStream(item)} style={styles.streamRow}>
              {item.posterUrl ? (
                <Image source={{ uri: item.posterUrl }} style={styles.streamThumb} />
              ) : (
                <View style={[styles.streamThumb, styles.centered]}>
                  <Play size={18} color="#E50914" />
                </View>
              )}
              <VStack style={{ flex: 1 }}>
                <Text size="sm" bold numberOfLines={1} className="text-white">
                  {item.title}
                </Text>
                <Text size="xs" style={{ color: '#9CA3AF' }}>
                  {item.category ?? (item.isLive ? 'Live Stream' : 'VIP Video')}
                </Text>
              </VStack>
              <Play size={18} color="#E50914" />
            </Pressable>
          )}
        />
      ) : (
        <FlatList
          data={downloads}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Download size={28} color="#6B7280" />
              <Text size="sm" bold className="text-white mt-3">
                No VIP Downloads yet
              </Text>
              <Text size="xs" style={{ color: '#9CA3AF', textAlign: 'center', marginTop: 6 }}>
                Tap Save on any 18+ video to download it privately inside the VIP Vault.
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => openOfflineDownload(item)}
              style={styles.streamRow}
            >
              {item.thumbUrl ? (
                <Image source={{ uri: item.thumbUrl }} style={styles.streamThumb} />
              ) : (
                <View style={[styles.streamThumb, styles.centered]}>
                  <Play size={18} color="#E50914" />
                </View>
              )}
              <VStack style={{ flex: 1 }}>
                <Text size="sm" bold numberOfLines={1} className="text-white">
                  {item.title}
                </Text>
                <Text size="xs" style={{ color: item.status === 'failed' ? '#FCA5A5' : '#9CA3AF' }}>
                  {item.status === 'downloading'
                    ? `Downloading (${item.qualityLabel})…`
                    : item.status === 'completed'
                      ? `${item.qualityLabel} · ${formatBytes(item.sizeBytes)} · ${item.durationLabel}`
                      : item.errorMessage ?? 'Download failed'}
                </Text>
              </VStack>
              {item.status === 'downloading' ? (
                <ActivityIndicator color="#E50914" size="small" />
              ) : item.status === 'completed' ? (
                <Play size={18} color="#E50914" />
              ) : null}
              <Pressable
                onPress={() => void deleteVipDownload(item.id)}
                hitSlop={10}
                style={{ padding: 6 }}
              >
                <Trash2 size={16} color="#9CA3AF" />
              </Pressable>
            </Pressable>
          )}
        />
      )}

      <Modal
        visible={qualityPicker !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setQualityPicker(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text size="md" bold className="text-white">
              Choose Download Quality
            </Text>
            <Text size="xs" numberOfLines={2} style={{ color: '#9CA3AF', marginTop: 4 }}>
              {qualityPicker?.video.title}
            </Text>
            <VStack space="sm" className="mt-4">
              {(qualityPicker?.qualities ?? []).map((q) => (
                <Pressable
                  key={q.label}
                  onPress={() => {
                    if (qualityPicker) {
                      void startDownload(qualityPicker.video, q, qualityPicker.headers);
                    }
                  }}
                  style={styles.qualityRow}
                >
                  <Text size="sm" bold className="text-white">
                    {q.label} MP4
                  </Text>
                  <Download size={16} color="#E50914" />
                </Pressable>
              ))}
            </VStack>
            <Pressable onPress={() => setQualityPicker(null)} style={styles.modalCancel}>
              <Text size="xs" bold style={{ color: '#9CA3AF' }}>
                Cancel
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0A0A0D' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    backgroundColor: 'rgba(229,9,20,0.16)',
    borderColor: 'rgba(229,9,20,0.45)',
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
  },
  lockBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255,255,255,0.08)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  lockPrefCard: {
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: '#14141A',
    borderWidth: 1,
    borderColor: '#23232D',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  searchWrap: {
    marginHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#16161D',
    borderWidth: 1,
    borderColor: '#262632',
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 42,
  },
  searchInput: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 13,
  },
  tabPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#16161D',
    borderWidth: 1,
    borderColor: '#262632',
  },
  tabPillActive: {
    backgroundColor: '#E50914',
    borderColor: '#E50914',
  },
  chipRow: {
    paddingHorizontal: 16,
    gap: 8,
    alignItems: 'center',
  },
  sortChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#14141A',
    borderWidth: 1,
    borderColor: '#262632',
  },
  sortChipActive: {
    backgroundColor: '#272734',
    borderColor: '#E50914',
  },
  catChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#181820',
    borderWidth: 1,
    borderColor: '#2C2C38',
  },
  catChipActive: {
    backgroundColor: '#E50914',
    borderColor: '#E50914',
  },
  videoCard: {
    backgroundColor: '#14141A',
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#23232D',
  },
  thumbWrap: {
    width: '100%',
    aspectRatio: 16 / 10,
    backgroundColor: '#000',
    position: 'relative',
  },
  thumbImg: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  durationPill: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    backgroundColor: 'rgba(0,0,0,0.78)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  playBadge: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(229,9,20,0.9)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  busyOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: {
    padding: 8,
  },
  dlBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(255,255,255,0.1)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  dlBtnSaved: {
    backgroundColor: 'rgba(52,211,153,0.14)',
  },
  loadMoreBtn: {
    marginTop: 8,
    marginBottom: 16,
    alignSelf: 'center',
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: '#1F1F29',
    borderWidth: 1,
    borderColor: '#2E2E3B',
  },
  streamRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 10,
    marginBottom: 8,
    borderRadius: 12,
    backgroundColor: '#15151C',
    borderWidth: 1,
    borderColor: '#242430',
  },
  streamThumb: {
    width: 68,
    height: 46,
    borderRadius: 8,
    backgroundColor: '#1F1F28',
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 56,
    paddingHorizontal: 24,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#16161E',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#2A2A36',
  },
  qualityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: '#1E1E28',
    borderWidth: 1,
    borderColor: '#2D2D3B',
  },
  modalCancel: {
    marginTop: 14,
    alignItems: 'center',
    paddingVertical: 8,
  },
});
