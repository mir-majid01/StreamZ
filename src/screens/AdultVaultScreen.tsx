import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Check,
  Download,
  Cloud,
  Grid,
  Link2,
  Lock,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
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
  listVipDownloads,
  subscribeVipDownloads,
  type VipDownloadEntry,
} from '@/src/services/VipDownloadService';
import {
  listVipFavorites,
  subscribeVipFavorites,
  toggleVipFavorite,
  type VipFavoriteEntry,
} from '@/src/services/VipFavoritesService';
import {
  addStoredTelegramChannel,
  addStoredTeraboxLink,
  loadTelegramFeed,
  loadTeraboxFeed,
  loadVipExtraSources,
  removeStoredTelegramChannel,
  removeStoredTeraboxLink,
  type VipExtraItem,
} from '@/src/services/VipExtraSourcesService';
import type { RootStackScreenProps } from '@/src/navigation/types';

type VaultTab =
  | 'videos'
  | 'favorites'
  | 'streams'
  | 'telegram'
  | 'terabox'
  | 'downloads';

const formatBytes = (bytes: number): string => {
  if (bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
};

const formatViews = (views: number): string => {
  if (!Number.isFinite(views) || views <= 0) return '0';
  if (views >= 1_000_000_000) return `${(views / 1_000_000_000).toFixed(1)}B`;
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1)}M`;
  if (views >= 1_000) return `${(views / 1_000).toFixed(1)}K`;
  return String(Math.round(views));
};

const shortTeraboxLink = (link: string): string => {
  try {
    const parsed = new URL(link);
    const code = parsed.pathname.split('/').filter(Boolean).pop() ?? '';
    const host = parsed.hostname.replace(/^www\./, '');
    return code ? `${host}/s/${code.slice(0, 9)}${code.length > 9 ? '…' : ''}` : host;
  } catch {
    return link.slice(0, 32);
  }
};

const isRequestCanceledError = (err: unknown): boolean => {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && /cancel(?:ed|led)|abort/i.test(err);
  }
  const e = err as { name?: string; message?: string };
  if (e.name === 'AbortError') return true;
  return /request has been cancel(?:ed|led)|request was aborted|aborted|cancel(?:ed|led)/i.test(
    e.message ?? '',
  );
};

export const AdultVaultScreen = ({
  navigation,
}: RootStackScreenProps<'AdultVault'>) => {
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();
  const { width, height } = useWindowDimensions();

  // Always base grid geometry on portrait width so returning from a landscape
  // video never causes cards/thumbnails to flash or zoom in.
  const layoutWidth = Math.min(width, height);
  const cols = layoutWidth >= 900 ? 4 : layoutWidth >= 600 ? 3 : 2;
  const gridGap = 12;
  const cardWidth = Math.floor((layoutWidth - 32 - gridGap * (cols - 1)) / cols);
  const thumbHeight = Math.round((cardWidth * 10) / 16);

  const [verifying, setVerifying] = useState(true);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [requireKeyEachTime, setRequireKeyState] = useState(false);

  const [tab, setTab] = useState<VaultTab>('videos');
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState(ADULT_CATEGORIES[0]);
  const [sortOrder, setSortOrder] = useState<AdultSortOrder>('latest');

  const [videos, setVideos] = useState<AdultVideoItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loadingVideos, setLoadingVideos] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [streams, setStreams] = useState<VipStreamEntry[]>([]);
  const [streamsTitle, setStreamsTitle] = useState('VIP Streams');
  const [streamsConfigured, setStreamsConfigured] = useState(false);
  const [streamsRefreshing, setStreamsRefreshing] = useState(false);

  const [telegramChannels, setTelegramChannels] = useState<string[]>([]);
  const [telegramStored, setTelegramStored] = useState<string[]>([]);
  const [telegramItems, setTelegramItems] = useState<VipExtraItem[]>([]);
  const [telegramErrors, setTelegramErrors] = useState<string[]>([]);
  const [telegramInput, setTelegramInput] = useState('');
  const [telegramLoading, setTelegramLoading] = useState(false);
  const [telegramAdding, setTelegramAdding] = useState(false);

  const [teraboxLinks, setTeraboxLinks] = useState<string[]>([]);
  const [teraboxStored, setTeraboxStored] = useState<string[]>([]);
  const [teraboxItems, setTeraboxItems] = useState<VipExtraItem[]>([]);
  const [teraboxErrors, setTeraboxErrors] = useState<string[]>([]);
  const [teraboxInput, setTeraboxInput] = useState('');
  const [teraboxLoading, setTeraboxLoading] = useState(false);
  const [teraboxAdding, setTeraboxAdding] = useState(false);

  const [refreshingLocalTab, setRefreshingLocalTab] = useState<VaultTab | null>(null);
  const [refreshCycle, setRefreshCycle] = useState(0);

  const [downloads, setDownloads] = useState<VipDownloadEntry[]>([]);
  const [favorites, setFavorites] = useState<VipFavoriteEntry[]>([]);
  const [allCategoriesOpen, setAllCategoriesOpen] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [qualityPicker, setQualityPicker] = useState<{
    video: AdultVideoItem;
    qualities: AdultStreamQuality[];
    headers: Record<string, string>;
  } | null>(null);

  const mountedRef = useRef(true);
  const isFocusedRef = useRef(isFocused);
  const appStateRef = useRef(AppState.currentState);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const telegramLoadedRef = useRef(false);
  const teraboxLoadedRef = useRef(false);

  useEffect(() => {
    isFocusedRef.current = isFocused;
  }, [isFocused]);

  useEffect(() => {
    mountedRef.current = true;
    const appSub = AppState.addEventListener('change', (nextState) => {
      appStateRef.current = nextState;
      if (nextState !== 'active') {
        setResolvingId(null);
        setActionNotice(null);
      }
    });
    return () => {
      mountedRef.current = false;
      appSub.remove();
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

  const showInlineNotice = useCallback((message: string) => {
    if (!mountedRef.current || !isFocusedRef.current || appStateRef.current !== 'active') {
      return;
    }
    setActionNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setActionNotice(null);
    }, 4500);
  }, []);

  const loadVideosPage = useCallback(
    async (
      targetPage: number,
      append: boolean,
      searchText: string,
      catQuery: string,
      order: AdultSortOrder,
      isRefresh = false,
    ) => {
      if (isRefresh) setRefreshing(true);
      else if (append) setLoadingMore(true);
      else setLoadingVideos(true);
      setError(null);
      try {
        const res = await fetchAdultVideos({
          query: searchText.trim() || undefined,
          categoryQuery: catQuery,
          order,
          page: targetPage,
        });
        if (!mountedRef.current) return;
        setPage(res.page);
        setTotalPages(res.totalPages);
        setVideos((prev) => {
          if (!append) return res.items;
          const seen = new Set(prev.map((v) => v.id));
          return [...prev, ...res.items.filter((v) => !seen.has(v.id))];
        });
      } catch (e) {
        if (!mountedRef.current || isRequestCanceledError(e) || appStateRef.current !== 'active') {
          return;
        }
        if (!append) setVideos([]);
        setError(e instanceof Error ? e.message : 'Unable to load catalog.');
      } finally {
        if (mountedRef.current) {
          setLoadingVideos(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [],
  );

  const loadCustomStreams = useCallback(async (withSpinner = false) => {
    if (withSpinner) setStreamsRefreshing(true);
    try {
      const feed = await loadVipCustomFeed();
      if (!mountedRef.current) return;
      setStreams(feed.items);
      setStreamsTitle(feed.title);
      setStreamsConfigured(feed.configured);
    } catch {
      if (!mountedRef.current) return;
      setStreams([]);
      setStreamsConfigured(false);
    } finally {
      if (mountedRef.current && withSpinner) setStreamsRefreshing(false);
    }
  }, []);

  const loadTelegramSection = useCallback(async () => {
    setTelegramLoading(true);
    try {
      const sources = await loadVipExtraSources();
      if (!mountedRef.current) return;
      setTelegramChannels(sources.telegramChannels);
      setTelegramStored(sources.telegramStored);
      if (sources.telegramChannels.length === 0) {
        setTelegramItems([]);
        setTelegramErrors([]);
        return;
      }
      const feed = await loadTelegramFeed(sources.telegramChannels);
      if (!mountedRef.current) return;
      setTelegramItems(feed.items);
      setTelegramErrors(feed.errors);
    } catch (e) {
      if (!mountedRef.current) return;
      setTelegramItems([]);
      setTelegramErrors([
        e instanceof Error ? e.message : 'Unable to load Telegram channels.',
      ]);
    } finally {
      if (mountedRef.current) setTelegramLoading(false);
    }
  }, []);

  const loadTeraboxSection = useCallback(async () => {
    setTeraboxLoading(true);
    try {
      const sources = await loadVipExtraSources();
      if (!mountedRef.current) return;
      setTeraboxLinks(sources.teraboxLinks);
      setTeraboxStored(sources.teraboxStored);
      if (sources.teraboxLinks.length === 0) {
        setTeraboxItems([]);
        setTeraboxErrors([]);
        return;
      }
      const feed = await loadTeraboxFeed(sources.teraboxLinks);
      if (!mountedRef.current) return;
      setTeraboxItems(feed.items);
      setTeraboxErrors(feed.errors);
    } catch (e) {
      if (!mountedRef.current) return;
      setTeraboxItems([]);
      setTeraboxErrors([e instanceof Error ? e.message : 'Unable to load Terabox links.']);
    } finally {
      if (mountedRef.current) setTeraboxLoading(false);
    }
  }, []);

  const verifyAndInit = useCallback(async () => {
    setVerifying(true);
    setError(null);
    try {
      const [verdict, lockPref] = await Promise.all([
        validateVipAccess(),
        getVipRequireKeyEachTime(),
      ]);
      if (!mountedRef.current) return;
      if (!verdict.active) {
        await clearCachedVipSession();
        if (mountedRef.current && isFocusedRef.current) {
          navigation.goBack();
        }
        return;
      }
      setExpiresAt(verdict.expiresAt);
      setRequireKeyState(lockPref);
    } catch {
      if (mountedRef.current && isFocusedRef.current) {
        navigation.goBack();
      }
      return;
    } finally {
      if (mountedRef.current) {
        setVerifying(false);
      }
    }

    void loadCustomStreams();
  }, [navigation, loadCustomStreams]);

  useEffect(() => {
    void verifyAndInit();
    const unsubDownloads = subscribeVipDownloads(setDownloads);
    const unsubFavorites = subscribeVipFavorites(setFavorites);
    return () => {
      unsubDownloads();
      unsubFavorites();
    };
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

  useEffect(() => {
    if (verifying || tab !== 'telegram' || telegramLoadedRef.current) return;
    telegramLoadedRef.current = true;
    void loadTelegramSection();
  }, [verifying, tab, loadTelegramSection]);

  useEffect(() => {
    if (verifying || tab !== 'terabox' || teraboxLoadedRef.current) return;
    teraboxLoadedRef.current = true;
    void loadTeraboxSection();
  }, [verifying, tab, loadTeraboxSection]);

  const handleToggleRequireKey = async (next: boolean) => {
    setRequireKeyState(next);
    await setVipRequireKeyEachTime(next);
  };

  // Every VIP item opens its portrait detail screen before playback. Playback is
  // only started from that screen so the user always gets metadata, description,
  // download options and related actions first.
  const openVideoDetail = useCallback(
    (video: AdultVideoItem) => {
      setActionNotice(null);
      navigation.navigate('VipDetail', { source: 'catalog', video });
    },
    [navigation],
  );

  const openStreamDetail = useCallback(
    (entry: VipStreamEntry) => {
      setActionNotice(null);
      navigation.navigate('VipDetail', {
        source: 'stream',
        stream: entry,
        sectionTitle: streamsTitle,
      });
    },
    [navigation, streamsTitle],
  );

  const openDownloadDetail = useCallback(
    (entry: VipDownloadEntry) => {
      setActionNotice(null);
      navigation.navigate('VipDetail', { source: 'download', download: entry });
    },
    [navigation],
  );

  const openExtraDetail = useCallback(
    (item: VipExtraItem) => {
      setActionNotice(null);
      navigation.navigate('VipDetail', { source: 'extra', item });
    },
    [navigation],
  );

  const handleRefreshActiveSection = useCallback(async () => {
    if (tab === 'videos') {
      if (refreshing || loadingVideos) return;
      const maxFreshPage = Math.min(Math.max(1, totalPages), 5);
      const nextPage = maxFreshPage > 1 ? (refreshCycle % maxFreshPage) + 1 : 1;
      setRefreshCycle((count) => count + 1);
      await loadVideosPage(nextPage, false, query, selectedCategory.query, sortOrder, true);
      if (nextPage !== 1) showInlineNotice(`Showing fresh picks from page ${nextPage}.`);
      return;
    }
    if (tab === 'streams') {
      if (streamsRefreshing) return;
      await loadCustomStreams(true);
      showInlineNotice('VIP streams refreshed.');
      return;
    }
    if (tab === 'telegram') {
      if (telegramLoading) return;
      await loadTelegramSection();
      showInlineNotice('Telegram channels refreshed.');
      return;
    }
    if (tab === 'terabox') {
      if (teraboxLoading) return;
      await loadTeraboxSection();
      showInlineNotice('Terabox links refreshed.');
      return;
    }
    if (refreshingLocalTab) return;
    setRefreshingLocalTab(tab);
    try {
      if (tab === 'favorites') setFavorites(await listVipFavorites());
      else if (tab === 'downloads') setDownloads(await listVipDownloads());
      showInlineNotice(tab === 'favorites' ? 'Favorites refreshed.' : 'Downloads refreshed.');
    } catch {
      showInlineNotice('Refresh failed.');
    } finally {
      if (mountedRef.current) setRefreshingLocalTab(null);
    }
  }, [
    tab,
    refreshing,
    loadingVideos,
    totalPages,
    refreshCycle,
    query,
    selectedCategory,
    sortOrder,
    loadVideosPage,
    streamsRefreshing,
    loadCustomStreams,
    telegramLoading,
    loadTelegramSection,
    teraboxLoading,
    loadTeraboxSection,
    refreshingLocalTab,
    showInlineNotice,
  ]);

  const handleAddTelegramChannel = useCallback(async () => {
    const raw = telegramInput.trim();
    if (!raw || telegramAdding || telegramLoading) return;
    setTelegramAdding(true);
    try {
      const nextStored = await addStoredTelegramChannel(raw);
      if (!mountedRef.current) return;
      setTelegramStored(nextStored);
      setTelegramInput('');
      await loadTelegramSection();
      showInlineNotice('Telegram channel added.');
    } catch (e) {
      showInlineNotice(e instanceof Error ? e.message : 'Could not add channel.');
    } finally {
      if (mountedRef.current) setTelegramAdding(false);
    }
  }, [telegramInput, telegramAdding, telegramLoading, loadTelegramSection, showInlineNotice]);

  const handleRemoveTelegramChannel = useCallback(
    async (channel: string) => {
      if (telegramAdding || telegramLoading) return;
      setTelegramAdding(true);
      try {
        await removeStoredTelegramChannel(channel);
        if (!mountedRef.current) return;
        await loadTelegramSection();
        showInlineNotice(`Removed @${channel}.`);
      } catch {
        showInlineNotice('Could not remove channel.');
      } finally {
        if (mountedRef.current) setTelegramAdding(false);
      }
    },
    [telegramAdding, telegramLoading, loadTelegramSection, showInlineNotice],
  );

  const handleAddTeraboxLink = useCallback(async () => {
    const raw = teraboxInput.trim();
    if (!raw || teraboxAdding || teraboxLoading) return;
    setTeraboxAdding(true);
    try {
      const nextStored = await addStoredTeraboxLink(raw);
      if (!mountedRef.current) return;
      setTeraboxStored(nextStored);
      setTeraboxInput('');
      await loadTeraboxSection();
      showInlineNotice('Terabox link added.');
    } catch (e) {
      showInlineNotice(e instanceof Error ? e.message : 'Could not add Terabox link.');
    } finally {
      if (mountedRef.current) setTeraboxAdding(false);
    }
  }, [teraboxInput, teraboxAdding, teraboxLoading, loadTeraboxSection, showInlineNotice]);

  const handleRemoveTeraboxLink = useCallback(
    async (url: string) => {
      if (teraboxAdding || teraboxLoading) return;
      setTeraboxAdding(true);
      try {
        await removeStoredTeraboxLink(url);
        if (!mountedRef.current) return;
        await loadTeraboxSection();
        showInlineNotice('Terabox link removed.');
      } catch {
        showInlineNotice('Could not remove Terabox link.');
      } finally {
        if (mountedRef.current) setTeraboxAdding(false);
      }
    },
    [teraboxAdding, teraboxLoading, loadTeraboxSection, showInlineNotice],
  );

  const handleRequestDownload = async (video: AdultVideoItem) => {
    if (resolvingId) return;
    setActionNotice(null);
    setResolvingId(video.id);
    try {
      const resolved = await resolveAdultVideoStreams(video.id);
      if (!mountedRef.current || !isFocusedRef.current || appStateRef.current !== 'active') {
        return;
      }
      if (resolved.mp4Qualities.length === 0) {
        showInlineNotice('No downloadable MP4 source was found for this item.');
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
      if (isRequestCanceledError(e)) return;
      const msg = e instanceof Error ? e.message.replace(/^fetch failed:\s*/i, '') : 'Unable to fetch download link.';
      showInlineNotice(`Download unavailable: ${msg}`);
    } finally {
      if (mountedRef.current) {
        setResolvingId(null);
      }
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
      if (isRequestCanceledError(e)) return;
      const msg = e instanceof Error ? e.message.replace(/^fetch failed:\s*/i, '') : 'Could not save video.';
      showInlineNotice(`Download failed: ${msg}`);
    }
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

  const favoriteIds = useMemo(
    () => new Set(favorites.map((f) => f.id)),
    [favorites],
  );

  const displayedFavorites = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return favorites;
    return favorites.filter((f) => f.title.toLowerCase().includes(q));
  }, [favorites, query]);

  const displayedTelegram = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return telegramItems;
    return telegramItems.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.description?.toLowerCase().includes(q) ?? false) ||
        (item.channel?.toLowerCase().includes(q) ?? false),
    );
  }, [telegramItems, query]);

  const displayedTerabox = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return teraboxItems;
    return teraboxItems.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.description?.toLowerCase().includes(q) ?? false) ||
        (item.surl?.toLowerCase().includes(q) ?? false),
    );
  }, [teraboxItems, query]);

  const renderVideoCard = useCallback(
    ({ item }: { item: AdultVideoItem }) => {
      const isBusy = resolvingId === item.id;
      const isSaved = downloadedIds.has(item.id);
      const isFav = favoriteIds.has(item.id);
      return (
        <View style={[styles.videoCard, { width: cardWidth }]}>
          <Pressable onPress={() => openVideoDetail(item)}>
            <View style={[styles.thumbWrap, { width: cardWidth, height: thumbHeight }]}>
              <Image
                source={{ uri: item.thumbUrl }}
                style={{ width: cardWidth, height: thumbHeight }}
                resizeMode="cover"
              />
              <Pressable
                onPress={() => void toggleVipFavorite(item)}
                hitSlop={8}
                style={[styles.starBadge, isFav && styles.starBadgeActive]}
              >
                <Star
                  size={13}
                  color={isFav ? '#FBBF24' : '#FFFFFF'}
                  fill={isFav ? '#FBBF24' : 'transparent'}
                />
              </Pressable>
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
            <Pressable onPress={() => openVideoDetail(item)}>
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
              <HStack space="xs" className="items-center">
                <Pressable
                  onPress={() => void toggleVipFavorite(item)}
                  hitSlop={6}
                  style={[styles.favBtn, isFav && styles.favBtnActive]}
                >
                  <Star
                    size={12}
                    color={isFav ? '#FBBF24' : '#D1D5DB'}
                    fill={isFav ? '#FBBF24' : 'transparent'}
                  />
                </Pressable>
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
            </HStack>
          </View>
        </View>
      );
    },
    [resolvingId, downloadedIds, favoriteIds, cardWidth, thumbHeight, openVideoDetail],
  );

  const feedHeader = useMemo(
    () => (
      <View style={styles.feedHeaderWrap}>
        <View style={styles.sectionBlock}>
          <Text size="2xs" bold style={styles.sectionLabel}>
            SORT BY
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.spaciousChipRow}
          >
            {ADULT_SORT_OPTIONS.map((opt) => {
              const active = sortOrder === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => setSortOrder(opt.id)}
                  style={[styles.sortChip, active && styles.sortChipActive]}
                >
                  <Text size="xs" bold style={{ color: active ? '#FFFFFF' : '#9CA3AF' }}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        <View style={styles.sectionBlock}>
          <HStack className="items-center justify-between" style={{ marginBottom: 8 }}>
            <Text size="2xs" bold style={styles.sectionLabel}>
              CATEGORIES
            </Text>
            <Pressable
              onPress={() => setAllCategoriesOpen(true)}
              style={styles.allCatsBtn}
              hitSlop={8}
            >
              <Grid size={12} color="#E50914" />
              <Text size="2xs" bold style={{ color: '#E50914' }}>
                Browse All ({ADULT_CATEGORIES.length})
              </Text>
            </Pressable>
          </HStack>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.spaciousChipRow}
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
        </View>
      </View>
    ),
    [sortOrder, selectedCategory, query],
  );

  const sectionTitle =
    tab === 'videos'
      ? query.trim()
        ? `Results for “${query.trim()}”`
        : selectedCategory.label
      : tab === 'favorites'
        ? 'VIP Favorites'
        : tab === 'streams'
          ? streamsTitle
          : tab === 'telegram'
            ? 'Telegram Channels'
            : tab === 'terabox'
              ? 'Terabox Shares'
              : 'VIP Downloads';

  const activeRefreshing =
    tab === 'videos'
      ? refreshing
      : tab === 'streams'
        ? streamsRefreshing
        : tab === 'telegram'
          ? telegramLoading
          : tab === 'terabox'
            ? teraboxLoading
            : refreshingLocalTab === tab;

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
                VIP Vault
              </Text>
              <View style={styles.badge}>
                <Text size="2xs" bold style={{ color: '#E50914' }}>
                  VIP
                </Text>
              </View>
            </HStack>
            {expiresAt ? (
              <Text size="2xs" style={{ color: '#9CA3AF' }}>
                Valid until {new Date(expiresAt).toLocaleDateString()} · Zero data logged
              </Text>
            ) : (
              <Text size="2xs" style={{ color: '#9CA3AF' }}>
                Private mode · Zero data logged
              </Text>
            )}
          </VStack>
        </HStack>

        <HStack space="xs" className="items-center">
          <Pressable onPress={() => setTermsOpen(true)} style={styles.privacyBtn} hitSlop={8}>
            <ShieldCheck size={14} color="#34D399" />
            <Text size="2xs" bold style={{ color: '#34D399' }}>
              Privacy
            </Text>
          </Pressable>
          <Pressable onPress={() => navigation.goBack()} style={styles.lockBtn}>
            <Lock size={14} color="#FFFFFF" />
            <Text size="xs" bold className="text-white">
              Lock
            </Text>
          </Pressable>
        </HStack>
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
          placeholder="Search VIP catalog…"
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

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ maxHeight: 54 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 10, gap: 8, alignItems: 'center' }}
      >
        {(
          [
            ['videos', 'Explore'],
            ['favorites', `Favorites (${favorites.length})`],
            ['streams', streamsTitle],
            ['telegram', `Telegram (${telegramItems.length})`],
            ['terabox', `Terabox (${teraboxItems.length})`],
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
      </ScrollView>

      <View style={styles.sectionBar}>
        <Text size="xs" bold numberOfLines={1} className="text-white" style={{ flex: 1 }}>
          {sectionTitle}
        </Text>
        <Pressable
          onPress={() => void handleRefreshActiveSection()}
          disabled={activeRefreshing}
          style={[styles.refreshBtn, activeRefreshing && { opacity: 0.7 }]}
          accessibilityRole="button"
          accessibilityLabel={`Refresh ${sectionTitle}`}
        >
          <RefreshCw size={13} color="#FFFFFF" />
          <Text size="2xs" bold className="text-white">
            {activeRefreshing ? 'Refreshing…' : 'Refresh'}
          </Text>
        </Pressable>
      </View>

      {actionNotice ? (
        <View style={styles.noticeBanner}>
          <Text size="xs" style={{ color: '#FCA5A5', flex: 1 }}>
            {actionNotice}
          </Text>
          <Pressable onPress={() => setActionNotice(null)} hitSlop={8}>
            <X size={14} color="#FCA5A5" />
          </Pressable>
        </View>
      ) : null}

      {tab === 'videos' ? (
        <View style={{ flex: 1 }}>
          {loadingVideos && videos.length === 0 ? (
            <View style={{ flex: 1 }}>
              {feedHeader}
              <View style={styles.centered}>
                <ActivityIndicator color="#E50914" size="large" />
              </View>
            </View>
          ) : error && videos.length === 0 ? (
            <View style={{ flex: 1 }}>
              {feedHeader}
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
            </View>
          ) : (
            <FlatList
              key={`grid-${cols}-${isFocused ? 'focused' : 'idle'}`}
              data={videos}
              keyExtractor={(item) => item.id}
              numColumns={cols}
              ListHeaderComponent={feedHeader}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={() =>
                    void loadVideosPage(1, false, query, selectedCategory.query, sortOrder, true)
                  }
                  tintColor="#E50914"
                />
              }
              contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
              columnWrapperStyle={{ gap: gridGap, marginBottom: 14 }}
              renderItem={renderVideoCard}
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
      ) : tab === 'favorites' ? (
        <FlatList
          key={`fav-grid-${cols}-${isFocused ? 'focused' : 'idle'}`}
          data={displayedFavorites}
          keyExtractor={(item) => item.id}
          numColumns={cols}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 32 }}
          columnWrapperStyle={{ gap: gridGap, marginBottom: 14 }}
          renderItem={renderVideoCard}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Star size={28} color="#FBBF24" />
              <Text size="sm" bold className="text-white mt-3">
                No Favorites yet
              </Text>
              <Text size="xs" style={{ color: '#9CA3AF', textAlign: 'center', marginTop: 6 }}>
                Tap the star icon on any video to save it to your private Favorites list.
              </Text>
            </View>
          }
        />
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
                  : 'Admins can attach a custom VIP M3U or JSON feed in StreamZ Admin.'}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable onPress={() => openStreamDetail(item)} style={styles.streamRow}>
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
      ) : tab === 'telegram' ? (
        <FlatList
          data={displayedTelegram}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          ListHeaderComponent={
            <View style={styles.sourcePanel}>
              <HStack space="xs" className="items-center">
                <Send size={14} color="#34D399" />
                <Text size="xs" bold className="text-white">
                  Telegram Channels
                </Text>
              </HStack>
              <Text size="2xs" style={{ color: '#9CA3AF', marginTop: 4, lineHeight: 16 }}>
                Add public Telegram channels like @channelname. Their video posts play privately inside the app.
              </Text>
              <HStack space="sm" className="items-center" style={{ marginTop: 10 }}>
                <TextInput
                  value={telegramInput}
                  onChangeText={setTelegramInput}
                  placeholder="@channel or t.me/channel"
                  placeholderTextColor="#6B7280"
                  style={styles.sourceInput}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="done"
                  onSubmitEditing={() => void handleAddTelegramChannel()}
                />
                <Pressable
                  onPress={() => void handleAddTelegramChannel()}
                  disabled={!telegramInput.trim() || telegramAdding || telegramLoading}
                  style={[
                    styles.sourceAddBtn,
                    (!telegramInput.trim() || telegramAdding || telegramLoading) && { opacity: 0.55 },
                  ]}
                >
                  {telegramAdding ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Plus size={14} color="#FFFFFF" />
                  )}
                  <Text size="2xs" bold className="text-white">
                    Add
                  </Text>
                </Pressable>
              </HStack>
              {telegramChannels.length > 0 ? (
                <View style={styles.channelChipsWrap}>
                  {telegramChannels.map((channel) => {
                    const removable = telegramStored.some(
                      (stored) => stored.toLowerCase() === channel.toLowerCase(),
                    );
                    return (
                      <View key={channel} style={styles.channelChip}>
                        <Send size={11} color="#34D399" />
                        <Text size="2xs" style={{ color: '#E5E7EB' }}>
                          @{channel}
                        </Text>
                        {removable ? (
                          <Pressable
                            onPress={() => void handleRemoveTelegramChannel(channel)}
                            hitSlop={8}
                            disabled={telegramAdding || telegramLoading}
                          >
                            <X size={12} color="#9CA3AF" />
                          </Pressable>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}
              {telegramErrors.length > 0 ? (
                <View style={{ marginTop: 8, gap: 3 }}>
                  {telegramErrors.slice(0, 3).map((err, idx) => (
                    <Text key={`${idx}-${err}`} size="2xs" style={{ color: '#FCA5A5' }}>
                      {err}
                    </Text>
                  ))}
                </View>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            telegramLoading ? (
              <View style={styles.centered}>
                <ActivityIndicator color="#E50914" size="large" />
                <Text size="xs" style={{ color: '#9CA3AF', marginTop: 10 }}>
                  Loading Telegram videos…
                </Text>
              </View>
            ) : (
              <View style={styles.emptyBox}>
                <Send size={28} color="#6B7280" />
                <Text size="sm" bold className="text-white mt-3">
                  {telegramChannels.length === 0
                    ? 'No Telegram channels yet'
                    : 'No Telegram videos yet'}
                </Text>
                <Text size="xs" style={{ color: '#9CA3AF', textAlign: 'center', marginTop: 6 }}>
                  {telegramChannels.length === 0
                    ? 'Add a public channel above to load its video posts. Admin-configured channels appear automatically.'
                    : 'Use Refresh to pull fresh posts, or try another public channel.'}
                </Text>
              </View>
            )
          }
          renderItem={({ item }) => (
            <Pressable onPress={() => openExtraDetail(item)} style={styles.streamRow}>
              {item.thumbUrl ? (
                <Image source={{ uri: item.thumbUrl }} style={styles.streamThumb} />
              ) : (
                <View style={[styles.streamThumb, styles.centered]}>
                  <Send size={18} color="#34D399" />
                </View>
              )}
              <VStack style={{ flex: 1 }}>
                <Text size="sm" bold numberOfLines={2} className="text-white">
                  {item.title}
                </Text>
                <Text size="xs" numberOfLines={1} style={{ color: '#9CA3AF' }}>
                  {[
                    item.channel ? `@${item.channel}` : null,
                    item.durationLabel,
                    item.views ? `${formatViews(item.views)} views` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'Telegram video'}
                </Text>
              </VStack>
              <Play size={18} color="#E50914" />
            </Pressable>
          )}
        />
      ) : tab === 'terabox' ? (
        <FlatList
          data={displayedTerabox}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          ListHeaderComponent={
            <View style={styles.sourcePanel}>
              <HStack space="xs" className="items-center">
                <Cloud size={14} color="#38BDF8" />
                <Text size="xs" bold className="text-white">
                  Terabox Shares
                </Text>
              </HStack>
              <Text size="2xs" style={{ color: '#9CA3AF', marginTop: 4, lineHeight: 16 }}>
                Paste a public Terabox share link. The app resolves the videos and plays them privately without ad pages.
              </Text>
              <HStack space="sm" className="items-center" style={{ marginTop: 10 }}>
                <TextInput
                  value={teraboxInput}
                  onChangeText={setTeraboxInput}
                  placeholder="https://terabox.com/s/..."
                  placeholderTextColor="#6B7280"
                  style={styles.sourceInput}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="done"
                  onSubmitEditing={() => void handleAddTeraboxLink()}
                />
                <Pressable
                  onPress={() => void handleAddTeraboxLink()}
                  disabled={!teraboxInput.trim() || teraboxAdding || teraboxLoading}
                  style={[
                    styles.sourceAddBtn,
                    (!teraboxInput.trim() || teraboxAdding || teraboxLoading) && { opacity: 0.55 },
                  ]}
                >
                  {teraboxAdding ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Plus size={14} color="#FFFFFF" />
                  )}
                  <Text size="2xs" bold className="text-white">
                    Add
                  </Text>
                </Pressable>
              </HStack>
              {teraboxLinks.length > 0 ? (
                <View style={styles.channelChipsWrap}>
                  {teraboxLinks.map((link) => {
                    const removable = teraboxStored.includes(link);
                    return (
                      <View key={link} style={styles.channelChip}>
                        <Link2 size={11} color="#38BDF8" />
                        <Text size="2xs" numberOfLines={1} style={{ color: '#E5E7EB', maxWidth: 190 }}>
                          {shortTeraboxLink(link)}
                        </Text>
                        {removable ? (
                          <Pressable
                            onPress={() => void handleRemoveTeraboxLink(link)}
                            hitSlop={8}
                            disabled={teraboxAdding || teraboxLoading}
                          >
                            <X size={12} color="#9CA3AF" />
                          </Pressable>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}
              {teraboxErrors.length > 0 ? (
                <View style={{ marginTop: 8, gap: 3 }}>
                  {teraboxErrors.slice(0, 3).map((err, idx) => (
                    <Text key={`${idx}-${err}`} size="2xs" style={{ color: '#FCA5A5' }}>
                      {err}
                    </Text>
                  ))}
                </View>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            teraboxLoading ? (
              <View style={styles.centered}>
                <ActivityIndicator color="#E50914" size="large" />
                <Text size="xs" style={{ color: '#9CA3AF', marginTop: 10 }}>
                  Resolving Terabox videos…
                </Text>
              </View>
            ) : (
              <View style={styles.emptyBox}>
                <Cloud size={28} color="#6B7280" />
                <Text size="sm" bold className="text-white mt-3">
                  {teraboxLinks.length === 0 ? 'No Terabox links yet' : 'No Terabox videos found'}
                </Text>
                <Text size="xs" style={{ color: '#9CA3AF', textAlign: 'center', marginTop: 6 }}>
                  {teraboxLinks.length === 0
                    ? 'Paste a public Terabox share link above to list its video files here.'
                    : 'Use Refresh to try the links again, or add another share link.'}
                </Text>
              </View>
            )
          }
          renderItem={({ item }) => (
            <Pressable onPress={() => openExtraDetail(item)} style={styles.streamRow}>
              {item.thumbUrl ? (
                <Image source={{ uri: item.thumbUrl }} style={styles.streamThumb} />
              ) : (
                <View style={[styles.streamThumb, styles.centered]}>
                  <Cloud size={18} color="#38BDF8" />
                </View>
              )}
              <VStack style={{ flex: 1 }}>
                <Text size="sm" bold numberOfLines={2} className="text-white">
                  {item.title}
                </Text>
                <Text size="xs" numberOfLines={1} style={{ color: '#9CA3AF' }}>
                  {[
                    'Terabox',
                    item.sizeBytes ? formatBytes(item.sizeBytes) : null,
                    item.surl ? shortTeraboxLink(`https://www.terabox.com/s/1${item.surl}`) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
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
                Tap Save on any video to download it privately inside the VIP Vault.
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable onPress={() => openDownloadDetail(item)} style={styles.streamRow}>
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

      {/* All Categories Picker Modal */}
      <Modal
        visible={allCategoriesOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAllCategoriesOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '78%' }]}>
            <HStack className="items-center justify-between mb-3">
              <Text size="md" bold className="text-white">
                Browse Categories
              </Text>
              <Pressable onPress={() => setAllCategoriesOpen(false)} hitSlop={10}>
                <X size={20} color="#9CA3AF" />
              </Pressable>
            </HStack>
            <ScrollView showsVerticalScrollIndicator={false}>
              <View style={styles.catGrid}>
                {ADULT_CATEGORIES.map((cat) => {
                  const active = selectedCategory.id === cat.id && !query.trim();
                  return (
                    <Pressable
                      key={cat.id}
                      onPress={() => {
                        setQuery('');
                        setSelectedCategory(cat);
                        setAllCategoriesOpen(false);
                      }}
                      style={[styles.catGridPill, active && styles.catChipActive]}
                    >
                      <Text size="xs" bold style={{ color: active ? '#FFFFFF' : '#E5E7EB' }}>
                        {cat.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* VIP Privacy & Terms Modal */}
      <Modal
        visible={termsOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setTermsOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <HStack className="items-center justify-between mb-3">
              <HStack space="xs" className="items-center">
                <ShieldCheck size={18} color="#34D399" />
                <Text size="md" bold className="text-white">
                  VIP Privacy & Terms
                </Text>
              </HStack>
              <Pressable onPress={() => setTermsOpen(false)} hitSlop={10}>
                <X size={20} color="#9CA3AF" />
              </Pressable>
            </HStack>

            <VStack space="sm">
              <Text size="xs" style={styles.termsText}>
                1. <Text size="xs" bold className="text-white">Zero Content Data Collected:</Text> We
                do not collect, track, log, or analyze any videos you browse, search, stream, or
                download inside the VIP section.
              </Text>
              <Text size="xs" style={styles.termsText}>
                2. <Text size="xs" bold className="text-white">Nothing Kept on Our Servers:</Text> No
                VIP watch history, playback position, search history, or download records are ever
                sent to or stored on StreamZ servers.
              </Text>
              <Text size="xs" style={styles.termsText}>
                3. <Text size="xs" bold className="text-white">Strictly Local & Isolated:</Text> All
                offline VIP downloads stay inside private app storage on your device and never appear
                in Home, Search, Watch History, or regular Downloads.
              </Text>
              <Text size="xs" style={styles.termsText}>
                4. <Text size="xs" bold className="text-white">Pass Verification Only:</Text> Only
                your VIP key validity and expiration date are checked when unlocking access.
              </Text>
            </VStack>

            <Pressable
              onPress={() => setTermsOpen(false)}
              style={[styles.tabPill, styles.tabPillActive, { marginTop: 16, alignItems: 'center' }]}
            >
              <Text size="xs" bold className="text-white">
                Got It
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Download Quality Picker Modal */}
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
  privacyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(52,211,153,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(52,211,153,0.35)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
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
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: '#16161D',
    borderWidth: 1,
    borderColor: '#262632',
  },
  tabPillActive: {
    backgroundColor: '#E50914',
    borderColor: '#E50914',
  },
  feedHeaderWrap: {
    marginTop: 4,
    marginBottom: 14,
    gap: 14,
  },
  sectionBlock: {
    backgroundColor: '#121218',
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#21212B',
  },
  sectionLabel: {
    color: '#9CA3AF',
    letterSpacing: 1,
    marginBottom: 8,
  },
  allCatsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: 'rgba(229,9,20,0.12)',
  },
  spaciousChipRow: {
    gap: 10,
    paddingRight: 8,
    alignItems: 'center',
  },
  sortChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#1A1A23',
    borderWidth: 1,
    borderColor: '#2A2A37',
  },
  sortChipActive: {
    backgroundColor: '#272734',
    borderColor: '#E50914',
  },
  catChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: '#1B1B24',
    borderWidth: 1,
    borderColor: '#2E2E3C',
  },
  catChipActive: {
    backgroundColor: '#E50914',
    borderColor: '#E50914',
  },
  catGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    paddingBottom: 8,
  },
  catGridPill: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: '#1E1E28',
    borderWidth: 1,
    borderColor: '#2E2E3C',
  },
  videoCard: {
    backgroundColor: '#14141A',
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#23232D',
  },
  thumbWrap: {
    backgroundColor: '#000',
    position: 'relative',
    overflow: 'hidden',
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
    padding: 10,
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
  starBadge: {
    position: 'absolute',
    right: 6,
    top: 6,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  starBadgeActive: {
    backgroundColor: 'rgba(251,191,36,0.22)',
    borderWidth: 1,
    borderColor: 'rgba(251,191,36,0.65)',
  },
  favBtn: {
    width: 26,
    height: 26,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  favBtnActive: {
    backgroundColor: 'rgba(251,191,36,0.18)',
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
    maxWidth: 380,
    backgroundColor: '#16161E',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#2A2A36',
  },
  termsText: {
    color: '#D1D5DB',
    lineHeight: 18,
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
  sectionBar: {
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: '#13131A',
    borderWidth: 1,
    borderColor: '#23232D',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: '#E50914',
  },
  sourcePanel: {
    marginTop: 4,
    marginBottom: 12,
    padding: 12,
    borderRadius: 14,
    backgroundColor: '#13131A',
    borderWidth: 1,
    borderColor: '#23232D',
  },
  sourceInput: {
    flex: 1,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#1B1B24',
    borderWidth: 1,
    borderColor: '#2E2E3C',
    paddingHorizontal: 10,
    color: '#FFFFFF',
    fontSize: 12,
  },
  sourceAddBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 38,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#E50914',
  },
  channelChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 10,
  },
  channelChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#1C1C26',
    borderWidth: 1,
    borderColor: '#2D2D3A',
  },
  noticeBanner: {
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(229,9,20,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(229,9,20,0.35)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
});
