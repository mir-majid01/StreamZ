import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Check,
  Clock,
  Download,
  Eye,
  Play,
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
  validateVipAccess,
} from '@/src/firebase/vip/api';
import {
  buildAdultPlaybackCandidates,
  fetchAdultVideos,
  resolveAdultVideoStreams,
  type AdultStreamQuality,
  type AdultVideoItem,
} from '@/src/services/AdultCatalogService';
import {
  deleteVipDownload,
  downloadVipVideo,
  subscribeVipDownloads,
  type VipDownloadEntry,
} from '@/src/services/VipDownloadService';
import {
  subscribeVipFavorites,
  toggleVipFavorite,
  type VipFavoriteEntry,
} from '@/src/services/VipFavoritesService';
import {
  isDirectVideoUrl,
  resolveVipExtraItem,
  type VipExtraItem,
} from '@/src/services/VipExtraSourcesService';
import {
  formatVipBytes,
  formatVipViews,
  syntheticVipMediaItem,
} from '@/src/utils/vipMedia';
import { vipDebugHost, vipDebugLog } from '@/src/utils/vipDebug';
import { FEATURES } from '@/src/config/features';
import type { RootStackScreenProps } from '@/src/navigation/types';

const isRequestCanceledError = (err: unknown): boolean => {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; message?: string };
  return e.name === 'AbortError' || /abort|cancel(?:ed|led)/i.test(e.message ?? '');
};

const friendlyError = (err: unknown, fallback: string): string => {
  if (!(err instanceof Error)) return fallback;
  return err.message.replace(/^fetch failed:\s*/i, '').trim() || fallback;
};

export const VipDetailScreen = (props: RootStackScreenProps<'VipDetail'>) => {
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
  return <VipDetailScreenInner {...props} />;
};

const VipDetailScreenInner = ({
  route,
  navigation,
}: RootStackScreenProps<'VipDetail'>) => {
  const params = route.params;
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();
  const isFocusedRef = useRef(isFocused);
  isFocusedRef.current = isFocused;

  const [verifying, setVerifying] = useState(true);
  const [busy, setBusy] = useState<'play' | 'download' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [downloads, setDownloads] = useState<VipDownloadEntry[]>([]);
  const [favorites, setFavorites] = useState<VipFavoriteEntry[]>([]);
  const [related, setRelated] = useState<AdultVideoItem[]>([]);
  const [qualityPicker, setQualityPicker] = useState<{
    qualities: AdultStreamQuality[];
    headers: Record<string, string>;
  } | null>(null);

  const mountedRef = useRef(true);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const showNotice = useCallback((message: string) => {
    if (!mountedRef.current) return;
    setNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setNotice(null);
    }, 4200);
  }, []);

  useEffect(() => {
    let active = true;
    setVerifying(true);
    void validateVipAccess()
      .then(async (verdict) => {
        if (!active) return;
        if (!verdict.active) {
          await clearCachedVipSession().catch(() => undefined);
          if (active) navigation.goBack();
          return;
        }
        if (active) setVerifying(false);
      })
      .catch(async () => {
        if (!active) return;
        await clearCachedVipSession().catch(() => undefined);
        if (active) navigation.goBack();
      });
    return () => {
      active = false;
    };
  }, [navigation]);

  useEffect(() => {
    const unsubDownloads = subscribeVipDownloads(setDownloads);
    const unsubFavorites = subscribeVipFavorites(setFavorites);
    return () => {
      unsubDownloads();
      unsubFavorites();
    };
  }, []);

  const meta = useMemo(() => {
    if (params.source === 'catalog') {
      const v = params.video;
      const sourceLabel = v.source === 'redtube' ? 'RedTube' : 'Eporner';
      return {
        id: v.id,
        title: v.title,
        thumbUrl: v.thumbUrl,
        durationLabel: v.durationLabel || undefined,
        views: v.views,
        rating: v.rating || undefined,
        tags: v.tags,
        category: v.tags[0] ?? 'VIP Catalog',
        description: v.description?.trim() ?? '',
        sourceLabel,
        sizeBytes: undefined as number | undefined,
        pageUrl: v.embedUrl,
      };
    }
    if (params.source === 'stream') {
      const s = params.stream;
      return {
        id: s.id,
        title: s.title,
        thumbUrl: s.posterUrl,
        durationLabel: undefined as string | undefined,
        views: undefined as number | undefined,
        rating: undefined as string | undefined,
        tags: [] as string[],
        category: s.category ?? params.sectionTitle ?? 'VIP Streams',
        description: s.isLive ? 'Private live VIP channel.' : 'Private VIP direct stream.',
        sourceLabel: s.isLive ? 'VIP Live' : 'VIP Streams',
        sizeBytes: undefined as number | undefined,
        pageUrl: s.streamUrl,
      };
    }
    if (params.source === 'download') {
      const d = params.download;
      return {
        id: d.id,
        title: d.title,
        thumbUrl: d.thumbUrl,
        durationLabel: d.durationLabel,
        views: undefined as number | undefined,
        rating: undefined as string | undefined,
        tags: [] as string[],
        category: 'Offline Download',
        description: `Saved privately on this device in ${d.qualityLabel} quality.`,
        sourceLabel: 'Offline Download',
        sizeBytes: d.sizeBytes,
        pageUrl: undefined as string | undefined,
      };
    }
    const item = params.item;
    const sourceLabel =
      item.source === 'telegram'
        ? item.channel
          ? `Telegram @${item.channel}`
          : 'Telegram'
        : 'Terabox';
    return {
      id: item.id,
      title: item.title,
      thumbUrl: item.thumbUrl,
      durationLabel: item.durationLabel,
      views: item.views,
      rating: undefined as string | undefined,
      tags: [] as string[],
      category: item.category ?? sourceLabel,
      description: item.description ?? '',
      sourceLabel,
      sizeBytes: item.sizeBytes,
      pageUrl: item.pageUrl,
    };
  }, [params]);

  const catalogVideo = params.source === 'catalog' ? params.video : null;
  const extraItem = params.source === 'extra' ? params.item : null;
  const streamEntry = params.source === 'stream' ? params.stream : null;
  const downloadParam = params.source === 'download' ? params.download : null;

  const isFavorite = Boolean(
    catalogVideo && favorites.some((entry) => entry.id === catalogVideo.id),
  );
  const downloadEntry = useMemo(() => {
    const found = downloads.find((entry) => entry.id === meta.id);
    if (found) return found;
    return downloadParam ?? null;
  }, [downloads, meta.id, downloadParam]);
  const isSaved = downloadEntry?.status === 'completed';
  const isDownloading = downloadEntry?.status === 'downloading';

  useEffect(() => {
    if (verifying || !catalogVideo) return;
    let active = true;
    const relatedQuery = catalogVideo.tags[0]?.trim() || undefined;
    void fetchAdultVideos({
      query: relatedQuery,
      page: 1,
      order: 'most-popular',
    })
      .then((res) => {
        if (!active) return;
        setRelated(res.items.filter((item) => item.id !== catalogVideo.id).slice(0, 8));
      })
      .catch(() => {
        /* recommendations are optional */
      });
    return () => {
      active = false;
    };
  }, [verifying, catalogVideo]);

  const handlePlay = useCallback(async () => {
    if (busy) return;
    setNotice(null);

    if (params.source === 'download') {
      const entry = downloadEntry ?? params.download;
      if (entry.status !== 'completed' || !entry.localUri) {
        showNotice(
          entry.status === 'downloading'
            ? 'Download is still in progress.'
            : 'This download did not finish, so it cannot be played offline.',
        );
        return;
      }
      navigation.navigate('Player', {
        item: syntheticVipMediaItem(entry.id, entry.title, `Offline ${entry.qualityLabel}`),
        title: entry.title,
        videoUrl: entry.localUri,
        directPlayback: true,
        isLocalDownload: true,
        privateVault: true,
      });
      return;
    }

    if (params.source === 'stream') {
      const entry = params.stream;
      if (entry.isLive) {
        navigation.navigate('LivePlayer', {
          channel: {
            id: entry.id,
            name: entry.title,
            streamUrl: entry.streamUrl,
            logoUrl: entry.posterUrl,
            categories: entry.category ? [entry.category] : ['VIP Live'],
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
        item: syntheticVipMediaItem(
          entry.id,
          entry.title,
          entry.category ?? 'VIP Stream',
        ),
        title: entry.title,
        videoUrl: entry.streamUrl,
        customHeaders: entry.headers,
        directPlayback: true,
        privateVault: true,
      });
      return;
    }

    setBusy('play');
    try {
      let playbackUrl: string;
      let headers: Record<string, string> | undefined;
      let directFallbacks: Array<{ url: string; label: string }> = [];
      vipDebugLog('play:resolve-start', { source: params.source });
      if (params.source === 'catalog') {
        const resolved = await resolveAdultVideoStreams(params.video.id, {
          expectedDurationSec: params.video.durationSec,
        });
        playbackUrl = resolved.bestPlaybackUrl;
        headers = resolved.headers;
        // Same-video failover chain (HLS -> MP4 renditions): the player
        // must not dead-end on the first URL that errors/stalls.
        directFallbacks = resolved.playbackCandidates
          .filter((c) => c.url !== playbackUrl)
          .map((c) => ({ url: c.url, label: c.label }));
      } else {
        const resolved = await resolveVipExtraItem(params.item);
        playbackUrl = resolved.bestPlaybackUrl;
        headers = resolved.headers;
        directFallbacks = buildAdultPlaybackCandidates(
          resolved.hlsUrl,
          resolved.mp4Qualities,
        )
          .filter((c) => c.url !== playbackUrl)
          .map((c) => ({ url: c.url, label: c.label }));
      }
      vipDebugLog('play:resolve-ok', {
        host: vipDebugHost(playbackUrl),
        fallbacks: directFallbacks.length,
      });
      if (
        !mountedRef.current ||
        !isFocusedRef.current ||
        !playbackUrl
      ) {
        return;
      }
      navigation.navigate('Player', {
        item: syntheticVipMediaItem(meta.id, meta.title, meta.description),
        title: meta.title,
        videoUrl: playbackUrl,
        customHeaders: headers,
        directPlayback: true,
        directFallbacks,
        privateVault: true,
      });
    } catch (err) {
      vipDebugLog('play:resolve-failed', {
        reason: err instanceof Error ? err.message : 'unknown',
      });
      if (isRequestCanceledError(err)) return;
      showNotice(`Playback unavailable: ${friendlyError(err, 'Unable to resolve stream.')}`);
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, [busy, downloadEntry, meta.description, meta.id, meta.title, navigation, params, showNotice]);

  const startDownload = useCallback(
    async (
      quality: AdultStreamQuality,
      headers: Record<string, string>,
    ) => {
      setQualityPicker(null);
      setBusy('download');
      try {
        await downloadVipVideo({
          id: meta.id,
          title: meta.title,
          thumbUrl: meta.thumbUrl ?? '',
          mp4Url: quality.url,
          qualityLabel: quality.label,
          durationLabel: meta.durationLabel ?? '',
          headers,
        });
        if (mountedRef.current) {
          showNotice('Download saved to VIP Downloads for private offline playback.');
        }
      } catch (err) {
        if (isRequestCanceledError(err)) return;
        if (mountedRef.current) {
          showNotice(`Download failed: ${friendlyError(err, 'Could not save video.')}`);
        }
      } finally {
        if (mountedRef.current) setBusy(null);
      }
    },
    [meta.durationLabel, meta.id, meta.thumbUrl, meta.title, showNotice],
  );

  const handleDownload = useCallback(async () => {
    if (busy || isDownloading) return;
    if (params.source === 'download') {
      showNotice('This video is already saved offline in VIP Downloads.');
      return;
    }
    if (isSaved) {
      showNotice('This video is already saved in VIP Downloads.');
      return;
    }
    setNotice(null);

    if (params.source === 'stream') {
      const entry = params.stream;
      if (!isDirectVideoUrl(entry.streamUrl)) {
        showNotice('Only direct MP4 VIP streams can be saved offline.');
        return;
      }
      setBusy('download');
      try {
        await downloadVipVideo({
          id: meta.id,
          title: meta.title,
          thumbUrl: meta.thumbUrl ?? '',
          mp4Url: entry.streamUrl,
          qualityLabel: 'Original',
          durationLabel: meta.durationLabel ?? '',
          headers: entry.headers,
        });
        if (mountedRef.current) {
          showNotice('Download saved to VIP Downloads for private offline playback.');
        }
      } catch (err) {
        if (!isRequestCanceledError(err) && mountedRef.current) {
          showNotice(`Download failed: ${friendlyError(err, 'Could not save video.')}`);
        }
      } finally {
        if (mountedRef.current) setBusy(null);
      }
      return;
    }

    setBusy('download');
    try {
      let qualities: AdultStreamQuality[] = [];
      let headers: Record<string, string> = {};
      if (params.source === 'catalog') {
        const resolved = await resolveAdultVideoStreams(params.video.id, {
          expectedDurationSec: params.video.durationSec,
        });
        qualities = resolved.mp4Qualities;
        headers = resolved.headers;
      } else {
        const resolved = await resolveVipExtraItem(params.item);
        qualities = resolved.mp4Qualities;
        headers = resolved.headers;
      }
      if (!mountedRef.current || !isFocusedRef.current) return;
      if (qualities.length === 0) {
        showNotice('No downloadable MP4 source was found for this item.');
        return;
      }
      if (qualities.length === 1) {
        await startDownload(qualities[0], headers);
        return;
      }
      setBusy(null);
      setQualityPicker({ qualities, headers });
    } catch (err) {
      if (isRequestCanceledError(err)) return;
      showNotice(`Download unavailable: ${friendlyError(err, 'Unable to fetch download link.')}`);
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, [busy, isDownloading, isSaved, meta, params, showNotice, startDownload]);

  const handleToggleFavorite = useCallback(async () => {
    if (!catalogVideo) return;
    try {
      const added = await toggleVipFavorite(catalogVideo);
      if (mountedRef.current) {
        showNotice(added ? 'Added to VIP Favorites.' : 'Removed from VIP Favorites.');
      }
    } catch {
      if (mountedRef.current) showNotice('Could not update favorites.');
    }
  }, [catalogVideo, showNotice]);

  const handleDeleteDownload = useCallback(() => {
    if (params.source !== 'download') return;
    const entry = downloadEntry ?? params.download;
    Alert.alert('Delete download?', `Remove "${entry.title}" from this device?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void deleteVipDownload(entry.id).then(() => {
            if (mountedRef.current) navigation.goBack();
          });
        },
      },
    ]);
  }, [downloadEntry, navigation, params]);

  const description =
    meta.description?.trim() ||
    `${meta.title} is available privately in the VIP Vault. Playback stays isolated from watch history, recommendations and regular downloads.`;

  if (verifying) {
    return (
      <View style={[styles.container, styles.centered, { paddingTop: insets.top }]}>
        <ActivityIndicator color="#E50914" size="large" />
        <Text size="sm" style={{ color: '#9CA3AF', marginTop: 12 }}>
          Verifying VIP access…
        </Text>
      </View>
    );
  }

  const canDownload = params.source !== 'download' && !isSaved;

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <HStack className="items-center justify-between px-4 py-2">
        <HStack space="sm" className="items-center" style={{ flex: 1 }}>
          <Pressable onPress={() => navigation.goBack()} hitSlop={12} style={styles.iconBtn}>
            <ArrowLeft size={20} color="#FFFFFF" />
          </Pressable>
          <VStack>
            <Text size="md" bold className="text-white">
              {params.source === 'download' ? 'Offline Video' : 'VIP Video'}
            </Text>
            <Text size="2xs" style={{ color: '#9CA3AF' }}>
              {meta.sourceLabel}
            </Text>
          </VStack>
        </HStack>
        <View style={styles.privatePill}>
          <ShieldCheck size={13} color="#34D399" />
          <Text size="2xs" bold style={{ color: '#34D399' }}>
            Private
          </Text>
        </View>
      </HStack>

      {notice ? (
        <View style={styles.noticeBanner}>
          <Text size="xs" style={{ color: '#FCA5A5', flex: 1 }}>
            {notice}
          </Text>
          <Pressable onPress={() => setNotice(null)} hitSlop={8}>
            <X size={14} color="#FCA5A5" />
          </Pressable>
        </View>
      ) : null}

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 40 }}
      >
        <Pressable
          onPress={() => void handlePlay()}
          style={[styles.hero, { aspectRatio: 16 / 9 }]}
          disabled={busy !== null}
        >
          {meta.thumbUrl ? (
            <Image
              source={{ uri: meta.thumbUrl }}
              style={StyleSheet.absoluteFill}
              resizeMode="cover"
            />
          ) : (
            <View style={[StyleSheet.absoluteFill, styles.heroFallback]}>
              <Play size={38} color="#E50914" />
            </View>
          )}
          <View style={styles.heroShade} />
          {meta.durationLabel ? (
            <View style={styles.heroDuration}>
              <Text size="2xs" bold className="text-white">
                {meta.durationLabel}
              </Text>
            </View>
          ) : null}
          <View style={styles.heroPlay}>
            {busy === 'play' ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Play size={28} color="#FFFFFF" fill="#FFFFFF" />
            )}
          </View>
        </Pressable>

        <View style={styles.content}>
          <Text size="xl" bold className="text-white" style={{ lineHeight: 26 }}>
            {meta.title}
          </Text>

          <HStack space="sm" className="items-center" style={styles.metaRow}>
            {meta.rating ? (
              <HStack space="xs" className="items-center">
                <Star size={13} color="#FBBF24" fill="#FBBF24" />
                <Text size="xs" style={{ color: '#E5E7EB' }}>
                  {meta.rating}
                </Text>
              </HStack>
            ) : null}
            {meta.views ? (
              <HStack space="xs" className="items-center">
                <Eye size={13} color="#9CA3AF" />
                <Text size="xs" style={{ color: '#9CA3AF' }}>
                  {formatVipViews(meta.views)} views
                </Text>
              </HStack>
            ) : null}
            {meta.durationLabel ? (
              <HStack space="xs" className="items-center">
                <Clock size={13} color="#9CA3AF" />
                <Text size="xs" style={{ color: '#9CA3AF' }}>
                  {meta.durationLabel}
                </Text>
              </HStack>
            ) : null}
            <View style={styles.categoryPill}>
              <Text size="2xs" bold style={{ color: '#FCA5A5' }}>
                {meta.category}
              </Text>
            </View>
          </HStack>

          <HStack space="sm" style={{ marginTop: 14 }}>
            <Pressable
              onPress={() => void handlePlay()}
              disabled={busy !== null}
              style={[styles.primaryBtn, busy === 'play' && { opacity: 0.75 }]}
            >
              {busy === 'play' ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <Play size={16} color="#FFFFFF" fill="#FFFFFF" />
              )}
              <Text
                size="sm"
                bold
                numberOfLines={1}
                ellipsizeMode="tail"
                style={{ flexShrink: 1 }}
                className="text-white"
              >
                Watch in Landscape
              </Text>
            </Pressable>

            {canDownload ? (
              <Pressable
                onPress={() => void handleDownload()}
                disabled={busy !== null}
                style={[styles.secondaryBtn, busy === 'download' && { opacity: 0.75 }]}
              >
                {busy === 'download' ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : isDownloading ? (
                  <ActivityIndicator color="#34D399" size="small" />
                ) : (
                  <Download size={15} color="#FFFFFF" />
                )}
                <Text
                  size="xs"
                  bold
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={{ flexShrink: 1 }}
                  className="text-white"
                >
                  {isSaved ? 'Saved' : isDownloading ? 'Saving' : 'Download'}
                </Text>
              </Pressable>
            ) : null}

            {catalogVideo ? (
              <Pressable
                onPress={() => void handleToggleFavorite()}
                hitSlop={8}
                style={[styles.iconSquare, isFavorite && styles.iconSquareActive]}
              >
                <Star
                  size={18}
                  color={isFavorite ? '#FBBF24' : '#FFFFFF'}
                  fill={isFavorite ? '#FBBF24' : 'transparent'}
                />
              </Pressable>
            ) : null}

            {params.source === 'download' ? (
              <Pressable
                onPress={handleDeleteDownload}
                hitSlop={8}
                style={[styles.iconSquare, { backgroundColor: 'rgba(229,9,20,0.16)' }]}
              >
                <Trash2 size={17} color="#FCA5A5" />
              </Pressable>
            ) : null}
          </HStack>

          {isSaved || isDownloading ? (
            <View style={styles.savedBanner}>
              <Check size={14} color="#34D399" />
              <Text size="xs" style={{ color: '#A7F3D0', flex: 1 }}>
                {isSaved
                  ? `Saved offline in VIP Downloads${downloadEntry?.qualityLabel ? ` (${downloadEntry.qualityLabel})` : ''}.`
                  : 'Downloading privately in the background…'}
              </Text>
            </View>
          ) : null}

          <View style={styles.infoCard}>
            <Text size="sm" bold className="text-white" style={{ marginBottom: 6 }}>
              About this video
            </Text>
            <Text size="xs" style={{ color: '#D1D5DB', lineHeight: 19 }}>
              {description}
            </Text>
            {meta.tags.length > 0 ? (
              <View style={styles.tagWrap}>
                {meta.tags.map((tag) => (
                  <View key={tag} style={styles.tagPill}>
                    <Text size="2xs" style={{ color: '#E5E7EB' }}>
                      {tag}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </View>

          <View style={styles.infoCard}>
            <Text size="sm" bold className="text-white" style={{ marginBottom: 8 }}>
              Details
            </Text>
            <DetailRow label="Source" value={meta.sourceLabel} />
            <DetailRow label="Category" value={meta.category} />
            {meta.durationLabel ? <DetailRow label="Duration" value={meta.durationLabel} /> : null}
            {meta.rating ? <DetailRow label="Rating" value={meta.rating} /> : null}
            {meta.views ? <DetailRow label="Views" value={formatVipViews(meta.views)} /> : null}
            {meta.sizeBytes ? (
              <DetailRow label="File size" value={formatVipBytes(meta.sizeBytes)} />
            ) : null}
            <DetailRow
              label="Privacy"
              value="Excluded from history, continue watching and regular downloads"
            />
          </View>

          {related.length > 0 ? (
            <View style={{ marginTop: 18 }}>
              <Text size="sm" bold className="text-white" style={{ marginBottom: 10 }}>
                More from VIP
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <HStack space="sm">
                  {related.map((item) => (
                    <Pressable
                      key={item.id}
                      onPress={() =>
                        navigation.push('VipDetail', { source: 'catalog', video: item })
                      }
                      style={styles.relatedCard}
                    >
                      <View style={styles.relatedThumb}>
                        {item.thumbUrl ? (
                          <Image
                            source={{ uri: item.thumbUrl }}
                            style={StyleSheet.absoluteFill}
                            resizeMode="cover"
                          />
                        ) : (
                          <View style={[StyleSheet.absoluteFill, styles.centered, { backgroundColor: '#18181F' }]}>
                            <Play size={16} color="#6B7280" />
                          </View>
                        )}
                        <View style={styles.relatedPlay}>
                          <Play size={12} color="#FFFFFF" fill="#FFFFFF" />
                        </View>
                        {item.durationLabel ? (
                          <View style={styles.relatedDuration}>
                            <Text size="2xs" bold className="text-white">
                              {item.durationLabel}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text
                        size="2xs"
                        bold
                        numberOfLines={2}
                        className="text-white"
                        style={{ marginTop: 6 }}
                      >
                        {item.title}
                      </Text>
                    </Pressable>
                  ))}
                </HStack>
              </ScrollView>
            </View>
          ) : null}
        </View>
      </ScrollView>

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
              {meta.title}
            </Text>
            <VStack space="sm" className="mt-4">
              {(qualityPicker?.qualities ?? []).map((quality) => (
                <Pressable
                  key={quality.label}
                  onPress={() => {
                    if (qualityPicker) {
                      void startDownload(quality, qualityPicker.headers);
                    }
                  }}
                  style={styles.qualityRow}
                >
                  <Text size="sm" bold className="text-white">
                    {quality.label} MP4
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

const DetailRow = ({ label, value }: { label: string; value: string }) => (
  <HStack className="items-start justify-between" style={{ marginBottom: 7 }}>
    <Text size="xs" style={{ color: '#9CA3AF', width: 88 }}>
      {label}
    </Text>
    <Text size="xs" style={{ color: '#E5E7EB', flex: 1, textAlign: 'right' }}>
      {value}
    </Text>
  </HStack>
);

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0A0A0D' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  privatePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(52,211,153,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(52,211,153,0.35)',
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
  hero: {
    marginHorizontal: 16,
    marginTop: 6,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#111118',
    borderWidth: 1,
    borderColor: '#23232D',
  },
  heroFallback: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#16161F',
  },
  heroShade: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(0,0,0,0.18)',
  },
  heroPlay: {
    position: 'absolute',
    alignSelf: 'center',
    top: '50%',
    marginTop: -30,
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: 'rgba(229,9,20,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroDuration: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    backgroundColor: 'rgba(0,0,0,0.78)',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
  },
  content: { paddingHorizontal: 16, paddingTop: 16 },
  metaRow: { marginTop: 8, flexWrap: 'wrap', rowGap: 6 },
  categoryPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(229,9,20,0.16)',
  },
  primaryBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 46,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: '#E50914',
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 46,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: '#1C1C25',
    borderWidth: 1,
    borderColor: '#2D2D3A',
  },
  iconSquare: {
    width: 46,
    height: 46,
    borderRadius: 12,
    backgroundColor: '#1C1C25',
    borderWidth: 1,
    borderColor: '#2D2D3A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconSquareActive: {
    backgroundColor: 'rgba(251,191,36,0.16)',
    borderColor: 'rgba(251,191,36,0.5)',
  },
  savedBanner: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(52,211,153,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(52,211,153,0.3)',
  },
  infoCard: {
    marginTop: 16,
    padding: 14,
    borderRadius: 14,
    backgroundColor: '#121218',
    borderWidth: 1,
    borderColor: '#21212B',
  },
  tagWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 10,
  },
  tagPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#1D1D27',
    borderWidth: 1,
    borderColor: '#2E2E3C',
  },
  relatedCard: { width: 140 },
  relatedThumb: {
    width: 140,
    height: 82,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: '#16161F',
  },
  relatedPlay: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(229,9,20,0.9)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  relatedDuration: {
    position: 'absolute',
    right: 5,
    bottom: 5,
    backgroundColor: 'rgba(0,0,0,0.75)',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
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
