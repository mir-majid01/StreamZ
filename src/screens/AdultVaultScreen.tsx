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
  Share,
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
  Key,
  Link2,
  Lock,
  Play,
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
  getStoredVipKey,
  getVipRequireKeyEachTime,
  setVipRequireKeyEachTime,
  validateVipAccess,
} from '@/src/firebase/vip/api';
import {
  ADULT_CATEGORIES,
  ADULT_CATEGORY_GROUPS,
  ADULT_PROVIDERS,
  ADULT_SORT_OPTIONS,
  fetchAdultVideos,
  type AdultCategory,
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
  parseTeraboxLink,
  vipEmptyStateText,
  type VipExtraDiagnostics,
  type VipExtraItem,
  type VipSectionLoadGuard,
  type VipSourceOrigin,
} from '@/src/services/VipExtraSourcesService';
import type { RootStackScreenProps } from '@/src/navigation/types';

type VaultTab =
  | 'videos'
  | 'favorites'
  | 'streams'
  | 'telegram'
  | 'terabox'
  | 'downloads'
  | 'hentai';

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

// Pre-configured Telegram public channels – content loads automatically, no manual input needed.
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

// Pre-configured Terabox public share links – content loads automatically, no manual input needed.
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
  const [vipKey, setVipKey] = useState<string | null>(null);
  const [requireKeyEachTime, setRequireKeyState] = useState(false);

  const [tab, setTab] = useState<VaultTab>('videos');
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState(ADULT_CATEGORY_GROUPS[0]);
  const [selectedProvider, setSelectedProvider] = useState<AdultCategory | null>(null);
  const [sortOrder, setSortOrder] = useState<AdultSortOrder>('latest');
  const effectiveVideoQuery = query.trim() || selectedProvider?.query || '';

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
  // Non-null only when the config/playlist load itself failed; a successful
  // load with streamsConfigured=false means "not configured", not an error.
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
  // Per-section load guards: dedupe concurrent loads (mount + tab focus +
  // Explore retry) and stop a slow stale load overwriting a newer one.
  const telegramGuardRef = useRef<VipSectionLoadGuard | null>(null);
  if (!telegramGuardRef.current) telegramGuardRef.current = createVipSectionLoadGuard();
  const teraboxGuardRef = useRef<VipSectionLoadGuard | null>(null);
  if (!teraboxGuardRef.current) teraboxGuardRef.current = createVipSectionLoadGuard();
  const isFocusedRef = useRef(isFocused);
  const appStateRef = useRef(AppState.currentState);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  // Load Telegram and Terabox content automatically on init so it's ready-to-play
  // and merged into the main video feed alongside regular categories.
  useEffect(() => {
    if (verifying) return;
    void loadTelegramSection();
    void loadTeraboxSection();
  }, [verifying, loadTelegramSection, loadTeraboxSection]);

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
      setActionNotice('VIP key required to open the Hentai 18+ catalog.');
      return;
    }
    navigation.push('ViewMore', {
      title: 'Hentai Anime (18+)',
      query: { kind: 'animeHentai' },
    });
  }, [navigation, setActionNotice]);

  const handleRefreshActiveSection = useCallback(async () => {
    if (tab === 'videos') {
      if (refreshing || loadingVideos) return;
      const maxFreshPage = Math.min(Math.max(1, totalPages), 5);
      const nextPage = maxFreshPage > 1 ? (refreshCycle % maxFreshPage) + 1 : 1;
      setRefreshCycle((count) => count + 1);
      await loadVideosPage(nextPage, false, effectiveVideoQuery, selectedCategory.query, sortOrder, true);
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
    totalPages,
    refreshCycle,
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

  const extraItemToVideoItem = (item: VipExtraItem): AdultVideoItem => ({
    id: item.id,
    title: item.title,
    thumbUrl: item.thumbUrl ?? '',
    durationSec: 0,
    durationLabel: item.durationLabel ?? '0:00',
    views: item.views ?? 0,
    rating: '4.0',
    tags: [],
    embedUrl: item.streamUrl ?? '',
  });

  // Merge Telegram/Terabox extra items into the main video feed so they appear
  // alongside regular categories like milf, etc. - no manual links required.
  const mergedVideos = useMemo(() => {
    const extraAsVideos: AdultVideoItem[] = [
      ...telegramItems.map(extraItemToVideoItem),
      ...teraboxItems.map(extraItemToVideoItem),
    ];
    const seen = new Set(videos.map((v) => v.id));
    return [...videos, ...extraAsVideos.filter((v) => !seen.has(v.id))];
  }, [videos, telegramItems, teraboxItems]);

  const displayedVideos = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return mergedVideos;
    return mergedVideos.filter(
      (v) =>
        v.title.toLowerCase().includes(q) ||
        v.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [mergedVideos, query]);

  const extraById = useMemo(
    () =>
      new Map(
        [...telegramItems, ...teraboxItems].map((x) => [x.id, x] as const),
      ),
    [telegramItems, teraboxItems],
  );

  const renderVideoCard = useCallback(
    ({ item }: { item: AdultVideoItem }) => {
      const isBusy = resolvingId === item.id;
      const isSaved = downloadedIds.has(item.id);
      const isFav = favoriteIds.has(item.id);
      // Merged Telegram/Terabox extras must open the extra detail (which
      // resolves playback); the catalog detail gets embedUrl '' for Terabox
      // and the tap fails.
      const extra = extraById.get(item.id);
      const openCard = () =>
        extra ? openExtraDetail(extra) : openVideoDetail(item);
      return (
        <View style={[styles.videoCard, { width: cardWidth }]}>
          <Pressable onPress={openCard}>
            <View style={[styles.thumbWrap, { width: cardWidth, height: thumbHeight }]}>
              <Image
                source={{ uri: item.thumbUrl }}
                style={{ width: cardWidth, height: thumbHeight }}
                resizeMode="cover"
              />
              <Pressable
                onPress={() => (extra ? openExtraDetail(extra) : void toggleVipFavorite(item))}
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
            <Pressable onPress={openCard}>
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
                  onPress={() => (extra ? openExtraDetail(extra) : void toggleVipFavorite(item))}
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
                  onPress={() => (extra ? openExtraDetail(extra) : void handleRequestDownload(item))}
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
                    numberOfLines={1}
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
    [resolvingId, downloadedIds, favoriteIds, cardWidth, thumbHeight, openVideoDetail, openExtraDetail, extraById],
  );

  // Categories lead the Explore feed header and wrap instead of scrolling
  // sideways: the grouped chips used to sit below SORT BY in a horizontal
  // row, so on entry only the first few labels showed under the unchanged
  // header/lock/search/tab chrome and the grouping read as "no change".
  // All 9 groups are now visible at once on the screen VIP opens to, with
  // the granular list still one tap away in Browse All.
  const feedHeader = useMemo(
    () => (
      <View style={styles.feedHeaderWrap}>
        <View style={styles.sectionBlock}>
          <HStack className="items-center justify-between" style={{ marginBottom: 8 }}>
            <Text size="2xs" bold style={styles.sectionLabel}>
              CATEGORIES
            </Text>
            <Pressable
              onPress={() => setAllCategoriesOpen(true)}
              style={styles.allCatsBtn}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Browse all ${ADULT_CATEGORIES.length} categories`}
            >
              <Grid size={12} color="#E50914" />
              <Text size="2xs" bold style={{ color: '#E50914' }}>
                Browse All ({ADULT_CATEGORIES.length})
              </Text>
            </Pressable>
          </HStack>

          <View style={styles.catGroupGrid}>
            {ADULT_CATEGORY_GROUPS.map((cat) => {
              const active = selectedCategory.id === cat.id && !effectiveVideoQuery;
              return (
                <Pressable
                  key={cat.id}
                  onPress={() => {
                    setQuery('');
                    setSelectedProvider(null);
                    setSelectedCategory(cat);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Category ${cat.label}`}
                  accessibilityState={{ selected: active }}
                  style={[styles.catChip, active && styles.catChipActive]}
                >
                  <Text size="xs" bold style={{ color: active ? '#FFFFFF' : '#D1D5DB' }}>
                    {cat.label}
                  </Text>
                </Pressable>
              );
            })}
            {/* A granular pick from Browse All has no group chip to light up;
                surface it as its own active chip so the current filter is
                never invisible. Tapping it reopens Browse All. */}
            {!ADULT_CATEGORY_GROUPS.some((g) => g.id === selectedCategory.id) ? (
              <Pressable
                onPress={() => setAllCategoriesOpen(true)}
                accessibilityRole="button"
                accessibilityLabel={`Category ${selectedCategory.label}, from Browse All`}
                accessibilityState={{ selected: !effectiveVideoQuery }}
                style={[styles.catChip, !effectiveVideoQuery && styles.catChipActive]}
              >
                <Text
                  size="xs"
                  bold
                  style={{ color: !effectiveVideoQuery ? '#FFFFFF' : '#D1D5DB' }}
                >
                  {selectedCategory.label}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        <View style={styles.sectionBlock}>
          <Text size="2xs" bold style={styles.sectionLabel}>
            PROVIDERS
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.spaciousChipRow}
          >
            <Pressable
              onPress={() => {
                setQuery('');
                setSelectedProvider(null);
              }}
              accessibilityRole="button"
              accessibilityLabel="All providers"
              accessibilityState={{ selected: !selectedProvider && !query.trim() }}
              style={[
                styles.sortChip,
                !selectedProvider && !query.trim() && styles.catChipActive,
              ]}
            >
              <Text
                size="xs"
                bold
                style={{ color: !selectedProvider && !query.trim() ? '#FFFFFF' : '#9CA3AF' }}
              >
                All
              </Text>
            </Pressable>
            {ADULT_PROVIDERS.map((provider) => {
              const active = selectedProvider?.id === provider.id && !query.trim();
              return (
                <Pressable
                  key={provider.id}
                  onPress={() => {
                    setQuery('');
                    setSelectedProvider(provider);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Provider ${provider.label}`}
                  accessibilityState={{ selected: active }}
                  style={[styles.sortChip, active && styles.catChipActive]}
                >
                  <Text size="xs" bold style={{ color: active ? '#FFFFFF' : '#D1D5DB' }}>
                    {provider.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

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
      </View>
    ),
    [sortOrder, selectedCategory, selectedProvider, query, effectiveVideoQuery],
  );

  // One-line summary always visible; expandable full per-source list
  // (no truncation) plus Retry / Share diagnostics (redacted).
  const renderDiagnosticsPanel = (
    diagnostics: VipExtraDiagnostics | null,
    errors: string[],
    expanded: boolean,
    setExpanded: (next: boolean) => void,
    onRetry: () => void,
  ) => {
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
      {diagnostics ? (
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
        {diagnostics ? (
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
            {vipKey ? (
              <Text size="2xs" style={{ color: '#9CA3AF', maxWidth: 200 }}>
                VIP Key: {vipKey}
              </Text>
            ) : null}
            {expiresAt ? (
              <Text size="2xs" style={{ color: '#9CA3AF' }}>
                Expires {new Date(expiresAt).toLocaleDateString()}
              </Text>
            ) : null}
          </VStack>
        </HStack>

        <HStack space="xs" className="items-center" style={{ position: 'absolute', right: 16, top: 12 }}>
          <Pressable onPress={() => setTermsOpen(true)} hitSlop={8} style={styles.topRightIconBtn}>
            <ShieldCheck size={14} color="#34D399" />
          </Pressable>
          <Pressable hitSlop={8} style={styles.topRightIconBtn}>
            <Key size={14} color="#FBBF24" />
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
          onChangeText={(text) => {
            setQuery(text);
            if (text.trim()) setSelectedProvider(null);
          }}
          placeholder="Search VIP catalog…"
          placeholderTextColor="#6B7280"
          style={styles.searchInput}
          autoCorrect={false}
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} hitSlop={10}>
            <X size={16} color="#9CA3AF" />
          </Pressable>
        ) : (
          <Pressable
            onPress={() => void handleRefreshActiveSection()}
            disabled={activeRefreshing}
            hitSlop={10}
            style={styles.searchRefreshBtn}
          >
            <RefreshCw size={16} color={activeRefreshing ? '#9CA3AF' : '#E50914'} />
          </Pressable>
        )}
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
            ['hentai', 'Hentai 18+'],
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
              style={[styles.tabPill, active && styles.tabPillActive]}
            >
              <Text size="xs" bold style={{ color: active ? '#FFFFFF' : '#9CA3AF' }}>
                {label}
              </Text>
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
          {loadingVideos && displayedVideos.length === 0 ? (
            <View style={{ flex: 1 }}>
              {feedHeader}
              <View style={styles.centered}>
                <ActivityIndicator color="#E50914" size="large" />
              </View>
            </View>
          ) : error && displayedVideos.length === 0 ? (
            <View style={{ flex: 1 }}>
              {feedHeader}
              <View style={styles.centered}>
                <Text size="sm" style={{ color: '#FCA5A5', textAlign: 'center' }}>
                  {error}
                </Text>
                <Pressable
                  onPress={() => retryExplore()}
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
              data={displayedVideos}
              keyExtractor={(item) => item.id}
              numColumns={cols}
              ListHeaderComponent={
                <>
                  {feedHeader}
                  {error ? (
                    <View style={[styles.noticeBanner, { marginHorizontal: 0 }]}>
                      <Text size="xs" style={{ color: '#FCA5A5', flex: 1 }}>
                        {error}
                      </Text>
                      <Pressable
                        onPress={() => retryExplore()}
                        hitSlop={8}
                        style={[styles.tabPill, styles.tabPillActive]}
                      >
                        <Text size="xs" bold className="text-white">
                          Retry
                        </Text>
                      </Pressable>
                    </View>
                  ) : loadingVideos ? (
                    <View style={[styles.noticeBanner, { marginHorizontal: 0 }]}>
                      <ActivityIndicator color="#E50914" size="small" />
                      <Text size="xs" style={{ color: '#9CA3AF', flex: 1 }}>
                        Loading catalog…
                      </Text>
                    </View>
                  ) : null}
                </>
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
                    {query.trim()
                      ? 'No videos matched your search.'
                      : 'No videos returned by the catalog'}
                  </Text>
                  {!query.trim() ? (
                    <Pressable
                      onPress={() => retryExplore()}
                      style={[styles.tabPill, styles.tabPillActive, { marginTop: 12 }]}
                    >
                      <Text size="xs" bold className="text-white">
                        Retry
                      </Text>
                    </Pressable>
                  ) : null}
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
                      ? 'Add a public channel above to load its video posts. Admin-configured channels appear automatically.'
                      : 'Use Refresh to pull fresh posts, or try another public channel.',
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
                  const active = selectedCategory.id === cat.id && !effectiveVideoQuery;
                  return (
                    <Pressable
                      key={cat.id}
                      onPress={() => {
                        setQuery('');
                        setSelectedProvider(null);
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
    paddingHorizontal: 10,
    height: 42,
  },
  searchRefreshBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(229,9,20,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  topRightIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 6,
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
  catGroupGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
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
