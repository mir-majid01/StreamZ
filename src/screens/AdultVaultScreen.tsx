import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  Easing,
  FlatList,
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text as RNText,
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
  Play,
  Radio,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Trash2,
  X,
} from 'lucide-react-native';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import {
  clearCachedVipSession,
  getStoredVipKey,
  getVipRequireKeyEachTime,
  setVipRequireKeyEachTime,
  validateVipAccess,
} from '@/src/firebase/vip/api';
import {
  ADULT_CATEGORIES,
  ADULT_CATEGORY_GROUPS,
  ADULT_DURATION_OPTIONS,
  ADULT_PROVIDERS,
  ADULT_QUALITY_OPTIONS,
  ADULT_SORT_OPTIONS,
  fetchAdultVideos,
  filterAdultVideos,
  type AdultCategory,
  type AdultDurationFilter,
  type AdultQualityFilter,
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
  createVipSectionLoadGuard,
  formatVipDiagnosticsForShare,
  formatVipSourceDiagnosticLine,
  loadTelegramFeed,
  loadTeraboxFeed,
  loadVipExtraSources,
  maskTeraboxSurl,
  parseTeraboxLink,
  vipEmptyStateText,
  type VipExtraDiagnostics,
  type VipExtraItem,
  type VipSectionLoadGuard,
  type VipSourceOrigin,
} from '@/src/services/VipExtraSourcesService';
import { VipProviderCard } from '@/src/components/providers/VipProviderCard';
import { FONT, RADIUS, TEXT_COLOR } from '@/src/theme/tokens';
import { formatVipBytes, formatVipViews } from '@/src/utils/vipMedia';
import { FEATURES } from '@/src/config/features';
import type { RootStackScreenProps } from '@/src/navigation/types';

type VaultTab =
  | 'videos'
  | 'favorites'
  | 'streams'
  | 'telegram'
  | 'terabox'
  | 'downloads'
  | 'hentai';

const formatBytes = formatVipBytes;
const formatViews = formatVipViews;

const maskVipKey = (key: string): string => {
  const clean = key.trim();
  if (clean.length <= 5) return '•••••';
  return `••••-${clean.slice(-5)}`;
};

// Pre-configured Telegram public channels – content loads when Telegram tab opens.
const DEFAULT_TELEGRAM_CHANNELS = [
  'hentaivault',
  'hentai18plus',
  'animehentai',
  'hentaimix',
  'hentai3d',
  'hentaiuncensored',
  'hentaicosplay',
  'hentaiparody',
  'hentaipov',
  'hentaiarchive',
];

// Pre-configured Terabox public share links – content loads when Terabox tab opens.
const DEFAULT_TERABOX_LINKS = [
  'https://terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ',
];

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

export const AdultVaultScreen = (props: RootStackScreenProps<'AdultVault'>) => {
  if (!FEATURES.adultVault) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: '#0A0A0F',
          alignItems: 'center',
          justifyContent: 'center',
          paddingHorizontal: 28,
        }}
      >
        <Text size="lg" bold className="text-white">
          Adult Vault is disabled
        </Text>
        <Text
          size="sm"
          style={{ color: '#9CA3AF', textAlign: 'center', marginTop: 10 }}
        >
          This section is unavailable pending rights, age-assurance, and
          content-safety review.
        </Text>
        <Pressable
          onPress={() => props.navigation.goBack()}
          style={{
            marginTop: 20,
            paddingHorizontal: 18,
            paddingVertical: 10,
            borderRadius: 999,
            backgroundColor: '#1F1F29',
          }}
        >
          <Text size="sm" bold className="text-white">
            Go back
          </Text>
        </Pressable>
      </View>
    );
  }
  return <AdultVaultScreenInner {...props} />;
};

const AdultVaultScreenInner = ({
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
  const providerSheetInnerWidth = Math.max(240, layoutWidth - 38);
  const providerCols = layoutWidth >= 600 ? 3 : 2;
  const providerGap = 8;
  const providerCardWidth = Math.floor(
    (providerSheetInnerWidth - providerGap * (providerCols - 1)) / providerCols,
  );

  const [verifying, setVerifying] = useState(true);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [vipKey, setVipKey] = useState<string | null>(null);
  const [requireKeyEachTime, setRequireKeyState] = useState(false);

  const [tab, setTab] = useState<VaultTab>('videos');
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState(ADULT_CATEGORY_GROUPS[0]);
  const [selectedProvider, setSelectedProvider] = useState<AdultCategory | null>(null);
  const [sortOrder, setSortOrder] = useState<AdultSortOrder>('latest');
  const [durationFilter, setDurationFilter] = useState<AdultDurationFilter>('any');
  const [qualityFilter, setQualityFilter] = useState<AdultQualityFilter>('any');
  const [filterSearch, setFilterSearch] = useState('');
  const [failedThumbIds, setFailedThumbIds] = useState<Set<string>>(() => new Set());
  const effectiveVideoQuery = query.trim() || selectedProvider?.query || '';
  const activeFilterCount =
    (selectedCategory.id !== 'mixed' ? 1 : 0) +
    (selectedProvider ? 1 : 0) +
    (sortOrder !== 'latest' ? 1 : 0) +
    (durationFilter !== 'any' ? 1 : 0) +
    (qualityFilter !== 'any' ? 1 : 0);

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
  const [streamsError, setStreamsError] = useState<string | null>(null);

  const [telegramChannels, setTelegramChannels] = useState<string[]>([]);
  const [telegramStored, setTelegramStored] = useState<string[]>([]);
  const [telegramItems, setTelegramItems] = useState<VipExtraItem[]>([]);
  const [telegramErrors, setTelegramErrors] = useState<string[]>([]);
  const [telegramLoading, setTelegramLoading] = useState(false);
  const [telegramDiagnostics, setTelegramDiagnostics] =
    useState<VipExtraDiagnostics | null>(null);
  const [telegramDiagExpanded, setTelegramDiagExpanded] = useState(false);

  const [teraboxLinks, setTeraboxLinks] = useState<string[]>([]);
  const [teraboxStored, setTeraboxStored] = useState<string[]>([]);
  const [teraboxItems, setTeraboxItems] = useState<VipExtraItem[]>([]);
  const [teraboxErrors, setTeraboxErrors] = useState<string[]>([]);
  const [teraboxLoading, setTeraboxLoading] = useState(false);
  const [teraboxDiagnostics, setTeraboxDiagnostics] =
    useState<VipExtraDiagnostics | null>(null);
  const [teraboxDiagExpanded, setTeraboxDiagExpanded] = useState(false);

  const [refreshingLocalTab, setRefreshingLocalTab] = useState<VaultTab | null>(null);
  const [downloads, setDownloads] = useState<VipDownloadEntry[]>([]);
  const [favorites, setFavorites] = useState<VipFavoriteEntry[]>([]);
  const [allCategoriesOpen, setAllCategoriesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [qualityPicker, setQualityPicker] = useState<{
    video: AdultVideoItem;
    qualities: AdultStreamQuality[];
    headers: Record<string, string>;
  } | null>(null);

  const mountedRef = useRef(true);
  const videosReqSeqRef = useRef(0);
  const videosAbortRef = useRef<AbortController | null>(null);
  const telegramGuardRef = useRef<VipSectionLoadGuard | null>(null);
  if (!telegramGuardRef.current) telegramGuardRef.current = createVipSectionLoadGuard();
  const teraboxGuardRef = useRef<VipSectionLoadGuard | null>(null);
  if (!teraboxGuardRef.current) teraboxGuardRef.current = createVipSectionLoadGuard();
  const isFocusedRef = useRef(isFocused);
  const appStateRef = useRef(AppState.currentState);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshSpin = useRef(new Animated.Value(0)).current;
  const refreshRotate = useMemo(
    () =>
      refreshSpin.interpolate({
        inputRange: [0, 1],
        outputRange: ['0deg', '360deg'],
      }),
    [refreshSpin],
  );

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
      videosAbortRef.current?.abort();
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
      if (!append) {
        videosAbortRef.current?.abort();
      }
      const controller = new AbortController();
      if (!append) videosAbortRef.current = controller;
      const reqSeq = videosReqSeqRef.current + 1;
      videosReqSeqRef.current = reqSeq;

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
          signal: controller.signal,
        });
        if (!mountedRef.current || reqSeq !== videosReqSeqRef.current) return;
        setPage(res.page);
        setTotalPages(res.totalPages);
        setVideos((prev) => {
          if (!append) return res.items;
          const seen = new Set(prev.map((v) => v.id));
          return [...prev, ...res.items.filter((v) => !seen.has(v.id))];
        });
      } catch (e) {
        if (
          !mountedRef.current ||
          reqSeq !== videosReqSeqRef.current ||
          isRequestCanceledError(e) ||
          appStateRef.current !== 'active'
        ) {
          return;
        }
        if (!append) setVideos([]);
        setError(e instanceof Error ? e.message : 'Unable to load catalog.');
      } finally {
        if (mountedRef.current && reqSeq === videosReqSeqRef.current) {
          setLoadingVideos(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [],
  );

  const loadCustomStreams = useCallback(async (_withSpinner = false) => {
    // Always flag loading so the empty state can tell "still loading" apart
    // from "not configured" / "load failed".
    setStreamsRefreshing(true);
    try {
      const feed = await loadVipCustomFeed();
      if (!mountedRef.current) return;
      setStreams(feed.items);
      setStreamsTitle(feed.title);
      setStreamsConfigured(feed.configured);
      setStreamsError(null);
    } catch (e) {
      if (!mountedRef.current) return;
      // Config/playlist failure is distinct from "not configured": keep any
      // streams already shown and surface the error instead of clearing to
      // the not-configured empty state.
      setStreamsError(
        e instanceof Error && e.message
          ? e.message
          : 'Unable to load the VIP playlist.',
      );
    } finally {
      if (mountedRef.current) setStreamsRefreshing(false);
    }
  }, []);

  const loadTelegramSection = useCallback(async (force = false) => {
    await telegramGuardRef.current!.run(
      async (isCurrent) => {
        setTelegramLoading(true);
        try {
          const sources = await loadVipExtraSources({ force });
          if (!mountedRef.current || !isCurrent()) return;
          // Merge admin-configured channels with hardcoded defaults so content is ready-to-play.
          const adminChannels = sources.telegramChannels;
          const allChannels = [
            ...DEFAULT_TELEGRAM_CHANNELS,
            ...adminChannels.filter((c) => !DEFAULT_TELEGRAM_CHANNELS.includes(c)),
          ];
          setTelegramChannels(allChannels);
          setTelegramStored(sources.telegramStored);
          const origins: Record<string, VipSourceOrigin> = { ...sources.telegramOrigins };
          for (const channel of DEFAULT_TELEGRAM_CHANNELS) origins[channel] = 'builtin';
          const feed = await loadTelegramFeed(allChannels, {
            config: sources.configDiagnostics,
            origins,
          });
          if (!mountedRef.current || !isCurrent()) return;
          setTelegramItems(feed.items);
          setTelegramDiagnostics(feed.diagnostics);
          setTelegramErrors(
            sources.configError ? [sources.configError, ...feed.errors] : feed.errors,
          );
        } catch (e) {
          if (!mountedRef.current || !isCurrent()) return;
          setTelegramItems([]);
          setTelegramDiagnostics(null);
          setTelegramErrors([
            e instanceof Error ? e.message : 'Unable to load Telegram channels.',
          ]);
        } finally {
          if (mountedRef.current && isCurrent()) setTelegramLoading(false);
        }
      },
      { force },
    );
  }, []);

  const loadTeraboxSection = useCallback(async (force = false) => {
    await teraboxGuardRef.current!.run(
      async (isCurrent) => {
        setTeraboxLoading(true);
        try {
          const sources = await loadVipExtraSources({ force });
          if (!mountedRef.current || !isCurrent()) return;
          // Merge admin-configured links with hardcoded defaults so content is ready-to-play.
          const adminLinks = sources.teraboxLinks;
          const allLinks = [
            ...DEFAULT_TERABOX_LINKS,
            ...adminLinks.filter((l) => !DEFAULT_TERABOX_LINKS.includes(l)),
          ];
          setTeraboxLinks(allLinks);
          setTeraboxStored(sources.teraboxStored);
          const origins: Record<string, VipSourceOrigin> = { ...sources.teraboxOrigins };
          for (const link of DEFAULT_TERABOX_LINKS) {
            const info = parseTeraboxLink(link);
            if (info) origins[info.surl] = 'builtin';
          }
          const feed = await loadTeraboxFeed(allLinks, {
            config: sources.configDiagnostics,
            origins,
          });
          if (!mountedRef.current || !isCurrent()) return;
          setTeraboxItems(feed.items);
          setTeraboxDiagnostics(feed.diagnostics);
          setTeraboxErrors(
            sources.configError ? [sources.configError, ...feed.errors] : feed.errors,
          );
        } catch (e) {
          if (!mountedRef.current || !isCurrent()) return;
          setTeraboxItems([]);
          setTeraboxDiagnostics(null);
          setTeraboxErrors([e instanceof Error ? e.message : 'Unable to load Terabox links.']);
        } finally {
          if (mountedRef.current && isCurrent()) setTeraboxLoading(false);
        }
      },
      { force },
    );
  }, []);

  const shareVipDiagnostics = useCallback((diagnostics: VipExtraDiagnostics | null) => {
    if (!diagnostics) return;
    void Share.share({ message: formatVipDiagnosticsForShare(diagnostics) }).catch(
      () => undefined,
    );
  }, []);

  // Explore retry reloads the main catalog and the merged Telegram/Terabox
  // extras together, so a catalog failure doesn't leave stale extras (and
  // vice versa).
  const retryExplore = useCallback(
    (isRefresh = false) => {
      void loadVideosPage(1, false, effectiveVideoQuery, selectedCategory.query, sortOrder, isRefresh);
      void loadTelegramSection(true);
      void loadTeraboxSection(true);
    },
    [loadVideosPage, loadTelegramSection, loadTeraboxSection, effectiveVideoQuery, selectedCategory, sortOrder],
  );

  const verifyAndInit = useCallback(async () => {
    setVerifying(true);
    setError(null);
    try {
      const [verdict, lockPref, storedKey] = await Promise.all([
        validateVipAccess(),
        getVipRequireKeyEachTime(),
        getStoredVipKey(),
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
      setVipKey(storedKey);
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
        void loadVideosPage(1, false, effectiveVideoQuery, selectedCategory.query, sortOrder);
      },
      query.trim() ? 350 : 0,
    );
    return () => clearTimeout(timer);
  }, [verifying, tab, query, effectiveVideoQuery, selectedCategory, sortOrder, loadVideosPage]);

  useEffect(() => {
    if (verifying || tab !== 'telegram') return;
    void loadTelegramSection();
  }, [verifying, tab, loadTelegramSection]);

  useEffect(() => {
    if (verifying || tab !== 'terabox') return;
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

  const openHentaiCatalog = useCallback(async () => {
    const [verdict] = await Promise.all([validateVipAccess()]);
    if (!verdict.active) {
      setActionNotice('VIP key required to open the Anime 18+ catalog.');
      return;
    }
    navigation.push('ViewMore', {
      title: 'Anime (18+)',
      query: { kind: 'animeHentai' },
    });
  }, [navigation, setActionNotice]);

  const handleRefreshActiveSection = useCallback(async () => {
    if (tab === 'videos') {
      if (refreshing || loadingVideos) return;
      await loadVideosPage(1, false, effectiveVideoQuery, selectedCategory.query, sortOrder, true);
      showInlineNotice('Explore feed refreshed.');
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
      await loadTelegramSection(true);
      showInlineNotice('Telegram channels refreshed.');
      return;
    }
    if (tab === 'terabox') {
      if (teraboxLoading) return;
      await loadTeraboxSection(true);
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
    effectiveVideoQuery,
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

  const handleRequestDownload = async (video: AdultVideoItem) => {
    if (resolvingId) return;
    setActionNotice(null);
    setResolvingId(video.id);
    try {
      const resolved = await resolveAdultVideoStreams(video.id, {
        expectedDurationSec: video.durationSec,
      });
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

  const displayedVideos = useMemo(
    () =>
      filterAdultVideos(videos, {
        duration: durationFilter,
        quality: qualityFilter,
      }),
    [videos, durationFilter, qualityFilter],
  );

  const displayedDownloads = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return downloads;
    return downloads.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        (d.qualityLabel ?? '').toLowerCase().includes(q),
    );
  }, [downloads, query]);

  const markThumbFailed = useCallback((id: string) => {
    setFailedThumbIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const clearExploreFilters = useCallback(() => {
    setSelectedCategory(ADULT_CATEGORY_GROUPS[0]);
    setSelectedProvider(null);
    setSortOrder('latest');
    setDurationFilter('any');
    setQualityFilter('any');
    setFilterSearch('');
  }, []);

  const renderVideoCard = useCallback(
    ({ item }: { item: AdultVideoItem }) => {
      const isBusy = resolvingId === item.id;
      const isSaved = downloadedIds.has(item.id);
      const isFav = favoriteIds.has(item.id);
      const showThumb = Boolean(item.thumbUrl) && !failedThumbIds.has(item.id);
      const sourceText = item.source === 'redtube' ? 'RedTube' : item.source === 'eporner' ? 'Eporner' : '';
      const metaParts = [
        sourceText || null,
        item.views > 0 ? `${formatViews(item.views)} views` : null,
        item.rating ? `★ ${item.rating}` : null,
      ].filter(Boolean);
      const openCard = () => openVideoDetail(item);
      return (
        <View style={[styles.videoCard, { width: cardWidth }]}>
          <Pressable onPress={openCard}>
            <View style={[styles.thumbWrap, { width: cardWidth, height: thumbHeight }]}>
              {showThumb ? (
                <Image
                  source={{ uri: item.thumbUrl }}
                  style={{ width: cardWidth, height: thumbHeight }}
                  resizeMode="cover"
                  onError={() => markThumbFailed(item.id)}
                />
              ) : (
                <View style={[styles.centered, { width: cardWidth, height: thumbHeight, backgroundColor: '#1A1A22' }]}>
                  <Play size={22} color="#4B5563" />
                </View>
              )}
              <Pressable
                onPress={() => {
                  void toggleVipFavorite(item).catch(() =>
                    showInlineNotice('Could not update favorites.'),
                  );
                }}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={isFav ? `Remove ${item.title} from favorites` : `Save ${item.title} to favorites`}
                style={[styles.starBadge, isFav && styles.starBadgeActive]}
              >
                <Star
                  size={13}
                  color={isFav ? '#FBBF24' : '#FFFFFF'}
                  fill={isFav ? '#FBBF24' : 'transparent'}
                />
              </Pressable>
              {item.durationLabel ? (
                <View style={styles.durationPill}>
                  <Text size="2xs" bold className="text-white">
                    {item.durationLabel}
                  </Text>
                </View>
              ) : null}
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
            <Pressable onPress={openCard}>
              <Text size="xs" bold numberOfLines={2} style={{ color: '#F9FAFB', lineHeight: 16 }}>
                {item.title}
              </Text>
            </Pressable>
            <HStack className="items-center justify-between mt-2" style={{ gap: 6 }}>
              <Text size="2xs" numberOfLines={1} style={{ color: '#9CA3AF', flex: 1 }}>
                {metaParts.join(' · ') || 'VIP Catalog'}
              </Text>
              <Pressable
                onPress={() => void handleRequestDownload(item)}
                disabled={isBusy}
                style={[styles.dlBtn, isSaved && styles.dlBtnSaved]}
              >
                {isSaved ? (
                  <Check size={11} color="#34D399" />
                ) : (
                  <Download size={11} color="#FFFFFF" />
                )}
                <Text
                  size="2xs"
                  bold
                  numberOfLines={1}
                  style={{ color: isSaved ? '#34D399' : '#FFFFFF' }}
                >
                  {isSaved ? 'Saved' : 'Save'}
                </Text>
              </Pressable>
            </HStack>
          </View>
        </View>
      );
    },
    [
      resolvingId,
      downloadedIds,
      favoriteIds,
      failedThumbIds,
      cardWidth,
      thumbHeight,
      openVideoDetail,
      handleRequestDownload,
      markThumbFailed,
      showInlineNotice,
    ],
  );

  // Compact single-line chip strip above Explore grid: pinned All (N) button +
  // active filter pills + quick category chips, all at uniform 34dp height and
  // pill radius with full-bleed horizontal scrolling (no hard 16px inset clip).
  const feedHeader = useMemo(() => {
    const sortLabel =
      sortOrder !== 'latest'
        ? ADULT_SORT_OPTIONS.find((o) => o.id === sortOrder)?.label
        : null;
    const durLabel =
      durationFilter !== 'any'
        ? ADULT_DURATION_OPTIONS.find((o) => o.id === durationFilter)?.label
        : null;
    const qualLabel =
      qualityFilter !== 'any'
        ? ADULT_QUALITY_OPTIONS.find((o) => o.id === qualityFilter)?.label
        : null;

    return (
      <View style={styles.compactStripWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0 }}
          contentContainerStyle={styles.compactStripRow}
        >
          <Pressable
            onPress={() => setAllCategoriesOpen(true)}
            style={styles.allCatsBtn}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={`Open filters and all ${ADULT_CATEGORIES.length} categories`}
          >
            <Grid size={13} color="#FF4D58" />
            <RNText numberOfLines={1} style={styles.allCatsText}>
              All ({ADULT_CATEGORIES.length})
            </RNText>
          </Pressable>

          {selectedProvider ? (
            <Pressable
              onPress={() => setSelectedProvider(null)}
              accessibilityRole="button"
              accessibilityLabel={`Clear studio filter ${selectedProvider.label}`}
              style={styles.activeFilterPill}
            >
              <RNText numberOfLines={1} style={styles.pillTextActive}>
                {selectedProvider.label}
              </RNText>
              <X size={12} color="#FFFFFF" />
            </Pressable>
          ) : null}
          {sortLabel ? (
            <Pressable
              onPress={() => setSortOrder('latest')}
              accessibilityRole="button"
              style={styles.activeFilterPill}
            >
              <RNText numberOfLines={1} style={styles.pillTextActive}>
                {sortLabel}
              </RNText>
              <X size={12} color="#FFFFFF" />
            </Pressable>
          ) : null}
          {durLabel ? (
            <Pressable
              onPress={() => setDurationFilter('any')}
              accessibilityRole="button"
              style={styles.activeFilterPill}
            >
              <RNText numberOfLines={1} style={styles.pillTextActive}>
                {durLabel}
              </RNText>
              <X size={12} color="#FFFFFF" />
            </Pressable>
          ) : null}
          {qualLabel ? (
            <Pressable
              onPress={() => setQualityFilter('any')}
              accessibilityRole="button"
              style={styles.activeFilterPill}
            >
              <RNText numberOfLines={1} style={styles.pillTextActive}>
                {qualLabel}
              </RNText>
              <X size={12} color="#FFFFFF" />
            </Pressable>
          ) : null}

          {ADULT_CATEGORY_GROUPS.map((cat) => {
            const active = selectedCategory.id === cat.id;
            return (
              <Pressable
                key={cat.id}
                onPress={() => setSelectedCategory(cat)}
                accessibilityRole="button"
                accessibilityLabel={`Category ${cat.label}`}
                accessibilityState={{ selected: active }}
                style={[styles.catChip, active && styles.catChipActive]}
              >
                <RNText
                  numberOfLines={1}
                  style={active ? styles.pillTextActive : styles.pillText}
                >
                  {cat.label}
                </RNText>
              </Pressable>
            );
          })}

          {!ADULT_CATEGORY_GROUPS.some((g) => g.id === selectedCategory.id) ? (
            <Pressable
              onPress={() => setAllCategoriesOpen(true)}
              style={[styles.catChip, styles.catChipActive]}
            >
              <RNText numberOfLines={1} style={styles.pillTextActive}>
                {selectedCategory.label}
              </RNText>
            </Pressable>
          ) : null}
        </ScrollView>
      </View>
    );
  }, [sortOrder, durationFilter, qualityFilter, selectedCategory, selectedProvider]);

  // Developer diagnostics stay hidden behind Vault Settings -> Show source diagnostics.
  const renderDiagnosticsPanel = (
    diagnostics: VipExtraDiagnostics | null,
    errors: string[],
    expanded: boolean,
    setExpanded: (next: boolean) => void,
    onRetry: () => void,
  ) => {
    if (!showDiagnostics) return null;
    if (!diagnostics && errors.length === 0) return null;
    return (
      <View style={{ marginTop: 8, gap: 6 }}>
        {diagnostics ? (
          <Text size="2xs" style={{ color: '#D1D5DB', lineHeight: 16 }}>
            {diagnostics.summary}
          </Text>
        ) : null}
        <HStack space="xs" className="items-center">
          <Pressable
            onPress={() => setExpanded(!expanded)}
            hitSlop={8}
            style={styles.tabPill}
          >
            <Text size="2xs" bold style={{ color: '#9CA3AF' }}>
              {expanded
                ? 'Hide source details'
                : `Source details (${diagnostics?.sources.length ?? errors.length})`}
            </Text>
          </Pressable>
          <Pressable onPress={onRetry} hitSlop={8} style={styles.tabPill}>
            <Text size="2xs" bold style={{ color: '#9CA3AF' }}>
              Retry
            </Text>
          </Pressable>
          {diagnostics ? (
            <Pressable
              onPress={() => shareVipDiagnostics(diagnostics)}
              hitSlop={8}
              style={styles.tabPill}
            >
              <Text size="2xs" bold style={{ color: '#9CA3AF' }}>
                Share diagnostics
              </Text>
            </Pressable>
          ) : null}
        </HStack>
        {expanded ? (
          <View style={{ gap: 3 }}>
            {errors.map((err, idx) => (
              <Text key={`err-${idx}-${err}`} size="2xs" style={{ color: '#FCA5A5', lineHeight: 16 }}>
                {err}
              </Text>
            ))}
            {diagnostics?.sources.map((source, idx) => (
              <Text
                key={`src-${idx}-${formatVipSourceDiagnosticLine(source)}`}
                size="2xs"
                style={{ color: '#9CA3AF', lineHeight: 16 }}
              >
                {formatVipSourceDiagnosticLine(source)}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
    );
  };

  const renderEmptyDiagnosticsActions = (
    diagnostics: VipExtraDiagnostics | null,
    onRetry: () => void,
  ) => (
    <View style={{ alignItems: 'center', marginTop: 12, gap: 8 }}>
      {showDiagnostics && diagnostics ? (
        <Text size="2xs" style={{ color: '#9CA3AF', textAlign: 'center', lineHeight: 16 }}>
          {diagnostics.summary}
        </Text>
      ) : null}
      <HStack space="xs" className="items-center">
        <Pressable
          onPress={onRetry}
          style={[styles.tabPill, styles.tabPillActive]}
        >
          <Text size="xs" bold className="text-white">
            Retry
          </Text>
        </Pressable>
        {showDiagnostics && diagnostics ? (
          <Pressable onPress={() => shareVipDiagnostics(diagnostics)} style={styles.tabPill}>
            <Text size="xs" bold style={{ color: '#9CA3AF' }}>
              Share diagnostics
            </Text>
          </Pressable>
        ) : null}
      </HStack>
    </View>
  );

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
  const isRefreshSpinning = activeRefreshing || (tab === 'videos' && loadingVideos);

  useEffect(() => {
    if (!isRefreshSpinning) {
      refreshSpin.stopAnimation();
      refreshSpin.setValue(0);
      return;
    }
    refreshSpin.setValue(0);
    const loop = Animated.loop(
      Animated.timing(refreshSpin, {
        toValue: 1,
        duration: 1600,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      refreshSpin.setValue(0);
    };
  }, [isRefreshSpinning, refreshSpin]);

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
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.headerBar}>
        <HStack className="items-center justify-between" style={{ gap: 10 }}>
          <HStack className="items-center" style={{ flex: 1, minWidth: 0, gap: 10 }}>
            <Pressable
              onPress={() => navigation.goBack()}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Go back"
              style={styles.headerIconBtn}
            >
              <ArrowLeft size={19} color="#FFFFFF" />
            </Pressable>
            <View style={{ flex: 1, minWidth: 0 }}>
              <HStack className="items-center" style={{ gap: 6 }}>
                <RNText numberOfLines={1} style={styles.headerTitle}>
                  VIP Vault
                </RNText>
                <View style={styles.badge}>
                  <RNText numberOfLines={1} style={styles.badgeText}>
                    VIP
                  </RNText>
                </View>
              </HStack>
              {expiresAt ? (
                <RNText numberOfLines={1} style={styles.headerSubtitle}>
                  Expires {new Date(expiresAt).toLocaleDateString()}
                </RNText>
              ) : null}
            </View>
          </HStack>

          <HStack className="items-center" style={{ gap: 8 }}>
            <Pressable
              onPress={() => setTermsOpen(true)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="VIP privacy and terms"
              style={styles.headerIconBtn}
            >
              <ShieldCheck size={17} color="#34D399" />
            </Pressable>
            <Pressable
              onPress={() => setSettingsOpen(true)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="VIP vault settings"
              style={styles.headerIconBtn}
            >
              <Settings size={17} color="#E5E7EB" />
            </Pressable>
          </HStack>
        </HStack>
      </View>

      <HStack className="items-center px-4" style={{ gap: 8, marginTop: 10, marginBottom: 4 }}>
        <View style={[styles.searchWrap, { flex: 1, marginHorizontal: 0 }]}>
          <Search size={15} color="#9CA3AF" />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search titles, studios, tags…"
            placeholderTextColor="#6B7280"
            style={styles.searchInput}
            autoCorrect={false}
          />
          {query ? (
            <>
              {isRefreshSpinning ? (
                <View
                  accessibilityLabel="Searching feed"
                  style={styles.searchRefreshBtn}
                >
                  <Animated.View style={{ transform: [{ rotate: refreshRotate }] }}>
                    <RefreshCw size={15} color="#9CA3AF" />
                  </Animated.View>
                </View>
              ) : null}
              <Pressable onPress={() => setQuery('')} hitSlop={10}>
                <X size={15} color="#9CA3AF" />
              </Pressable>
            </>
          ) : (
            <Pressable
              onPress={() => void handleRefreshActiveSection()}
              disabled={isRefreshSpinning}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Refresh feed"
              style={styles.searchRefreshBtn}
            >
              <Animated.View style={{ transform: [{ rotate: refreshRotate }] }}>
                <RefreshCw size={15} color={isRefreshSpinning ? '#9CA3AF' : '#E50914'} />
              </Animated.View>
            </Pressable>
          )}
        </View>
        {tab === 'videos' ? (
          <Pressable
            onPress={() => setAllCategoriesOpen(true)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Open filters and sort options"
            style={[
              styles.filterActionBtn,
              activeFilterCount > 0 && styles.filterActionBtnActive,
            ]}
          >
            <SlidersHorizontal size={16} color={activeFilterCount > 0 ? '#FFFFFF' : '#E5E7EB'} />
            {activeFilterCount > 0 ? (
              <View style={styles.filterCountBadge}>
                <RNText numberOfLines={1} style={styles.filterCountText}>
                  {activeFilterCount}
                </RNText>
              </View>
            ) : null}
          </Pressable>
        ) : null}
      </HStack>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabStrip}
        contentContainerStyle={styles.tabStripRow}
      >
        {(
          [
            ['videos', 'Explore'],
            ['favorites', `Favorites (${favorites.length})`],
            ['streams', streamsTitle],
            ['telegram', `Telegram${telegramItems.length ? ` (${telegramItems.length})` : ''}`],
            ['terabox', `Terabox${teraboxItems.length ? ` (${teraboxItems.length})` : ''}`],
            ['downloads', `Downloads (${downloads.length})`],
            ['hentai', 'Anime 18+'],
          ] as [VaultTab, string][]
        ).map(([key, label]) => {
          const active = tab === key;
          return (
            <Pressable
              key={key}
              onPress={
                key === 'hentai'
                  ? () => void openHentaiCatalog()
                  : () => setTab(key)
              }
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              style={[styles.tabPill, active && styles.tabPillActive]}
            >
              <RNText
                numberOfLines={1}
                style={active ? styles.pillTextActive : styles.tabPillText}
              >
                {label}
              </RNText>
            </Pressable>
          );
        })}
      </ScrollView>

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
          {feedHeader}
          {loadingVideos && displayedVideos.length === 0 ? (
            <View style={styles.centered}>
              <ActivityIndicator color="#E50914" size="large" />
            </View>
          ) : error && displayedVideos.length === 0 ? (
            <View style={styles.centered}>
              <Text size="sm" style={{ color: '#FCA5A5', textAlign: 'center' }}>
                {error}
              </Text>
              <Pressable
                onPress={() => retryExplore()}
                style={[styles.tabPill, styles.tabPillActive, { marginTop: 12 }]}
              >
                <RNText numberOfLines={1} style={styles.pillTextActive}>
                  Retry
                </RNText>
              </Pressable>
            </View>
          ) : (
            <FlatList
              key={`grid-${cols}`}
              data={displayedVideos}
              keyExtractor={(item) => item.id}
              numColumns={cols}
              ListHeaderComponent={
                error ? (
                  <View style={[styles.noticeBanner, { marginHorizontal: 0 }]}>
                    <Text size="xs" style={{ color: '#FCA5A5', flex: 1 }}>
                      {error}
                    </Text>
                    <Pressable
                      onPress={() => retryExplore()}
                      hitSlop={8}
                      style={[styles.tabPill, styles.tabPillActive]}
                    >
                      <RNText numberOfLines={1} style={styles.pillTextActive}>
                        Retry
                      </RNText>
                    </Pressable>
                  </View>
                ) : null
              }
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={() => retryExplore(true)}
                  tintColor="#E50914"
                />
              }
              contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
              columnWrapperStyle={{ gap: gridGap, marginBottom: 14 }}
              renderItem={renderVideoCard}
              ListEmptyComponent={
                <View style={styles.emptyBox}>
                  <Text size="sm" style={{ color: '#9CA3AF', textAlign: 'center' }}>
                    {durationFilter !== 'any' || qualityFilter !== 'any'
                      ? 'No videos on this page matched your duration/quality filter.'
                      : query.trim()
                        ? 'No videos matched your search.'
                        : 'No videos returned by the catalog'}
                  </Text>
                  <HStack space="sm" className="items-center mt-3">
                    {activeFilterCount > 0 ? (
                      <Pressable
                        onPress={clearExploreFilters}
                        style={[styles.tabPill, styles.tabPillActive]}
                      >
                        <Text size="xs" bold className="text-white">
                          Clear filters
                        </Text>
                      </Pressable>
                    ) : null}
                    {!query.trim() ? (
                      <Pressable
                        onPress={() => retryExplore()}
                        style={styles.tabPill}
                      >
                        <Text size="xs" bold className="text-white">
                          Retry
                        </Text>
                      </Pressable>
                    ) : null}
                  </HStack>
                </View>
              }
              ListFooterComponent={
                page < totalPages ? (
                  <Pressable
                    onPress={() =>
                      void loadVideosPage(page + 1, true, effectiveVideoQuery, selectedCategory.query, sortOrder)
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
          key={`fav-grid-${cols}`}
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
                {query.trim() ? 'No favorites matched' : 'No Favorites yet'}
              </Text>
              <Text size="xs" style={{ color: '#9CA3AF', textAlign: 'center', marginTop: 6 }}>
                {vipEmptyStateText(
                  'favorites',
                  query,
                  'Tap the star icon on any video to save it to your private Favorites list.',
                )}
              </Text>
            </View>
          }
        />
      ) : tab === 'streams' ? (
        <FlatList
          data={displayedStreams}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          ListHeaderComponent={
            streamsError && displayedStreams.length > 0 ? (
              <View style={[styles.noticeBanner, { marginHorizontal: 0 }]}>
                <Text size="xs" style={{ color: '#FCA5A5', flex: 1 }}>
                  Couldn't refresh the VIP playlist: {streamsError}
                </Text>
                <Pressable
                  onPress={() => void loadCustomStreams(true)}
                  hitSlop={8}
                  style={[styles.tabPill, styles.tabPillActive]}
                >
                  <Text size="xs" bold className="text-white">
                    Retry
                  </Text>
                </Pressable>
              </View>
            ) : null
          }
          ListEmptyComponent={
            streamsRefreshing && !streamsError ? (
              <View style={styles.centered}>
                <ActivityIndicator color="#E50914" size="large" />
                <Text size="xs" style={{ color: '#9CA3AF', marginTop: 10 }}>
                  Loading VIP playlist…
                </Text>
              </View>
            ) : (
              <View style={styles.emptyBox}>
                <Radio size={28} color="#6B7280" />
                <Text size="sm" bold className="text-white mt-3">
                  {streamsError
                    ? "Couldn't load VIP playlist"
                    : streamsConfigured
                      ? query.trim()
                        ? 'No streams matched'
                        : 'Playlist returned no streams'
                      : 'No custom VIP playlist configured'}
                </Text>
                <Text size="xs" style={{ color: '#9CA3AF', textAlign: 'center', marginTop: 6 }}>
                  {streamsError
                    ? streamsError
                    : streamsConfigured
                      ? query.trim()
                        ? 'Try clearing the search filter.'
                        : 'The configured playlist is empty right now.'
                      : 'Admins can attach a custom VIP M3U or JSON feed in StreamZ Admin.'}
                </Text>
                {streamsError ? (
                  <Pressable
                    onPress={() => void loadCustomStreams(true)}
                    style={[styles.tabPill, styles.tabPillActive, { marginTop: 12 }]}
                  >
                    <Text size="xs" bold className="text-white">
                      Retry
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            )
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
                Video posts from public Telegram channels play privately inside the app. Content loads automatically — no manual links needed.
              </Text>
              {renderDiagnosticsPanel(
                telegramDiagnostics,
                telegramErrors,
                telegramDiagExpanded,
                setTelegramDiagExpanded,
                () => void loadTelegramSection(true),
              )}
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
                  {vipEmptyStateText(
                    'telegram',
                    query,
                    telegramChannels.length === 0
                      ? 'No Telegram channels configured right now. Tap Refresh to check again.'
                      : 'Use Refresh to pull fresh posts from configured channels.',
                  )}
                </Text>
                {renderEmptyDiagnosticsActions(telegramDiagnostics, () =>
                  void loadTelegramSection(true),
                )}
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
                Videos from public Terabox shares resolve and play privately inside the app — no ad pages, no manual links needed.
              </Text>
              {renderDiagnosticsPanel(
                teraboxDiagnostics,
                teraboxErrors,
                teraboxDiagExpanded,
                setTeraboxDiagExpanded,
                () => void loadTeraboxSection(true),
              )}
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
                  No Terabox videos found
                </Text>
                <Text size="xs" style={{ color: '#9CA3AF', textAlign: 'center', marginTop: 6 }}>
                  {vipEmptyStateText(
                    'terabox',
                    query,
                    'Use Refresh to try the links again.',
                  )}
                </Text>
                {renderEmptyDiagnosticsActions(teraboxDiagnostics, () =>
                  void loadTeraboxSection(true),
                )}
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
                    item.surl ? maskTeraboxSurl(item.surl) : null,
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
          data={displayedDownloads}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Download size={28} color="#6B7280" />
              <Text size="sm" bold className="text-white mt-3">
                No VIP Downloads yet
              </Text>
              <Text size="xs" style={{ color: '#9CA3AF', textAlign: 'center', marginTop: 6 }}>
                {vipEmptyStateText(
                  'downloads',
                  query,
                  'Tap Save on any video to download it privately inside the VIP Vault.',
                )}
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

      {/* Filter & Sort Modal (Categories, Studios, Sort, Duration, Quality) */}
      <Modal
        visible={allCategoriesOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setAllCategoriesOpen(false)}
      >
        <View style={styles.sheetBackdrop}>
          <Pressable
            style={styles.sheetDismissArea}
            onPress={() => setAllCategoriesOpen(false)}
            accessibilityLabel="Close filters"
          />
          <View
            style={[
              styles.sheetCard,
              { paddingBottom: Math.max(insets.bottom, 16) },
            ]}
          >
            <View style={styles.sheetHandle} />
            <HStack className="items-center justify-between mb-3">
              <HStack className="items-center" style={{ gap: 8 }}>
                <SlidersHorizontal size={16} color="#E50914" />
                <RNText style={styles.sheetTitle}>
                  Filters & Sort
                </RNText>
                {activeFilterCount > 0 ? (
                  <View style={styles.badge}>
                    <RNText numberOfLines={1} style={styles.badgeText}>
                      {activeFilterCount} active
                    </RNText>
                  </View>
                ) : null}
              </HStack>
              <Pressable
                onPress={() => setAllCategoriesOpen(false)}
                hitSlop={10}
                style={styles.sheetCloseBtn}
                accessibilityRole="button"
                accessibilityLabel="Close filters"
              >
                <X size={18} color="#D1D5DB" />
              </Pressable>
            </HStack>

            <View style={[styles.searchWrap, { marginHorizontal: 0, marginBottom: 14, height: 40 }]}>
              <Search size={14} color="#9CA3AF" />
              <TextInput
                value={filterSearch}
                onChangeText={setFilterSearch}
                placeholder="Filter categories or studios…"
                placeholderTextColor="#6B7280"
                style={styles.searchInput}
                autoCorrect={false}
              />
              {filterSearch ? (
                <Pressable onPress={() => setFilterSearch('')} hitSlop={8}>
                  <X size={14} color="#9CA3AF" />
                </Pressable>
              ) : null}
            </View>

            <ScrollView showsVerticalScrollIndicator={false}>
              <RNText style={styles.sectionLabel}>
                SORT BY
              </RNText>
              <View style={styles.catGrid}>
                {ADULT_SORT_OPTIONS.map((opt) => {
                  const active = sortOrder === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => setSortOrder(opt.id)}
                      style={[styles.catGridPill, active && styles.catChipActive]}
                    >
                      <RNText numberOfLines={1} style={active ? styles.pillTextActive : styles.pillText}>
                        {opt.label}
                      </RNText>
                    </Pressable>
                  );
                })}
              </View>

              <RNText style={[styles.sectionLabel, { marginTop: 14 }]}>
                DURATION
              </RNText>
              <View style={styles.catGrid}>
                {ADULT_DURATION_OPTIONS.map((opt) => {
                  const active = durationFilter === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => setDurationFilter(opt.id)}
                      style={[styles.catGridPill, active && styles.catChipActive]}
                    >
                      <RNText numberOfLines={1} style={active ? styles.pillTextActive : styles.pillText}>
                        {opt.label}
                      </RNText>
                    </Pressable>
                  );
                })}
              </View>

              <RNText style={[styles.sectionLabel, { marginTop: 14 }]}>
                QUALITY
              </RNText>
              <View style={styles.catGrid}>
                {ADULT_QUALITY_OPTIONS.map((opt) => {
                  const active = qualityFilter === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => setQualityFilter(opt.id)}
                      style={[styles.catGridPill, active && styles.catChipActive]}
                    >
                      <RNText numberOfLines={1} style={active ? styles.pillTextActive : styles.pillText}>
                        {opt.label}
                      </RNText>
                    </Pressable>
                  );
                })}
              </View>

              <RNText style={[styles.sectionLabel, { marginTop: 14 }]}>
                STUDIOS & PROVIDERS ({ADULT_PROVIDERS.length})
              </RNText>
              <View style={{ marginBottom: 8, alignItems: 'flex-start' }}>
                <Pressable
                  onPress={() => setSelectedProvider(null)}
                  accessibilityRole="button"
                  accessibilityLabel="All Studios"
                  accessibilityState={{ selected: !selectedProvider }}
                  style={[styles.catGridPill, !selectedProvider && styles.catChipActive]}
                >
                  <RNText numberOfLines={1} style={!selectedProvider ? styles.pillTextActive : styles.pillText}>
                    All Studios
                  </RNText>
                </Pressable>
              </View>
              {(() => {
                const f = filterSearch.trim().toLowerCase();
                const matchingProviders = ADULT_PROVIDERS.filter(
                  (p) => !f || p.label.toLowerCase().includes(f),
                );
                if (matchingProviders.length === 0) {
                  return (
                    <RNText
                      style={{
                        color: TEXT_COLOR.tertiary,
                        fontFamily: FONT.body,
                        fontSize: 12,
                        marginBottom: 4,
                        includeFontPadding: false,
                      }}
                    >
                      No matching studios.
                    </RNText>
                  );
                }
                return (
                  <View style={[styles.catGrid, { gap: providerGap }]}>
                    {matchingProviders.map((provider) => {
                      const active = selectedProvider?.id === provider.id;
                      return (
                        <VipProviderCard
                          key={provider.id}
                          provider={provider}
                          selected={active}
                          width={providerCardWidth}
                          onPress={(picked) => setSelectedProvider(active ? null : picked)}
                        />
                      );
                    })}
                  </View>
                );
              })()}

              <RNText style={[styles.sectionLabel, { marginTop: 14 }]}>
                CATEGORIES ({ADULT_CATEGORIES.length})
              </RNText>
              <View style={[styles.catGrid, { paddingBottom: 12 }]}>
                {ADULT_CATEGORIES.filter((c) => {
                  const f = filterSearch.trim().toLowerCase();
                  return !f || c.label.toLowerCase().includes(f);
                }).map((cat) => {
                  const active = selectedCategory.id === cat.id;
                  return (
                    <Pressable
                      key={cat.id}
                      onPress={() => setSelectedCategory(cat)}
                      style={[styles.catGridPill, active && styles.catChipActive]}
                    >
                      <RNText numberOfLines={1} style={active ? styles.pillTextActive : styles.pillText}>
                        {cat.label}
                      </RNText>
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>

            <HStack className="mt-3 pt-3" style={{ gap: 10, borderTopWidth: 1, borderTopColor: '#23232D' }}>
              <Pressable
                onPress={clearExploreFilters}
                style={[styles.sheetFooterBtn, { backgroundColor: '#1C1C26', borderColor: '#2D2D3C' }]}
              >
                <RNText numberOfLines={1} style={styles.pillText}>
                  Reset
                </RNText>
              </Pressable>
              <Pressable
                onPress={() => setAllCategoriesOpen(false)}
                style={[styles.sheetFooterBtn, { backgroundColor: '#E50914', borderColor: '#E50914' }]}
              >
                <RNText numberOfLines={1} style={styles.pillTextActive}>
                  Apply
                </RNText>
              </Pressable>
            </HStack>
          </View>
        </View>
      </Modal>

      {/* Vault Settings Modal */}
      <Modal
        visible={settingsOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setSettingsOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <HStack className="items-center justify-between mb-4">
              <HStack space="xs" className="items-center">
                <Settings size={17} color="#E50914" />
                <Text size="md" bold className="text-white">
                  Vault Settings
                </Text>
              </HStack>
              <Pressable onPress={() => setSettingsOpen(false)} hitSlop={10}>
                <X size={20} color="#9CA3AF" />
              </Pressable>
            </HStack>

            <VStack space="md">
              <View style={styles.settingsRowCard}>
                <VStack style={{ flex: 1, paddingRight: 12 }}>
                  <Text size="xs" bold className="text-white">
                    Ask VIP Key Every Time
                  </Text>
                  <Text size="2xs" style={{ color: '#9CA3AF', marginTop: 2 }}>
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

              <View style={styles.settingsRowCard}>
                <VStack style={{ flex: 1, paddingRight: 12 }}>
                  <Text size="xs" bold className="text-white">
                    Show Source Diagnostics
                  </Text>
                  <Text size="2xs" style={{ color: '#9CA3AF', marginTop: 2 }}>
                    Display technical status details on Telegram and Terabox tabs.
                  </Text>
                </VStack>
                <Switch
                  value={showDiagnostics}
                  onValueChange={setShowDiagnostics}
                  trackColor={{ false: '#374151', true: '#E50914' }}
                  thumbColor="#FFFFFF"
                />
              </View>

              {vipKey || expiresAt ? (
                <View style={styles.settingsRowCard}>
                  <VStack style={{ gap: 2 }}>
                    <Text size="xs" bold className="text-white">
                      Active Pass
                    </Text>
                    {vipKey ? (
                      <Text size="2xs" style={{ color: '#9CA3AF' }}>
                        Key: {maskVipKey(vipKey)}
                      </Text>
                    ) : null}
                    {expiresAt ? (
                      <Text size="2xs" style={{ color: '#9CA3AF' }}>
                        Expires {new Date(expiresAt).toLocaleDateString()}
                      </Text>
                    ) : null}
                  </VStack>
                </View>
              ) : null}

              <Pressable
                onPress={() => {
                  setSettingsOpen(false);
                  setTermsOpen(true);
                }}
                style={styles.qualityRow}
              >
                <HStack space="xs" className="items-center">
                  <ShieldCheck size={16} color="#34D399" />
                  <Text size="xs" bold className="text-white">
                    VIP Privacy & Terms
                  </Text>
                </HStack>
              </Pressable>
            </VStack>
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
  headerBar: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#1B1B24',
  },
  headerIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    color: '#FFFFFF',
    fontFamily: FONT.displayMedium,
    fontSize: 20,
    letterSpacing: -0.3,
    includeFontPadding: false,
  },
  headerSubtitle: {
    color: '#8B909A',
    fontFamily: FONT.body,
    fontSize: 11,
    marginTop: 1,
    includeFontPadding: false,
  },
  badge: {
    backgroundColor: 'rgba(229,9,20,0.16)',
    borderColor: 'rgba(229,9,20,0.45)',
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#FF4D58',
    fontFamily: FONT.bodySemiBold,
    fontSize: 10,
    letterSpacing: 0.4,
    includeFontPadding: false,
  },
  tabStrip: {
    flexGrow: 0,
    borderBottomWidth: 1,
    borderBottomColor: '#191922',
  },
  tabStripRow: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 8,
    alignItems: 'center',
  },
  tabPill: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: RADIUS.pill,
    backgroundColor: '#16161D',
    borderWidth: 1,
    borderColor: '#262632',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabPillActive: {
    backgroundColor: '#E50914',
    borderColor: '#E50914',
  },
  tabPillText: {
    color: '#B4B9C4',
    fontFamily: FONT.bodyMedium,
    fontSize: 12,
    includeFontPadding: false,
  },
  pillText: {
    color: '#D1D5DB',
    fontFamily: FONT.bodyMedium,
    fontSize: 12,
    includeFontPadding: false,
  },
  pillTextActive: {
    color: '#FFFFFF',
    fontFamily: FONT.bodySemiBold,
    fontSize: 12,
    includeFontPadding: false,
  },
  compactStripWrap: {
    paddingTop: 10,
    paddingBottom: 10,
  },
  compactStripRow: {
    paddingHorizontal: 16,
    gap: 8,
    alignItems: 'center',
  },
  activeFilterPill: {
    height: 34,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 12,
    borderRadius: RADIUS.pill,
    backgroundColor: '#E50914',
    borderWidth: 1,
    borderColor: '#E50914',
  },
  filterActionBtn: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: '#16161D',
    borderWidth: 1,
    borderColor: '#262632',
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterActionBtnActive: {
    backgroundColor: 'rgba(229,9,20,0.2)',
    borderColor: '#E50914',
  },
  filterCountBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#E50914',
    borderWidth: 1.5,
    borderColor: '#0A0A0D',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  filterCountText: {
    color: '#FFFFFF',
    fontFamily: FONT.bodySemiBold,
    fontSize: 10,
    includeFontPadding: false,
  },
  settingsRowCard: {
    paddingHorizontal: 12,
    paddingVertical: 10,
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
  searchRefreshBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(229,9,20,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchInput: {
    flex: 1,
    color: '#FFFFFF',
    fontFamily: FONT.body,
    fontSize: 13,
    paddingVertical: 0,
    includeFontPadding: false,
  },
  sectionLabel: {
    color: '#9CA3AF',
    fontFamily: FONT.bodySemiBold,
    fontSize: 11,
    letterSpacing: 0.8,
    marginBottom: 8,
    includeFontPadding: false,
  },
  allCatsBtn: {
    height: 34,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 12,
    borderRadius: RADIUS.pill,
    backgroundColor: 'rgba(229,9,20,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(229,9,20,0.4)',
  },
  allCatsText: {
    color: '#FF4D58',
    fontFamily: FONT.bodySemiBold,
    fontSize: 12,
    includeFontPadding: false,
  },
  catChip: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: RADIUS.pill,
    backgroundColor: '#181822',
    borderWidth: 1,
    borderColor: '#2A2A38',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  catChipActive: {
    backgroundColor: '#E50914',
    borderColor: '#E50914',
  },
  catGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingBottom: 6,
  },
  catGridPill: {
    minHeight: 34,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: RADIUS.pill,
    backgroundColor: '#1E1E28',
    borderWidth: 1,
    borderColor: '#2E2E3C',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'flex-end',
  },
  sheetDismissArea: {
    flex: 1,
  },
  sheetCard: {
    width: '100%',
    maxHeight: '84%',
    backgroundColor: '#14141C',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 18,
    paddingTop: 10,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: '#272734',
  },
  sheetHandle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#3A3A4A',
    alignSelf: 'center',
    marginBottom: 14,
  },
  sheetTitle: {
    color: '#FFFFFF',
    fontFamily: FONT.displayMedium,
    fontSize: 17,
    includeFontPadding: false,
  },
  sheetCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetFooterBtn: {
    flex: 1,
    height: 42,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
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
