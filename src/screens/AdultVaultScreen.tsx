import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Lock, Play, Radio, Search, X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { ContentCard } from '@/src/components/ContentCard';
import { clearCachedVipSession, validateVipAccess } from '@/src/firebase/vip/api';
import { loadVipCustomFeed, type VipStreamEntry } from '@/src/services/AdultCatalogService';
import { TMDBService } from '@/src/services/TMDBService';
import type { RootStackScreenProps } from '@/src/navigation/types';
import type { MediaItem } from '@/src/types';

type VaultTab = 'movies' | 'series' | 'streams';

export const AdultVaultScreen = ({
  navigation,
}: RootStackScreenProps<'AdultVault'>) => {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  const [verifying, setVerifying] = useState(true);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [tab, setTab] = useState<VaultTab>('movies');
  const [query, setQuery] = useState('');

  const [movies, setMovies] = useState<MediaItem[]>([]);
  const [series, setSeries] = useState<MediaItem[]>([]);
  const [streams, setStreams] = useState<VipStreamEntry[]>([]);
  const [streamsTitle, setStreamsTitle] = useState('VIP Streams');
  const [streamsConfigured, setStreamsConfigured] = useState(false);
  const [searchResults, setSearchResults] = useState<MediaItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cols = width >= 900 ? 5 : width >= 600 ? 4 : 3;
  const gridGap = 10;
  const cardWidth = Math.floor((width - 32 - gridGap * (cols - 1)) / cols);

  const verifyAndLoad = useCallback(async () => {
    setVerifying(true);
    setError(null);
    try {
      const verdict = await validateVipAccess();
      if (!verdict.active) {
        await clearCachedVipSession();
        navigation.goBack();
        return;
      }
      setExpiresAt(verdict.expiresAt);
    } catch {
      navigation.goBack();
      return;
    } finally {
      setVerifying(false);
    }

    setLoading(true);
    try {
      const [movieRes, tvRes, feed] = await Promise.all([
        TMDBService.discoverAdultMovies(1),
        TMDBService.discoverAdultTV(1),
        loadVipCustomFeed().catch(() => ({
          configured: false,
          title: 'VIP Streams',
          items: [] as VipStreamEntry[],
        })),
      ]);
      setMovies(movieRes.results);
      setSeries(tvRes.results);
      setStreams(feed.items);
      setStreamsTitle(feed.title);
      setStreamsConfigured(feed.configured);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load catalog.');
    } finally {
      setLoading(false);
    }
  }, [navigation]);

  useEffect(() => {
    void verifyAndLoad();
  }, [verifyAndLoad]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || tab === 'streams') {
      setSearchResults(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void TMDBService.searchAdultMulti(trimmed, 1)
        .then((res) => {
          if (!cancelled) setSearchResults(res.results);
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        });
    }, 320);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, tab]);

  const displayedTmdbItems = useMemo(() => {
    if (tab === 'streams') return [];
    if (searchResults !== null) {
      return searchResults.filter((item) =>
        tab === 'movies' ? item.media_type === 'movie' : item.media_type === 'tv',
      );
    }
    return tab === 'movies' ? movies : series;
  }, [tab, searchResults, movies, series]);

  const displayedStreams = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return streams;
    return streams.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.category?.toLowerCase().includes(q) ?? false),
    );
  }, [streams, query]);

  const openTmdbItem = (item: MediaItem) => {
    navigation.navigate('Detail', { item, privateVault: true });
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

    const syntheticItem: MediaItem = {
      id: Math.abs(
        entry.id.split('').reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) | 0, 991),
      ),
      title: entry.title,
      overview: entry.category ?? streamsTitle,
      poster_path: null,
      backdrop_path: null,
      media_type: 'movie',
    };
    navigation.navigate('Player', {
      item: syntheticItem,
      title: entry.title,
      videoUrl: entry.streamUrl,
      customHeaders: entry.headers,
      directPlayback: true,
      privateVault: true,
    });
  };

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
      <HStack className="items-center justify-between px-4 pb-3">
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

      <View style={styles.searchWrap}>
        <Search size={16} color="#9CA3AF" />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search inside VIP Vault…"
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

      <HStack space="sm" className="px-4 py-3">
        {(
          [
            ['movies', '18+ Movies'],
            ['series', '18+ Series'],
            ['streams', streamsTitle],
          ] as Array<[VaultTab, string]>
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

      {error ? (
        <Box className="px-4 py-4">
          <Text size="sm" style={{ color: '#F87171' }}>
            {error}
          </Text>
        </Box>
      ) : null}

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator color="#E50914" size="large" />
        </View>
      ) : tab === 'streams' ? (
        <FlatList
          data={displayedStreams}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 24, gap: 10 }}
          ListEmptyComponent={
            <Box style={styles.emptyBox}>
              <Radio size={26} color="#6B7280" />
              <Text size="sm" bold className="text-white" style={{ marginTop: 10 }}>
                {streamsConfigured
                  ? 'No streams matched your filter'
                  : 'No custom VIP playlist configured yet'}
              </Text>
              <Text size="xs" style={{ color: '#9CA3AF', textAlign: 'center', marginTop: 4 }}>
                Add an HTTPS M3U or JSON playlist URL in the Cloudflare Admin Console under VIP Config.
              </Text>
            </Box>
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
                <Text size="sm" bold className="text-white" numberOfLines={1}>
                  {item.title}
                </Text>
                <Text size="xs" style={{ color: '#9CA3AF' }} numberOfLines={1}>
                  {item.category ?? streamsTitle} · {item.isLive ? 'Live' : 'On-demand'}
                </Text>
              </VStack>
              <View style={styles.playBadge}>
                <Play size={14} color="#FFFFFF" />
              </View>
            </Pressable>
          )}
        />
      ) : (
        <FlatList
          key={`cols-${cols}`}
          data={displayedTmdbItems}
          numColumns={cols}
          keyExtractor={(item) => `${item.media_type ?? tab}-${item.id}`}
          columnWrapperStyle={{ gap: gridGap, marginBottom: 14 }}
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingBottom: insets.bottom + 24,
          }}
          ListEmptyComponent={
            <Box style={styles.emptyBox}>
              <Text size="sm" style={{ color: '#9CA3AF' }}>
                No titles found.
              </Text>
            </Box>
          }
          renderItem={({ item }) => (
            <ContentCard item={item} width={cardWidth} onPress={openTmdbItem} />
          )}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#050505',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    backgroundColor: 'rgba(229, 9, 20, 0.16)',
    borderColor: 'rgba(229, 9, 20, 0.4)',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  lockBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  searchWrap: {
    marginHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#111116',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  searchInput: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 14,
    paddingVertical: 2,
  },
  tabPill: {
    backgroundColor: '#141419',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  tabPillActive: {
    backgroundColor: '#E50914',
    borderColor: '#E50914',
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: 24,
  },
  streamRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#0F0F14',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    padding: 10,
  },
  streamThumb: {
    width: 68,
    height: 46,
    borderRadius: 8,
    backgroundColor: '#191920',
  },
  playBadge: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#E50914',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
