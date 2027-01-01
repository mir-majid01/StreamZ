import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  ImageBackground,
  Platform,
  Share,
  useWindowDimensions,
  type LayoutChangeEvent,
} from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  runOnJS,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  Check,
  Download,
  Play,
  Plus,
  RefreshCw,
  Share2,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react-native';
import {
  DownloadQualitySheet,
  type DownloadQualityChoice,
} from '@/src/components/DownloadQualitySheet';
import { CastSheet } from '@/src/components/CastSheet';
import { useAudioSettings } from '@/src/hooks/useAudioSettings';
import { useDownloads } from '@/src/hooks/useDownloads';
import { isCatalogExtractor } from '@/src/services/catalog/providers';
import { resolveAdultVideoByTitle } from '@/src/services/AdultCatalogService';
import { fetchAnimeTitleAliases } from '@/src/services/AnimeAliasService';
import { useServers } from '@/src/hooks/useServers';
import { useSubtitleSettings } from '@/src/hooks/useSubtitleSettings';
import { DownloadService } from '@/src/services/DownloadService';
import { buildPreferredAudioOrder } from '@/src/utils/audioTracks';
import { languageLabelFor, rankSources } from '@/src/utils/sourceRanking';
import {
  raceCandidateBatch,
  withinBudget,
  type BatchCandidateOutcome,
} from '@/src/utils/sourceResolution';
import {
  DETAIL_DWELL_PREFETCH_MS,
  prefetchListing,
} from '@/src/utils/listingPrefetch';
import { resolvedSourceCacheKey } from '@/src/utils/resolvedSourceCache';
import { debugResolution } from '@/src/utils/debugLog';
import {
  fetchHlsMasterInfo,
  type HlsAudioRendition,
  type Variant,
} from '@/src/utils/hlsVariants';
import { playbackHeadersFor, isRestResolverServer } from '@/src/services/playbackHeaders';
import {
  isStreamflixServer,
  StreamflixService,
  type StreamflixSource,
} from '@/src/services/StreamflixService';
import {
  FLIXQUEST_SERVER_PREFIX,
  FlixQuestService,
  isFlixQuestServer,
} from '@/src/services/FlixQuestService';
import { ensureDownloadPermissions } from '@/src/utils/downloadPermissions';
import { usePlaybackSettings } from '@/src/hooks/usePlaybackSettings';
import { getComingSoon } from '@/src/utils/comingSoon';
import type { EpisodeDownloadState } from '@/src/components/SeasonEpisodePicker';
import { Box } from '@/components/ui/box';
import { Center } from '@/components/ui/center';
import { VStack } from '@/components/ui/vstack';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Image } from '@/components/ui/image';
import { Spinner } from '@/components/ui/spinner';
import {
  Button,
  ButtonText,
  ButtonIcon,
  ButtonSpinner,
} from '@/components/ui/button';
import { TrailerWebView } from '@/src/components/TrailerWebView';
import {
  commitTrailerSelection,
  initialTrailerSelection,
  requestTrailerSelection,
  trailerThumbnailUrl,
  trailerToEmbed,
  visibleTrailers,
  type TrailerSelectionState,
} from '@/src/utils/trailerPlayback';
import { ContentCard } from '@/src/components/ContentCard';
import { getGridColumns } from '@/src/utils/responsive';
import {
  EPISODE_LIST_WINDOW,
  EpisodeRow,
  EpisodeRowSeparator,
  SeasonSelector,
} from '@/src/components/SeasonEpisodePicker';
import { Focusable } from '@/src/components/Focusable';
import { useDetailData, useSeasonEpisodes } from '@/src/hooks/useDetailData';
import { useCatalogRegion } from '@/src/hooks/useCatalogRegion';
import { TitleProvidersSection } from '@/src/components/providers/ProviderBadge';
import type { StreamingProviderId } from '@/src/config/streamingProviders';
import { useMyList } from '@/src/hooks/useMyList';
import { useWatchHistory } from '@/src/hooks/useWatchHistory';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { TMDBService } from '@/src/services/TMDBService';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import { DetailScreenTV } from '@/src/components/tv/DetailScreenTV';
import {
  getReleaseDate,
  getTitle,
  isMovie,
  type Episode,
  type MediaItem,
  type MovieDetails,
  type TVShowDetails,
  type VideoResult,
} from '@/src/types';
import { PartyLobbyModal } from '@/src/components/party/PartyLobbyModal';
import { WatchPartyIntroModal } from '@/src/components/party/WatchPartyIntroModal';
import { partyContentFromItem } from '@/src/party/content';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import type { RootStackScreenProps } from '@/src/navigation/types';
import { BRAND } from '@/src/config/brand';
import { FEATURES } from '@/src/config/features';
import {
  computeAbsoluteEpisode,
  resolveAnimeIdentity,
} from '@/src/utils/animeIdentity';

const AnimatedBox = Animated.createAnimatedComponent(Box);
const RESOLVING_DOWNLOAD_STATE: EpisodeDownloadState = { status: 'resolving' };

export type Tab = 'episodes' | 'trailers' | 'similar';

export const DetailScreen = ({
  route,
  navigation,
}: RootStackScreenProps<'Detail'>) => {
  const { item } = route.params;
  const privateVault = route.params.privateVault === true;
  // Route hint only; definitive identity is derived from metadata below
  // (anime opened from Search/Home carried no hint and auto-switched on
  // language mismatch). Tri-state preserved when metadata is missing.
  const routeIsAnime = route.params.isAnime;
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const deviceKind = useDeviceKind();
  const movie = isMovie(item);

  const { region } = useCatalogRegion();
  const {
    loading,
    error,
    details,
    trailerKey,
    videos,
    similar,
    seasons,
    cast,
    crew,
    certification,
    logoPath,
    watchProviders,
  } = useDetailData(item, region);
  const isAnime = resolveAnimeIdentity(item, routeIsAnime, details);
  const { isInList, toggle } = useMyList();
  const { getEntry: getWatchHistoryEntry } = useWatchHistory();
  const { servers, activeServer } = useServers();
  const { jobs, enqueue, getJobFor, resume, remove, pause } = useDownloads();
  const { offlineMode } = usePlaybackSettings();
  const { settings: subtitleSettings } = useSubtitleSettings();

  const { enabled: partyEnabled, room: partyRoom } = useWatchParty();
  const [partyOpen, setPartyOpen] = useState(false);
  const [partyIntroOpen, setPartyIntroOpen] = useState(false);
  // The chosen season is an override; until the user picks one (or if the route
  // item changes to a show without that season) the first season is selected
  // synchronously from `seasons` — no post-render effect waterfall between
  // `useDetailData` resolving and `useSeasonEpisodes` starting its fetch.
  const [seasonChoice, setSeasonChoice] = useState<{
    itemId: number;
    season: number;
  } | null>(null);
  const selectedSeasonChoice =
    seasonChoice?.itemId === item.id ? seasonChoice.season : null;
  const firstSeasonNumber = seasons.length > 0 ? seasons[0].season_number : null;
  const selectedSeason =
    selectedSeasonChoice != null &&
    (seasons.length === 0 ||
      seasons.some((s) => s.season_number === selectedSeasonChoice))
      ? selectedSeasonChoice
      : firstSeasonNumber;
  const onSelectSeason = useCallback(
    (seasonNumber: number) => {
      setSeasonChoice({ itemId: item.id, season: seasonNumber });
    },
    [item.id],
  );
  // TV has no "Trailers & More" tab (see DetailScreenTV), so a TV movie
  // defaults straight to "More Like This" instead of a tab that doesn't
  // exist there.
  const [tab, setTab] = useState<Tab>(
    movie ? (deviceKind === 'tv' ? 'similar' : 'trailers') : 'episodes',
  );
  const [muted, setMuted] = useState(true);
  const [liked, setLiked] = useState(false);
  const [castSheetOpen, setCastSheetOpen] = useState(false);
  const [downloadTarget, setDownloadTarget] = useState<{
    season?: number;
    episode?: number;
    title: string;
  } | null>(null);
  const [downloadServerId, setDownloadServerId] = useState<string | null>(null);
  const [downloadStreamflixSources, setDownloadStreamflixSources] = useState<
    StreamflixSource[]
  >([]);
  const [downloadStreamflixSourceId, setDownloadStreamflixSourceId] = useState<
    string | null
  >(null);
  const { settings: audioSettings, getTitleLanguage } = useAudioSettings();
  // Wanted audio = per-title memory ?? global, same as the player.
  const wantedAudioLanguage =
    getTitleLanguage(item.media_type, item.id) ??
    audioSettings.preferredLanguage;
  const [downloadVariants, setDownloadVariants] = useState<Variant[]>([]);
  const [downloadAudioRenditions, setDownloadAudioRenditions] = useState<
    HlsAudioRendition[]
  >([]);
  const [selectedDownloadAudioKey, setSelectedDownloadAudioKey] = useState<
    string | null
  >(null);
  const [verifiedDownloadSourceIds, setVerifiedDownloadSourceIds] = useState<
    Set<string>
  >(() => new Set());
  const [downloadStreamUrl, setDownloadStreamUrl] = useState<string | null>(
    null,
  );
  const [downloadStreamKind, setDownloadStreamKind] = useState<
    'hls' | 'file' | null
  >(null);
  const [downloadStreamHeaders, setDownloadStreamHeaders] = useState<
    Record<string, string> | null
  >(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [resolvingDownload, setResolvingDownload] = useState(false);
  const [imdbId, setImdbId] = useState<string | null>(null);
  // Hentai TMDB catalog (privateVault): playback resolves through the adult
  // catalog by title — the general stream chain has no hentai sources and
  // returns wrong content for these titles. State drives the Play spinner
  // and the refusal notice when nothing matches closely enough.
  const [adultResolving, setAdultResolving] = useState(false);
  const [adultNotice, setAdultNotice] = useState<string | null>(null);
  // Source picker (non-vault titles): the listing fetched by the dwell
  // prefetch also drives this section — every source that carries the
  // title, with its quality and audio-language claim, one tap to play.
  const [sourcesList, setSourcesList] = useState<StreamflixSource[] | null>(
    null,
  );
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesError, setSourcesError] = useState(false);
  const imdbIdForDownloadRef = useRef<string | null>(null);
  imdbIdForDownloadRef.current = imdbId;
  const manualDownloadSourcePickRef = useRef(false);
  const resolvedDownloadSourceIdRef = useRef<string | null>(null);
  /**
   * Which season/episode is currently being resolved (WebView scrape phase,
   * before the job actually lands in DownloadService). `null` for movies /
   * when nothing is resolving. Lets us show a spinner on the correct
   * per-episode Download button in `SeasonEpisodePicker`.
   */
  const [resolvingEpisodeKey, setResolvingEpisodeKey] = useState<
    string | null
  >(null);
  const { episodes, loading: loadingEpisodes } = useSeasonEpisodes(
    item.id,
    selectedSeason,
  );

  // Runtime behind the approximate download size shown per quality. A movie
  // carries it on its details; a TV download uses the selected episode's
  // runtime. Null when unknown, which hides the estimate rather than guessing.
  const downloadDurationMinutes = useMemo(() => {
    if (movie) {
      const runtime = (details as MovieDetails | null)?.runtime;
      return runtime && runtime > 0 ? runtime : null;
    }
    const target = downloadTarget;
    if (!target || target.season == null || target.episode == null) return null;
    const episode = episodes.find(
      (e) =>
        e.season_number === target.season && e.episode_number === target.episode,
    );
    return episode?.runtime && episode.runtime > 0 ? episode.runtime : null;
  }, [movie, details, downloadTarget, episodes]);

  useEffect(() => {
    // imdbId only feeds non-vault dwell prefetch and downloads, both disabled
    // under privateVault; skip TMDB external-id lookups in vault mode.
    if (privateVault) {
      setImdbId(null);
      return;
    }
    let cancelled = false;
    const request = movie
      ? TMDBService.getMovieExternalIds(item.id)
      : TMDBService.getTVExternalIds(item.id);
    request
      .then((res) => {
        if (!cancelled) setImdbId(res.imdb_id ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [item.id, movie, privateVault]);

  const year = (() => {
    const d = getReleaseDate(item);
    return d ? new Date(d).getFullYear() : '';
  })();

  /**
   * Detect whether this title is still upcoming (future release date or a
   * TMDB status like "Planned" / "In Production" / etc). When true, the main
   * Play button is replaced with a disabled "Coming {date}" state and the
   * download affordance is hidden — there's nothing playable yet.
   */
  const coming = useMemo(
    () =>
      getComingSoon({
        releaseDate: getReleaseDate(item),
        status: (details as { status?: string } | null)?.status,
      }),
    [item, details],
  );

  const typeLabel = useMemo(() => {
    if (movie) return 'Movie';
    const tv = details as TVShowDetails | null;
    if (tv?.type === 'Miniseries' || tv?.number_of_seasons === 1) {
      return 'Limited Series';
    }
    return 'TV Series';
  }, [movie, details]);

  const starring = useMemo(() => {
    const names = cast.slice(0, 4).map((c) => c.name);
    return names.join(', ');
  }, [cast]);

  const creators = useMemo(() => {
    if (!movie) {
      const tv = details as TVShowDetails | null;
      const fromCreated = tv?.created_by?.map((c) => c.name) ?? [];
      if (fromCreated.length) return fromCreated.slice(0, 3).join(', ');
    }
    return crew
      .filter((c) => c.job === 'Director' || c.job === 'Creator')
      .slice(0, 3)
      .map((c) => c.name)
      .join(', ');
  }, [movie, details, crew]);

  const firstEpisode = episodes[0];

  // Detail-dwell listing (Batch 12 + source picker): after ~1.2s on this
  // screen, run the candidate LISTING for the hero Play target once — it
  // feeds BOTH the shared cache PlayerScreen replays (so Play goes straight
  // to wave-1 racing) and the on-screen Sources section the user can pick
  // from. Listing only — no speculative extraction or probing (provider
  // load, signed-URL rot). The cache write stays gated on imdbId: a listing
  // fetched without it can be thinner and must not be replayed as the
  // player's listing. On a WebView-server session there is no REST prefetch
  // target, so the section fetches the Streamflix listing directly into
  // local state only (never the shared cache — no imdbId gate guarantee
  // there). Navigating away aborts.
  const prefetchSeason = movie ? undefined : selectedSeason ?? undefined;
  const prefetchEpisode = movie ? undefined : firstEpisode?.episode_number;
  useEffect(() => {
    if (
      privateVault ||
      coming ||
      (!movie && (prefetchSeason == null || prefetchEpisode == null))
    ) {
      return;
    }
    setSourcesList(null);
    setSourcesError(false);
    setSourcesLoading(true);
    const controller = new AbortController();
    const settleSection = (listed: StreamflixSource[] | null) => {
      setSourcesLoading(false);
      if (listed && listed.length > 0) {
        setSourcesList(listed);
        setSourcesError(false);
      } else {
        setSourcesList(null);
        setSourcesError(true);
      }
    };
    const timer = setTimeout(() => {
      const startedAt = Date.now();
      if (isRestResolverServer(activeServer)) {
        const key = resolvedSourceCacheKey({
          serverId: activeServer.id,
          itemId: item.id,
          type: movie ? 'movie' : 'tv',
          season: prefetchSeason,
          episode: prefetchEpisode,
          isAnime,
        });
        void prefetchListing(
          key,
          (signal) =>
            isFlixQuestServer(activeServer)
              ? FlixQuestService.listSources(
                  {
                    providerId:
                      activeServer.scraperProviderId ||
                      activeServer.id.replace(FLIXQUEST_SERVER_PREFIX, ''),
                    tmdbId: item.id,
                    mediaType: movie ? 'movie' : 'tv',
                    season: prefetchSeason,
                    episode: prefetchEpisode,
                    full: true,
                  },
                  signal,
                )
              : StreamflixService.listSources(
                  {
                    tmdbId: item.id,
                    mediaType: movie ? 'movie' : 'tv',
                    season: prefetchSeason,
                    episode: prefetchEpisode,
                    title: getTitle(item),
                    year: year ? String(year) : undefined,
                    imdbId: imdbId ?? undefined,
                    isAnime,
                    absoluteEpisode: computeAbsoluteEpisode(
                      seasons,
                      prefetchSeason,
                      prefetchEpisode,
                    ),
                  },
                  signal,
                ),
          controller.signal,
        ).then((listed) => {
          if (listed) {
            debugResolution('detail-prefetch', {
              count: listed.length,
              durationMs: Date.now() - startedAt,
            });
          }
          if (!controller.signal.aborted) settleSection(listed);
        });
      } else {
        // WebView-server session: list the Streamflix chain for the picker
        // only. Tapping a row routes the session to that server (the player
        // already handles a preferred source on a REST server).
        StreamflixService.listSources(
          {
            tmdbId: item.id,
            mediaType: movie ? 'movie' : 'tv',
            season: prefetchSeason,
            episode: prefetchEpisode,
            title: getTitle(item),
            year: year ? String(year) : undefined,
            imdbId: imdbId ?? undefined,
            isAnime,
            absoluteEpisode: computeAbsoluteEpisode(
              seasons,
              prefetchSeason,
              prefetchEpisode,
            ),
          },
          controller.signal,
        )
          .then((listed) => {
            if (!controller.signal.aborted) settleSection(listed);
          })
          .catch(() => {
            if (!controller.signal.aborted) settleSection(null);
          });
      }
    }, DETAIL_DWELL_PREFETCH_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // seasons/year identity churn must not restart the dwell clock;
    // the values captured are those at dwell start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    privateVault,
    coming,
    imdbId,
    activeServer,
    movie,
    prefetchSeason,
    prefetchEpisode,
    item.id,
    isAnime,
  ]);

  const play = useCallback(
    (opts?: {
      season?: number;
      episode?: number;
      label?: string;
      /** Hand-picked source id from the Sources list; it leads resolution. */
      sourceId?: string;
    }) => {
      // Hentai TMDB catalog: never run the general stream chain for these
      // titles — it has no hentai sources, so every server returns whatever
      // it can find and the user watches a different show under this poster.
      // Resolve through the adult catalog by title instead; on refusal stay
      // on this screen with a notice rather than playing something wrong.
      if (privateVault) {
        if (!FEATURES.adultVault) {
          setAdultNotice(
            'Adult Vault is currently disabled pending review.',
          );
          return;
        }
        if (offlineMode === 'downloads-only') {
          setAdultNotice(
            'Downloads only mode is on. Switch Offline playback in Settings or Downloads to stream this title.',
          );
          return;
        }
        if (adultResolving) return;
        setAdultNotice(null);
        setAdultResolving(true);
        void (async () => {
          try {
            const targetSeason = opts?.season ?? selectedSeason ?? null;
            const targetEpisode = opts?.episode ?? firstEpisode?.episode_number ?? null;
            const tmdbRuntime = movie
              ? ((details as MovieDetails | null)?.runtime ?? null)
              : (episodes.find(
                  (e) =>
                    e.season_number === targetSeason &&
                    e.episode_number === targetEpisode,
                )?.runtime ?? null);
            const workTitle = getTitle(item);
            const originalTitle =
              'original_title' in item
                ? item.original_title
                : 'original_name' in item
                  ? item.original_name
                  : undefined;
            const [tmdbAltsRes, aniListRes] = await Promise.allSettled([
              TMDBService.getAlternativeTitles(movie ? 'movie' : 'tv', item.id),
              fetchAnimeTitleAliases({
                title: workTitle,
                originalTitle,
                year,
                preferAdult: true,
              }),
            ]);
            // Prioritize AniList official romaji/English aliases ahead of TMDB alt
            // titles (TMDB often leads with localized CJK/Cyrillic strings).
            const altTitles = [
              ...(aniListRes.status === 'fulfilled' ? aniListRes.value.aliases : []),
              ...(tmdbAltsRes.status === 'fulfilled' ? tmdbAltsRes.value : []),
            ];
            const runtimeMinutes =
              tmdbRuntime ??
              (aniListRes.status === 'fulfilled' ? aniListRes.value.durationMinutes : null);
            const match = await resolveAdultVideoByTitle({
              title: workTitle,
              originalTitle,
              altTitles,
              year,
              season: targetSeason,
              episode: targetEpisode,
              expectedRuntimeMinutes: runtimeMinutes,
            });
            const primaryCandidate = match.streams.playbackCandidates.find(
              (c) => c.url === match.streams.bestPlaybackUrl,
            );
            const candidateIdentity = {
              itemId: item.id,
              mediaType: (movie ? 'movie' : 'tv') as 'movie' | 'tv',
              season: targetSeason,
              episode: targetEpisode,
            };
            navigation.navigate('Player', {
              item,
              title: opts?.label ?? getTitle(item),
              season: targetSeason ?? undefined,
              episode: targetEpisode ?? undefined,
              subtitle:
                targetSeason != null && targetEpisode != null
                  ? `S${targetSeason} E${targetEpisode}`
                  : undefined,
              videoUrl: match.streams.bestPlaybackUrl,
              customHeaders: match.streams.headers,
              directPlayback: true,
              directPrimaryKind: primaryCandidate?.kind,
              directPrimaryIdentity: candidateIdentity,
              directFallbacks: match.streams.playbackCandidates
                .filter((c) => c.url !== match.streams.bestPlaybackUrl)
                .map((c) => ({
                  url: c.url,
                  label: c.label,
                  kind: c.kind,
                  ...candidateIdentity,
                })),
              privateVault: true,
              isAnime: true,
            });
          } catch (e) {
            setAdultNotice(
              e instanceof Error
                ? e.message
                : 'No 18+ source could be resolved for this title.',
            );
          } finally {
            setAdultResolving(false);
          }
        })();
        return;
      }
      // Resume like Home/History do, but only when the history entry is for
      // the exact target being played: a position from S2E3 must not be
      // applied to S1E1 (the hero Play target) or to another episode the
      // user tapped. Completed or zero-position entries start fresh.
      const entry = getWatchHistoryEntry(item);
      const resumeFrom =
        entry &&
        !entry.completed &&
        entry.position > 0 &&
        entry.season === opts?.season &&
        entry.episode === opts?.episode
          ? entry.position
          : undefined;
      navigation.navigate('Player', {
        item,
        title: opts?.label ?? getTitle(item),
        season: opts?.season,
        episode: opts?.episode,
        subtitle:
          opts?.season != null && opts?.episode != null
            ? `S${opts.season} E${opts.episode}`
            : undefined,
        resumeFrom,
        privateVault,
        isAnime,
        absoluteEpisode: computeAbsoluteEpisode(
          seasons,
          opts?.season,
          opts?.episode,
        ),
        seasonEpisodeCounts: seasons.map((x) => ({
          season_number: x.season_number,
          episode_count: x.episode_count,
        })),
        initialSourceId: opts?.sourceId,
      });
    },
    [
      item,
      navigation,
      privateVault,
      isAnime,
      getWatchHistoryEntry,
      seasons,
      adultResolving,
      movie,
      details,
      episodes,
      selectedSeason,
      firstEpisode,
      offlineMode,
    ],
  );

  const onShare = async () => {
    try {
      await Share.share({
        message: `Watch ${getTitle(item)} on ${BRAND.name}`,
      });
    } catch {
      // ignored
    }
  };

  /**
   * Kick off a download by opening the options sheet. Stream resolve waits
   * until a server is chosen so the user can switch without changing the
   * global playback server.
   */
  const selectedDownloadServer =
    servers.find((s) => s.id === (downloadServerId ?? activeServer.id)) ??
    activeServer;

  const downloadStreamflixSourcesRef = useRef(downloadStreamflixSources);
  downloadStreamflixSourcesRef.current = downloadStreamflixSources;

  const beginDownload = useCallback(
    async (opts: { season?: number; episode?: number; title: string }) => {
      if (downloadTarget) return;
      await ensureDownloadPermissions();
      manualDownloadSourcePickRef.current = false;
      resolvedDownloadSourceIdRef.current = null;
      setDownloadServerId(activeServer.id);
      setDownloadStreamflixSources([]);
      setDownloadStreamflixSourceId(null);
      setVerifiedDownloadSourceIds(new Set());
      setDownloadVariants([]);
      setDownloadAudioRenditions([]);
      setSelectedDownloadAudioKey(null);
      setDownloadStreamUrl(null);
      setDownloadStreamKind(null);
      setDownloadStreamHeaders(null);
      setDownloadError(null);
      if (opts.season != null && opts.episode != null) {
        setResolvingEpisodeKey(`s${opts.season}e${opts.episode}`);
      }
      setDownloadTarget(opts);
    },
    [downloadTarget, activeServer.id],
  );

  const onSelectDownloadServer = useCallback((id: string) => {
    manualDownloadSourcePickRef.current = false;
    resolvedDownloadSourceIdRef.current = null;
    setDownloadServerId(id);
    setDownloadStreamflixSources([]);
    setDownloadStreamflixSourceId(null);
    setVerifiedDownloadSourceIds(new Set());
    setDownloadVariants([]);
    setDownloadAudioRenditions([]);
    setSelectedDownloadAudioKey(null);
    setDownloadStreamUrl(null);
    setDownloadStreamKind(null);
    setDownloadStreamHeaders(null);
    setDownloadError(null);
  }, []);

  const handleSelectDownloadStreamflixSource = useCallback((id: string) => {
    manualDownloadSourcePickRef.current = true;
    resolvedDownloadSourceIdRef.current = null;
    setDownloadStreamflixSourceId(id);
  }, []);

  const serversRef = useRef(servers);
  serversRef.current = servers;
  const selectedDownloadServerRef = useRef(selectedDownloadServer);
  selectedDownloadServerRef.current = selectedDownloadServer;

  useEffect(() => {
    if (!downloadTarget) {
      // Everything else is cleared when a download target is opened
      // (`beginDownload` / the resolution branch below); touching it here ran
      // on mount and on every `useServers` refresh, committing fresh arrays
      // into a 1,800-line screen while the user was only browsing.
      setResolvingEpisodeKey(null);
      resolvedDownloadSourceIdRef.current = null;
      manualDownloadSourcePickRef.current = false;
      return;
    }
    const target = downloadTarget;
    const server = selectedDownloadServerRef.current;
    const controller = new AbortController();
    let cancelled = false;

    const applyResolved = (
      resolved: {
        id?: string;
        uri: string;
        kind?: 'hls' | 'file';
        headers?: Record<string, string>;
        alternateSources?: StreamflixSource[];
      },
      headers: Record<string, string>,
      info: {
        variants: Variant[];
        audioRenditions: HlsAudioRendition[];
      },
    ) => {
      if (cancelled) return;
      if (resolved.id) {
        resolvedDownloadSourceIdRef.current = resolved.id;
        setDownloadStreamflixSourceId(resolved.id);
      }
      const unpacked = resolved.alternateSources?.length
        ? [resolved as StreamflixSource, ...resolved.alternateSources]
        : resolved.id
          ? [resolved as StreamflixSource]
          : [];
      if (unpacked.length > 0) {
        setVerifiedDownloadSourceIds((prev) => {
          const next = new Set(prev);
          for (const u of unpacked) {
            if (u.uri) next.add(u.id);
          }
          return next;
        });
        setDownloadStreamflixSources((prev) => {
          if (!prev.length) return prev;
          const byId = new Map(prev.map((s) => [s.id, s]));
          for (const u of unpacked) {
            byId.set(u.id, { ...(byId.get(u.id) ?? {}), ...u });
          }
          return Array.from(byId.values());
        });
      }
      setDownloadStreamUrl(resolved.uri);
      setDownloadStreamKind(
        resolved.kind === 'hls' ||
          info.variants.length > 0 ||
          info.audioRenditions.length > 0 ||
          /\.m3u8/i.test(resolved.uri) ||
          /[?&]type=m3u8\b/i.test(resolved.uri)
          ? 'hls'
          : resolved.kind ?? 'file',
      );
      setDownloadStreamHeaders(headers);
      setDownloadVariants(info.variants);
      setDownloadAudioRenditions(info.audioRenditions);
      setSelectedDownloadAudioKey(null);
      setDownloadError(null);
      setResolvingDownload(false);
    };

    if (isRestResolverServer(server)) {
      setResolvingDownload(true);
      setDownloadError(null);
      setDownloadVariants([]);
      setDownloadAudioRenditions([]);
      setSelectedDownloadAudioKey(null);
      setDownloadStreamUrl(null);
      setDownloadStreamKind(null);
      setDownloadStreamHeaders(null);

      void (async () => {
        try {
          const isFlix = isFlixQuestServer(server);
          const listed = await withinBudget(
            (sig) =>
              isFlix
                ? FlixQuestService.listSources(
                    {
                      providerId:
                        server.scraperProviderId ||
                        server.id.replace(FLIXQUEST_SERVER_PREFIX, ''),
                      tmdbId: item.id,
                      mediaType: movie ? 'movie' : 'tv',
                      season: target.season,
                      episode: target.episode,
                      full: true,
                    },
                    sig,
                  )
                : StreamflixService.listSources(
                    {
                      tmdbId: item.id,
                      mediaType: movie ? 'movie' : 'tv',
                      season: target.season,
                      episode: target.episode,
                      title: getTitle(item),
                      year: year ? String(year) : undefined,
                      imdbId: imdbIdForDownloadRef.current,
                      isAnime,
                      absoluteEpisode: computeAbsoluteEpisode(
                        seasons,
                        target.season,
                        target.episode,
                      ),
                    },
                    sig,
                  ),
            7500,
            controller.signal,
          );
          if (cancelled) return;
          const ordered = isFlix
            ? listed
            : rankSources(listed, {
                platform: Platform.OS,
                isAnime: isAnime === true,
                preferredAudioLanguages: buildPreferredAudioOrder(
                  wantedAudioLanguage,
                ),
              }).map((r) => r.source);
          setDownloadStreamflixSources(ordered);

          if (!ordered.length) {
            setDownloadError('No sources found on this server');
            setResolvingDownload(false);
            return;
          }

          // Background language/dub probing (never delays first
          // candidate). FlixQuest included: its HLS masters may declare
          // Hindi+English renditions the picker should surface.
          void StreamflixService.probeLanguageDubs(ordered, {
            signal: controller.signal,
            imdbId: imdbIdForDownloadRef.current,
            timeoutMs: 6000,
          })
            .then((verified) => {
                if (cancelled || controller.signal.aborted) return;
                if (verified.length) {
                  setVerifiedDownloadSourceIds((prev) => {
                    const next = new Set(prev);
                    for (const v of verified) next.add(v.id);
                    return next;
                  });
                }
                setDownloadStreamflixSources((prev) => {
                  const byId = new Map(prev.map((s) => [s.id, s]));
                  for (const v of verified) {
                    byId.set(v.id, { ...(byId.get(v.id) ?? {}), ...v });
                  }
                  const verifiedIds = new Set(verified.map((v) => v.id));
                  // Drop dead declared-language stubs (MeowTV/Vidzee hardcode
                  // Hindi/regional servers) that failed to verify, matching the
                  // player's dub picker so downloads do not advertise fake dubs.
                  return Array.from(byId.values()).filter(
                    (s) =>
                      s.id === resolvedDownloadSourceIdRef.current ||
                      // Tooniboy and the catalog providers are
                      // multi-hop extractors; a dub-probe timeout is not proof
                      // they are dead, so never prune their stubs.
                      s.extractor === 'tooniboy' ||
                      isCatalogExtractor(s.extractor) ||
                      !s.language?.trim() ||
                      Boolean(s.uri) ||
                      verifiedIds.has(s.id),
                  );
                });
              })
            .catch(() => {});

          // Auto-race candidates until one genuinely resolves AND responds.
          type VerifiedWinner = {
            resolved: StreamflixSource;
            headers: Record<string, string>;
            info: { variants: Variant[]; audioRenditions: HlsAudioRendition[] };
          };
          for (let i = 0; i < ordered.length; i += 3) {
            if (cancelled || manualDownloadSourcePickRef.current) return;
            const batch = ordered.slice(i, i + 3);
            const race = await raceCandidateBatch<StreamflixSource, VerifiedWinner>(
              batch,
              async (
                candidate,
                batchSignal,
              ): Promise<BatchCandidateOutcome<VerifiedWinner>> => {
                try {
                  const resolved = isFlix
                    ? candidate
                    : await withinBudget(
                        (s) =>
                          StreamflixService.resolveSource(
                            candidate,
                            s,
                            imdbIdForDownloadRef.current,
                          ),
                        6500,
                        batchSignal,
                      );
                  if (!resolved?.uri) return { status: 'miss' };
                  const headers = resolved.headers ?? playbackHeadersFor(server);
                  const looksHls =
                    resolved.kind === 'hls' ||
                    /\.m3u8/i.test(resolved.uri) ||
                    /[?&]type=m3u8\b/i.test(resolved.uri);
                  if (looksHls) {
                    const info = await fetchHlsMasterInfo(
                      resolved.uri,
                      headers,
                      6500,
                      // Populate/reuse the manifest cache PlayerCore reads,
                      // so playback does not re-fetch this master.
                      { reuseCached: true },
                    );
                    if (!info.ok) return { status: 'miss' };
                    return {
                      status: 'ok',
                      value: {
                        resolved,
                        headers,
                        info: {
                          variants: info.variants,
                          audioRenditions: info.audioRenditions,
                        },
                      },
                    };
                  }
                  const { status } = await StreamflixService.probeStreamUrl(
                    resolved.uri,
                    headers,
                    batchSignal,
                    3500,
                  );
                  if (status === 'dead') return { status: 'miss' };
                  return {
                    status: 'ok',
                    value: {
                      resolved,
                      headers,
                      info: { variants: [], audioRenditions: [] },
                    },
                  };
                } catch {
                  return { status: 'miss' };
                }
              },
              { parentSignal: controller.signal },
            );
            if (cancelled || manualDownloadSourcePickRef.current) return;
            if (race.winner?.value) {
              const { resolved, headers, info } = race.winner.value;
              applyResolved(resolved, headers, info);
              return;
            }
          }
          if (!cancelled && !manualDownloadSourcePickRef.current) {
            setDownloadStreamflixSourceId(ordered[0]?.id ?? null);
            setDownloadError('No working source found — try another Source or Server');
            setResolvingDownload(false);
          }
        } catch (e) {
          if (cancelled) return;
          setDownloadError(
            e instanceof Error ? e.message : 'Unable to list sources',
          );
          setResolvingDownload(false);
        }
      })();
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    setDownloadStreamflixSources([]);
    setDownloadStreamflixSourceId(null);
    setResolvingDownload(true);
    setDownloadError(null);
    setDownloadVariants([]);
    setDownloadAudioRenditions([]);
    setSelectedDownloadAudioKey(null);
    setDownloadStreamUrl(null);
    setDownloadStreamKind(null);
    setDownloadStreamHeaders(null);
    void (async () => {
      try {
        const stream = await withinBudget(
          () =>
            DownloadService.resolveStream({
              server,
              tmdbId: item.id,
              type: movie ? 'movie' : 'tv',
              season: target.season,
              episode: target.episode,
              title: getTitle(item),
              imdbId: imdbIdForDownloadRef.current,
              isAnime,
            }),
          22_000,
          controller.signal,
        );
        const headers = playbackHeadersFor(server);
        const looksHls =
          /\.m3u8/i.test(stream.videoUrl) ||
          /[?&]type=m3u8\b/i.test(stream.videoUrl);
        const info = looksHls
          ? await fetchHlsMasterInfo(stream.videoUrl, headers, 6500, {
              reuseCached: true,
            })
          : { ok: true, isMaster: false, variants: [], audioRenditions: [] };
        if (looksHls && !info.ok) {
          throw new Error('Stream URL is not playable');
        }
        applyResolved(
          { uri: stream.videoUrl, kind: looksHls ? 'hls' : 'file' },
          headers,
          { variants: info.variants, audioRenditions: info.audioRenditions },
        );
      } catch (e) {
        if (cancelled) return;
        const streamflixFallback = serversRef.current.find(isStreamflixServer);
        if (streamflixFallback && streamflixFallback.id !== server.id) {
          setDownloadServerId(streamflixFallback.id);
          return;
        }
        setDownloadError(
          e instanceof Error ? e.message : 'Unable to find stream',
        );
        setResolvingDownload(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    downloadTarget,
    selectedDownloadServer.id,
    item,
    movie,
    year,
    wantedAudioLanguage,
    isAnime,
    seasons,
  ]);

  useEffect(() => {
    if (!downloadTarget) return;
    if (!isRestResolverServer(selectedDownloadServer)) return;
    if (!downloadStreamflixSourceId) return;
    if (
      !manualDownloadSourcePickRef.current &&
      resolvedDownloadSourceIdRef.current === downloadStreamflixSourceId
    ) {
      return;
    }
    if (resolvedDownloadSourceIdRef.current === downloadStreamflixSourceId) {
      return;
    }
    const source = downloadStreamflixSourcesRef.current.find(
      (s) => s.id === downloadStreamflixSourceId,
    );
    if (!source) return;
    let cancelled = false;
    setResolvingDownload(true);
    setDownloadError(null);
    setDownloadVariants([]);
    setDownloadAudioRenditions([]);
    setSelectedDownloadAudioKey(null);
    setDownloadStreamUrl(null);
    setDownloadStreamKind(null);
    setDownloadStreamHeaders(null);
    void (isFlixQuestServer(selectedDownloadServer)
      ? Promise.resolve(source)
      : StreamflixService.resolveSource(
          source,
          undefined,
          imdbIdForDownloadRef.current,
        )
    )
      .then(async (resolved) => {
        if (cancelled) return;
        if (!resolved?.uri) {
          setDownloadError(`Unable to resolve ${source.name}`);
          return;
        }
        const headers = resolved.headers ?? playbackHeadersFor(selectedDownloadServer);
        const looksHls =
          resolved.kind === 'hls' ||
          /\.m3u8/i.test(resolved.uri) ||
          /[?&]type=m3u8\b/i.test(resolved.uri);
        const info = looksHls
          ? await fetchHlsMasterInfo(resolved.uri, headers, 6500, {
              reuseCached: true,
            })
          : { ok: true, isMaster: false, variants: [], audioRenditions: [] };
        if (cancelled) return;
        if (looksHls && !info.ok) {
          setDownloadError(`${source.name} stream did not respond`);
          return;
        }
        resolvedDownloadSourceIdRef.current = resolved.id;
        setDownloadStreamUrl(resolved.uri);
        setDownloadStreamKind(
          looksHls || info.variants.length > 0 || info.audioRenditions.length > 0
            ? 'hls'
            : resolved.kind,
        );
        setDownloadStreamHeaders(headers);
        setDownloadVariants(info.variants);
        setDownloadAudioRenditions(info.audioRenditions);
      })
      .catch((e) => {
        if (cancelled) return;
        setDownloadError(
          e instanceof Error ? e.message : 'Unable to find stream',
        );
      })
      .finally(() => {
        if (!cancelled) setResolvingDownload(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    downloadTarget,
    selectedDownloadServer,
    downloadStreamflixSourceId,
  ]);

  const onPickDownloadQuality = useCallback(
    (choice: DownloadQualityChoice) => {
      if (!downloadTarget || !downloadStreamUrl) return;
      const chosenVariant = downloadVariants.find(
        (v) => v.height === choice.height,
      );
      const needsMasterAudio =
        downloadAudioRenditions.length > 0 ||
        Boolean(chosenVariant?.audioGroupId);
      const streamUri = needsMasterAudio
        ? downloadStreamUrl
        : chosenVariant?.uri ?? downloadStreamUrl;
      const streamflixSource = downloadStreamflixSources.find(
        (s) => s.id === downloadStreamflixSourceId,
      );
      const serverName = streamflixSource
        ? `${selectedDownloadServer.name} · ${streamflixSource.name}`
        : selectedDownloadServer.name;
      const resolvedAudioLanguage =
        choice.audioLanguage?.trim() ||
        streamflixSource?.language?.trim() ||
        undefined;
      void enqueue(item, {
        server: selectedDownloadServer,
        qualityHeight: choice.height,
        qualityLabel: choice.label,
        season: downloadTarget.season,
        episode: downloadTarget.episode,
        title: downloadTarget.title,
        streamUri,
        kind: downloadStreamKind ?? undefined,
        audioLanguage: resolvedAudioLanguage,
        audioRenditionUri: choice.audioRenditionUri,
        audioRenditionName: choice.audioRenditionName,
        subtitleLanguage: subtitleSettings.defaultLanguage || undefined,
        imdbId: imdbIdForDownloadRef.current,
        headers: downloadStreamHeaders ?? undefined,
        serverName,
      });
      setDownloadTarget(null);
      setResolvingEpisodeKey(null);
    },
    [
      downloadTarget,
      downloadVariants,
      downloadAudioRenditions.length,
      downloadStreamUrl,
      downloadStreamKind,
      downloadStreamHeaders,
      downloadStreamflixSources,
      downloadStreamflixSourceId,
      enqueue,
      item,
      selectedDownloadServer,
      subtitleSettings.defaultLanguage,
    ],
  );

  const onDownloadMovie = useCallback(() => {
    void beginDownload({ title: getTitle(item) });
  }, [beginDownload, item]);

  // Movie download state: a single active job per movie (keyed on qualityHeight
  // internally, but we only surface the first match to the user here).
  const movieJob = movie ? getJobFor(item) : undefined;
  const moviePct = movieJob
    ? movieJob.totalSegments > 0
      ? Math.round(
          (movieJob.completedSegments / movieJob.totalSegments) * 100,
        )
      : movieJob.totalBytes > 0
        ? Math.round((movieJob.bytesWritten / movieJob.totalBytes) * 100)
        : 0
    : 0;

  const onPauseMovie = useCallback(() => {
    if (movieJob) void pause(movieJob.id);
  }, [movieJob, pause]);

  const onResumeMovie = useCallback(() => {
    if (movieJob) void resume(movieJob.id);
  }, [movieJob, resume]);

  const onPlayLocalMovie = useCallback(() => {
    if (!movieJob) return;
    navigation.navigate('Player', {
      item,
      title: getTitle(item),
      localSourceId: movieJob.id,
    });
  }, [movieJob, item, navigation]);

  const onDeleteLocalMovie = useCallback(() => {
    if (!movieJob) return;
    Alert.alert(
      'Delete download?',
      `Remove the local copy of ${getTitle(item)}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            void remove(movieJob.id);
          },
        },
      ],
    );
  }, [movieJob, item, remove]);

  const onDownloadEpisode = useCallback(
    (ep: Episode) => {
      const existing = getJobFor(item, ep.season_number, ep.episode_number);
      if (existing) {
        if (existing.status === 'paused' || existing.status === 'failed' || existing.status === 'queued') {
          void resume(existing.id);
          return;
        }
        if (existing.status === 'completed') {
          Alert.alert(
            'Downloaded',
            `S${ep.season_number} E${ep.episode_number} is already saved. Delete the local copy?`,
            [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Delete',
                style: 'destructive',
                onPress: () => {
                  void remove(existing.id);
                },
              },
            ],
          );
          return;
        }
        // downloading / resolving — no-op tap.
        return;
      }
      void beginDownload({
        season: ep.season_number,
        episode: ep.episode_number,
        title: `${getTitle(item)} — S${ep.season_number} E${ep.episode_number}`,
      });
    },
    [beginDownload, getJobFor, item, resume, remove],
  );

  // `DownloadService` replaces a job object only when that job changes, so a
  // WeakMap keyed by the job gives every row a stable `dl` object. Unrelated
  // progress ticks (another episode downloading) then leave this row memoized
  // instead of handing it a fresh `{ status, progress }` literal every render.
  const episodeStatusCacheRef = useRef(
    new WeakMap<object, EpisodeDownloadState>(),
  );
  const episodeDownloadStatus = useCallback(
    (ep: Episode): EpisodeDownloadState | undefined => {
      // Show the resolving spinner while the WebViewScraper is still hunting
      // for a stream URL (before the job is even queued).
      if (
        resolvingEpisodeKey ===
        `s${ep.season_number}e${ep.episode_number}`
      ) {
        return RESOLVING_DOWNLOAD_STATE;
      }
      const job = getJobFor(item, ep.season_number, ep.episode_number);
      if (!job) return undefined;
      const cached = episodeStatusCacheRef.current.get(job);
      if (cached) return cached;
      const progress =
        job.totalSegments > 0
          ? job.completedSegments / job.totalSegments
          : undefined;
      const state: EpisodeDownloadState = { status: job.status, progress };
      episodeStatusCacheRef.current.set(job, state);
      return state;
    },
    [getJobFor, item, resolvingEpisodeKey],
  );

  const openSimilar = useCallback(
    (picked: MediaItem) =>
      navigation.push('Detail', {
        item: picked,
        privateVault,
        isAnime: resolveAnimeIdentity(picked),
      }),
    [navigation, privateVault],
  );
  const playEpisode = useCallback(
    (ep: Episode) =>
      play({
        season: ep.season_number,
        episode: ep.episode_number,
        label: `${getTitle(item)} — ${ep.name}`,
      }),
    [item, play],
  );

  const heroHeight = deviceKind === 'phone' ? height * 0.30 : height * 0.30;
  const backdrop = TMDBService.getImageUrl(
    item.backdrop_path ?? item.poster_path,
    'w780',
  );
  const logoUrl = TMDBService.getImageUrl(logoPath, 'w500');
  const showTrailer = false;

  const youtubeVideos = useMemo(
    () => videos.filter((v) => v.site === 'YouTube'),
    [videos],
  );

  // "More Like This" grid with infinite scroll. Seeded from page 1 (`similar`),
  // more pages are appended as the user scrolls to the bottom.
  const [similarItems, setSimilarItems] = useState<MediaItem[]>([]);
  const [similarPage, setSimilarPage] = useState(1);
  const [similarLoadingMore, setSimilarLoadingMore] = useState(false);
  const [similarHasMore, setSimilarHasMore] = useState(true);

  useEffect(() => {
    setSimilarItems(similar);
    setSimilarPage(1);
    setSimilarHasMore(similar.length > 0);
  }, [similar]);

  const loadMoreSimilar = useCallback(async () => {
    if (similarLoadingMore || !similarHasMore) return;
    setSimilarLoadingMore(true);
    const nextPage = similarPage + 1;
    try {
      let tagged: MediaItem[];
      let page: number;
      let totalPages: number;
      if (movie) {
        const res = await TMDBService.getSimilarMovies(item.id, nextPage);
        tagged = res.results.map((r) => ({ ...r, media_type: 'movie' as const }));
        page = res.page;
        totalPages = res.total_pages;
      } else {
        const res = await TMDBService.getSimilarTVShows(item.id, nextPage);
        tagged = res.results.map((r) => ({ ...r, media_type: 'tv' as const }));
        page = res.page;
        totalPages = res.total_pages;
      }
      setSimilarItems((prev) => {
        const seen = new Set(prev.map((p) => `${p.media_type}-${p.id}`));
        const fresh = tagged.filter((t) => !seen.has(`${t.media_type}-${t.id}`));
        return [...prev, ...fresh];
      });
      setSimilarPage(nextPage);
      setSimilarHasMore(page < totalPages);
    } catch {
      setSimilarHasMore(false);
    } finally {
      setSimilarLoadingMore(false);
    }
  }, [movie, item.id, similarPage, similarLoadingMore, similarHasMore]);

  const columns = getGridColumns(deviceKind);
  const gridPadding = 16;
  const gridGap = 12;
  const similarCardWidth =
    (width - gridPadding * 2 - gridGap * (columns - 1)) / columns;

  // Sticky back button + scroll-revealed title header: `scrollY` mirrors the
  // ScrollView's offset, `titleY` is the (one-time, via onLayout) content
  // offset of the logo/title block below the hero — once `scrollY` passes
  // it, the sticky header's title fades in and gains a solid backdrop.
  // Pagination runs strictly when crossing the threshold on the Similar tab,
  // avoiding per-frame runOnJS crossings across the UI/JS bridge.
  const scrollY = useSharedValue(0);
  const titleY = useSharedValue(Number.MAX_SAFE_INTEGER);
  const isSimilarTabSV = useSharedValue(tab === 'similar');
  const lastPaginationHeightSV = useSharedValue(0);
  useEffect(() => {
    isSimilarTabSV.value = tab === 'similar';
  }, [tab, isSimilarTabSV]);
  useEffect(() => {
    if (!similarLoadingMore) {
      lastPaginationHeightSV.value = 0;
    }
  }, [similarItems.length, similarLoadingMore, lastPaginationHeightSV]);

  const onScroll = useAnimatedScrollHandler((event) => {
    scrollY.value = event.contentOffset.y;
    if (!isSimilarTabSV.value) return;
    const distanceToEnd =
      event.contentSize.height -
      (event.contentOffset.y + event.layoutMeasurement.height);
    if (
      distanceToEnd < 400 &&
      event.contentSize.height !== lastPaginationHeightSV.value
    ) {
      lastPaginationHeightSV.value = event.contentSize.height;
      runOnJS(loadMoreSimilar)();
    }
  });
  const onTitleLayout = useCallback(
    (e: LayoutChangeEvent) => {
      titleY.value = e.nativeEvent.layout.y;
    },
    [titleY],
  );
  const headerProgressStyle = useAnimatedStyle(() => {
    const progress = interpolate(
      scrollY.value,
      [titleY.value - 40, titleY.value],
      [0, 1],
      Extrapolation.CLAMP,
    );
    return { opacity: progress };
  });
  const headerTitleStyle = useAnimatedStyle(() => {
    const progress = interpolate(
      scrollY.value,
      [titleY.value - 40, titleY.value],
      [0, 1],
      Extrapolation.CLAMP,
    );
    return {
      opacity: progress,
      transform: [{ translateY: interpolate(progress, [0, 1], [8, 0]) }],
    };
  });

  const renderEpisode = useCallback(
    ({ item: ep }: { item: Episode }) => (
      <EpisodeRow
        ep={ep}
        dl={episodeDownloadStatus(ep)}
        onPlayEpisode={playEpisode}
        onDownloadEpisode={onDownloadEpisode}
        padded
      />
    ),
    [episodeDownloadStatus, playEpisode, onDownloadEpisode],
  );
  const episodeKeyExtractor = useCallback(
    (ep: Episode) => `${ep.season_number}-${ep.episode_number}`,
    [],
  );
  const showingEpisodes = !movie && tab === 'episodes';

  if (deviceKind === 'tv') {
    return (
      <>
      <DetailScreenTV
        item={item}
        movie={movie}
        coming={coming}
        typeLabel={typeLabel}
        starring={starring}
        creators={creators}
        cast={cast}
        year={year}
        certification={certification}
        logoUrl={logoUrl}
        backdrop={backdrop}
        onBack={() => navigation.goBack()}
        onPlay={play}
        onShare={onShare}
        onStartParty={
          partyEnabled && !coming.comingSoon
            ? () => (partyRoom ? setPartyOpen(true) : setPartyIntroOpen(true))
            : undefined
        }
        isInList={isInList}
        onToggleList={toggle}
        movieJob={movieJob}
        moviePct={moviePct}
        resolvingDownload={resolvingDownload}
        onDownloadMovie={onDownloadMovie}
        onPauseMovie={onPauseMovie}
        onResumeMovie={onResumeMovie}
        onPlayLocalMovie={onPlayLocalMovie}
        onDeleteLocalMovie={onDeleteLocalMovie}
        tab={tab}
        setTab={setTab}
        loading={loading}
        error={error}
        seasons={seasons}
        selectedSeason={selectedSeason}
        onSelectSeason={onSelectSeason}
        episodes={episodes}
        loadingEpisodes={loadingEpisodes}
        firstEpisode={firstEpisode}
        onDownloadEpisode={privateVault ? () => undefined : onDownloadEpisode}
        episodeDownloadStatus={episodeDownloadStatus}
        downloadJobs={jobs}
        similarItems={similarItems}
        similarLoadingMore={similarLoadingMore}
        onLoadMoreSimilar={loadMoreSimilar}
        onPressSimilar={(picked) =>
          navigation.push('Detail', {
            item: picked,
            privateVault,
            isAnime: resolveAnimeIdentity(picked),
          })
        }
        watchProviders={privateVault ? [] : watchProviders}
        privateVault={privateVault}
        adultResolving={adultResolving}
        adultNotice={adultNotice}
        onOpenProvider={(pid) =>
          navigation.navigate('ProviderDetail', {
            providerId: pid as StreamingProviderId,
          })
        }
      />
      <DownloadQualitySheet
        visible={downloadTarget != null}
        servers={servers}
        selectedServerId={selectedDownloadServer.id}
        onSelectServer={onSelectDownloadServer}
        streamflixSources={downloadStreamflixSources}
        selectedStreamflixSourceId={downloadStreamflixSourceId}
        onSelectStreamflixSource={handleSelectDownloadStreamflixSource}
        verifiedSourceIds={verifiedDownloadSourceIds}
        showStreamflixSourcePicker={isRestResolverServer(selectedDownloadServer)}
        audioRenditions={downloadAudioRenditions}
        selectedAudioRenditionKey={selectedDownloadAudioKey}
        onSelectAudioRendition={setSelectedDownloadAudioKey}
        preferredAudioLanguage={wantedAudioLanguage}
        variants={downloadVariants}
        resolving={resolvingDownload}
        resolveError={downloadError}
        durationMinutes={downloadDurationMinutes}
        onSelect={onPickDownloadQuality}
        onClose={() => {
          setDownloadTarget(null);
          setResolvingEpisodeKey(null);
        }}
      />
      {partyIntroOpen ? (
        <WatchPartyIntroModal
          visible
          onContinue={() => {
            setPartyIntroOpen(false);
            setPartyOpen(true);
          }}
          onDismiss={() => setPartyIntroOpen(false)}
        />
      ) : null}
      {partyOpen ? (
        <PartyLobbyModal
          visible
          content={partyContentFromItem(
            item,
            movie ? undefined : selectedSeason ?? undefined,
            movie ? undefined : firstEpisode?.episode_number,
          )}
          onPlayTogether={() => {
            setPartyOpen(false);
            play(
              !movie && selectedSeason != null && firstEpisode
                ? {
                    season: selectedSeason,
                    episode: firstEpisode.episode_number,
                    label: `${getTitle(item)} — ${firstEpisode.name}`,
                  }
                : undefined,
            );
          }}
          onClose={() => setPartyOpen(false)}
        />
      ) : null}
    </>
    );
  }

  const detailTop = (
    <>
        {/* Hero */}
        <Box style={{ height: heroHeight }} className="w-full">
          {showTrailer ? (
            <TrailerWebView
              youtubeKey={trailerKey!}
              preview
              muted={muted}
            />
          ) : (
            <ImageBackground
              source={{ uri: backdrop }}
              resizeMode="cover"
              style={{ flex: 1 }}
            />
          )}
          <LinearGradient
            colors={['rgba(0,0,0,0.4)', 'transparent', 'rgba(0,0,0,1)']}
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: 0,
              bottom: 0,
            }}
            pointerEvents="none"
          />
          {showTrailer && (
            <Focusable
              onPress={() => setMuted((m) => !m)}
              className="absolute bottom-4 right-4 rounded-full bg-background/60 p-2"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Icon
                as={muted ? VolumeX : Volume2}
                className="text-foreground"
              />
            </Focusable>
          )}
        </Box>

        {/* Metadata + actions */}
        <VStack space="md" className="-mt-8 px-4" onLayout={onTitleLayout}>
          {logoUrl ? (
            <Image
              source={{ uri: logoUrl }}
              alt={getTitle(item)}
              resizeMode="contain"
              className="h-20 w-50"
              style={{ width: '80%', alignSelf: 'flex-start' }}
            />
          ) : (
            <Heading size="3xl" bold className="text-foreground">
              {getTitle(item)}
            </Heading>
          )}

          <HStack space="sm" className="flex-wrap items-center">
            {!!year && (
              <Text size="sm" className="text-muted-foreground">
                {year}
              </Text>
            )}
            {!!certification && (
              <Box className="rounded-sm border border-muted-foreground px-1.5 py-0.5">
                <Text size="xs" className="text-muted-foreground">
                  {certification}
                </Text>
              </Box>
            )}
            <Text size="sm" className="text-muted-foreground">
              {typeLabel}
            </Text>
          </HStack>

          {/* <HStack space="sm" className="items-center">
            <Box className="items-center justify-center rounded-sm bg-primary px-1.5 py-1">
              <Text size="2xs" bold className="text-center text-primary-foreground">
                TOP{'\n'}10
              </Text>
            </Box>
            <Text bold className="text-foreground">
              {movie ? '#1 in Movies Today' : '#1 in TV Shows Today'}
            </Text>
          </HStack> */}

          {coming.comingSoon ? (
            <Button size="lg" className="w-full bg-secondary" isDisabled>
              <ButtonIcon
                as={CalendarClock}
                className="text-secondary-foreground"
              />
              <ButtonText className="text-secondary-foreground">
                {coming.label}
              </ButtonText>
            </Button>
          ) : (
            <Button
              size="lg"
              className="w-full bg-foreground"
              disabled={adultResolving}
              onPress={() =>
                play(
                  !movie && selectedSeason != null && firstEpisode
                    ? {
                        season: selectedSeason,
                        episode: firstEpisode.episode_number,
                        label: `${getTitle(item)} — ${firstEpisode.name}`,
                      }
                    : undefined,
                )
              }
            >
              {adultResolving ? (
                <Spinner className="text-background" size="small" />
              ) : (
                <ButtonIcon as={Play} className="text-background" />
              )}
              <ButtonText className="text-background">
                {adultResolving ? 'Finding source…' : 'Play'}
              </ButtonText>
            </Button>
          )}
          {privateVault && adultNotice ? (
            <Text size="xs" className="px-1 text-destructive">
              {adultNotice}
            </Text>
          ) : null}

          {!privateVault && !coming.comingSoon ? (
            <SourcePickerSection
              sources={sourcesList}
              loading={sourcesLoading}
              errored={sourcesError}
              onPick={(sourceId) =>
                play(
                  movie
                    ? { sourceId }
                    : {
                        sourceId,
                        season: selectedSeason ?? undefined,
                        episode: firstEpisode?.episode_number,
                      },
                )
              }
            />
          ) : null}

          {!privateVault && movie && !coming.comingSoon && (
            <MovieDownloadButton
              status={movieJob?.status}
              progress={moviePct}
              resolving={resolvingDownload}
              onDownload={onDownloadMovie}
              onPause={onPauseMovie}
              onResume={onResumeMovie}
              onPlayLocal={onPlayLocalMovie}
              onDelete={onDeleteLocalMovie}
            />
          )}

          <Text className="text-foreground">{item.overview}</Text>

          {!!starring && (
            <Text size="sm" className="text-muted-foreground">
              <Text size="sm" className="text-muted-foreground">
                Starring:{' '}
              </Text>
              <Text size="sm" className="text-foreground">
                {starring}
              </Text>
              {cast.length > 4 ? (
                <Text
                  size="sm"
                  className="font-semibold text-primary"
                  onPress={() => setCastSheetOpen(true)}
                  suppressHighlighting
                >
                  {' '}
                  ... more
                </Text>
              ) : null}
            </Text>
          )}

          {!!creators && (
            <Text size="sm" className="text-muted-foreground">
              {movie ? 'Director' : 'Creators'}:{' '}
              <Text size="sm" className="text-foreground">
                {creators}
              </Text>
            </Text>
          )}

          {!privateVault && watchProviders.length > 0 ? (
            <TitleProvidersSection
              providers={watchProviders}
              regionLabel={watchProviders[0]?.region}
              onOpenProvider={(pid) =>
                navigation.navigate('ProviderDetail', {
                  providerId: pid as StreamingProviderId,
                })
              }
            />
          ) : null}

          {!privateVault && (
            <HStack className="mt-2 justify-around">
              <ActionIcon
                icon={isInList(item) ? Check : Plus}
                label="My List"
                onPress={() => toggle(item)}
              />
              <ActionIcon icon={Share2} label="Share" onPress={onShare} />
              {partyEnabled && !coming.comingSoon && (
                <ActionIcon
                  icon={Users}
                  label="Watch party"
                  onPress={() =>
                    partyRoom ? setPartyOpen(true) : setPartyIntroOpen(true)
                  }
                />
              )}
            </HStack>
          )}
        </VStack>

        {/* Tabs */}
        <HStack space="lg" className="mt-6 border-b border-border px-4">
          {!movie && (
            <TabButton
              label="Episodes"
              active={tab === 'episodes'}
              onPress={() => setTab('episodes')}
            />
          )}
          <TabButton
            label="Trailers & More"
            active={tab === 'trailers'}
            onPress={() => setTab('trailers')}
          />
          <TabButton
            label="More Like This"
            active={tab === 'similar'}
            onPress={() => setTab('similar')}
          />
        </HStack>
    </>
  );

  return (
    <Box className="flex-1 bg-background">
      {showingEpisodes ? (
        <Animated.FlatList
          style={{ flex: 1 }}
          data={!loading && !error ? episodes : []}
          keyExtractor={episodeKeyExtractor}
          renderItem={renderEpisode}
          extraData={jobs}
          ItemSeparatorComponent={EpisodeRowSeparator}
          ListHeaderComponent={
            <>
              {detailTop}
              <Box className="mt-4 pb-4">
                {loading && (
                  <Center className="py-10">
                    <Spinner size="large" color="#E50914" />
                  </Center>
                )}

                {!loading && error && (
                  <Center className="py-10 px-8">
                    <Text className="text-center text-muted-foreground">{error}</Text>
                  </Center>
                )}

                {!loading && !error && (
                  <>
                    <SeasonSelector
                      seasons={seasons}
                      selectedSeason={selectedSeason}
                      onSelectSeason={onSelectSeason}
                    />
                    {loadingEpisodes && (
                      <Center className="py-10">
                        <Spinner color="#E50914" />
                      </Center>
                    )}
                  </>
                )}
              </Box>
            </>
          }
          ListFooterComponent={
            <Box style={{ height: insets.bottom + 24 }} />
          }
          {...EPISODE_LIST_WINDOW}
          showsVerticalScrollIndicator={false}
          onScroll={onScroll}
          scrollEventThrottle={16}
        />
      ) : (
        <Animated.ScrollView
          style={{ flex: 1 }}
          showsVerticalScrollIndicator={false}
          onScroll={onScroll}
          scrollEventThrottle={16}
        >
          {detailTop}

          <Box className="mt-4">
            {loading && (
              <Center className="py-10">
                <Spinner size="large" color="#E50914" />
              </Center>
            )}

            {!loading && error && (
              <Center className="py-10 px-8">
                <Text className="text-center text-muted-foreground">{error}</Text>
              </Center>
            )}

            {!loading && !error && tab === 'trailers' && (
              <TrailersTab videos={youtubeVideos} />
            )}

            {!loading && !error && tab === 'similar' && (
              <VStack space="md" style={{ paddingHorizontal: gridPadding }}>
                <Box className="flex-row flex-wrap" style={{ gap: gridGap }}>
                  {similarItems.map((i) => (
                    <ContentCard
                      key={`${i.media_type ?? ''}-${i.id}`}
                      item={i}
                      width={similarCardWidth}
                      onPress={openSimilar}
                    />
                  ))}
                </Box>
                {similarItems.length === 0 && (
                  <Center className="py-10 px-8">
                    <Text className="text-center text-muted-foreground">
                      Nothing similar found.
                    </Text>
                  </Center>
                )}
                {similarLoadingMore && (
                  <Center className="py-4">
                    <Spinner color="#E50914" />
                  </Center>
                )}
              </VStack>
            )}
          </Box>

          <Box style={{ height: insets.bottom + 24 }} />
        </Animated.ScrollView>
      )}

      {/* Sticky header: back button always pinned; title fades/slides in
          once the user scrolls past the logo/title block below the hero. */}
      <Box
        className="absolute left-0 right-0 top-0 z-50"
        pointerEvents="box-none"
      >
        <AnimatedBox
          className="absolute inset-0 border-b border-border bg-background"
          style={headerProgressStyle}
          pointerEvents="none"
        />
        <HStack
          className="items-center justify-between px-4 pb-3"
          style={{ paddingTop: insets.top + 8 }}
        >
          <Focusable
            onPress={() => navigation.goBack()}
            className="rounded-full bg-background/60 p-2"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Icon as={ArrowLeft} className="text-foreground" />
          </Focusable>

          <AnimatedBox
            className="flex-1 items-center px-2"
            style={headerTitleStyle}
            pointerEvents="none"
          >
            {logoUrl ? (
              <Image
                source={{ uri: logoUrl }}
                alt={getTitle(item)}
                resizeMode="contain"
                className="h-8 w-32"
              />
            ) : (
              <Text
                size="md"
                bold
                numberOfLines={1}
                className="text-foreground"
              >
                {getTitle(item)}
              </Text>
            )}
          </AnimatedBox>

          <Box className="h-10 w-10" />
        </HStack>
      </Box>

      <DownloadQualitySheet
        visible={downloadTarget != null}
        servers={servers}
        selectedServerId={selectedDownloadServer.id}
        onSelectServer={onSelectDownloadServer}
        streamflixSources={downloadStreamflixSources}
        selectedStreamflixSourceId={downloadStreamflixSourceId}
        onSelectStreamflixSource={handleSelectDownloadStreamflixSource}
        verifiedSourceIds={verifiedDownloadSourceIds}
        showStreamflixSourcePicker={isRestResolverServer(selectedDownloadServer)}
        audioRenditions={downloadAudioRenditions}
        selectedAudioRenditionKey={selectedDownloadAudioKey}
        onSelectAudioRendition={setSelectedDownloadAudioKey}
        preferredAudioLanguage={wantedAudioLanguage}
        variants={downloadVariants}
        resolving={resolvingDownload}
        resolveError={downloadError}
        durationMinutes={downloadDurationMinutes}
        onSelect={onPickDownloadQuality}
        onClose={() => {
          setDownloadTarget(null);
          setResolvingEpisodeKey(null);
        }}
      />

      <CastSheet
        visible={castSheetOpen}
        cast={cast}
        onClose={() => setCastSheetOpen(false)}
      />
      {partyIntroOpen ? (
        <WatchPartyIntroModal
          visible
          onContinue={() => {
            setPartyIntroOpen(false);
            setPartyOpen(true);
          }}
          onDismiss={() => setPartyIntroOpen(false)}
        />
      ) : null}
      {partyOpen ? (
        <PartyLobbyModal
          visible
          content={partyContentFromItem(
            item,
            movie ? undefined : selectedSeason ?? undefined,
            movie ? undefined : firstEpisode?.episode_number,
          )}
          onPlayTogether={() => {
            setPartyOpen(false);
            play(
              !movie && selectedSeason != null && firstEpisode
                ? {
                    season: selectedSeason,
                    episode: firstEpisode.episode_number,
                    label: `${getTitle(item)} — ${firstEpisode.name}`,
                  }
                : undefined,
            );
          }}
          onClose={() => setPartyOpen(false)}
        />
      ) : null}
    </Box>
  );
};

const Badge = ({ label }: { label: string }) => (
  <Box className="rounded-sm border border-muted-foreground px-1 py-0.5">
    <Text size="2xs" className="text-muted-foreground">
      {label}
    </Text>
  </Box>
);

/** Human name for a source extractor id. */
const extractorLabel = (extractor: string): string => {
  const pretty = extractor
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return isCatalogExtractor(extractor) ? `${pretty} · catalog` : pretty;
};

/**
 * Detail-screen source picker: every source whose chain carries this title,
 * with its quality and audio-language claim, one tap to play it. Listing
 * data comes from the same dwell prefetch the Play button reuses, so the
 * section is usually populated before the user scrolls down. Audio labels
 * are provider claims — the player still gates the actual track evidence.
 */
export const SourcePickerSection = ({
  sources,
  loading,
  errored,
  onPick,
}: {
  sources: StreamflixSource[] | null;
  loading: boolean;
  errored: boolean;
  onPick: (sourceId: string) => void;
}) => {
  const ranked = useMemo(
    () => (sources ? rankSources(sources).map((entry) => entry.source) : []),
    [sources],
  );
  return (
    <Box className="mt-3 rounded-lg border border-muted-foreground/30 p-3">
      <HStack className="items-center justify-between">
        <Text size="sm" bold className="text-foreground">
          Sources
        </Text>
        {sources && sources.length > 0 ? (
          <Text size="2xs" className="text-muted-foreground">
            {sources.length} available · pick one to play
          </Text>
        ) : null}
      </HStack>
      {loading ? (
        <HStack className="items-center pt-2" space="sm">
          <Spinner size="small" />
          <Text size="xs" className="text-muted-foreground">
            Finding sources…
          </Text>
        </HStack>
      ) : null}
      {!loading && errored ? (
        <Text size="xs" className="pt-2 text-muted-foreground">
          No sources listed right now. Play still searches live — servers that
          answer only at play time are tried there.
        </Text>
      ) : null}
      {!loading && ranked.length > 0 ? (
        <VStack className="pt-1" space="xs">
          {ranked.slice(0, 8).map((source) => (
            <Focusable
              key={source.id}
              onPress={() => onPick(source.id)}
              className="flex-row items-center justify-between rounded-md px-2 py-2"
              focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
            >
              <HStack className="flex-1 items-center" space="sm">
                <Text
                  size="xs"
                  className="flex-1 text-foreground"
                  numberOfLines={1}
                >
                  {extractorLabel(source.extractor)}
                </Text>
              </HStack>
              <HStack className="items-center" space="xs">
                {source.quality ? (
                  <Badge label={source.quality} />
                ) : null}
                <Badge
                  label={
                    source.language?.trim()
                      ? `${languageLabelFor(source.language) ?? source.language} (claimed)`
                      : 'audio unstated'
                  }
                />
              </HStack>
            </Focusable>
          ))}
          {ranked.length > 8 ? (
            <Text size="2xs" className="px-2 pt-1 text-muted-foreground">
              +{ranked.length - 8} more in the player’s source list
            </Text>
          ) : null}
        </VStack>
      ) : null}
    </Box>
  );
};

/**
 * Stateful "Download" button for movies. Morphs between:
 *   - idle          → tap to start
 *   - resolving     → spinner + "Finding stream…"
 *   - queued/downloading → progress % + tap to pause
 *   - paused        → tap to resume (progress fill retained)
 *   - completed     → tap to play offline (long-press to delete)
 *   - failed        → tap to retry
 *
 * The downloading / paused states render a semantic `bg-primary/25` fill
 * behind the button contents so the visual progress reads at a glance
 * without needing a separate progress bar row.
 */
export const MovieDownloadButton = ({
  status,
  progress,
  resolving,
  onDownload,
  onPause,
  onResume,
  onPlayLocal,
  onDelete,
}: {
  status?: 'queued' | 'resolving' | 'downloading' | 'paused' | 'completed' | 'failed';
  progress: number;
  resolving: boolean;
  onDownload: () => void;
  onPause: () => void;
  onResume: () => void;
  onPlayLocal: () => void;
  onDelete: () => void;
}) => {
  // Idle — no job at all.
  if (!status) {
    return (
      <Button
        size="lg"
        className="w-full bg-secondary"
        isDisabled={resolving}
        onPress={onDownload}
      >
        {resolving ? (
          <ButtonSpinner color="#E50914" />
        ) : (
          <ButtonIcon as={Download} className="text-secondary-foreground" />
        )}
        <ButtonText className="text-secondary-foreground">
          {resolving ? 'Finding stream…' : 'Download'}
        </ButtonText>
      </Button>
    );
  }

  if (status === 'resolving' || status === 'queued') {
    return (
      <Button size="lg" className="w-full bg-secondary" isDisabled>
        <ButtonSpinner color="#E50914" />
        <ButtonText className="text-secondary-foreground">
          Preparing download…
        </ButtonText>
      </Button>
    );
  }

  if (status === 'completed') {
    return (
      <Button
        size="lg"
        className="w-full bg-primary"
        onPress={onPlayLocal}
        onLongPress={onDelete}
      >
        <ButtonIcon as={Check} className="text-primary-foreground" />
        <ButtonText className="text-primary-foreground">
          Downloaded — Play offline
        </ButtonText>
      </Button>
    );
  }

  if (status === 'failed') {
    return (
      <Button size="lg" className="w-full bg-secondary" onPress={onResume}>
        <ButtonIcon as={AlertCircle} className="text-destructive" />
        <ButtonText className="text-secondary-foreground">
          Download failed — Retry
        </ButtonText>
      </Button>
    );
  }

  // downloading / paused — show fill + %
  const isDownloading = status === 'downloading';
  return (
    // `px-0`: the `lg` size variant bakes in `px-8` on the Button's own
    // root. React Native positions absolute children relative to the
    // PADDING edge (not the border edge), so a percentage-width fill living
    // directly inside that padded root would only ever span the button's
    // inner content box (minus 64px) — making e.g. "45%" visibly cover much
    // less than 45% of the button. Zeroing the root's padding and moving it
    // onto the inner content row instead lets the fill's percentage be
    // measured against the button's true full width.
    <Button
      size="lg"
      className="w-full overflow-hidden bg-secondary px-0"
      onPress={isDownloading ? onPause : onResume}
      onLongPress={onDelete}
    >
      {/* Semantic progress fill behind the button contents. */}
      <Box
        className="absolute bottom-0 left-0 top-0 bg-primary/25"
        style={{ width: `${Math.max(2, Math.min(100, progress))}%` }}
        pointerEvents="none"
      />
      <HStack space="sm" className="w-full items-center justify-center px-8">
        {isDownloading ? (
          <ButtonSpinner color="#E50914" />
        ) : (
          <ButtonIcon as={RefreshCw} className="text-secondary-foreground" />
        )}
        <ButtonText className="text-secondary-foreground">
          {isDownloading
            ? `Downloading ${progress}% — Pause`
            : `Paused ${progress}% — Resume`}
        </ButtonText>
      </HStack>
    </Button>
  );
};

export const ActionIcon = ({
  icon,
  label,
  onPress,
  active,
}: {
  icon: typeof Plus;
  label: string;
  onPress: () => void;
  active?: boolean;
}) => (
  <Focusable
    onPress={onPress}
    className="items-center rounded-md px-2"
    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
  >
    <VStack space="xs" className="items-center">
      <Icon
        as={icon}
        className={active ? 'text-primary' : 'text-foreground'}
      />
      <Text size="xs" className="text-muted-foreground">
        {label}
      </Text>
    </VStack>
  </Focusable>
);

export const TabButton = ({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) => (
  <Focusable
    onPress={onPress}
    className="rounded-md pb-3"
    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
  >
    <Text
      className={
        active
          ? 'border-b-2 border-primary font-semibold text-foreground'
          : 'text-muted-foreground'
      }
    >
      {label}
    </Text>
  </Focusable>
);

export const TrailersTab = ({ videos }: { videos: VideoResult[] }) => {
  // A trailer embed is a full Chromium WebView. Mounting one per trailer put
  // six of them on this screen at once — the screen the app opens by default
  // for a movie — which exhausted the native heap and stalled the UI thread
  // (see src/utils/trailerPlayback.ts). Only the trailer the user picks is
  // embedded; the rest are thumbnails.
  //
  // The selection is a two-step swap (request -> commit) so that the outgoing
  // WebView is torn down *before* the incoming one is created. Doing both in
  // one commit left three WebViews alive after three quick taps.
  const [selection, setSelection] = useState<TrailerSelectionState>(
    initialTrailerSelection,
  );
  const { activeId, pendingId } = selection;

  // Mount the queued trailer only after the outgoing embed has had time to be
  // destroyed. A frame or two is enough for the native view removal to land;
  // 150 ms is imperceptible next to the seconds a YouTube embed takes to load.
  useEffect(() => {
    if (pendingId === null) return;
    const timer = setTimeout(() => {
      setSelection(commitTrailerSelection);
    }, 150);
    return () => clearTimeout(timer);
  }, [pendingId]);

  const onSelectTrailer = useCallback((id: string | number) => {
    setSelection((prev) => requestTrailerSelection(prev, id));
  }, []);

  const listed = useMemo(() => visibleTrailers(videos), [videos]);
  const embedded = trailerToEmbed(listed, activeId);

  if (!listed.length) {
    return (
      <Center className="py-10 px-8">
        <Text className="text-center text-muted-foreground">
          No trailers available.
        </Text>
      </Center>
    );
  }

  return (
    <VStack space="lg" className="px-4">
      {listed.map((v) => {
        const isEmbedded = embedded?.id === v.id;
        const thumbnail = trailerThumbnailUrl(v.key);
        return (
          <VStack key={v.id} space="sm">
            <Text className="text-foreground">{v.name}</Text>
            <Box className="h-48 w-full overflow-hidden rounded-md bg-card">
              {isEmbedded ? (
                <TrailerWebView youtubeKey={v.key} preview={false} muted={false} />
              ) : (
                <Focusable
                  accessibilityLabel={`Play trailer: ${v.name}`}
                  onPress={() => onSelectTrailer(v.id)}
                  className="h-full w-full items-center justify-center"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  {thumbnail ? (
                    <Image
                      source={{ uri: thumbnail }}
                      alt={v.name}
                      resizeMode="cover"
                      className="h-full w-full opacity-60"
                    />
                  ) : null}
                  <Box className="h-12 w-12 items-center justify-center rounded-full bg-background/70">
                    <Icon as={Play} className="text-foreground" />
                  </Box>
                </Focusable>
              )}
            </Box>
          </VStack>
        );
      })}
    </VStack>
  );
};
