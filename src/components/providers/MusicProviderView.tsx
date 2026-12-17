import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Focusable } from '@/src/components/Focusable';
import {
  Disc3,
  ExternalLink,
  ListMusic,
  Mic2,
  Music2,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react-native';
import type { StreamingProvider } from '@/src/config/streamingProviders';
import { useDebounce } from '@/src/hooks/useDebounce';
import {
  fetchMusicCatalog,
  type MusicCatalogProvider,
  type MusicCatalogResult,
  type MusicEntity,
} from '@/src/services/MusicCatalogService';
import { isSafeHttpsUrl } from '@/src/services/providerDiscovery';
import { MusicPlayerOverlay } from '@/src/components/providers/MusicPlayerOverlay';
import {
  resolveMusicPlayback,
  type MusicPlayback,
} from '@/src/utils/musicPlayback';
import {
  StreamZEmptyState,
  StreamZErrorState,
} from '@/src/components/streamz';
import {
  BORDER_COLOR,
  BRAND_COLOR,
  FONT,
  RADIUS,
  SPACE,
  SURFACE,
  TEXT_COLOR,
} from '@/src/theme/tokens';
import { TV_FOCUS_BORDER_CLASSNAME, isTV } from '@/src/utils/tv';

type MusicTab = 'all' | 'tracks' | 'albums' | 'playlists' | 'artists';

const MUSIC_TABS: readonly { key: MusicTab; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'tracks', label: 'Popular Music' },
  { key: 'albums', label: 'Albums' },
  { key: 'playlists', label: 'Playlists' },
  { key: 'artists', label: 'Artists' },
];

const MusicArtwork = ({
  url,
  size,
  circular = false,
  kind,
}: {
  url?: string;
  size: number;
  circular?: boolean;
  kind: MusicEntity['kind'];
}) => {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const canShow = Boolean(url && failedUrl !== url);
  const FallbackIcon =
    kind === 'artist'
      ? Mic2
      : kind === 'album'
        ? Disc3
        : kind === 'playlist'
          ? ListMusic
          : Music2;

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: circular ? size / 2 : RADIUS.md,
        overflow: 'hidden',
        backgroundColor: SURFACE.mid,
        borderWidth: 1,
        borderColor: BORDER_COLOR.subtle,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {canShow ? (
        <Image
          source={{ uri: url! }}
          resizeMode="cover"
          onError={() => setFailedUrl(url!)}
          style={{ width: size, height: size }}
        />
      ) : (
        <FallbackIcon size={Math.round(size * 0.34)} color={TEXT_COLOR.tertiary} />
      )}
    </View>
  );
};

const MusicEntityTile = ({
  entity,
  cardSize,
  onPress,
}: {
  entity: MusicEntity;
  cardSize: number;
  onPress: (entity: MusicEntity) => void;
}) => {
  const circular = entity.kind === 'artist';

  return (
    <Focusable
      accessibilityLabel={`${entity.title}${entity.subtitle ? `, ${entity.subtitle}` : ''} — Opens externally`}
      onPress={() => onPress(entity)}
      className="rounded-xl p-1"
      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
      style={{ width: cardSize + 8 }}
    >
      <View style={{ width: cardSize, gap: 6 }}>
        <MusicArtwork
          url={entity.artworkUrl}
          size={cardSize}
          circular={circular}
          kind={entity.kind}
        />
        <Text
          numberOfLines={2}
          style={{
            color: TEXT_COLOR.primary,
            fontFamily: FONT.bodySemiBold,
            fontSize: 13,
            lineHeight: 17,
            textAlign: circular ? 'center' : 'left',
          }}
        >
          {entity.title}
        </Text>
        {entity.subtitle ? (
          <Text
            numberOfLines={1}
            style={{
              color: TEXT_COLOR.secondary,
              fontFamily: FONT.body,
              fontSize: 11,
              textAlign: circular ? 'center' : 'left',
            }}
          >
            {entity.subtitle}
          </Text>
        ) : null}
      </View>
    </Focusable>
  );
};

const MusicEntityRow = ({
  entity,
  onPress,
}: {
  entity: MusicEntity;
  onPress: (entity: MusicEntity) => void;
}) => (
  <Focusable
    accessibilityLabel={`${entity.title}${entity.subtitle ? ` by ${entity.subtitle}` : ''}`}
    onPress={() => onPress(entity)}
    className="rounded-xl"
    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
  >
    {(focused) => (
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: SPACE.md,
          paddingHorizontal: SPACE.md,
          paddingVertical: 10,
          borderRadius: RADIUS.md,
          backgroundColor: isTV && focused ? SURFACE.high : SURFACE.low,
          borderWidth: isTV && focused ? 2 : 1,
          borderColor:
            isTV && focused ? BRAND_COLOR.primary : BORDER_COLOR.subtle,
        }}
      >
        <MusicArtwork
          url={entity.artworkUrl}
          size={54}
          circular={entity.kind === 'artist'}
          kind={entity.kind}
        />
        <View style={{ flex: 1, gap: 3 }}>
          <Text
            numberOfLines={1}
            style={{
              color: TEXT_COLOR.primary,
              fontFamily: FONT.bodySemiBold,
              fontSize: 14,
            }}
          >
            {entity.title}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              color: TEXT_COLOR.secondary,
              fontFamily: FONT.body,
              fontSize: 12,
            }}
          >
            {entity.subtitle}
          </Text>
          {entity.metric ? (
            <Text
              numberOfLines={1}
              style={{
                color: TEXT_COLOR.tertiary,
                fontFamily: FONT.bodyMedium,
                fontSize: 11,
              }}
            >
              {entity.metric}
            </Text>
          ) : null}
        </View>
        <ExternalLink size={15} color={TEXT_COLOR.tertiary} />
      </View>
    )}
  </Focusable>
);

const MusicShelf = ({
  title,
  items,
  onSeeAll,
  onOpenEntity,
}: {
  title: string;
  items: MusicEntity[];
  onSeeAll: () => void;
  onOpenEntity: (entity: MusicEntity) => void;
}) => {
  if (items.length === 0) return null;
  const tileSize = items[0].kind === 'artist' ? 104 : 132;

  return (
    <View style={{ gap: SPACE.md }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: SPACE.lg,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}>
          <View
            style={{
              width: 3,
              height: 16,
              borderRadius: RADIUS.pill,
              backgroundColor: BRAND_COLOR.primary,
            }}
          />
          <Text
            style={{
              color: TEXT_COLOR.primary,
              fontFamily: FONT.displayMedium,
              fontSize: 17,
            }}
          >
            {title}
          </Text>
        </View>
        <Focusable
          hitSlop={8}
          accessibilityLabel={`See all ${title}`}
          onPress={onSeeAll}
          className="rounded-md px-2 py-1"
          focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
        >
          <Text
            style={{
              color: TEXT_COLOR.secondary,
              fontFamily: FONT.bodyMedium,
              fontSize: 12,
            }}
          >
            See all
          </Text>
        </Focusable>
      </View>

      <FlatList
        horizontal
        data={items}
        keyExtractor={(item) => `${item.kind}-${item.id}`}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: SPACE.lg, gap: 12 }}
        renderItem={({ item }) => (
          <MusicEntityTile
            entity={item}
            cardSize={tileSize}
            onPress={onOpenEntity}
          />
        )}
      />
    </View>
  );
};

interface MusicProviderViewProps {
  provider: StreamingProvider;
  region?: string;
  bottomInset: number;
}

/**
 * Separate Music discovery experience (`Artists`, `Albums`, `Playlists`,
 * `Popular Music`). Uses authenticated Worker endpoints for Apple Music,
 * YouTube Music, and Spotify, and honestly falls back if a provider isn't
 * configured.
 *
 * Playback is in-app where the catalog genuinely allows it: YouTube Music
 * tracks carry a real video id and play as a full track, while Apple Music and
 * Spotify expose only a 30-second `previewUrl` and play as a labelled preview
 * with an "Open full track" hand-off. Albums, playlists and artists are
 * collections rather than single playable items, so they still open the
 * service. See `src/utils/musicPlayback.ts` for the rule.
 */
export const MusicProviderView = ({
  provider,
  region = 'IN',
  bottomInset,
}: MusicProviderViewProps) => {
  const [tab, setTab] = useState<MusicTab>('all');
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounce(query, 350);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<MusicCatalogResult | null>(null);
  // The item currently playing in-app, or null when the overlay is closed.
  const [playing, setPlaying] = useState<{
    playback: MusicPlayback;
    entity: MusicEntity;
  } | null>(null);

  const loadCatalog = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await fetchMusicCatalog(provider.id as MusicCatalogProvider, {
          region,
          query: debouncedQuery,
          forceRefresh,
        });
        setCatalog(res);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Unable to load music catalog.',
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [provider.id, region, debouncedQuery],
  );

  useEffect(() => {
    void loadCatalog(false);
  }, [loadCatalog]);

  const openEntity = useCallback(
    (entity: MusicEntity) => {
      const playback = resolveMusicPlayback(entity, provider.id);
      // Tracks with something playable in-app open the overlay; collections and
      // anything else keep handing off to the service.
      if (playback.kind === 'youtube' || playback.kind === 'preview') {
        setPlaying({ playback, entity });
        return;
      }
      if (!isSafeHttpsUrl(playback.url)) return;
      void Linking.openURL(playback.url).catch(() => {});
    },
    [provider.id],
  );

  const openOfficial = useCallback(() => {
    if (!isSafeHttpsUrl(provider.externalUrl)) return;
    void Linking.openURL(provider.externalUrl).catch(() => {});
  }, [provider.externalUrl]);

  const tracks = catalog?.tracks ?? [];
  const albums = catalog?.albums ?? [];
  const playlists = catalog?.playlists ?? [];
  const artists = catalog?.artists ?? [];
  const hasAny =
    tracks.length > 0 || albums.length > 0 || playlists.length > 0 || artists.length > 0;

  return (
    <View style={{ flex: 1 }}>
      {/* Music Search — always mounted above loading, empty, and result views */}
      <View style={{ paddingHorizontal: SPACE.lg, paddingTop: SPACE.md, marginBottom: SPACE.sm }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: SPACE.sm,
            minHeight: 44,
            borderRadius: RADIUS.md,
            backgroundColor: SURFACE.low,
            borderWidth: 1,
            borderColor: BORDER_COLOR.strong,
            paddingHorizontal: SPACE.md,
            paddingVertical: 6,
          }}
        >
          <Search size={17} color={TEXT_COLOR.tertiary} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={`Search songs, albums, artists on ${provider.shortName}…`}
            placeholderTextColor={TEXT_COLOR.tertiary}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            accessibilityLabel={`Search ${provider.name}`}
            style={{
              flex: 1,
              color: TEXT_COLOR.primary,
              fontFamily: FONT.body,
              fontSize: 14,
              paddingVertical: 0,
            }}
          />
          {loading && catalog ? (
            <ActivityIndicator size="small" color={BRAND_COLOR.primary} />
          ) : null}
          {query.length > 0 ? (
            <Focusable
              accessibilityLabel="Clear search"
              hitSlop={10}
              onPress={() => setQuery('')}
              className="rounded-full p-1"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <X size={16} color={TEXT_COLOR.secondary} />
            </Focusable>
          ) : null}
        </View>
      </View>

      {loading && !catalog ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator size="large" color={BRAND_COLOR.primary} />
        </View>
      ) : catalog && !catalog.configured ? (
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: SPACE.lg,
            paddingTop: SPACE.md,
            paddingBottom: bottomInset + SPACE.xxxl,
            gap: SPACE.lg,
          }}
        >
          <View
            style={{
              padding: SPACE.lg,
              borderRadius: RADIUS.lg,
              backgroundColor: SURFACE.low,
              borderWidth: 1,
              borderColor: BORDER_COLOR.subtle,
              gap: SPACE.md,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}>
              <ShieldCheck size={16} color={BRAND_COLOR.primary} />
              <Text
                style={{
                  color: TEXT_COLOR.primary,
                  fontFamily: FONT.bodySemiBold,
                  fontSize: 13,
                }}
              >
                External Music Platform · API Pending
              </Text>
            </View>
            <Text
              style={{
                color: TEXT_COLOR.secondary,
                fontFamily: FONT.body,
                fontSize: 14,
                lineHeight: 20,
              }}
            >
              {catalog.notice ??
                `Live artists, albums, and playlists for ${provider.name} require configured developer API credentials on the server. StreamZ never fabricates catalogs or claims playback rights it does not have.`}
            </Text>
            {isSafeHttpsUrl(provider.externalUrl) ? (
              <Focusable
                accessibilityLabel={`Open ${provider.name}`}
                onPress={openOfficial}
                className="rounded-xl"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: SPACE.sm,
                    paddingVertical: 13,
                    borderRadius: RADIUS.md,
                    backgroundColor: BRAND_COLOR.primary,
                  }}
                >
                  <Text
                    style={{
                      color: TEXT_COLOR.primary,
                      fontFamily: FONT.bodySemiBold,
                      fontSize: 14,
                    }}
                  >
                    Open {provider.name}
                  </Text>
                  <ExternalLink size={15} color={TEXT_COLOR.primary} />
                </View>
              </Focusable>
            ) : null}
          </View>
        </ScrollView>
      ) : (
        <>

      {/* Music Category Tabs */}
      <View
        style={{
          borderBottomWidth: 1,
          borderBottomColor: BORDER_COLOR.subtle,
        }}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: SPACE.lg,
            paddingVertical: SPACE.sm,
            gap: SPACE.sm,
          }}
        >
          {MUSIC_TABS.map((t) => {
            const selected = tab === t.key;
            return (
              <Focusable
                key={t.key}
                accessibilityLabel={`${t.label} music tab`}
                onPress={() => setTab(t.key)}
                className="rounded-full"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                {(focused) => (
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 8,
                      borderRadius: RADIUS.pill,
                      backgroundColor: selected
                        ? BRAND_COLOR.primary
                        : isTV && focused
                          ? SURFACE.high
                          : SURFACE.low,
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
                      {t.label}
                    </Text>
                  </View>
                )}
              </Focusable>
            );
          })}
        </ScrollView>
      </View>

      {error && !hasAny ? (
        <StreamZErrorState
          title="Could not load music catalog"
          message={error}
          actionLabel="Try again"
          onAction={() => void loadCatalog(true)}
        />
      ) : !hasAny ? (
        <StreamZEmptyState
          title="No music results"
          message={
            query.trim()
              ? `Nothing found on ${provider.name} matching “${query.trim()}”.`
              : `No ${provider.name} catalog items returned for ${region}.`
          }
          actionLabel={query.trim() ? 'Clear search' : 'Retry'}
          onAction={() => (query.trim() ? setQuery('') : void loadCatalog(true))}
        />
      ) : tab === 'all' ? (
        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadCatalog(true)}
              tintColor={BRAND_COLOR.primary}
            />
          }
          contentContainerStyle={{
            paddingTop: SPACE.lg,
            paddingBottom: bottomInset + SPACE.xxxl,
            gap: SPACE.xxl,
          }}
        >
          <MusicShelf
            title="Popular Music"
            items={tracks}
            onSeeAll={() => setTab('tracks')}
            onOpenEntity={openEntity}
          />
          <MusicShelf
            title="Playlists"
            items={playlists}
            onSeeAll={() => setTab('playlists')}
            onOpenEntity={openEntity}
          />
          <MusicShelf
            title="Albums"
            items={albums}
            onSeeAll={() => setTab('albums')}
            onOpenEntity={openEntity}
          />
          <MusicShelf
            title="Artists"
            items={artists}
            onSeeAll={() => setTab('artists')}
            onOpenEntity={openEntity}
          />

          <Text
            style={{
              paddingHorizontal: SPACE.lg,
              color: TEXT_COLOR.tertiary,
              fontFamily: FONT.body,
              fontSize: 11,
              lineHeight: 16,
            }}
          >
            External platform discovery for {provider.name} ({region}). Selecting an
            item opens it directly on {provider.name}.
          </Text>
        </ScrollView>
      ) : (
        <FlatList
          data={
            tab === 'tracks'
              ? tracks
              : tab === 'albums'
                ? albums
                : tab === 'playlists'
                  ? playlists
                  : artists
          }
          keyExtractor={(item) => `${item.kind}-${item.id}`}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: SPACE.lg,
            paddingTop: SPACE.md,
            paddingBottom: bottomInset + SPACE.xxxl,
            gap: SPACE.sm,
          }}
          renderItem={({ item }) => (
            <MusicEntityRow entity={item} onPress={openEntity} />
          )}
          ListEmptyComponent={
            <StreamZEmptyState
              title="Nothing in this category"
              message={`No ${tab} returned for this query on ${provider.name}.`}
            />
          }
        />
      )}
        </>
      )}
      {playing && (
        <MusicPlayerOverlay
          playback={playing.playback}
          entity={playing.entity}
          onClose={() => setPlaying(null)}
        />
      )}
    </View>
  );
};
