import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, Share, StatusBar } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Download, RefreshCw, VideoOff, WifiOff } from 'lucide-react-native';
import { useKeepAwake } from 'expo-keep-awake';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactVideoSource } from 'react-native-video';
import { Box } from '@/components/ui/box';
import { Center } from '@/components/ui/center';
import { HStack } from '@/components/ui/hstack';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import {
  Toast,
  ToastDescription,
  ToastTitle,
  useToast,
} from '@/components/ui/toast';
import { Focusable } from '@/src/components/Focusable';
import { PlaybackLoader } from '@/src/components/player/PlaybackLoader';
import { PlayerCore } from '@/src/components/player/PlayerCore';
import { useImmersivePlayerChrome } from '@/src/components/player/useImmersivePlayerChrome';
import { ServerLoadingSideNav } from '@/src/components/player/ServerLoadingSideNav';
import {
  WebViewScraper,
  type ExtractedStream,
} from '@/src/components/player/WebViewScraper';
import { useServers } from '@/src/hooks/useServers';
import { useDownloads } from '@/src/hooks/useDownloads';
import { useAudioSettings } from '@/src/hooks/useAudioSettings';
import { usePlaybackSettings } from '@/src/hooks/usePlaybackSettings';
import { resolveOfflinePlaybackDecision } from '@/src/utils/offlinePlayback';
import { isCatalogExtractor } from '@/src/services/catalog/providers';
import { usePlayerDebugSettings } from '@/src/hooks/usePlayerDebugSettings';
import { useSession } from '@/src/firebase/auth/SessionProvider';
import {
  buildPreferredAudioOrder,
  getAudioLanguageLabel,
  normalizeAudioLanguageCode,
} from '@/src/utils/audioTracks';
import {
  computeAbsoluteEpisode,
  resolveAnimeIdentity,
} from '@/src/utils/animeIdentity';
import { classifyAvailability } from '@/src/utils/animeAvailability';
import {
  createPlaybackAttemptLog,
  formatPlaybackDiagnostics,
  type PlaybackAttemptInput,
} from '@/src/utils/playbackDiagnostics';
import { clearReopenResume } from '@/src/utils/reopenResume';
import {
  endPlaybackSession,
  markPlayback,
  recordPlaybackError,
  recordPlaybackFailover,
  startPlaybackSession,
} from '@/src/utils/playbackTelemetry';
import {
  LONG_BUFFERING_STARTUP_MS,
  type IssueKind,
} from '@/src/utils/issueReport';
import { reportIssueNow } from '@/src/services/IssueReportingService';
import { TMDBService } from '@/src/services/TMDBService';
import { buildEmbedUrl } from '@/src/utils/streamUrl';
import {
  abandonHandoff,
  beginHandoff,
  commitHandoff,
  describePlaybackStatus,
  initialHandoff,
  type HandoffReason,
  type HandoffState,
} from '@/src/utils/playbackHandoff';
import { playbackHeadersFor, mergePlaybackHeaders, hostOfUri } from '@/src/services/playbackHeaders';
import {
  STREAMFLIX_SERVER_ID,
  StreamflixService,
  isStreamflixServer,
  type StreamflixSource,
  type StreamflixSubtitle,
} from '@/src/services/StreamflixService';
import {
  FLIXQUEST_SERVER_PREFIX,
  FlixQuestService,
  friendlyScraperError,
  isFlixQuestServer,
  orderServersForAnime,
} from '@/src/services/FlixQuestService';
import {
  getReleaseDate,
  getTitle,
  isMovie,
  type Episode,
  type MediaItem,
} from '@/src/types';
import { resolveFirstAiredEpisode } from '@/src/hooks/useWatchNextRecommendation';
import {
  budgetForAttempt,
  budgetForExtractor,
  capCatalogCandidates,
  dedupeCandidates,
  CANDIDATE_CONCURRENCY,
  deriveStage,
  isBudgetFailure,
  PATIENT_RETRY_CANDIDATES,
  raceCandidateBatch,
  withinBudget,
  remainingSelectionBudgetMs,
  selectProbeFallback,
  selectionDeadlineExceeded,
  classifyWatchdogKind,
  excludeAlreadyRaced,
  interleaveExtractorWaves,
  hostKeyOfUri,
  PER_HOST_CONCURRENCY,
  RACE_BACKUP_COUNT,
  totalDeadlineExceeded,
  watchdogBudgetMs,
  watchdogTimeoutDetail,
  type WatchdogKind,
  type BatchCandidateOutcome,
  type FailureReason,
} from '@/src/utils/sourceResolution';
import { sharedListingCache } from '@/src/utils/listingPrefetch';
import { debugResolution } from '@/src/utils/debugLog';
import {
  ResolvedSourceCache,
  resolvedSourceCacheKey,
} from '@/src/utils/resolvedSourceCache';
import { vipDebugHost, vipDebugLog } from '@/src/utils/vipDebug';
import {
  healthPointsForCandidate,
  parseSourceHealthStore,
  recordHealthOutcome,
  serializeSourceHealthStore,
  SOURCE_HEALTH_STORAGE_KEY,
  type HealthOutcome,
  type SourceHealthStore,
} from '@/src/utils/sourceHealth';
import {
  formatScoreBreakdown,
  normalizeLanguageTag,
  rankSources,
  type RankedSource,
} from '@/src/utils/sourceRanking';
import {
  codecSignalForSource,
  extractedContainerOf,
  extractedSourceType,
  hostOfSourceUri,
  onDemandSourceType,
  sourceContainerOf,
  sourceTypeLabel,
  type SourceContainer,
} from '@/src/utils/sourceFormat';
import {
  canPromoteWebview,
  decideExtractedMount,
  enqueueExtractedCandidate,
  extractorsCircuitBroken,
  formatScrapeFailureDetail,
  nextQueuedWebviewId,
  scrapeBudgetSeconds,
  selectNextExtractedCandidate,
  webviewHedgeDelayMs,
  WEBVIEW_RACE_CONCURRENCY,
  WEBVIEW_RACE_QUEUE_MAX,
  WEBVIEW_STAGGER_MS,
  type ExtractedCandidate,
  type ScrapeFailure,
} from '@/src/utils/webviewRace';
import { decideSeekTimeoutRecovery } from '@/src/utils/seekErrorRecovery';
import {
  getTitleSourceMemory,
  parseSourceMemoryStore,
  serializeSourceMemoryStore,
  setTitleSourceMemory,
  SOURCE_MEMORY_STORAGE_KEY,
  type SourceMemoryStore,
} from '@/src/utils/sourceMemory';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import type { RootStackScreenProps } from '@/src/navigation/types';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import {
  PARTY_URI_MAX,
  isPartyStreamUri,
  partySourceKind,
  type PartyContent,
} from '@/src/party/protocol';
import {
  mediaItemFromPartyContent,
  partyContentFromItem,
} from '@/src/party/content';

/**
 * Patient wall-clock budget for one candidate's extraction. `StreamflixService`
 * already aborts each individual request at 15s, so this only fires when a
 * request hangs somewhere that fetch's own timeout cannot reach (a stalled body,
 * a wedged keep-alive). Sized above the three sequential calls the Videasy
 * extraction can make so a merely slow host is not cut off.
 *
 * This is the *second* attempt's budget. The first gets
 * `FIRST_CONTACT_BUDGET_MS` from `budgetForAttempt`, which is what stops a
 * provider that never answers from occupying the screen for a minute.
 */
const RESOLVE_CANDIDATE_BUDGET_MS = 12_000;

/**
 * Wall-clock budget for the *listing* call.
 *
 * `StreamflixService.listSources` queries Vidrock (with parallel `pickAtlasMp4`
 * lookups capped at 8s) and combines the synchronous Videasy/Vidzee candidate
 * lists. Bounding the patient attempt at 12s prevents a dead listing host from
 * holding the player spinner for half a minute before fallback candidates run.
 */
const LIST_SOURCES_BUDGET_MS = 12_000;

/** Width of the developer-only `ServerLoadingSideNav` rail, so text can dodge it. */
const DEV_NAV_RAIL_WIDTH = 256;

/**
 * WebView race shape (Batch 12A, QA116): at most
 * `WEBVIEW_RACE_CONCURRENCY` (3) hidden scrapers live at once, initial
 * mounts staggered by `WEBVIEW_STAGGER_MS`, remaining candidates
 * queued and promoted as slots free. QA116 raced all six at once
 * under a flat 16s cap and every one died in the same instant — six
 * full-screen embed pages starved each other and the cap ignored
 * each server's declared 20–45s budget. Per-site budget now comes
 * from `scrapeBudgetSeconds` (declared, clamped 18–22s).
 */

/**
 * How long the resolver waits for the IMDb id before listing without it.
 *
 * The lookup is enrichment, not a prerequisite: a healthy TMDB answers in a few hundred
 * milliseconds, the id only changes the query one provider builds, and the listing is the
 * thing the user is waiting for. 2.5s is several times a healthy round trip, so the normal
 * case still lists with the id, while a blocked or black-holed TMDB no longer holds the
 * player for the 15s + 2 retries its own client spends.
 */
const IMDB_LOOKUP_BUDGET_MS = 2_500;

/**
 * Candidate listings shared across Player mounts (back out, tap Play again,
 * failover returning to a server tried moments ago) so the listing call is
 * not re-run from zero. Module scope is what makes it survive unmount.
 * Listings only — never a committed/resolved stream — with a 90s TTL, and a
 * target is invalidated when its resolution or playback fails, so a dead
 * listing cannot be replayed. See `resolvedSourceCache`.
 */
// Instance lives in `listingPrefetch` so DetailScreen dwell-prefetch
// populates the same cache this screen reads.

const directCandidateMatchesTarget = (
  candidate: {
    itemId?: number;
    mediaType?: 'movie' | 'tv';
    season?: number | null;
    episode?: number | null;
  },
  target: {
    itemId: number;
    mediaType: 'movie' | 'tv';
    season?: number;
    episode?: number;
  },
  requireExplicitIdentity: boolean,
): boolean => {
  const hasAnyIdentity =
    candidate.itemId != null ||
    candidate.mediaType != null ||
    candidate.season !== undefined ||
    candidate.episode !== undefined;
  if (requireExplicitIdentity && !hasAnyIdentity) return false;
  if (!hasAnyIdentity) return true;
  if (candidate.itemId !== target.itemId) return false;
  if (candidate.mediaType !== target.mediaType) return false;
  if (target.mediaType === 'tv') {
    if (target.season != null && candidate.season !== target.season) {
      return false;
    }
    if (target.episode != null && candidate.episode !== target.episode) {
      return false;
    }
    if (target.season == null && candidate.season != null) return false;
    if (target.episode == null && candidate.episode != null) return false;
  } else if (candidate.season != null || candidate.episode != null) {
    return false;
  }
  return true;
};

export const PlayerScreen = ({
  route,
  navigation,
}: RootStackScreenProps<'Player'>) => {
  const {
    item: routeItem,
    title: initialTitle,
    videoUrl: directVideoUrl,
    customHeaders: directCustomHeaders,
    directPlayback = false,
    directFallbacks,
    directPrimaryKind,
    directPrimaryIdentity,
    subtitle: initialSubtitle,
    season: initialSeason,
    episode: initialEpisode,
    resumeFrom,
    localSourceId,
    isLocalDownload: routeIsLocalDownload = false,
    privateVault = false,
    isAnime: routeIsAnime,
    absoluteEpisode: routeAbsoluteEpisode,
    initialSourceId,
    seasonEpisodeCounts,
  } = route.params;
  const [item, setItem] = useState<MediaItem>(routeItem);
  // Derive from the current item's metadata; route hint only applies
  // while the item is still the routed one (party swaps change item).
  const isAnime = resolveAnimeIdentity(
    item,
    item.id === routeItem.id && item.media_type === routeItem.media_type
      ? routeIsAnime
      : undefined,
  );

  // Hold a wake lock while the Player screen is mounted so the device won't
  // sleep during playback (or while paused/buffering). Released on unmount.
  useKeepAwake('flick-player');

  const {
    servers,
    activeServer: configuredServer,
    loaded: serversLoaded,
    setActive,
  } = useServers();
  // Session-only active server override used by automatic Smart Play failover
  // so cycling fallback servers never overwrites the user's saved primary server.
  const [sessionServerId, setSessionServerId] = useState<string | null>(null);
  const activeServer = useMemo(
    () =>
      (sessionServerId
        ? servers.find((s) => s.id === sessionServerId)
        : undefined) ?? configuredServer,
    [servers, sessionServerId, configuredServer],
  );
  const activeServerRef = useRef(activeServer);
  activeServerRef.current = activeServer;
  const itemRef = useRef(item);
  itemRef.current = item;
  const {
    jobs,
    getJob,
    getJobFor,
    prepareLocalPlayback,
    stopLocalPlayback,
  } = useDownloads();
  const { role, send, subscribe, leaveRoom, room, rtc } = useWatchParty();
  const roleRef = useRef(role);
  roleRef.current = role;
  // The call API belongs to the app-lifetime party provider, so the latest object is kept
  // in a ref and read from the unmount cleanup below rather than captured at mount.
  const rtcRef = useRef(rtc);
  rtcRef.current = rtc;
  const stayInRoomOnExitRef = useRef(true);
  // Player debug mode: when on, render the stream-resolving WebViewScraper
  // full-screen and interactive instead of invisible, so you can watch exactly
  // what the embed page is doing. Toggled from Settings > Playback
  // ("Resolver view"); off is the normal path.
  const { scraperDebugEnabled, smartPlayEnabled } = usePlayerDebugSettings();
  const {
    settings: audioSettings,
    getTitleLanguage,
    rememberTitleLanguage,
  } = useAudioSettings();
  // Explicit dub pick made during this playback session; updated synchronously
  // before `switchToSource()` so the resolver and remounted PlayerCore see the
  // requested language before AudioSettingsProvider commits async state.
  const [sessionAudioLanguage, setSessionAudioLanguage] = useState<string | null>(
    null,
  );
  useEffect(() => {
    setSessionAudioLanguage(null);
  }, [item.id, item.media_type]);
  // Wanted audio = session dub pick ?? per-title memory ?? global preference.
  // Ranking and selection read this, never the global alone: a title the user
  // switched to Hindi must keep leading with Hindi on the next episode.
  const wantedAudioLanguage =
    sessionAudioLanguage ??
    getTitleLanguage(item.media_type, item.id) ??
    audioSettings.preferredLanguage;
  const wantedAudioLanguageRef = useRef(wantedAudioLanguage);
  wantedAudioLanguageRef.current = wantedAudioLanguage;
  const { decision, integrityTampered } = useSession();
  const gateAuthorized =
    !integrityTampered && (decision === 'ready' || decision === 'offlineCached');
  const toast = useToast();
  const reportPlaybackIssueRef = useRef<
    (
      kind: IssueKind,
      message: string,
      opts?: {
        requestedLanguage?: string | null;
        extras?: Record<string, string | number | boolean | null | undefined>;
      },
    ) => void
  >(() => {});
  const notifySelectedDubUnavailable = useCallback(
    (
      description = 'Trying another stream.',
      title = 'Selected audio dub unavailable',
    ) => {
      reportPlaybackIssueRef.current(
        'dub_failure',
        `${title}: ${description}`,
      );
      toast.show({
        placement: 'top',
        duration: 3200,
        render: ({ id }) => (
          <Toast nativeID={id} action="warning" variant="solid">
            <ToastTitle>{`${title}`}</ToastTitle>
            <ToastDescription>{description}</ToastDescription>
          </Toast>
        ),
      });
    },
    [toast],
  );
  /**
   * Title for the "your explicit pick failed, substituting" toast. A quality
   * sibling pick carries a resolution, a dub pick carries a language; saying
   * "dub unavailable" when the user picked 1080p is exactly the kind of
   * mismatch that made the quality switcher feel broken.
   */
  const pickUnavailableTitle = useCallback(
    (pick: StreamflixSource | undefined): string => {
      if (pick?.resolution) return `${pick.resolution}p unavailable`;
      if (pick?.language?.trim()) return 'Selected audio dub unavailable';
      return 'Selected stream unavailable';
    },
    [],
  );
  // The pre-playback screen is full-bleed landscape, so its centred block has to
  // be inset by the notch/cutout and dodge the back arrow — "centred" is not the
  // same as "readable" on a device with a pill.
  const insets = useSafeAreaInsets();
  const type: 'movie' | 'tv' = item.media_type === 'tv' ? 'tv' : 'movie';

  // Episode-switching state: lifted here so the drawer can drive re-scraping
  // via the WebViewScraper without recreating the player mid-playback.
  const [season, setSeason] = useState<number | undefined>(initialSeason);
  const [episode, setEpisode] = useState<number | undefined>(initialEpisode);
  /**
   * Anime absolute-episode rescue (Batch14). `computeAbsoluteEpisode`
   * returns undefined when TMDB lacks `episode_count` for an earlier
   * season — long anime frequently do — and the anime-only extractors
   * then 404 (`episode_not_found`), which the UI reports as a definitive
   * "No video available" for exactly those episodes. When the metadata
   * gap is the cause, fill it from the TMDB season-details endpoint
   * (cached) and recompute the absolute number.
   */
  const [absoluteEpisodeRescue, setAbsoluteEpisodeRescue] = useState<
    number | undefined
  >(undefined);
  const [title, setTitle] = useState(initialTitle);
  const [subtitle, setSubtitle] = useState<string | undefined>(initialSubtitle);
  const { offlineMode, setOfflineMode } = usePlaybackSettings();
  const [streamAnywayTargetKey, setStreamAnywayTargetKey] = useState<
    string | null
  >(null);
  const targetKey = `${item.id}-${season ?? 'm'}-${episode ?? 'm'}`;
  const streamAnywayOnce = streamAnywayTargetKey === targetKey;

  // Resolve a downloaded local copy for whatever we're currently trying to
  // play. Priority: explicit `localSourceId` from the caller (e.g. the
  // Downloads screen), otherwise best-effort lookup by the current item +
  // season/episode. Computed here (before TMDB/resolution effects) so
  // `downloads-only` blocks every network call up front and `always-stream`
  // ignores automatic local copies.
  // Depend on `jobs` so subtitle sidecars written after video completion
  // re-render into PlayerCore without remounting.
  const candidateLocalJob = useMemo(() => {
    if (localSourceId) return getJob(localSourceId);
    return getJobFor(item, season, episode);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- jobs triggers refresh
  }, [localSourceId, getJob, getJobFor, item, season, episode, jobs]);

  const offlineDecision = resolveOfflinePlaybackDecision({
    mode: offlineMode,
    hasExplicitLocalSource: Boolean(localSourceId),
    hasCompletedLocalJob: candidateLocalJob?.status === 'completed',
    hasDirectPlayback: Boolean(directPlayback && directVideoUrl),
    streamAnywayOnce,
  });
  const localJob = offlineDecision.useLocalDownload
    ? candidateLocalJob
    : undefined;
  const playingDownloaded =
    offlineDecision.useLocalDownload && Boolean(localJob?.id);
  const blockedByOfflineMode = offlineDecision.blockStreaming;
  const localSubtitles = playingDownloaded ? localJob?.subtitles : undefined;

  // Redacted per-attempt log (host only, never URIs/tokens) the user can
  // share from the loader / no-source screen when playback fails.
  const attemptLogRef = useRef(createPlaybackAttemptLog());
  // Probe-observed container evidence per candidate (`id|uri`), so the
  // player typing can use what the probe actually saw instead of guessing
  // from the extension/kind. Content-Type/container only — never stored
  // beyond this screen, never logged with a URI.
  const probeHintsRef = useRef(
    new Map<
      string,
      { contentType: string | null; container: SourceContainer | null }
    >(),
  );
  const rememberProbeHint = useCallback(
    (
      candidate: StreamflixSource,
      probe: { contentType?: string | null; container?: SourceContainer | null },
    ) => {
      if (!probe.contentType && !probe.container) return;
      probeHintsRef.current.set(`${candidate.id}|${candidate.uri}`, {
        contentType: probe.contentType ?? null,
        container: probe.container ?? null,
      });
    },
    [],
  );
  // Redacted format/codec/source-type fields for the attempt log.
  const formatDiagnosticsFor = useCallback(
    (
      candidate: StreamflixSource,
      probe?: {
        contentType?: string | null;
        container?: SourceContainer | null;
      },
    ) => {
      const hint =
        probe ??
        probeHintsRef.current.get(`${candidate.id}|${candidate.uri}`);
      const hints = {
        contentType: hint?.contentType ?? null,
        container: hint?.container ?? null,
        kind: candidate.kind,
      };
      const codec = codecSignalForSource(candidate);
      return {
        format: sourceContainerOf(candidate.uri, hints),
        codec: codec.tags.length ? codec.tags.join('+') : null,
        sourceType: sourceTypeLabel(onDemandSourceType(candidate.uri, hints)),
      };
    },
    [],
  );
  // Last-successful {serverId, extractor, host} per series (sourceMemory).
  // Loaded once; read through the ref at ranking/episode-switch time so a
  // late load never restarts resolution.
  const sourceMemoryRef = useRef<SourceMemoryStore>({});
  // Per-device EWMA health + circuit breaker (sourceHealth), same
  // load-once-through-ref pattern as source memory.
  const sourceHealthRef = useRef<SourceHealthStore>({});
  const healthRecordedAtRef = useRef(new Map<string, number>());
  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(SOURCE_HEALTH_STORAGE_KEY)
      .then((raw) => {
        if (!cancelled) sourceHealthRef.current = parseSourceHealthStore(raw);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  /**
   * Record one health outcome, deduped per extractor+outcome for 20s:
   * a wave of 8 stubs from one dead extractor is one signal, not eight
   * breaker trips. Persisted immediately (small JSON, deduped writes).
   */
  const noteSourceHealth = useCallback(
    (
      extractor: string | null | undefined,
      outcome: HealthOutcome,
      options: { host?: string | null; durationMs?: number | null } = {},
    ) => {
      if (!extractor) return;
      const dedupeKey = `${extractor}:${outcome}`;
      const now = Date.now();
      if (now - (healthRecordedAtRef.current.get(dedupeKey) ?? 0) < 20_000) {
        return;
      }
      healthRecordedAtRef.current.set(dedupeKey, now);
      const next = recordHealthOutcome(
        sourceHealthRef.current,
        extractor,
        outcome,
        options,
      );
      if (next !== sourceHealthRef.current) {
        sourceHealthRef.current = next;
        AsyncStorage.setItem(
          SOURCE_HEALTH_STORAGE_KEY,
          serializeSourceHealthStore(next),
        ).catch(() => undefined);
      }
      debugResolution('health', {
        extractor,
        host: options.host,
        outcome,
        durationMs: options.durationMs,
      });
    },
    [],
  );
  const noteSourceHealthRef = useRef(noteSourceHealth);
  noteSourceHealthRef.current = noteSourceHealth;
  // Proven backups collected behind the mounted winner (race
  // backupCount), keyed by target so a stale episode's backups can
  // never be offered. State mirrors the key for PlayerCore's stall
  // policy; the sources themselves live only in the ref.
  const provenBackupsRef = useRef<{
    key: string;
    sources: StreamflixSource[];
  }>({ key: '', sources: [] });
  const [provenBackupTargetKey, setProvenBackupTargetKey] = useState<
    string | null
  >(null);
  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(SOURCE_MEMORY_STORAGE_KEY)
      .then((raw) => {
        if (!cancelled) sourceMemoryRef.current = parseSourceMemoryStore(raw);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  // True once the user explicitly picks a server this session; memory must
  // never override that pick on an episode switch.
  const explicitServerPickRef = useRef(false);
  // Bumped when PlayerCore recovers in place, to re-arm the startup
  // watchdog for the rebuilt source instead of burning the candidate.
  const [playbackRetryNonce, setPlaybackRetryNonce] = useState(0);
  // Which wait the startup watchdog is timing (startup vs seek-recovery vs
  // mid-playback), and whether it is armed at all. Armed on mount/retry,
  // disarmed by a real load confirmation — identity churn of the failover
  // callback must never reset the timer (QA111).
  const watchdogKindRef = useRef<WatchdogKind>('startup');
  const [watchdogArmed, setWatchdogArmed] = useState(false);
  const playbackConfirmedRef = useRef(false);
  const [diagnosticsCount, setDiagnosticsCount] = useState(0);
  const recordAttempt = useCallback((input: PlaybackAttemptInput) => {
    attemptLogRef.current.record(input);
    setDiagnosticsCount(attemptLogRef.current.size());
  }, []);
  const shareDiagnostics = useCallback(() => {
    void Share.share({
      message: formatPlaybackDiagnostics(
        {
          title: getTitle(itemRef.current),
          mediaType: type,
          season,
          episode,
          isAnime: isAnime === true,
        },
        attemptLogRef.current.entries(),
      ),
    }).catch(() => undefined);
  }, [type, season, episode, isAnime]);

  // Automatic issue reports (no video, long buffering, unavailable content,
  // dub failure). Private-vault playback is never auto-reported.
  const reportPlaybackIssue = useCallback(
    (
      kind: IssueKind,
      message: string,
      opts?: {
        requestedLanguage?: string | null;
        extras?: Record<string, string | number | boolean | null | undefined>;
      },
    ) => {
      if (privateVault) return;
      const current = itemRef.current;
      reportIssueNow({
        kind,
        message,
        title: getTitle(current),
        tmdbId: current.id,
        mediaType: current.media_type === 'tv' ? 'tv' : 'movie',
        season: season ?? null,
        episode: episode ?? null,
        sourceName: activeServerRef.current?.id ?? null,
        requestedLanguage:
          opts?.requestedLanguage ?? audioSettings.preferredLanguage ?? null,
        extras: opts?.extras,
      });
    },
    [audioSettings.preferredLanguage, episode, privateVault, season],
  );
  reportPlaybackIssueRef.current = reportPlaybackIssue;
  /**
   * Expected length of this title in minutes (TMDB runtime / episode runtime),
   * used by PlayerCore's truncated-stream guard. Null when unknown — the
   * guard stays off rather than guessing. Usually a cache hit: the detail
   * screen fetched the same TMDB record before navigation.
   */
  const [expectedRuntimeMinutes, setExpectedRuntimeMinutes] = useState<
    number | null
  >(null);
  /**
   * True once the runtime lookup for the CURRENT target has settled — either
   * it produced a runtime or it failed. `PlayerCore` waits while this is
   * false so a runtime that arrives late is still used for the truncation
   * comparison instead of being mistaken for "runtime unavailable".
   */
  const [expectedRuntimeSettled, setExpectedRuntimeSettled] = useState(false);
  useEffect(() => {
    if (blockedByOfflineMode || privateVault || directPlayback) {
      setExpectedRuntimeMinutes(null);
      setExpectedRuntimeSettled(true);
      return;
    }
    let cancelled = false;
    setExpectedRuntimeMinutes(null);
    setExpectedRuntimeSettled(false);
    void (async () => {
      try {
        if (type === 'movie') {
          const details = await TMDBService.getMovieDetails(item.id);
          const runtime = details?.runtime;
          if (!cancelled) {
            setExpectedRuntimeMinutes(
              runtime != null && runtime > 0 ? runtime : null,
            );
            setExpectedRuntimeSettled(true);
          }
        } else if (season != null) {
          const seasonDetails = await TMDBService.getSeasonDetails(
            item.id,
            season,
          );
          const epRuntime = seasonDetails?.episodes?.find(
            (e) => e.episode_number === episode,
          )?.runtime;
          if (!cancelled) {
            setExpectedRuntimeMinutes(
              epRuntime != null && epRuntime > 0 ? epRuntime : null,
            );
            setExpectedRuntimeSettled(true);
          }
        } else {
          // No season (live TV / movie without a season): there is no runtime
          // to wait for, so the guard stays off for good.
          if (!cancelled) setExpectedRuntimeSettled(true);
        }
      } catch {
        // Runtime unknown — truncation check stays off. TMDB being unreachable
        // must never break playback.
        if (!cancelled) setExpectedRuntimeSettled(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [type, item.id, season, episode, blockedByOfflineMode, privateVault, directPlayback]);

  // Fill the absolute-episode metadata gap when the current target needs
  // one and TMDB's season list cannot compute it. Seasons are fetched in
  // parallel (cached first), only the missing ones, capped at six; a
  // rescued number re-runs resolution if the attempt already failed, so
  // the episode gets a real second chance instead of a permanent
  // "No video available".
  useEffect(() => {
    if (blockedByOfflineMode || playingDownloaded || privateVault || directPlayback) return;
    if (type !== 'tv' || isAnime !== true) return;
    if (season == null || episode == null || season < 2) return;
    if (computeAbsoluteEpisode(seasonEpisodeCounts, season, episode) != null) {
      return;
    }
    if (routeAbsoluteEpisode != null || absoluteEpisodeRescue != null) return;
    let cancelled = false;
    void (async () => {
      const counts = seasonEpisodeCounts
        ? seasonEpisodeCounts.map((x) => ({ ...x }))
        : [];
      const missing: number[] = [];
      for (let s = 1; s < season && missing.length < 6; s += 1) {
        const known = counts.find((x) => x.season_number === s);
        if (
          known &&
          typeof known.episode_count === 'number' &&
          Number.isFinite(known.episode_count) &&
          known.episode_count > 0
        ) {
          continue;
        }
        missing.push(s);
      }
      if (!missing.length) return;
      const settled = await Promise.allSettled(
        missing.map((s) => {
          const cached = TMDBService.getCachedSeasonDetails(item.id, s);
          return cached
            ? Promise.resolve(cached)
            : TMDBService.getSeasonDetails(item.id, s);
        }),
      );
      if (cancelled) return;
      settled.forEach((res, i) => {
        if (res.status !== 'fulfilled') return;
        const count = res.value?.episodes?.length;
        if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) {
          return;
        }
        const existing = counts.find((x) => x.season_number === missing[i]);
        if (existing) existing.episode_count = count;
        else counts.push({ season_number: missing[i], episode_count: count });
      });
      const computed = computeAbsoluteEpisode(counts, season, episode);
      if (computed == null) return;
      setAbsoluteEpisodeRescue(computed);
      if (noSource) {
        // The failed attempt never had an absolute episode to try. Give
        // the episode a second resolution pass with the rescued number.
        setNoSource(false);
        setResolutionRetryNonce((n) => n + 1);
      }
    })();
    return () => {
      cancelled = true;
    };
    // absoluteEpisodeRescue/noSource intentionally excluded: the rescue is
    // one-shot per target; re-running on noSource changes would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    type,
    isAnime,
    season,
    episode,
    seasonEpisodeCounts,
    routeAbsoluteEpisode,
    item.id,
    blockedByOfflineMode,
    playingDownloaded,
    privateVault,
    directPlayback,
  ]);
  const [source, setSource] = useState<ReactVideoSource | null>(null);
  /**
   * Set to `true` when the WebViewScraper gives up. Renders a "No video
   * available" UI instead of silently falling back to a sample URL.
   */
  const [noSource, setNoSource] = useState(false);
  const [waitingForHost, setWaitingForHost] = useState(
    () => role === 'guest' && Boolean(room?.browsing),
  );

  useEffect(() => {
    setItem(routeItem);
    setSeason(initialSeason);
    setEpisode(initialEpisode);
    setTitle(initialTitle);
    setSubtitle(initialSubtitle);
  }, [routeItem, initialSeason, initialEpisode, initialTitle, initialSubtitle]);
  /**
   * Debug mode only: set once a stream URL has actually been intercepted,
   * even though we deliberately don't hand off to `PlayerCore` for it (see
   * `onExtracted`). Just flips the status badge below so it's clear the page
   * is now the thing actually playing the video, not still searching.
   */
  const [debugStreamFound, setDebugStreamFound] = useState(false);
  // `resumeFrom` only applies to the initial episode; switches always start
  // from the beginning.
  const [effectiveResumeFrom, setEffectiveResumeFrom] = useState<
    number | undefined
  >(resumeFrom);
  const resolvedRef = useRef(false);
  /**
   * Resolution attempt epoch: bumped at the start of every resolution attempt.
   * `finish()` rejects results from stale epochs, so a slow earlier attempt
   * can never overwrite a newer one. Separate from the mount/unmount epoch at
   * line ~2449 which tracks whether the screen is still mounted.
   */
  const resolutionAttemptEpochRef = useRef(0);
  /**
   * Playback handoff tracking (audit finding A3).
   *
   * `beginHandoff`/`abandonHandoff`/`commitHandoff` record which server is
   * *attempted* versus which is *playing*, so a switch — manual or automatic —
   * never blanks the screen before a replacement is known to be mountable, and
   * a failed attempt can restore the previous playback instead of stranding the
   * user on the "no video" state.
   */
  const [handoff, setHandoff] = useState<HandoffState>(() => initialHandoff(null));
  /**
   * The last source that actually mounted, kept while a replacement resolves.
   * Restored verbatim on abandon, so recovery needs no second scrape.
   */
  const retainedSourceRef = useRef<ReactVideoSource | null>(null);
  const retainedServerIdRef = useRef<string | null>(null);
  /**
   * The most recent committed source, consulted by every abort path. Distinct
   * from `source` (state, re-rendered) because callbacks read it synchronously
   * inside the same tick as the failure that aborted an attempt.
   */
  const committedSourceRef = useRef<ReactVideoSource | null>(null);
  /**
   * Bumped every time `finish` commits a source. `PlayerCore` is keyed on this
   * instead of on the active server/source ids, so starting a switch no longer
   * remounts the player with the *old* stream (which restarted it mid-scene) —
   * only a genuinely new source remounts.
   */
  const [mountSerial, setMountSerial] = useState(0);
  /**
   * True only once the native player has reported a real load for the source it
   * was mounted with. A URL from a host is not playback, and this is what keeps
   * those two facts apart in the UI and in the startup watchdog below.
   */
  const [playbackConfirmed, setPlaybackConfirmed] = useState(false);
  /**
   * How the previous candidate gave up, so the retrying label can say which one
   * failed and why instead of implying nothing went wrong.
   */
  const [lastFailure, setLastFailure] = useState<{
    label: string | null;
    reason: FailureReason;
  } | null>(null);
  // Servers already tried (and failed) for the CURRENT target — reset
  // whenever the target itself changes (item/episode) or the user
  // explicitly picks a server, so a fresh failover cycle can run each time.
  // See `switchToServer`/`tryNextServer` below. State (not a ref) so
  // `ServerLoadingSideNav` re-renders with each server's up-to-date status.
  const [triedServerIds, setTriedServerIds] = useState<Set<string>>(
    new Set(),
  );
  // Truncated-stream failovers already spent for the CURRENT target. Reset
  // alongside `triedServerIds` on every target change (item/episode/server)
  // so an exhausted cap from one title can never silence the guard for the
  // next. Declared here, with the other per-target state, so every reset site
  // below can reach it.
  // 4, not 2: catalog pages that carry several truncated parts/samples
  // (the Doomsday report) exhausted a 2-switch budget and then only
  // toasted, leaving the user on the 15-minute stub. Each switch is
  // probe-gated, so the cap bounds churn rather than quality.
  const TRUNCATED_FAILOVER_LIMIT = 4;
  const [truncatedFailoverCount, setTruncatedFailoverCount] = useState(0);

  // --- Automatic failover chain bookkeeping (Batch 8) -----------------------
  // One chain = first resolution attempt -> confirmed playback / no-source.
  // The total deadline caps the whole chain (see TOTAL_RESOLUTION_DEADLINE_MS);
  // manual retry/episode/server/source picks and confirmed playback reset it.
  const resolutionChainStartedAtRef = useRef<number | null>(null);
  // WebView servers that already raced in this chain: never re-raced, and
  // treated as tried when picking the next failover server.
  const racedWebviewIdsRef = useRef<Set<string>>(new Set());
  // WebView servers already recorded as `webview-listed` this chain.
  const listedWebviewIdsRef = useRef<Set<string>>(new Set());

  // --- WebView race / hedge / extracted queue (Batch 11B) ------------------
  // The race batch is explicit state, not derived from `source`/
  // `usingRestResolver`: a hedge race runs WHILE Streamflix resolves, and
  // an uncertain-probe mount keeps collecting behind PlayerCore, so the
  // batch must survive both transitions without remounting scrapers.
  const [raceBatch, setRaceBatch] = useState<typeof servers>([]);
  const raceBatchRef = useRef<typeof servers>([]);
  raceBatchRef.current = raceBatch;
  // Batch 12A: which queued race servers currently hold a live
  // WebView (<= WEBVIEW_RACE_CONCURRENCY). The rest wait in
  // `raceBatch` and are promoted as slots free.
  const [activeWebviewIds, setActiveWebviewIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const activeWebviewIdsRef = useRef<ReadonlySet<string>>(new Set());
  activeWebviewIdsRef.current = activeWebviewIds;
  const staggerTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const raceKindRef = useRef<'webview' | 'hedge' | 'reextract' | null>(null);
  // Servers in the current batch that reached a terminal outcome
  // (scrape-error or an extraction, mounted/queued/rejected).
  const terminalWebviewIdsRef = useRef<Set<string>>(new Set());
  const hedgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // REST resolution gave up while a hedge race was still collecting:
  // server failover waits for the race instead of cancelling it.
  const awaitingHedgeRef = useRef(false);
  // Probed extracted candidates not yet mounted (next-candidate queue),
  // URLs that already failed in the player, and the extracted candidate
  // currently mounted (null for REST/direct/local mounts).
  const extractedQueueRef = useRef<ExtractedCandidate[]>([]);
  const failedExtractedUrlsRef = useRef<Set<string>>(new Set());
  const mountedExtractedRef = useRef<ExtractedCandidate | null>(null);
  // Mirror of `source` for async probe completions.
  const sourceRef = useRef<ReactVideoSource | null>(null);
  sourceRef.current = source;
  // Seek-timeout escalation (remount-same -> reextract-same-server):
  // the seek being recovered, escalations spent, and the last source
  // that CONFIRMED playback (preserved as fallback through escalation).
  const seekRecoveryRef = useRef<{
    targetSeconds: number;
    fromSeconds?: number;
    startedAtMs: number;
    attempts: number;
  } | null>(null);
  const confirmedPlayingRef = useRef<{
    source: ReactVideoSource;
    serverId: string;
  } | null>(null);
  // Bumped to re-run resolution for the SAME server (seek re-extract):
  // activeServer.id does not change, so effects need another signal.
  const [resolutionRetryNonce, setResolutionRetryNonce] = useState(0);
  // Assigned once the exhaustion handler exists (it needs tryNextServer);
  // the async probe completion in onExtracted calls through this ref.
  const checkRaceExhaustedRef = useRef<() => void>(() => {});
  // Bumped on chain reset / unmount so an in-flight extracted probe
  // from a previous target can never mount into the new one.
  const extractionEpochRef = useRef(0);
  useEffect(
    () => () => {
      extractionEpochRef.current += 1;
    },
    [],
  );
  const beginResolutionChain = useCallback(() => {
    if (resolutionChainStartedAtRef.current == null) {
      resolutionChainStartedAtRef.current = Date.now();
    }
  }, []);
  const resetResolutionChain = useCallback(() => {
    resolutionChainStartedAtRef.current = null;
    racedWebviewIdsRef.current = new Set();
    listedWebviewIdsRef.current = new Set();
    if (hedgeTimerRef.current) {
      clearTimeout(hedgeTimerRef.current);
      hedgeTimerRef.current = null;
    }
    awaitingHedgeRef.current = false;
    extractionEpochRef.current += 1;
    raceKindRef.current = null;
    terminalWebviewIdsRef.current = new Set();
    for (const t of staggerTimersRef.current) clearTimeout(t);
    staggerTimersRef.current = [];
    setActiveWebviewIds(new Set());
    setRaceBatch([]);
    extractedQueueRef.current = [];
    failedExtractedUrlsRef.current = new Set();
    // seekRecoveryRef deliberately survives: confirmed playback (an
    // onLoad of the seek rebuild) resets the chain, but the escalation
    // budget for that seek must persist if it then stalls at target.
  }, []);
  const totalDeadlineExceededNow = useCallback(
    () =>
      totalDeadlineExceeded(resolutionChainStartedAtRef.current, Date.now()),
    [],
  );
  // Past the total cap: stop failing over and settle on no-source. The
  // mounted-but-unproven source is dropped too, or `if (source)` would keep
  // rendering the dead player over the failure screen. Callers with a
  // retained, previously-playing source restore it instead (abandonReplacement).
  const stopForTotalDeadline = useCallback(
    (serverName?: string | null) => {
      const startedAt = resolutionChainStartedAtRef.current;
      recordAttempt({
        server: serverName ?? activeServerRef.current?.name,
        outcome: 'total-deadline',
        detail: 'total_deadline',
        durationMs: startedAt != null ? Date.now() - startedAt : undefined,
      });
      committedSourceRef.current = null;
      retainedSourceRef.current = null;
      retainedServerIdRef.current = null;
      resolvedRef.current = false;
      setSource(null);
      setNoSource(true);
    },
    [recordAttempt],
  );

  // Best-effort IMDb id lookup for the current item — fills a playback
  // server's `{imdbId}` URL placeholder, if its pattern uses one. Swallow
  // errors; servers that don't need it are unaffected by a missing value.
  const [imdbId, setImdbId] = useState<string | null>(null);
  /**
   * Whether the lookup above has answered, one way or the other. The resolver
   * waits for this instead of re-running when the id arrives, so a title is
   * listed against the hosts once rather than twice with the first attempt
   * thrown away mid-flight.
   */
  const [imdbSettled, setImdbSettled] = useState(false);
  /**
   * The id the listing actually uses, read at call time.
   *
   * Separate from the state because the resolver must not restart when the lookup lands:
   * it starts listing after a bounded wait (below), and a late answer arriving mid-flight
   * must not cancel that attempt.
   */
  const imdbIdForListingRef = useRef<string | null>(null);
  const imdbSettledRef = useRef(false);
  const imdbReadyPromiseRef = useRef<Promise<void> | null>(null);
  const resolveImdbReadyRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    let cancelled = false;
    setImdbId(null);
    setImdbSettled(false);
    imdbIdForListingRef.current = null;
    imdbSettledRef.current = false;
    const ready = new Promise<void>((resolve) => {
      resolveImdbReadyRef.current = resolve;
    });
    imdbReadyPromiseRef.current = ready;
    const markSettled = () => {
      if (cancelled || imdbSettledRef.current) return;
      imdbSettledRef.current = true;
      setImdbSettled(true);
      const resolveReady = resolveImdbReadyRef.current;
      resolveImdbReadyRef.current = null;
      resolveReady?.();
    };
    if (blockedByOfflineMode || playingDownloaded || privateVault || directPlayback) {
      markSettled();
      return;
    }
    /**
     * The lookup is a best-effort enrichment — Vidrock folds the id into its search, every
     * other provider ignores it — so it must never be the reason a title sits on
     * "Preparing playback". It used to gate the listing until it *settled*, and TMDB's
     * client spends up to 15s plus two retries on a request that never connects, so on a
     * network that black-holes api.themoviedb.org the player waited ~27s on 5G before it
     * even asked a provider for sources. Past this budget the listing starts without it.
     */
    const budget = setTimeout(() => {
      if (!cancelled) markSettled();
    }, IMDB_LOOKUP_BUDGET_MS);
    const request =
      type === 'tv'
        ? TMDBService.getTVExternalIds(item.id)
        : TMDBService.getMovieExternalIds(item.id);
    request
      .then((res) => {
        if (cancelled) return;
        imdbIdForListingRef.current = res.imdb_id ?? null;
        setImdbId(res.imdb_id ?? null);
        markSettled();
      })
      .catch(() => {
        markSettled();
      });
    return () => {
      cancelled = true;
      clearTimeout(budget);
      // Release any resolver awaiting the old target so it can observe its
      // own cancellation instead of hanging on this promise.
      const resolveReady = resolveImdbReadyRef.current;
      resolveImdbReadyRef.current = null;
      resolveReady?.();
    };
  }, [item.id, type, blockedByOfflineMode, playingDownloaded, privateVault, directPlayback]);

  useImmersivePlayerChrome(navigation);

  const finish = useCallback(
    (s: ReactVideoSource, epoch?: number, serverId?: string) => {
      // Reject results from a stale resolution epoch — a slow earlier attempt
      // must not commit a source after a newer attempt has started.
      if (epoch !== undefined && epoch !== resolutionAttemptEpochRef.current) return false;
      if (resolvedRef.current) return false;
      resolvedRef.current = true;
      markPlayback('resolution_done');
      // A resolved source is only now safe to mount; until this point the
      // previous stream kept playing (see `switchToServer`). Record it as the
      // committed source so an interrupted retry can be rolled back to it.
      committedSourceRef.current = s;
      retainedSourceRef.current = s;
      setSource(s);
      setMountSerial((n) => n + 1);
      const target = serverId ?? activeServerRef.current?.id ?? null;
      if (target) {
        retainedServerIdRef.current = target;
        setHandoff((prev) => commitHandoff(prev, target));
      }
      return true;
    },
    [],
  );

  // Every source change is a fresh attempt the player has not proven yet —
  // whether it came from a first resolution, a failover, or a manual switch.
  // Resetting here covers all of those without touching each reset site.
  useEffect(() => {
    setPlaybackConfirmed(false);
    playbackConfirmedRef.current = false;
    watchdogKindRef.current = 'startup';
  }, [source]);

  const publishHostSource = useCallback(
    (
      url: string,
      kind?: 'hls' | 'file',
      sourceId?: string,
      serverOverride?: typeof activeServer,
    ) => {
      if (role !== 'host') return;
      const server = serverOverride ?? activeServer;
      // Only the scraped media URL — never the embed/page link.
      // Streamflix Vidrock URLs are sometimes extensionless (type from API).
      if (isStreamflixServer(server) || isFlixQuestServer(server)) {
        if (!/^https?:\/\//i.test(url)) return;
      } else if (!isPartyStreamUri(url)) {
        return;
      }
      const headers = playbackHeadersFor(server);
      send({
        type: 'source',
        uri: url.slice(0, PARTY_URI_MAX),
        kind: kind ?? partySourceKind(url),
        referer: (headers.Referer ?? '').slice(0, PARTY_URI_MAX),
        origin: headers.Origin.slice(0, PARTY_URI_MAX),
        ...(sourceId ? { sourceId: sourceId.slice(0, 80) } : {}),
        ...(isStreamflixServer(server)
          ? {}
          : {
              embedUrl: buildEmbedUrl(server, {
                type,
                tmdbId: item.id,
                imdbId,
                season,
                episode,
                title: getTitle(item),
              }).slice(0, PARTY_URI_MAX),
            }),
      });
    },
    [role, send, activeServer, type, item, imdbId, season, episode],
  );

  // One secret-free telemetry session per playback target. Switching episode on
  // the same mounted screen starts a fresh session rather than blending two.
  useEffect(() => {
    listedHadSourcesRef.current = false;
    startPlaybackSession({
      mode: directPlayback && !playingDownloaded
        ? 'direct'
        : playingDownloaded
          ? 'offline'
          : 'stream',
      mediaType: type,
    });
    markPlayback('screen_mount');
    return () => {
      endPlaybackSession('target_change');
    };
    // Only the playback target defines the lifecycle; callback/prop churn does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, type, season, episode]);

  // Long buffering: if the first frame still has not arrived well after the
  // screen mounted (across failovers), report the session once.
  useEffect(() => {
    if (playbackConfirmed || waitingForHost || privateVault || blockedByOfflineMode) {
      return;
    }
    const timer = setTimeout(() => {
      reportPlaybackIssue(
        'long_buffering',
        `Playback did not start within ${Math.round(LONG_BUFFERING_STARTUP_MS / 1000)}s`,
        { extras: { stage: 'startup', elapsed_ms: LONG_BUFFERING_STARTUP_MS } },
      );
    }, LONG_BUFFERING_STARTUP_MS);
    return () => clearTimeout(timer);
  }, [
    item.id,
    type,
    season,
    episode,
    playbackConfirmed,
    waitingForHost,
    privateVault,
    blockedByOfflineMode,
    reportPlaybackIssue,
  ]);

  // Report unrecoverable "no video" / "unavailable content" once, when the
  // screen settles on its failure state.
  useEffect(() => {
    if (!noSource) return;
    const hadSources = listedHadSourcesRef.current;
    reportPlaybackIssue(
      hadSources ? 'no_video' : 'unavailable_content',
      hadSources
        ? 'Sources were found for this title but none started playing'
        : 'No playable source was found for this title',
      {
        extras: {
          had_candidates: hadSources,
          tried_servers: triedServerIds.size,
          last_failure: lastFailure?.reason ?? 'none',
          smart_play: smartPlayEnabled,
        },
      },
    );
    // Report once per failed target/source attempt; refs capture the latest
    // failure details without making this effect re-run mid-resolution.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noSource, item.id, season, episode]);

  useEffect(() => {
    if (gateAuthorized) markPlayback('config_ready');
  }, [gateAuthorized]);

  // Track which episode key we've already toasted about, so switching
  // between episodes shows the "data saving" toast at most once each.
  const toastedKeyRef = useRef<string | null>(null);

  // Playing back a downloaded copy: short-circuit the scraper entirely and
  // feed a local source into react-native-video. iOS HLS goes through a
  // loopback HTTP server (AVPlayer will not play file:// playlists); Android
  // uses the on-disk file:// URI. Depend on job id + completed status only
  // — not the full `jobs` snapshot — so a late subtitle sidecar write does
  // not tear down the loopback server.
  //
  // The `resolvedRef` guard matters: if the user was ALREADY streaming and a
  // background download for this same episode finished mid-playback, we
  // don't want to restart or spam a toast — we just leave the stream alone.
  // Direct-playback failover chain (Batch 12-C, VIP): primary URL plus
  // same-video fallbacks (e.g. unsigned MP4 renditions behind an IP-bound
  // HLS master). A direct source that errors or stalls past the startup
  // watchdog advances this chain instead of dead-ending on "unavailable"
  // or failing over to regular servers for a synthetic VIP item.
  const directCandidates = useMemo(() => {
    if (!directVideoUrl) return [];
    const initialType: 'movie' | 'tv' =
      routeItem.media_type === 'tv' ? 'tv' : 'movie';
    const primaryIdentity = directPrimaryIdentity ?? {
      itemId: routeItem.id,
      mediaType: initialType,
      season: initialSeason ?? null,
      episode: initialEpisode ?? null,
    };
    const seen = new Set<string>([directVideoUrl]);
    const out: Array<{
      url: string;
      label: string;
      kind?: 'hls' | 'mp4';
      itemId?: number;
      mediaType?: 'movie' | 'tv';
      season?: number | null;
      episode?: number | null;
    }> = [
      {
        url: directVideoUrl,
        label: 'primary',
        kind: directPrimaryKind,
        ...primaryIdentity,
      },
    ];
    for (const fb of directFallbacks ?? []) {
      if (!fb?.url || seen.has(fb.url)) continue;
      seen.add(fb.url);
      out.push(fb);
    }
    return out;
  }, [
    directVideoUrl,
    directFallbacks,
    directPrimaryKind,
    directPrimaryIdentity,
    routeItem.id,
    routeItem.media_type,
    initialSeason,
    initialEpisode,
  ]);
  const directCandidateIndexRef = useRef(0);
  const [directRetryNonce, setDirectRetryNonce] = useState(0);
  const mountDirectCandidate = useCallback(
    (index: number) => {
      const candidate = directCandidates[index];
      if (!candidate) return false;
      const matchesTarget = directCandidateMatchesTarget(
        candidate,
        { itemId: item.id, mediaType: type, season, episode },
        index > 0 && type === 'tv',
      );
      if (!matchesTarget) {
        vipDebugLog('player:direct-identity-mismatch', {
          index,
          total: directCandidates.length,
        });
        return false;
      }
      directCandidateIndexRef.current = index;
      resolvedRef.current = false;
      const kindHint =
        candidate.kind === 'hls'
          ? 'hls'
          : candidate.kind === 'mp4'
            ? 'file'
            : null;
      const sourceType = onDemandSourceType(candidate.url, { kind: kindHint });
      vipDebugLog('player:direct-mount', {
        index,
        total: directCandidates.length,
        label: candidate.label,
        host: vipDebugHost(candidate.url),
        type: sourceType ?? 'progressive',
        headers: directCustomHeaders
          ? Object.keys(directCustomHeaders).join(',')
          : 'none',
      });
      return finish({
        uri: candidate.url,
        // Type direct playback too: a `.m3u8` pathname or preserved resolver
        // `hls` kind needs the HLS hint (media3 will not sniff it), while an
        // extensionless/unknown URL gets the progressive default.
        type: sourceType,
        ...(directCustomHeaders ? { headers: directCustomHeaders } : {}),
      });
    },
    [
      directCandidates,
      directCustomHeaders,
      finish,
      item.id,
      type,
      season,
      episode,
    ],
  );

  useEffect(() => {
    if (privateVault && !directPlayback && !playingDownloaded) {
      setNoSource(true);
      return;
    }
    if (
      !directPlayback ||
      !directVideoUrl ||
      resolvedRef.current ||
      blockedByOfflineMode ||
      playingDownloaded
    ) {
      return;
    }
    if (!mountDirectCandidate(0)) {
      setNoSource(true);
    }
    // directRetryNonce re-arms this after an exhausted chain + Try again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    privateVault,
    directPlayback,
    directVideoUrl,
    directRetryNonce,
    mountDirectCandidate,
    blockedByOfflineMode,
    playingDownloaded,
  ]);

  useEffect(() => {
    if (directPlayback && directVideoUrl && !playingDownloaded) return;
    if (waitingForHost) return;
    if (!playingDownloaded || !localJob?.id) {
      void stopLocalPlayback();
      return;
    }
    if (resolvedRef.current) return;
    const jobId = localJob.id;
    let cancelled = false;
    void prepareLocalPlayback(jobId).then((src) => {
      if (cancelled) return;
      if (!src) {
        setNoSource(true);
        return;
      }
      finish(src);

      if (!offlineDecision.showDownloadedToast) return;
      const key = `${item.id}-${season ?? 'm'}-${episode ?? 'm'}`;
      if (toastedKeyRef.current === key) return;
      toastedKeyRef.current = key;
      toast.show({
        placement: 'top',
        duration: 3500,
        render: ({ id }) => (
          <Toast nativeID={id} action="info" variant="solid">
            <ToastTitle>Playing downloaded copy</ToastTitle>
            <ToastDescription>
              Using your offline download to save data.
            </ToastDescription>
          </Toast>
        ),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    directPlayback,
    directVideoUrl,
    waitingForHost,
    playingDownloaded,
    offlineDecision.showDownloadedToast,
    localJob?.id,
    prepareLocalPlayback,
    stopLocalPlayback,
    finish,
    item.id,
    season,
    episode,
    toast,
  ]);

  useEffect(() => {
    return () => {
      void stopLocalPlayback();
    };
  }, [stopLocalPlayback]);

  // --- WebView race helpers (Batch 11B) -----------------------------------
  const endWebviewRace = useCallback((markLosersRaced: boolean) => {
    if (markLosersRaced) {
      for (const srv of raceBatchRef.current) {
        racedWebviewIdsRef.current.add(srv.id);
      }
    }
    raceKindRef.current = null;
    terminalWebviewIdsRef.current = new Set();
    for (const t of staggerTimersRef.current) clearTimeout(t);
    staggerTimersRef.current = [];
    setActiveWebviewIds(new Set());
    setRaceBatch([]);
  }, []);

  /**
   * Promote queued race servers into free concurrency slots
   * (Batch 12A). Past the promotion deadline queued servers are
   * marked terminal instead of started — they cannot finish inside
   * the total chain deadline — so exhaustion still fires. Callers
   * run `checkRaceExhausted` after promoting.
   */
  const promoteQueuedWebviews = useCallback(() => {
    const queueIds = raceBatchRef.current.map((srv) => srv.id);
    if (queueIds.length === 0) return;
    const chainElapsedMs =
      resolutionChainStartedAtRef.current == null
        ? null
        : Date.now() - resolutionChainStartedAtRef.current;
    if (!canPromoteWebview(chainElapsedMs)) {
      for (const id of queueIds) {
        if (
          !activeWebviewIdsRef.current.has(id) &&
          !terminalWebviewIdsRef.current.has(id)
        ) {
          terminalWebviewIdsRef.current.add(id);
          racedWebviewIdsRef.current.add(id);
          recordAttempt({
            server:
              raceBatchRef.current.find((srv) => srv.id === id)?.name ?? id,
            outcome: 'webview-scrape-error',
            detail: 'reason=deadline',
          });
        }
      }
      return;
    }
    setActiveWebviewIds((prev) => {
      const next = new Set(prev);
      let candidate = nextQueuedWebviewId(
        queueIds,
        next,
        terminalWebviewIdsRef.current,
      );
      while (candidate) {
        next.add(candidate);
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.log(
            `[WebViewRace] activate site=${candidate} active=${next.size}/${WEBVIEW_RACE_CONCURRENCY}`,
          );
        }
        candidate = nextQueuedWebviewId(
          queueIds,
          next,
          terminalWebviewIdsRef.current,
        );
      }
      return next;
    });
  }, [recordAttempt]);
  const promoteQueuedWebviewsRef = useRef(promoteQueuedWebviews);
  promoteQueuedWebviewsRef.current = promoteQueuedWebviews;

  /** Free a server's concurrency slot (terminal outcome) and promote. */
  const releaseWebviewSlot = useCallback((serverId: string) => {
    setActiveWebviewIds((prev) => {
      if (!prev.has(serverId)) return prev;
      const next = new Set(prev);
      next.delete(serverId);
      return next;
    });
    // Promotion reads the ref mirror, which updates on render; run it
    // after this state flush via a microtask-free 0ms timer so the
    // freed slot is visible. The timer is tracked for race teardown.
    const timer = setTimeout(() => promoteQueuedWebviewsRef.current(), 0);
    staggerTimersRef.current.push(timer);
  }, []);

  const startWebviewRace = useCallback(
    (
      kind: 'webview' | 'hedge' | 'reextract',
      onlyServerId?: string,
    ): boolean => {
      if (!smartPlayEnabled || scraperDebugEnabled) return false;
      if (raceBatchRef.current.length > 0) return true;
      const candidates = excludeAlreadyRaced(
        orderServersForAnime(servers, isAnime === true).filter(
          (srv) =>
            (Boolean(onlyServerId) || !triedServerIds.has(srv.id)) &&
            !isStreamflixServer(srv) &&
            !isFlixQuestServer(srv) &&
            (!onlyServerId || srv.id === onlyServerId),
        ),
        racedWebviewIdsRef.current,
      );
      const ordered = candidates.some(
        (srv) => srv.id === activeServerRef.current?.id,
      )
        ? [
            ...candidates.filter(
              (srv) => srv.id === activeServerRef.current?.id,
            ),
            ...candidates.filter(
              (srv) => srv.id !== activeServerRef.current?.id,
            ),
          ]
        : candidates;
      const batch = ordered.slice(0, WEBVIEW_RACE_QUEUE_MAX);
      if (batch.length === 0) return false;
      raceKindRef.current = kind;
      terminalWebviewIdsRef.current = new Set();
      setRaceBatch(batch);
      // Staggered activation (Batch 12A): first scraper now, the
      // next slots WEBVIEW_STAGGER_MS apart, so three embed pages
      // do not all do DNS/TLS/JS-boot in the same instant.
      setActiveWebviewIds(new Set(batch.slice(0, 1).map((srv) => srv.id)));
      for (let i = 1; i < Math.min(WEBVIEW_RACE_CONCURRENCY, batch.length); i += 1) {
        const id = batch[i].id;
        const timer = setTimeout(() => {
          if (raceBatchRef.current.length === 0) return;
          if (terminalWebviewIdsRef.current.has(id)) return;
          setActiveWebviewIds((prev) => {
            if (prev.size >= WEBVIEW_RACE_CONCURRENCY || prev.has(id)) {
              return prev;
            }
            return new Set(prev).add(id);
          });
        }, WEBVIEW_STAGGER_MS * i);
        staggerTimersRef.current.push(timer);
      }
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.log(
          `[WebViewRace] start kind=${kind} queue=${batch.map((srv) => srv.id).join(',')}`,
        );
      }
      beginResolutionChain();
      for (const srv of batch) {
        if (listedWebviewIdsRef.current.has(srv.id)) continue;
        listedWebviewIdsRef.current.add(srv.id);
        recordAttempt({
          server: srv.name,
          outcome: 'webview-listed',
          detail: kind === 'hedge' ? 'hedge-race' : 'race-batch',
        });
      }
      return true;
    },
    [
      smartPlayEnabled,
      scraperDebugEnabled,
      servers,
      triedServerIds,
      isAnime,
      beginResolutionChain,
      recordAttempt,
    ],
  );
  const startWebviewRaceRef = useRef(startWebviewRace);
  startWebviewRaceRef.current = startWebviewRace;

  /**
   * Mount a probed extracted candidate. Proven (`ok`) cancels the race
   * losers; uncertain/timeout keeps collecting behind PlayerCore so an
   * io error can fail over to the NEXT extracted candidate. Typing is
   * probe > extension > declared MIME > cineflix/workers.dev host hint
   * (`extractedSourceType`) — never the old unprobed progressive guess.
   */
  const mountExtractedCandidate = useCallback(
    (candidate: ExtractedCandidate, detail: string): boolean => {
      const server =
        servers.find((srv) => srv.id === candidate.serverId) ?? activeServer;
      beginResolutionChain();
      racedWebviewIdsRef.current.add(candidate.serverId);
      extractedQueueRef.current = extractedQueueRef.current.filter(
        (c) => c.url !== candidate.url,
      );
      mountedExtractedRef.current = candidate;
      recordAttempt({
        server: candidate.serverName,
        uri: candidate.url,
        probeStatus: candidate.probeStatus,
        probeStage: candidate.probeStage,
        httpStatus: candidate.httpStatus,
        format: extractedContainerOf(candidate.url, candidate),
        sourceType: sourceTypeLabel(
          extractedSourceType(candidate.url, candidate),
        ),
        outcome: 'webview-extracted-mount',
        detail,
      });
      if (candidate.serverId !== activeServer.id) {
        setSessionServerId(candidate.serverId);
      }
      resolvedRef.current = false;
      const committed = finish(
        {
          uri: candidate.url,
          type: extractedSourceType(candidate.url, candidate),
          headers: candidate.headers ?? playbackHeadersFor(server),
        },
        undefined,
        candidate.serverId,
      );
      if (!committed) return false;
      if (candidate.probeStatus === 'ok') {
        // Proven mount: cancel losers (they raced and lost).
        endWebviewRace(true);
        awaitingHedgeRef.current = false;
      }
      publishHostSource(candidate.url, undefined, undefined, server);
      return true;
    },
    [
      servers,
      activeServer,
      beginResolutionChain,
      recordAttempt,
      finish,
      endWebviewRace,
      publishHostSource,
    ],
  );
  const mountExtractedCandidateRef = useRef(mountExtractedCandidate);
  mountExtractedCandidateRef.current = mountExtractedCandidate;

  const onExtracted = useCallback(
    (
      { videoUrl: url, mimeType }: ExtractedStream,
      winningServer = activeServer,
    ) => {
      // Debug mode: a stream request was intercepted, confirming the page
      // itself is now actually playing the video — but deliberately don't
      // hand off to the native `PlayerCore`. Some streams that fail (DRM,
      // header/cookie quirks, decoder support) in react-native-video play
      // back fine directly inside the browser context that resolved them,
      // so staying on the WebView here doubles as a way to actually watch
      // those.
      if (scraperDebugEnabled) {
        setDebugStreamFound(true);
        return;
      }
      if (
        failedExtractedUrlsRef.current.has(url) ||
        mountedExtractedRef.current?.url === url ||
        extractedQueueRef.current.some((c) => c.url === url)
      ) {
        return;
      }
      beginResolutionChain();
      racedWebviewIdsRef.current.add(winningServer.id);
      terminalWebviewIdsRef.current.add(winningServer.id);
      // Extraction is terminal for this scraper: free its slot for a
      // queued server while the probe runs (Batch 12A).
      releaseWebviewSlot(winningServer.id);
      const headers = playbackHeadersFor(winningServer);
      const extractionEpoch = extractionEpochRef.current;
      // Probe before mount (QA115: unprobed cineflix.tech mount died io
      // 4.3s later and restarted server selection). The race stays
      // mounted during the ~1.5s probe, so a dead verdict simply hands
      // the turn to the next extraction.
      void (async () => {
        const probeStartedAt = Date.now();
        const probe = await StreamflixService.probeStreamUrl(
          url,
          headers,
        ).catch(() => ({
          status: 'uncertain' as const,
          stage: 'file' as const,
          httpStatus: null,
          host: null,
          contentType: null,
          container: null,
        }));
        if (extractionEpoch !== extractionEpochRef.current) return;
        const candidate: ExtractedCandidate = {
          serverId: winningServer.id,
          serverName: winningServer.name,
          url,
          mimeType: mimeType ?? null,
          probeStatus: probe.status,
          probeStage: probe.stage,
          httpStatus: probe.httpStatus,
          contentType: probe.contentType,
          container: probe.container,
          headers,
          extractedAtMs: Date.now(),
        };
        const decision = decideExtractedMount({
          probeStatus: probe.status,
          alreadyMounted: Boolean(sourceRef.current),
        });
        if (decision === 'reject-dead') {
          // Queued as last resort only; the race (or REST hedge target)
          // keeps going. Exhaustion handling mounts it unverified when
          // no untried server remains (false-dead courtesy).
          extractedQueueRef.current = enqueueExtractedCandidate(
            extractedQueueRef.current,
            candidate,
          );
          recordAttempt({
            server: winningServer.name,
            uri: url,
            probeStatus: probe.status,
            probeStage: probe.stage,
            httpStatus: probe.httpStatus,
            format: extractedContainerOf(url, candidate),
            sourceType: sourceTypeLabel(extractedSourceType(url, candidate)),
            outcome: 'webview-probe-dead',
            durationMs: Date.now() - probeStartedAt,
          });
          checkRaceExhaustedRef.current();
          return;
        }
        if (decision === 'queue') {
          extractedQueueRef.current = enqueueExtractedCandidate(
            extractedQueueRef.current,
            candidate,
          );
          recordAttempt({
            server: winningServer.name,
            uri: url,
            probeStatus: probe.status,
            probeStage: probe.stage,
            httpStatus: probe.httpStatus,
            format: extractedContainerOf(url, candidate),
            sourceType: sourceTypeLabel(extractedSourceType(url, candidate)),
            outcome: 'webview-extracted-queued',
            durationMs: Date.now() - probeStartedAt,
          });
          checkRaceExhaustedRef.current();
          return;
        }
        // A hedge winner mounts over the still-resolving REST attempt:
        // the REST server burned its extractors for this chain, so it
        // must not be re-picked by the failover that follows a failure
        // of this mount (REST -> hedge -> REST loop). The total
        // deadline caps the chain either way.
        if (raceKindRef.current === 'hedge') {
          const restServerId = activeServerRef.current?.id;
          if (restServerId && restServerId !== winningServer.id) {
            setTriedServerIds((prev) => new Set(prev).add(restServerId));
          }
        }
        awaitingHedgeRef.current = false;
        mountExtractedCandidateRef.current(
          candidate,
          decision === 'mount-proven' ? 'probe-ok' : 'probe-uncertain',
        );
        checkRaceExhaustedRef.current();
      })();
    },
    [
      activeServer,
      scraperDebugEnabled,
      beginResolutionChain,
      recordAttempt,
      releaseWebviewSlot,
    ],
  );

  // Shared by manual server switching (Settings > Server, in-player) and
  // automatic failover below: resets resolution state and points this Player
  // session at a different server, re-arming resolution against it.
  //
  // The mounted source is deliberately NOT cleared here. Clearing it unmounted
  // `PlayerCore` and left a black screen while the replacement resolved — and
  // if that attempt then found nothing, the user lost the playback they had
  // (audit finding A3). The old source keeps playing until `finish` commits the
  // replacement; `abandonReplacement` puts it back if nothing arrives.
  const switchToServer = useCallback(
    (
      id: string,
      resumeFromSeconds: number,
      opts?: {
        persist?: boolean;
        reason?: HandoffReason;
        retainPlaying?: boolean;
      },
    ) => {
      if (opts?.persist) setActive(id);
      setSessionServerId(id);
      if (opts?.reason !== 'user_source_switch') {
        setSessionAudioLanguage(null);
      }
      listedCacheRef.current = null;
      triedStreamflixIdsRef.current = new Set();
      setTriedStreamflixIds(new Set());
      setTryingStreamflixSource(null);
      setPreferredStreamflixSourceId(null);
      setStreamflixSources([]);
      setFallbackDubSources([]);
      setVerifiedDubIds(new Set());
      setSourceRanking([]);
      setActiveStreamflixSourceId(null);
      setExtractorSubtitles([]);
      resolvedRef.current = false;
      // Keep whatever is on screen while the new server proves it has a stream.
      if (opts?.retainPlaying === false) {
        retainedSourceRef.current = null;
        retainedServerIdRef.current = null;
        committedSourceRef.current = null;
        setSource(null);
      }
      setNoSource(false);
      setDebugStreamFound(false);
      setEffectiveResumeFrom(resumeFromSeconds);
      setHandoff((prev) =>
        beginHandoff(prev, {
          serverId: id,
          reason: opts?.reason ?? 'user_server_switch',
          retainPlaying: opts?.retainPlaying,
        }),
      );
    },
    [setActive],
  );

  // User-initiated switch (in-player Settings > Server, or Server Settings
  // itself) — persists the chosen server and starts a fresh failover cycle.
  const handleSelectServer = useCallback(
    (id: string, resumeFromSeconds: number) => {
      if (id === activeServer.id) return;
      explicitServerPickRef.current = true;
      resetResolutionChain();
      seekRecoveryRef.current = null;
      confirmedPlayingRef.current = null;
      mountedExtractedRef.current = null;
      setTriedServerIds(new Set());
      setTruncatedFailoverCount(0);
      setLastFailure(null);
      switchToServer(id, resumeFromSeconds, {
        persist: true,
        reason: 'user_server_switch',
      });
    },
    [activeServer.id, switchToServer, resetResolutionChain],
  );

  /**
   * No replacement arrived for the pending handoff.
   *
   * If something was still mounted (or had been), restore it and cancel the
   * failure entirely: the user keeps watching what they had, and the server
   * selection goes back to the server that is actually playing rather than
   * silently claiming the failed target. Only a session with no prior playback
   * at all falls through to the "no video" state.
   */
  const abandonReplacement = useCallback(
    (extraTriedIds: readonly string[] = []) => {
      setSwitchingSourceLabel(null);
      const retained = retainedSourceRef.current ?? committedSourceRef.current;
      const retainedServerId = retainedServerIdRef.current;
      const next = abandonHandoff(handoff);
      if (retained && handoff.status === 'pending') {
        committedSourceRef.current = retained;
        if (retainedServerId) {
          setSessionServerId(retainedServerId);
        }
        resolvedRef.current = true;
        setNoSource(false);
        setHandoff({
          status: 'abandoned',
          playingServerId: retainedServerId,
          attemptingServerId: retainedServerId,
          reason: handoff.reason,
        });
        toast.show({
          placement: 'top',
          duration: 4000,
          render: ({ id }) => (
            <Toast nativeID={id} action="warning" variant="solid">
              <ToastTitle>Kept the stream that was playing</ToastTitle>
              <ToastDescription>
                No other source could be started for this title.
              </ToastDescription>
            </Toast>
          ),
        });
        return;
      }
      setHandoff(next);
      setNoSource(true);
      void extraTriedIds;
    },
    [handoff, toast],
  );

  // Failure-driven: mark the current server (or failed batch) as tried and move
  // on to the first server not yet tried this cycle without persisting the
  // fallback over the user's primary server.
  const tryNextServer = useCallback(
    (
      resumeFromSeconds: number,
      extraTriedIds: readonly string[] = [],
      opts?: { clearSource?: boolean },
    ) => {
      if (!smartPlayEnabled) {
        abandonReplacement(extraTriedIds);
        return;
      }
      beginResolutionChain();
      if (totalDeadlineExceededNow()) {
        // Chain cap reached: no more failover. A retained stream that was
        // actually playing is restored; otherwise settle on no-source.
        if (retainedSourceRef.current && handoff.status === 'pending') {
          abandonReplacement(extraTriedIds);
        } else {
          stopForTotalDeadline(activeServer.name);
        }
        return;
      }
      // REST gave up while its hedge race is still collecting: wait for
      // the race (extraction mounts, exhaustion re-enters here) instead
      // of cancelling the very candidates the hedge exists to find.
      if (
        raceKindRef.current === 'hedge' &&
        raceBatchRef.current.length > 0 &&
        !sourceRef.current
      ) {
        awaitingHedgeRef.current = true;
        recordAttempt({
          server: activeServer.name,
          outcome: 'hedge-awaited',
          detail: 'rest-failed-race-collecting',
        });
        return;
      }
      const updated = new Set(triedServerIds).add(activeServer.id);
      for (const extraId of extraTriedIds) updated.add(extraId);
      // Servers that already raced in a WebView batch are tried, even if
      // only the winner was ever marked: re-racing them re-spends the
      // scrape timeout on a known answer.
      for (const racedId of racedWebviewIdsRef.current) updated.add(racedId);
      const next = orderServersForAnime(servers, isAnime === true).find(
        (s) => !updated.has(s.id),
      );
      recordAttempt({
        server: activeServer.name,
        outcome: next ? 'server-failover' : 'no-servers-left',
        detail: next ? `next=${next.name}` : undefined,
      });
      setTriedServerIds(updated);
      if (!next) {
        // Last resort before no-servers-left: a probe-dead extracted
        // candidate mounts unverified (probe-dead can be a fingerprint
        // rejection the player would not hit).
        const deadLastResort = selectNextExtractedCandidate(
          extractedQueueRef.current,
          failedExtractedUrlsRef.current,
          { allowDeadLastResort: true },
        );
        if (
          deadLastResort &&
          deadLastResort.url !== mountedExtractedRef.current?.url
        ) {
          endWebviewRace(true);
          setEffectiveResumeFrom(resumeFromSeconds);
          if (
            mountExtractedCandidateRef.current(
              deadLastResort,
              'probe-dead-last-resort',
            )
          ) {
            return;
          }
        }
        abandonReplacement(extraTriedIds);
        return;
      }
      endWebviewRace(true);
      switchToServer(next.id, resumeFromSeconds, {
        reason: 'automatic_failover',
        // A source that just failed in ExoPlayer must be unmounted or
        // webviewBatch stays [] (source truthy) and the next WebView server
        // is never scraped — failover exhausted every server unscraped.
        retainPlaying: opts?.clearSource ? false : undefined,
      });
    },
    [
      smartPlayEnabled,
      servers,
      activeServer.id,
      activeServer.name,
      triedServerIds,
      switchToServer,
      abandonReplacement,
      isAnime,
      recordAttempt,
      beginResolutionChain,
      totalDeadlineExceededNow,
      stopForTotalDeadline,
      handoff.status,
      endWebviewRace,
    ],
  );

  // On scrape failure/timeout, try the next configured server before giving
  // up — no sample-URL fallback either way. Callers who want a specific
  // pre-resolved stream should push `Player` with a `localSourceId` (for
  // downloads) instead.
  const onScrapeError = useCallback(
    (failedBatchIds: readonly string[] = []) => {
      // Nothing has played yet at the resolution stage — carry forward
      // whatever resume position was already queued (continue-watching's
      // original position, or one queued by a prior switch this cycle)
      // instead of clobbering it with 0.
      tryNextServer(effectiveResumeFrom ?? 0, failedBatchIds);
    },
    [tryNextServer, effectiveResumeFrom],
  );

  const usingStreamflix = isStreamflixServer(activeServer);
  const usingFlixquest = isFlixQuestServer(activeServer);
  const usingRestResolver = usingStreamflix || usingFlixquest;

  /**
   * Every server in the race batch reached a terminal outcome.
   *  - collecting behind a mounted uncertain candidate: just end the
   *    race; the queue stays for io failover.
   *  - hedge exhausted while REST still resolves: end the race, REST
   *    continues (its later failure failovers past the raced servers).
   *  - hedge exhausted after REST already gave up, a plain WebView race
   *    exhausted with nothing mounted, or a seek re-extract exhausted:
   *    server failover (which mounts a probe-dead queue candidate as
   *    last resort before declaring no-servers-left).
   */
  const checkRaceExhausted = useCallback(() => {
    if (!smartPlayEnabled) {
      // Single chosen server, probe-dead extraction: mount it
      // unverified rather than no-source — Smart Play off means no
      // other server may be tried, and probe-dead can be false.
      if (!sourceRef.current) {
        const dead = selectNextExtractedCandidate(
          extractedQueueRef.current,
          failedExtractedUrlsRef.current,
          { allowDeadLastResort: true },
        );
        if (dead) {
          mountExtractedCandidateRef.current(dead, 'probe-dead-last-resort');
        }
      }
      return;
    }
    const batch = raceBatchRef.current;
    if (batch.length === 0) return;
    if (terminalWebviewIdsRef.current.size < batch.length) return;
    const kind = raceKindRef.current;
    const ids = batch.map((srv) => srv.id);
    endWebviewRace(true);
    if (sourceRef.current && kind !== 'reextract') {
      // Collecting behind a mounted candidate ends quietly; a pending
      // handoff (manual switch with retained playback) abandons back
      // to the stream that was playing instead of hanging pending.
      if (handoff.status === 'pending') abandonReplacement(ids);
      return;
    }
    if (kind === 'hedge' && !awaitingHedgeRef.current && usingRestResolver) {
      return;
    }
    awaitingHedgeRef.current = false;
    onScrapeError(ids);
  }, [
    smartPlayEnabled,
    endWebviewRace,
    onScrapeError,
    usingRestResolver,
    handoff.status,
    abandonReplacement,
  ]);
  checkRaceExhaustedRef.current = checkRaceExhausted;
  const [streamflixSources, setStreamflixSources] = useState<StreamflixSource[]>(
    [],
  );
  const [fallbackDubSources, setFallbackDubSources] = useState<
    StreamflixSource[]
  >([]);
  const fallbackDubSourcesRef = useRef(fallbackDubSources);
  fallbackDubSourcesRef.current = fallbackDubSources;
  // Alive (probe ok/uncertain) — tappable, not language proof.
  const [verifiedDubIds, setVerifiedDubIds] = useState<Set<string>>(
    () => new Set(),
  );
  // Tracks sources actually checked by probeLanguageDubs (distinct from
  // handlePlaybackConfirmed marking a playing source alive).
  const probedDubIdsRef = useRef<Set<string>>(new Set());
  // Monotonic bump so re-selecting an already-preferred source id still
  // re-triggers the resolver effect.
  const [sourceSwitchNonce, setSourceSwitchNonce] = useState(0);
  // Language-proven (stream-declared renditions/tracks) — the only set
  // ranking may award the primary-preference bonus to.
  const [languageProvenDubIds, setLanguageProvenDubIds] = useState<
    Set<string>
  >(() => new Set());
  const languageProvenDubIdsRef = useRef(languageProvenDubIds);
  languageProvenDubIdsRef.current = languageProvenDubIds;
  const handleManualAudioLanguageChange = useCallback((lang: string | null) => {
    setSessionAudioLanguage(lang);
  }, []);
  const [dubsLoading, setDubsLoading] = useState(false);
  const explicitDubAttemptRef = useRef<string | null>(null);
  const dubValidationRef = useRef<{ id: string; token: number } | null>(null);
  const dubValidationTokenRef = useRef(0);
  /**
   * The scorer's per-candidate breakdown for the current listing, kept only so
   * the developer-only rail can say *why* a source sits where it does. Nothing
   * on the normal path reads it.
   */
  const [sourceRanking, setSourceRanking] = useState<
    RankedSource<StreamflixSource>[]
  >([]);
  const [activeStreamflixSourceId, setActiveStreamflixSourceId] = useState<
    string | null
  >(null);
  const [preferredStreamflixSourceId, setPreferredStreamflixSourceId] =
    useState<string | null>(initialSourceId ?? null);
  const [extractorSubtitles, setExtractorSubtitles] = useState<
    StreamflixSubtitle[]
  >([]);
  const listedCacheRef = useRef<{
    key: string;
    sources: StreamflixSource[];
  } | null>(null);
  // Whether the current target ever produced at least one candidate; used to
  // tell "nothing exists for this title" from "sources existed but none played".
  const listedHadSourcesRef = useRef(false);
  const triedStreamflixIdsRef = useRef<Set<string>>(new Set());
  const [triedStreamflixIds, setTriedStreamflixIds] = useState<Set<string>>(
    new Set(),
  );
  const [tryingStreamflixSource, setTryingStreamflixSource] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [switchingSourceLabel, setSwitchingSourceLabel] = useState<string | null>(
    null,
  );

  const resetTriedStreamflix = useCallback(() => {
    triedStreamflixIdsRef.current = new Set();
    setTriedStreamflixIds(new Set());
    // A new cycle (chosen source, new episode, new target) starts with a clean
    // history; only automatic failover keeps the previous reason around to name.
    setLastFailure(null);
    setTryingStreamflixSource(null);
    setSwitchingSourceLabel(null);
  }, []);

  const markTriedStreamflix = useCallback((id: string) => {
    triedStreamflixIdsRef.current.add(id);
    setTriedStreamflixIds(new Set(triedStreamflixIdsRef.current));
  }, []);

  const year = (getReleaseDate(item) || '').split('-')[0];

  const playResolvedSource = useCallback(
    (resolved: StreamflixSource, epoch?: number) => {
      explicitDubAttemptRef.current = null;
      setSwitchingSourceLabel(null);
      const unpacked = StreamflixService.flattenAlternates([resolved]);
      if (unpacked.length > 0) {
        // Having a URI is not proof a dub is playable; only the playback
        // confirmation below or a successful probe marks it verified.
        const mergeUnpacked = (prev: StreamflixSource[]) => {
          if (!prev.length) return prev;
          const byId = new Map(prev.map((s) => [s.id, s]));
          for (const u of unpacked) {
            byId.set(u.id, { ...(byId.get(u.id) ?? {}), ...u });
          }
          return Array.from(byId.values());
        };
        setStreamflixSources(mergeUnpacked);
        // The listing cache feeds re-resolution after a source switch; an
        // unpacked alternate must be in it or an explicit pick of that dub
        // looks "no longer listed" on the very next resolve.
        if (listedCacheRef.current) {
          listedCacheRef.current = {
            ...listedCacheRef.current,
            sources: mergeUnpacked(listedCacheRef.current.sources),
          };
        }
      }
      // Probe > pathname extension > extractor kind > unknown-as-
      // progressive. The old rule borrowed the live HLS default, so an
      // extensionless VOD file the probe had seen as `video/mp4` still
      // reached the player typed `m3u8` and died in the HLS parser.
      const probeHint = probeHintsRef.current.get(
        `${resolved.id}|${resolved.uri}`,
      );
      const inferredType = onDemandSourceType(resolved.uri, {
        contentType: probeHint?.contentType ?? null,
        container: probeHint?.container ?? null,
        kind: resolved.kind,
      });
      const committed = finish(
        {
          uri: resolved.uri,
          type: inferredType,
          headers: mergePlaybackHeaders(playbackHeadersFor(activeServer), resolved.headers),
        },
        epoch,
      );
      if (!committed) return;
      mountedExtractedRef.current = null;
      // Proven REST mount cancels the hedge: losers are NOT marked raced
      // (they never got their chance), and any candidate the hedge
      // already extracted stays queued as io-failover fallback.
      if (hedgeTimerRef.current) {
        clearTimeout(hedgeTimerRef.current);
        hedgeTimerRef.current = null;
      }
      if (raceKindRef.current === 'hedge') {
        endWebviewRace(false);
        awaitingHedgeRef.current = false;
      }
      setActiveStreamflixSourceId(resolved.id);
      setExtractorSubtitles(resolved.subtitles ?? []);
      publishHostSource(resolved.uri, resolved.kind, resolved.id);
    },
    [activeServer, finish, publishHostSource, endWebviewRace],
  );

  // Late-joining web clients read the last source off the room; re-publish
  // when PlayerCore is already up (source resolved before the party, or
  // remount) so the companion page is not stuck on "waiting".
  useEffect(() => {
    const uri =
      typeof source === 'object' && source && typeof source.uri === 'string'
        ? source.uri
        : null;
    if (!uri) return;
    publishHostSource(uri, undefined, activeStreamflixSourceId ?? undefined);
  }, [source, publishHostSource, activeStreamflixSourceId]);

  // Latest-value refs for the three callbacks the resolver calls. They are
  // deliberately *not* dependencies of the effect below. Their identities change
  // with failover bookkeeping — `onScrapeError` → `tryNextServer` →
  // `triedServerIds` state, `playResolvedSource` → `publishHostSource` — and
  // because the effect guards on "nothing resolved yet", every such change mid
  // attempt cancelled the in-flight listing and re-ran `listSources` from zero.
  // Reading the newest callback at call time is the smaller correct change: same
  // behaviour, no restart. Stabilising the callbacks instead would mean taking
  // `triedServerIds` (state the developer rail renders) out of `tryNextServer`'s
  // inputs, which is a larger change to failover than this bug needs.
  const playResolvedSourceRef = useRef(playResolvedSource);
  playResolvedSourceRef.current = playResolvedSource;
  const onScrapeErrorRef = useRef(onScrapeError);
  onScrapeErrorRef.current = onScrapeError;
  const markTriedStreamflixRef = useRef(markTriedStreamflix);
  markTriedStreamflixRef.current = markTriedStreamflix;
  const notifySelectedDubUnavailableRef = useRef(notifySelectedDubUnavailable);
  notifySelectedDubUnavailableRef.current = notifySelectedDubUnavailable;
  const pickUnavailableTitleRef = useRef(pickUnavailableTitle);
  pickUnavailableTitleRef.current = pickUnavailableTitle;

  useEffect(() => {
    if (!gateAuthorized) return;
    if (blockedByOfflineMode || playingDownloaded || privateVault || directPlayback) return;
    if (noSource || waitingForHost) return;
    // A pending handoff must resolve even though the previous stream is still
    // mounted on purpose (audit finding A3). Everything else — a committed
    // source on screen, a settled failure, a party guest — still waits.
    if (handoff.status !== 'pending' && (resolvedRef.current || source)) return;
    if (!activeServer.id) {
      if (serversLoaded) setNoSource(true);
      return;
    }
    if (!usingRestResolver) return;
    let cancelled = false;
    const effectController = new AbortController();
    const providerTag = usingFlixquest ? '[FlixQuest]' : '[Streamflix]';
    const currentServer = activeServerRef.current;
    const currentItem = itemRef.current;
    const run = async () => {
      beginResolutionChain();
      if (totalDeadlineExceededNow()) {
        stopForTotalDeadline(currentServer.name);
        return;
      }
      // Capture the epoch at the start of this attempt so finish() can reject
      // results from a stale attempt (started by a previous effect run).
      const attemptEpoch = resolutionAttemptEpochRef.current + 1;
      resolutionAttemptEpochRef.current = attemptEpoch;
      let attemptStartedAt = Date.now();
      const absoluteEpisode =
        computeAbsoluteEpisode(seasonEpisodeCounts, season, episode) ??
        (season === initialSeason && episode === initialEpisode
          ? routeAbsoluteEpisode
          : undefined) ??
        absoluteEpisodeRescue;
      const selectionRemainingMs = () =>
        remainingSelectionBudgetMs(attemptStartedAt, Date.now());
      // No mutex is held during resolution: finish() is gated by the epoch
      // check above plus resolvedRef, so a resolved candidate can commit.

      // Bounded wait for the IMDb enrichment the listing call can use. The
      // lookup settles itself at IMDB_LOOKUP_BUDGET_MS, so a black-holed TMDB
      // delays the first listing by at most that budget and a healthy one
      // usually supplies the id first. Awaiting the promise (rather than adding
      // `imdbSettled` to the effect deps) means a late answer cannot cancel
      // the listing already in flight.
      if (
        imdbReadyPromiseRef.current &&
        !imdbSettledRef.current
      ) {
        await imdbReadyPromiseRef.current;
        if (cancelled || resolvedRef.current) return;
      }
      const listOnce = (budgetMs: number) =>
        withinBudget(
          (signal) =>
            usingFlixquest
              ? FlixQuestService.listSources(
                  {
                    providerId:
                      currentServer.scraperProviderId ||
                      currentServer.id.replace(FLIXQUEST_SERVER_PREFIX, ''),
                    tmdbId: currentItem.id,
                    mediaType: type,
                    season,
                    episode,
                    content: currentServer.scraperContent,
                  },
                  signal,
                )
              : StreamflixService.listSources(
                  {
                    tmdbId: currentItem.id,
                    mediaType: type,
                    season,
                    episode,
                    title: getTitle(currentItem),
                    year,
                    imdbId: imdbIdForListingRef.current,
                    isAnime,
                    absoluteEpisode,
                  },
                  signal,
                ),
          budgetMs,
          effectController.signal,
        );
      const targetKey = `${currentServer.id}:${currentItem.id}:${type}:${season ?? ''}:${episode ?? ''}`;
      const sharedKey = resolvedSourceCacheKey({
        serverId: currentServer.id,
        itemId: currentItem.id,
        type,
        season,
        episode,
        isAnime,
      });
      try {
        markPlayback('listing_start');
        // In-mount listing first (failover/source switch), then the
        // cross-mount cache. A copy, so in-mount merges into
        // `listedCacheRef` can never mutate the shared entry.
        const cachedList =
          listedCacheRef.current?.key === targetKey
            ? listedCacheRef.current.sources
            : (sharedListingCache.get(sharedKey)?.slice() ?? null);
        // Bounded end to end, and bounded *early* too: the listing gets one
        // short first attempt (`FIRST_CONTACT_BUDGET_MS`) so a host that never
        // connects stops costing the whole window, then the screen's full
        // patience if that attempt is what ran out. A listing that answered with
        // an error — any error that is not our own deadline — is failed over at
        // the server level exactly as before, because asking again returns the
        // same answer. Reuse cached candidates on source failover so we don't
        // re-fetch the listing from scratch.
        let listed: Awaited<ReturnType<typeof listOnce>>;
        if (cachedList) {
          listed = cachedList;
        } else {
          try {
            listed = await listOnce(budgetForAttempt(0, LIST_SOURCES_BUDGET_MS));
          } catch (error) {
            if (cancelled || resolvedRef.current) return;
            if (!isBudgetFailure(error)) throw error;
            // eslint-disable-next-line no-console
            console.log(providerTag, 'player: listing missed the first-contact deadline');
            listed = await listOnce(budgetForAttempt(1, LIST_SOURCES_BUDGET_MS));
          }
        }
        if (cancelled || resolvedRef.current) return;
        // Anime guarantee: listing (5s + 12s retry, movie listers awaited)
        // must not consume the candidate window — Tooniboy extraction gets
        // the full selection deadline from listing completion.
        if (isAnime) attemptStartedAt = Date.now();
        recordAttempt({
          server: currentServer.name,
          outcome: 'listed',
          detail: `${listed.length} candidates`,
        });
        markPlayback('listing_done');
        listedCacheRef.current = { key: targetKey, sources: listed };
        // Populate the cross-mount cache only from a fresh, non-empty
        // listing: re-setting a cached list would keep extending its TTL,
        // and an empty listing must never be replayed.
        if (!cachedList && listed.length > 0) {
          sharedListingCache.set(sharedKey, listed.slice());
        }
        // Deterministic best-first order, from `rankSources`: same candidates
        // always produce the same order, whatever order the host returned them
        // in. The stored list *is* the ranked list, so in-player failover and the
        // source picker walk candidates in the same order the resolver does.
        const ranked = rankSources(listed, {
          platform: Platform.OS,
          isAnime: isAnime === true,
          preferredAudioLanguages: buildPreferredAudioOrder(
            wantedAudioLanguageRef.current,
          ),
          // Language-proven only. The active source is NOT injected:
          // playing a claim does not prove it.
          verifiedSourceIds: [...languageProvenDubIdsRef.current],
          aliveSourceIds: [...verifiedDubIds],
          // What last played this series gets a bounded boost; explicit
          // picks are ordered ahead of ranking below, and the boost is
          // sized under the language tiers.
          lastSuccessful: getTitleSourceMemory(
            sourceMemoryRef.current,
            currentItem.media_type,
            currentItem.id,
          ),
          // Per-device health: dead-on-this-network extractors sink
          // out of wave 1; circuit-open ones (-250) go last.
          healthPointsBySourceId: Object.fromEntries(
            listed.map((c) => [
              c.id,
              healthPointsForCandidate(
                sourceHealthRef.current,
                c.extractor,
                c.uri,
              ),
            ]),
          ),
        });
        setSourceRanking(ranked);
        markPlayback('ranking_done');
        const ordered = ranked.map((entry) => entry.source);
        setStreamflixSources(ordered);
        if (ordered.length > 0) {
          listedHadSourcesRef.current = true;
          markPlayback('first_candidate');
        }
        if (!listed.length) {
          sharedListingCache.invalidate(sharedKey);
          onScrapeErrorRef.current();
          return;
        }
        // An explicit user pick wins outright — ranking never overrides a choice
        // the user actually made. Without one, the top-ranked candidate leads;
        // with Smart Play off, that one candidate is the whole attempt.
        const picked = preferredStreamflixSourceId
          ? ordered.find((s) => s.id === preferredStreamflixSourceId)
          : undefined;
        if (preferredStreamflixSourceId && !picked) {
          // The explicitly selected dub vanished from the listing; don't
          // silently pretend the top-ranked stream was the user's pick.
          explicitDubAttemptRef.current = null;
          notifySelectedDubUnavailableRef.current(
            'That dub is no longer listed. Using the best available stream.',
          );
        }
        const pickedLang = picked?.language?.trim().toLowerCase();
        const restAfterPicked = picked
          ? ordered.filter((s) => s.id !== picked.id)
          : ordered;
        const orderedWithLangFallback =
          picked && pickedLang
            ? [
                picked,
                ...restAfterPicked.filter(
                  (s) => s.language?.trim().toLowerCase() === pickedLang,
                ),
                ...restAfterPicked.filter(
                  (s) => s.language?.trim().toLowerCase() !== pickedLang,
                ),
              ]
            : picked
              ? [picked, ...restAfterPicked]
              : ordered;
        const lead = picked ?? ordered[0];
        const attempted = !smartPlayEnabled
          ? lead
            ? [lead]
            : []
          : orderedWithLangFallback;
        // Then the failover bookkeeping, unchanged: a candidate that already
        // yielded nothing for this target does not get a second turn.
        const order = interleaveExtractorWaves(
          dedupeCandidates(
            capCatalogCandidates(
              attempted.filter((s) => !triedStreamflixIdsRef.current.has(s.id)),
              picked?.id,
            ),
            picked?.id,
          ),
          2,
          CANDIDATE_CONCURRENCY,
          picked?.id,
        );
        const rankIndexOf = new Map(order.map((c, i) => [c.id, i]));
        // Parallel hedge (Batch 11B): if no proven candidate mounts
        // within the grace after listing, race the WebView servers
        // alongside extraction instead of after it burns ~13s dead
        // (QA115). Immediate when every listed extractor is
        // circuit-broken on an anime/movie. An explicit user pick is
        // never hedged against.
        if (
          !usingFlixquest &&
          smartPlayEnabled &&
          !scraperDebugEnabled &&
          !preferredStreamflixSourceId &&
          order.length > 0
        ) {
          const hedgeDelay = webviewHedgeDelayMs({
            circuitBroken: extractorsCircuitBroken(order, (extractor) =>
              StreamflixService.isExtractorUnavailable(
                extractor as StreamflixSource['extractor'],
              ),
            ),
            isAnime: isAnime === true,
            mediaType: type,
          });
          if (hedgeTimerRef.current) clearTimeout(hedgeTimerRef.current);
          hedgeTimerRef.current = setTimeout(() => {
            hedgeTimerRef.current = null;
            if (cancelled || resolvedRef.current || sourceRef.current) return;
            recordAttempt({
              server: currentServer.name,
              outcome: 'webview-hedge-start',
              detail: `after-listing-${hedgeDelay}ms`,
            });
            startWebviewRaceRef.current('hedge');
          }, hedgeDelay);
        }
        const probeStatusById = new Map<
          string,
          'ok' | 'uncertain' | 'dead' | 'timeout'
        >();
        // Best-ranked probe-dead resolved candidate (extractor/FlixQuest),
        // mounted unverified only after everything else is exhausted.
        let fallbackDead: StreamflixSource | null = null;
        const retainDead = (candidateId: string, resolved: StreamflixSource) => {
          if (
            !fallbackDead ||
            (rankIndexOf.get(candidateId) ?? 999) <
              (rankIndexOf.get(fallbackDead.id) ?? 999)
          ) {
            fallbackDead = resolved;
          }
        };
        /**
         * Keep proven backups from a finished race for stall/startup
         * failover. Their resolved URIs are merged into the source
         * list + listing cache (same merge playResolvedSource does
         * for the winner) so failover can select them by id through
         * the existing path and re-probe quickly instead of
         * re-extracting a stub.
         */
        const storeProvenBackups = (
          backups: readonly { value: StreamflixSource }[],
        ) => {
          const sources = backups
            .map((b) => b.value)
            .filter((v) => Boolean(v.uri));
          if (!sources.length) return;
          const merge = (prev: StreamflixSource[]) => {
            if (!prev.length) return prev;
            const byId = new Map(prev.map((x) => [x.id, x]));
            for (const v of sources) {
              byId.set(v.id, { ...(byId.get(v.id) ?? {}), ...v });
            }
            return Array.from(byId.values());
          };
          setStreamflixSources(merge);
          if (listedCacheRef.current?.key === targetKey) {
            listedCacheRef.current = {
              ...listedCacheRef.current,
              sources: merge(listedCacheRef.current.sources),
            };
          }
          provenBackupsRef.current = { key: targetKey, sources };
          setProvenBackupTargetKey(targetKey);
          debugResolution('backups-stored', { count: sources.length });
        };
        /**
         * One candidate's turn. `'retry'` means only our own first-contact
         * deadline stopped it, so it is a candidate worth the patient budget.
         */
        const tryCandidate = async (
          candidate: StreamflixSource,
          budgetMs: number,
          patient: boolean,
          signal?: AbortSignal,
        ): Promise<'stop' | 'retry' | 'next'> => {
          if (cancelled || resolvedRef.current) return 'stop';
          setTryingStreamflixSource({ id: candidate.id, name: candidate.name });
          let resolved: StreamflixSource | null;
          let extractReason: string | null = null;
          let extractHttpStatus: number | null = null;
          const extractStartedAt = Date.now();
          try {
            if (usingFlixquest) {
              resolved = candidate;
            } else {
              const outcome = await withinBudget(
                (budgetSignal) =>
                  StreamflixService.resolveSourceWithReason(
                    candidate,
                    budgetSignal,
                    imdbIdForListingRef.current,
                  ),
                Math.max(1, Math.min(budgetMs, selectionRemainingMs())),
                signal ?? effectController.signal,
              );
              resolved = outcome.source;
              extractReason = outcome.reason;
              extractHttpStatus = outcome.httpStatus;
            }
          } catch (error) {
            if (cancelled || resolvedRef.current) return 'stop';
            // Anything other than running out of budget keeps failing over at
            // the server level, exactly as before.
            if (!isBudgetFailure(error)) throw error;
            if (!patient) return 'retry';
            // One wedged host must not end the whole attempt: skip it and give
            // the next candidate its turn. The name is recorded for the developer
            // rail only — no user-facing copy repeats a provider name.
            // eslint-disable-next-line no-console
            console.log(
              providerTag,
              'player: budget exceeded by',
              candidate.name,
            );
            setLastFailure({ label: candidate.name, reason: 'timed_out' });
            // A budget timeout is not evidence the extractor is dead —
            // recording it as a hard failure fed the breaker, which then
            // escalated busy-but-working sources into multi-day bans
            // ("some titles play, some don't"). A `miss` dips the EWMA
            // without arming the breaker.
            noteSourceHealthRef.current(candidate.extractor, 'miss');
            markTriedStreamflixRef.current(candidate.id);
            return 'next';
          }
          if (cancelled || resolvedRef.current) return 'stop';
          if (resolved?.uri) {
            // Probe primary then alternates (e.g. Tooniboy Ruby -> Vidmoly):
            // a probe-dead primary falls through to its sibling instead of
            // discarding the whole extraction.
            for (const variant of StreamflixService.flattenAlternates([
              resolved,
            ])) {
              const probeStartedAt = Date.now();
              const probe = await StreamflixService.probeStreamUrl(
                variant.uri,
                mergePlaybackHeaders(
                  playbackHeadersFor(currentServer),
                  variant.headers,
                ),
                effectController.signal,
              ).catch(() => ({
                status: 'uncertain' as const,
                stage: 'master' as const,
                httpStatus: null,
                host: null,
                contentType: null,
                container: null,
              }));
              rememberProbeHint(variant, probe);
              recordAttempt({
                server: currentServer.name,
                extractor: variant.extractor,
                sourceName: variant.name,
                uri: variant.uri,
                host: probe.host,
                probeStatus: probe.status,
                probeStage: probe.stage,
                httpStatus: probe.httpStatus,
                ...formatDiagnosticsFor(variant, probe),
                outcome: probe.status === 'dead' ? 'probe-dead' : 'mount',
                durationMs: Date.now() - probeStartedAt,
              });
              if (cancelled || resolvedRef.current) return 'stop';
              if (probe.status === 'dead') {
                noteSourceHealthRef.current(variant.extractor, 'hard-failure', {
                  host: probe.host,
                });
                retainDead(candidate.id, variant);
                continue;
              }
              noteSourceHealthRef.current(variant.extractor, 'success', {
                host: probe.host,
                durationMs: Date.now() - probeStartedAt,
              });
              setTryingStreamflixSource(null);
              playResolvedSourceRef.current(variant, attemptEpoch);
              return 'stop';
            }
            markTriedStreamflixRef.current(candidate.id);
            return 'next';
          }
          recordAttempt({
            server: currentServer.name,
            extractor: candidate.extractor,
            sourceName: candidate.name,
            outcome: 'extract-miss',
            detail: extractReason ?? undefined,
            httpStatus: extractHttpStatus,
            durationMs: Date.now() - extractStartedAt,
          });
          noteSourceHealthRef.current(
            candidate.extractor,
            extractHttpStatus != null && extractHttpStatus >= 500
              ? 'hard-failure'
              : 'miss',
            { durationMs: Date.now() - extractStartedAt },
          );
          markTriedStreamflixRef.current(candidate.id);
          return 'next';
        };

        // Fast first: probe/extract candidates in ranked concurrent batches so
        // dead or hanging CDNs fail together instead of blocking one-by-one.
        const owedAPatientTurn: StreamflixSource[] = [];
        const timedOutExtractors = new Set<string>();
        const preferredAudioOrder = buildPreferredAudioOrder(
          wantedAudioLanguageRef.current,
        );
        const primaryPreferredLanguage = preferredAudioOrder[0];
        const preferPrimaryAudio =
          Boolean(primaryPreferredLanguage) &&
          primaryPreferredLanguage !== 'en';
        let cursor = 0;
        markPlayback('resolution_start');

        while (cursor < order.length) {
          if (cancelled || resolvedRef.current) return;
          if (totalDeadlineExceededNow()) break;
          if (selectionDeadlineExceeded(attemptStartedAt, Date.now())) {
            // Bounded selection: stop probing, fall through to the best
            // unverified direct fallback or server failover below.
            break;
          }
          const current = order[cursor];

          // A user who wants a non-English language (per-title memory or
          // global Hindi, Tamil…) wants that audio, not just any stream
          // that starts fastest. Claim-only candidates earn no ranking
          // bonus, but they DO earn the patient budget: extraction on a
          // multi-hop Hindi provider (Tooniboy: search → episode → Ruby →
          // /dl → master playlist) routinely takes longer than the 5s
          // first-contact probe, wherever in the order it sits. The
          // selection deadline still caps the total.
          if (
            preferPrimaryAudio &&
            !current.uri &&
            // Catalog stubs claim Hindi but are multi-hop fallback only:
            // giving each a sequential patient budget here was the qa-2
            // regression (14 stubs × 12s before any fast source tried).
            !isCatalogExtractor(current.extractor) &&
            normalizeLanguageTag(current.language) ===
              primaryPreferredLanguage &&
            !timedOutExtractors.has(current.extractor) &&
            !StreamflixService.isExtractorUnavailable(current.extractor)
          ) {
            const outcome = await tryCandidate(
              current,
              budgetForExtractor(current.extractor, 1, RESOLVE_CANDIDATE_BUDGET_MS),
              true,
            );
            if (outcome === 'stop') return;
            cursor += 1;
            continue;
          }

          if (current.uri) {
            if (
              usingFlixquest ||
              (preferredStreamflixSourceId === current.id &&
                Boolean(explicitDubAttemptRef.current))
            ) {
              const outcome = await tryCandidate(
                current,
                // Multi-hop extractors (Tooniboy) get their patient budget
                // on the first attempt; everyone else keeps first-contact.
                budgetForExtractor(
                  current.extractor,
                  0,
                  RESOLVE_CANDIDATE_BUDGET_MS,
                ),
                false,
              );
              if (outcome === 'stop') return;
              // The user's explicit pick (a quality sibling or dub) has a
              // ready URI but failed to extract — say so instead of quietly
              // substituting another candidate downstream.
              if (
                !usingFlixquest &&
                preferredStreamflixSourceId === current.id &&
                explicitDubAttemptRef.current
              ) {
                notifySelectedDubUnavailableRef.current(
                  smartPlayEnabled
                    ? 'Trying another working stream.'
                    : 'No alternative stream is available.',
                  pickUnavailableTitleRef.current(picked),
                );
              }
              cursor += 1;
              continue;
            }
            const batch: StreamflixSource[] = [];
            let end = cursor;
            // Per-host concurrency cap: stop the wave at the cap
            // rather than skipping — the capped candidate leads the
            // next wave, order preserved, nothing dropped.
            const waveHostCounts = new Map<string, number>();
            while (
              end < order.length &&
              batch.length < CANDIDATE_CONCURRENCY &&
              Boolean(order[end].uri)
            ) {
              const host = hostKeyOfUri(order[end].uri);
              if (
                host &&
                (waveHostCounts.get(host) ?? 0) >= PER_HOST_CONCURRENCY
              ) {
                break;
              }
              if (host) waveHostCounts.set(host, (waveHostCounts.get(host) ?? 0) + 1);
              batch.push(order[end]);
              end += 1;
            }
            setTryingStreamflixSource({ id: batch[0].id, name: batch[0].name });
            const deadDirectIds = new Set<string>();
            const race = await raceCandidateBatch<
              StreamflixSource,
              StreamflixSource
            >(
              batch,
              async (candidate, batchSignal) => {
                const probeStartedAt = Date.now();
                const probe = await StreamflixService.probeStreamUrl(
                  candidate.uri,
                  candidate.headers,
                  batchSignal,
                );
                markPlayback('probe_done');
                probeStatusById.set(candidate.id, probe.status);
                rememberProbeHint(candidate, probe);
                recordAttempt({
                  server: currentServer.name,
                  extractor: candidate.extractor,
                  sourceName: candidate.name,
                  uri: candidate.uri,
                  host: probe.host,
                  probeStatus: probe.status,
                  probeStage: probe.stage,
                  httpStatus: probe.httpStatus,
                  ...formatDiagnosticsFor(candidate, probe),
                  outcome: probe.status === 'ok' ? 'mount' : 'probe',
                  durationMs: Date.now() - probeStartedAt,
                });
                if (probe.status === 'ok') {
                  noteSourceHealthRef.current(candidate.extractor, 'success', {
                    host: probe.host,
                    durationMs: Date.now() - probeStartedAt,
                  });
                  return { status: 'ok', value: candidate };
                }
                if (probe.status === 'dead') {
                  deadDirectIds.add(candidate.id);
                  noteSourceHealthRef.current(
                    candidate.extractor,
                    'hard-failure',
                    { host: probe.host },
                  );
                }
                return { status: 'miss' };
              },
              {
                parentSignal: effectController.signal,
                // Winner mounts via onWinner immediately; losers keep
                // probing briefly for proven backups, then abort.
                backupCount: RACE_BACKUP_COUNT,
                onWinner: (winner) => {
                  if (cancelled) return;
                  setTryingStreamflixSource(null);
                  playResolvedSourceRef.current(winner.value, attemptEpoch);
                },
              },
            );
            if (!cancelled) {
              if (race.backups.length) storeProvenBackups(race.backups);
              // Winner already mounted via onWinner: still mark the
              // probe-dead misses tried so failover skips them.
              for (const miss of race.misses) {
                if (deadDirectIds.has(miss.id)) {
                  markTriedStreamflixRef.current(miss.id);
                }
              }
            }
            if (cancelled || resolvedRef.current) return;
            if (race.winner?.value.uri) {
              for (const miss of race.misses) {
                if (deadDirectIds.has(miss.id)) {
                  markTriedStreamflixRef.current(miss.id);
                }
              }
              setTryingStreamflixSource(null);
              playResolvedSourceRef.current(race.winner.value, attemptEpoch);
              const outcome = 'stop';
              if (outcome === 'stop') return;
            }
            for (const miss of race.misses) {
              if (deadDirectIds.has(miss.id)) {
                markTriedStreamflixRef.current(miss.id);
              }
            }
            cursor = end;
            continue;
          }

          if (
            timedOutExtractors.has(current.extractor) ||
            StreamflixService.isExtractorUnavailable(current.extractor)
          ) {
            // Was silent: diagnostics showed candidates vanishing with no
            // attempt line. Name the skip and why.
            recordAttempt({
              server: currentServer.name,
              extractor: current.extractor,
              sourceName: current.name,
              outcome: 'skipped_unavailable',
              detail: timedOutExtractors.has(current.extractor)
                ? 'extractor_timed_out'
                : 'extractor_unavailable',
            });
            markTriedStreamflixRef.current(current.id);
            cursor += 1;
            continue;
          }

          const pickedLangNorm = normalizeLanguageTag(pickedLang);
          const matchesPickedLang = (s: StreamflixSource) => {
            if (!pickedLangNorm) return false;
            if (normalizeLanguageTag(s.language) === pickedLangNorm) return true;
            if (s.provenLanguageCodes?.some((c) => normalizeLanguageTag(c) === pickedLangNorm)) return true;
            return Boolean(s.dubOptions?.some((o) => normalizeLanguageTag(o.languageCode) === pickedLangNorm));
          };
          const isExplicitTarget = preferredStreamflixSourceId === current.id;
          const isRequestedOrSameLangDub =
            Boolean(explicitDubAttemptRef.current) &&
            (isExplicitTarget ||
              (!isCatalogExtractor(current.extractor) && matchesPickedLang(current)));

          if (isRequestedOrSameLangDub) {
            const outcome = await tryCandidate(
              current,
              budgetForExtractor(
                current.extractor,
                1,
                RESOLVE_CANDIDATE_BUDGET_MS,
                isExplicitTarget,
              ),
              true,
            );
            if (outcome === 'stop') return;
            const hasMoreSameLang =
              Boolean(pickedLangNorm) &&
              order.slice(cursor + 1).some(matchesPickedLang);
            if (explicitDubAttemptRef.current && !hasMoreSameLang) {
              explicitDubAttemptRef.current = null;
              notifySelectedDubUnavailableRef.current(
                smartPlayEnabled
                  ? 'Trying another working stream.'
                  : 'No alternative stream is available.',
                pickUnavailableTitleRef.current(picked),
              );
            }
            cursor += 1;
            continue;
          }

          const batch: StreamflixSource[] = [];
          let end = cursor;
          // Batch 11A wave cap: at most 2 candidates per extractor in
          // one racing wave (order is already interleaved, so the cap
          // boundary is where the next wave starts).
          const waveExtractorCounts = new Map<string, number>();
          while (
            end < order.length &&
            batch.length < CANDIDATE_CONCURRENCY &&
            !order[end].uri &&
            !timedOutExtractors.has(order[end].extractor) &&
            !StreamflixService.isExtractorUnavailable(order[end].extractor) &&
            (waveExtractorCounts.get(order[end].extractor) ?? 0) < 2
          ) {
            waveExtractorCounts.set(
              order[end].extractor,
              (waveExtractorCounts.get(order[end].extractor) ?? 0) + 1,
            );
            batch.push(order[end]);
            end += 1;
          }
          if (batch.length === 0) {
            cursor = Math.max(end, cursor + 1);
            continue;
          }

          setTryingStreamflixSource({ id: batch[0].id, name: batch[0].name });
          const race = await raceCandidateBatch<
            StreamflixSource,
            StreamflixSource
          >(
            batch,
            async (
              candidate,
              batchSignal,
            ): Promise<BatchCandidateOutcome<StreamflixSource>> => {
              const extractStartedAt = Date.now();
              try {
                const outcome = await withinBudget(
                  (budgetSignal) =>
                    StreamflixService.resolveSourceWithReason(
                      candidate,
                      budgetSignal,
                      imdbIdForListingRef.current,
                    ),
                  Math.max(
                    1,
                    Math.min(
                      // Tooniboy's search-to-episode-to-embed-to-master chain
                      // cannot finish inside the 5s first-contact budget;
                      // give it the patient budget up front instead of
                      // timing it out and re-running the whole chain on the
                      // patient turn. The 25s selection deadline still caps
                      // this via `selectionRemainingMs()`.
                      budgetForExtractor(
                        candidate.extractor,
                        0,
                        RESOLVE_CANDIDATE_BUDGET_MS,
                      ),
                      selectionRemainingMs(),
                    ),
                  ),
                  batchSignal,
                );
                const resolved = outcome.source;
                if (!resolved?.uri) {
                  recordAttempt({
                    server: currentServer.name,
                    extractor: candidate.extractor,
                    sourceName: candidate.name,
                    outcome: 'extract-miss',
                    detail: outcome.reason ?? undefined,
                    httpStatus: outcome.httpStatus,
                    durationMs: Math.max(0, Date.now() - extractStartedAt),
                  });
                  noteSourceHealthRef.current(
                    candidate.extractor,
                    outcome.httpStatus != null && outcome.httpStatus >= 500
                      ? 'hard-failure'
                      : 'miss',
                    { durationMs: Math.max(0, Date.now() - extractStartedAt) },
                  );
                  debugResolution('extract', {
                    extractor: candidate.extractor,
                    outcome: outcome.reason ?? 'miss',
                    httpStatus: outcome.httpStatus,
                    durationMs: Math.max(0, Date.now() - extractStartedAt),
                  });
                  return { status: 'miss' };
                }
                for (const variant of StreamflixService.flattenAlternates([
                  resolved,
                ])) {
                  const probeStartedAt = Date.now();
                  const probe = await StreamflixService.probeStreamUrl(
                    variant.uri,
                    mergePlaybackHeaders(
                      playbackHeadersFor(currentServer),
                      variant.headers,
                    ),
                    batchSignal,
                  ).catch(() => ({
                    status: 'uncertain' as const,
                    stage: 'master' as const,
                    httpStatus: null,
                    host: null,
                    contentType: null,
                    container: null,
                  }));
                  rememberProbeHint(variant, probe);
                  recordAttempt({
                    server: currentServer.name,
                    extractor: variant.extractor,
                    sourceName: variant.name,
                    uri: variant.uri,
                    host: probe.host,
                    probeStatus: probe.status,
                    probeStage: probe.stage,
                    httpStatus: probe.httpStatus,
                    ...formatDiagnosticsFor(variant, probe),
                    outcome: probe.status === 'dead' ? 'probe-dead' : 'mount',
                    durationMs: Date.now() - probeStartedAt,
                  });
                  if (probe.status !== 'dead') {
                    noteSourceHealthRef.current(variant.extractor, 'success', {
                      host: probe.host,
                      durationMs: Math.max(0, Date.now() - extractStartedAt),
                    });
                    debugResolution('extract', {
                      extractor: variant.extractor,
                      host: probe.host,
                      outcome: probe.status,
                      durationMs: Math.max(0, Date.now() - extractStartedAt),
                    });
                    return { status: 'ok', value: variant };
                  }
                  noteSourceHealthRef.current(
                    variant.extractor,
                    'hard-failure',
                    { host: probe.host },
                  );
                  retainDead(candidate.id, variant);
                }
                return { status: 'miss' };
              } catch (error) {
                if (isBudgetFailure(error)) {
                  // Budget timeout, not a dead host — see the sequential
                  // path above; `hard-failure` here escalated slow-but-
                  // working extractors into day-scale breaker bans.
                  noteSourceHealthRef.current(
                    candidate.extractor,
                    'miss',
                    { durationMs: Math.max(0, Date.now() - extractStartedAt) },
                  );
                  return { status: 'retry' };
                }
                return {
                  status: 'error',
                  error:
                    error instanceof Error ? error : new Error(String(error)),
                };
              }
            },
            {
              parentSignal: effectController.signal,
              backupCount: RACE_BACKUP_COUNT,
              onWinner: (winner) => {
                if (cancelled) return;
                setTryingStreamflixSource(null);
                playResolvedSourceRef.current(winner.value, attemptEpoch);
              },
            },
          );
          if (!cancelled) {
            if (race.backups.length) storeProvenBackups(race.backups);
            if (race.winner) {
              for (const miss of race.misses) {
                markTriedStreamflixRef.current(miss.id);
              }
            }
          }
          if (cancelled || resolvedRef.current) return;
          if (race.winner?.value.uri) {
            setTryingStreamflixSource(null);
            playResolvedSourceRef.current(race.winner.value, attemptEpoch);
            const outcome = 'stop';
            if (outcome === 'stop') return;
          }

          for (const miss of race.misses) {
            markTriedStreamflixRef.current(miss.id);
          }

          const batchCountByExtractor = new Map<string, number>();
          for (const itemInBatch of batch) {
            batchCountByExtractor.set(
              itemInBatch.extractor,
              (batchCountByExtractor.get(itemInBatch.extractor) ?? 0) + 1,
            );
          }
          const retryCountByExtractor = new Map<string, number>();
          for (const retryItem of race.retries) {
            retryCountByExtractor.set(
              retryItem.extractor,
              (retryCountByExtractor.get(retryItem.extractor) ?? 0) + 1,
            );
          }
          for (const [extractor, count] of batchCountByExtractor) {
            if (
              StreamflixService.isExtractorUnavailable(
                extractor as StreamflixSource['extractor'],
              ) ||
              (count >= 2 && retryCountByExtractor.get(extractor) === count)
            ) {
              timedOutExtractors.add(extractor);
            }
          }
          for (const retryItem of race.retries) {
            // Catalog fallback wave never earns a patient second turn.
            if (
              !timedOutExtractors.has(retryItem.extractor) &&
              !isCatalogExtractor(retryItem.extractor)
            ) {
              owedAPatientTurn.push(retryItem);
            }
          }
          if (
            race.error &&
            race.misses.length === 0 &&
            race.retries.length === 0
          ) {
            throw race.error;
          }
          cursor = end;
        }

        // Then patient, for the best-ranked candidate our own deadline cut off.
        // One, because "alive but slow" is a single cold host; giving every
        // timed-out candidate its old 60s would rebuild the wall this shortens.
        for (const candidate of selectionDeadlineExceeded(
          attemptStartedAt,
          Date.now(),
        ) || totalDeadlineExceededNow()
          ? []
          : owedAPatientTurn.slice(0, PATIENT_RETRY_CANDIDATES)) {
          const outcome = await tryCandidate(
            candidate,
            budgetForExtractor(candidate.extractor, 1, RESOLVE_CANDIDATE_BUDGET_MS),
            true,
          );
          if (outcome === 'stop') return;
        }
        const directFallback = selectProbeFallback(
          order.filter((c) => Boolean(c.uri)),
          (c) => probeStatusById.get(c.id),
        );
        const directStatus = directFallback
          ? probeStatusById.get(directFallback.id)
          : undefined;
        // Uncertain/timeout direct beats dead; among dead candidates the
        // best-ranked (direct or extractor-resolved) mounts unverified
        // before server failover — probe-dead can be a false verdict.
        const chosenFallback =
          directFallback && directStatus !== 'dead'
            ? directFallback
            : ([directFallback, fallbackDead].filter(
                (x): x is StreamflixSource => x != null,
              ).sort(
                (a, b) =>
                  (rankIndexOf.get(a.id) ?? 999) -
                  (rankIndexOf.get(b.id) ?? 999),
              )[0] ?? null);
        if (
          chosenFallback &&
          !cancelled &&
          !resolvedRef.current &&
          !totalDeadlineExceededNow()
        ) {
          recordAttempt({
            server: currentServer.name,
            extractor: chosenFallback.extractor,
            sourceName: chosenFallback.name,
            uri: chosenFallback.uri,
            probeStatus: directStatus ?? 'dead',
            ...formatDiagnosticsFor(chosenFallback),
            outcome: 'fallback-mount-unverified',
          });
          if (explicitDubAttemptRef.current) {
            explicitDubAttemptRef.current = null;
            notifySelectedDubUnavailableRef.current(
              'The selected stream could not be verified. Trying a fallback stream.',
              pickUnavailableTitleRef.current(picked),
            );
          }
          setTryingStreamflixSource(null);
          playResolvedSourceRef.current(chosenFallback, attemptEpoch);
          return;
        }

        if (explicitDubAttemptRef.current && !cancelled && !resolvedRef.current) {
          explicitDubAttemptRef.current = null;
          notifySelectedDubUnavailableRef.current(
            smartPlayEnabled
              ? 'Trying another working stream.'
              : 'No alternative stream is available.',
            pickUnavailableTitleRef.current(picked),
          );
        }
        // Every candidate from this listing failed: do not replay the same
        // listing on the next mount. In-mount failover above already had
        // its chance via `listedCacheRef`, which this does not touch.
        sharedListingCache.invalidate(sharedKey);
        onScrapeErrorRef.current();
      } catch (error) {
        // eslint-disable-next-line no-console
        console.log(providerTag, 'player: error', friendlyScraperError(error));
        recordPlaybackError(error);
        if (isBudgetFailure(error)) {
          // The listing itself ran out of budget. Recorded without a label:
          // there is no single candidate to blame, and naming the provider here
          // is exactly what this screen must stop doing.
          setLastFailure({ label: null, reason: 'timed_out' });
        }
        // A real failure invalidates the cached listing; a cancellation
        // (user backed out mid-resolution) must not, or back-and-replay —
        // the exact case the cache exists for — would always re-list.
        if (!cancelled) sharedListingCache.invalidate(sharedKey);
        if (!cancelled && !resolvedRef.current) onScrapeErrorRef.current();
      }
    };
    void run();
    return () => {
      cancelled = true;
      effectController.abort();
      if (hedgeTimerRef.current) {
        clearTimeout(hedgeTimerRef.current);
        hedgeTimerRef.current = null;
      }
    };
  }, [
    gateAuthorized,
    blockedByOfflineMode,
    playingDownloaded,
    privateVault,
    directPlayback,
    source,
    noSource,
    waitingForHost,
    serversLoaded,
    smartPlayEnabled,
    usingRestResolver,
    usingFlixquest,
    activeServer.id,
    activeServer.scraperProviderId,
    item.id,
    type,
    season,
    episode,
    year,
    isAnime,
    // Deliberately not `imdbId` or mutable `activeServer`/`item` refs: an unrelated
    // background server refresh or late IMDb enrichment must not cancel the active attempt.
    preferredStreamflixSourceId,
    recordAttempt,
    rememberProbeHint,
    formatDiagnosticsFor,
    seasonEpisodeCounts,
    routeAbsoluteEpisode,
    initialSeason,
    initialEpisode,
    beginResolutionChain,
    totalDeadlineExceededNow,
    stopForTotalDeadline,
    scraperDebugEnabled,
    resolutionRetryNonce,
    sourceSwitchNonce,
  ]);

  const handleSelectStreamflixSource = useCallback(
    (
      id: string,
      resumeFromSeconds: number,
      opts?: { failover?: boolean; languageCode?: string },
    ) => {
      if (usingRestResolver && id === activeStreamflixSourceId && !opts?.languageCode) {
        return;
      }

      const requestedLang = opts?.languageCode
        ? normalizeAudioLanguageCode(opts.languageCode)
        : undefined;
      const isExplicitDub = !opts?.failover && Boolean(opts?.languageCode);

      const commitDubIntent = () => {
        if (isExplicitDub && requestedLang) {
          // Apply immediately for both source ranking and the remounted PlayerCore
          // before AudioSettingsProvider commits its async React state update.
          wantedAudioLanguageRef.current = requestedLang;
          setSessionAudioLanguage(requestedLang);
          if (!privateVault) {
            // Explicit dub pick remembers user INTENT for this title. It is
            // never displayed as proof the language is in the stream — the
            // drawer header/rows read evidence, not memory. Auto-played
            // untagged sources remember nothing (no write on that path).
            rememberTitleLanguage(item.media_type, item.id, requestedLang);
          }
        } else if (!opts?.failover && !opts?.languageCode) {
          setSessionAudioLanguage(null);
        }
      };

      const pool = usingRestResolver ? streamflixSources : fallbackDubSourcesRef.current;
      const candidate = pool.find((s) => s.id === id);

      const switchToSource = (fallbackOverride?: StreamflixSource[]) => {
        commitDubIntent();
        if (!opts?.failover) {
          resetResolutionChain();
          seekRecoveryRef.current = null;
          resetTriedStreamflix();
          const targetName = candidate?.name?.trim();
          setSwitchingSourceLabel(
            targetName ? `Switching to ${targetName}…` : 'Switching source…',
          );
          // Keep the currently playing stream out of an explicit dub switch's
          // fallback loop so a failed dub does not relaunch the exact same audio.
          if (isExplicitDub && activeStreamflixSourceId && activeStreamflixSourceId !== id) {
            markTriedStreamflix(activeStreamflixSourceId);
          }
          StreamflixService.resetTransientCaches();
          explicitDubAttemptRef.current = id;
        }
        if (!usingStreamflix && !usingFlixquest) {
          const streamflixServerId =
            servers.find(isStreamflixServer)?.id ?? STREAMFLIX_SERVER_ID;
          const dubTargetKey = `${streamflixServerId}:${item.id}:${type}:${season ?? ''}:${episode ?? ''}`;
          const fallbackPool = fallbackOverride ?? fallbackDubSourcesRef.current;
          if (fallbackPool.length > 0) {
            listedCacheRef.current = {
              key: dubTargetKey,
              sources: fallbackPool,
            };
            setStreamflixSources(fallbackPool);
          }
          setSessionServerId(streamflixServerId);
        }
        setPreferredStreamflixSourceId(id);
        setSourceSwitchNonce((n) => n + 1);
        resolvedRef.current = false;
        // Keep the current stream on screen until this source resolves (A3);
        // `playResolvedSource` then commits the replacement.
        const targetServerId = usingStreamflix || usingFlixquest
          ? activeServer.id
          : (servers.find(isStreamflixServer)?.id ?? STREAMFLIX_SERVER_ID);
        setNoSource(false);
        setEffectiveResumeFrom(resumeFromSeconds);
        setHandoff((prev) =>
          beginHandoff(prev, {
            serverId: targetServerId,
            reason: opts?.failover ? 'automatic_failover' : 'user_source_switch',
          }),
        );
      };

      const validateAndSwitch = () => {
        if (!candidate) {
          switchToSource();
          return;
        }
        if (dubValidationRef.current?.id === id) return;
        const langLabel = requestedLang ? getAudioLanguageLabel(requestedLang) : 'audio';
        setSwitchingSourceLabel(`Checking ${langLabel} dub…`);
        const token = dubValidationTokenRef.current + 1;
        dubValidationTokenRef.current = token;
        dubValidationRef.current = { id, token };
        void (async () => {
          try {
            const verified = await StreamflixService.probeLanguageDubs(
              [candidate],
              {
                imdbId: imdbIdForListingRef.current,
                forceProbe: true,
                timeoutMs: isCatalogExtractor(candidate.extractor)
                  ? 12_000
                  : 6500,
              },
            );
            if (dubValidationTokenRef.current !== token) return;
            for (const v of verified) probedDubIdsRef.current.add(v.id);
            const hit = verified.find((v) => v.id === id);
            const hasRequestedProven = Boolean(
              requestedLang && hit?.provenLanguageCodes?.includes(requestedLang),
            );
            const provenMissesRequested = Boolean(
              requestedLang &&
                hit?.provenLanguageCodes &&
                hit.provenLanguageCodes.length > 0 &&
                !hasRequestedProven,
            );
            // Refuse only on POSITIVE evidence: the probe answered for this
            // source and found it dead, or its own renditions contradict or
            // exclude the requested language. A probe that timed out /
            // rate-limited / never answered for this id is NOT evidence of
            // absence — switch anyway.
            if (
              hit &&
              (!hit.uri ||
                (hit.languageContradicted && !hasRequestedProven) ||
                provenMissesRequested)
            ) {
              setSwitchingSourceLabel(null);
              notifySelectedDubUnavailableRef.current('Kept the current audio.');
              return;
            }
            if (!hit) {
              notifySelectedDubUnavailableRef.current(
                'Could not verify the audio in time — switching anyway.',
                'Dub unverified',
              );
            }
            const byId = new Map(verified.map((v) => [v.id, v]));
            setVerifiedDubIds((prev) => {
              const next = new Set(prev);
              for (const v of verified) next.add(v.id);
              return next;
            });
            setLanguageProvenDubIds((prev) => {
              const next = new Set(prev);
              for (const v of verified) {
                if (v.languageProven) next.add(v.id);
              }
              return next;
            });
            const merge = (prev: StreamflixSource[]) =>
              prev.map((s) => {
                const checked = byId.get(s.id);
                return checked ? { ...s, ...checked } : s;
              });
            if (usingRestResolver) {
              setStreamflixSources(merge);
              if (listedCacheRef.current) {
                listedCacheRef.current = {
                  ...listedCacheRef.current,
                  sources: merge(listedCacheRef.current.sources),
                };
              }
              dubValidationRef.current = null;
              switchToSource();
            } else {
              const mergedFallback = merge(fallbackDubSourcesRef.current);
              setFallbackDubSources(mergedFallback);
              dubValidationRef.current = null;
              switchToSource(mergedFallback);
            }
          } catch {
            if (dubValidationTokenRef.current === token) {
              // The probe itself failed (network, timeout, rate limit). That
              // is not evidence the dub is absent — the user explicitly asked
              // for this source, so honour the pick instead of blocking it
              // behind a red toast.
              notifySelectedDubUnavailableRef.current(
                'Could not verify the audio in time — switching anyway.',
                'Dub unverified',
              );
              switchToSource();
            }
          } finally {
            if (dubValidationRef.current?.token === token) {
              dubValidationRef.current = null;
            }
          }
        })();
      };

      if (isExplicitDub && candidate && !verifiedDubIds.has(id)) {
        // Validate the announced dub before unmounting the current playback:
        // a dead or unverified entry must not turn into a full-screen loader
        // followed by a stream that cannot deliver the promised language.
        validateAndSwitch();
        return;
      }
      if (
        isExplicitDub &&
        candidate &&
        !probedDubIdsRef.current.has(id) &&
        !languageProvenDubIds.has(id)
      ) {
        validateAndSwitch();
        return;
      }

      switchToSource();
    },
    [
      usingRestResolver,
      usingStreamflix,
      usingFlixquest,
      activeStreamflixSourceId,
      resetTriedStreamflix,
      markTriedStreamflix,
      servers,
      item.id,
      type,
      season,
      episode,
      streamflixSources,
      verifiedDubIds,
      languageProvenDubIds,
      privateVault,
      rememberTitleLanguage,
      item.media_type,
      resetResolutionChain,
    ],
  );

  // Discover and verify available audio dubs in the background once playback is
  // running — including when playback started on a WebView server so Audio
  // settings can still surface real Hindi/English/other dubs.
  useEffect(() => {
    if (!gateAuthorized || playingDownloaded || privateVault || directPlayback || !source) {
      setDubsLoading(false);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    const discover = async () => {
      setDubsLoading(true);
      try {
        let baseCandidates = streamflixSources;
        // FlixQuest sources are dub-discovery candidates too: their HLS
        // masters may declare Hindi+English renditions. Only a non-REST
        // (WebView) start needs the Streamflix listing fetched here.
        if (!usingRestResolver || baseCandidates.length === 0) {
          const req = {
            tmdbId: item.id,
            mediaType: type,
            season,
            episode,
            title: getTitle(item),
            year,
            imdbId: imdbIdForListingRef.current,
            isAnime,
            absoluteEpisode:
              computeAbsoluteEpisode(seasonEpisodeCounts, season, episode) ??
              routeAbsoluteEpisode ??
              absoluteEpisodeRescue,
          };
          const listed = usingFlixquest
            ? []
            : await StreamflixService.listSources(req, controller.signal);
          if (cancelled || controller.signal.aborted) return;
          const ranked = rankSources(listed, {
            platform: Platform.OS,
            isAnime: isAnime === true,
            preferredAudioLanguages: buildPreferredAudioOrder(
              wantedAudioLanguageRef.current,
            ),
            verifiedSourceIds: [...languageProvenDubIdsRef.current],
            aliveSourceIds: [...verifiedDubIds],
            lastSuccessful: getTitleSourceMemory(
              sourceMemoryRef.current,
              item.media_type,
              item.id,
            ),
          }).map((r) => r.source);
          baseCandidates = ranked;
          if (!usingRestResolver) {
            setFallbackDubSources(
              ranked.filter(
                (s) => Boolean(s.language?.trim()) || s.dubOptions?.length,
              ),
            );
          }
        }
        if (!baseCandidates.length || cancelled) return;

        const verified = await StreamflixService.probeLanguageDubs(
          baseCandidates,
          {
            signal: controller.signal,
            imdbId: imdbIdForListingRef.current,
            timeoutMs: 6500,
            prioritySourceId: activeStreamflixSourceId,
            activeSourceId: activeStreamflixSourceId,
          },
        );
        if (cancelled || controller.signal.aborted) return;

        const verifiedIds = new Set(verified.map((v) => v.id));
        if (verified.length > 0) {
          setVerifiedDubIds((prev) => {
            const next = new Set(prev);
            for (const v of verified) next.add(v.id);
            return next;
          });
          setLanguageProvenDubIds((prev) => {
            const next = new Set(prev);
            for (const v of verified) {
              if (v.languageProven) next.add(v.id);
            }
            return next;
          });
        }

        const mergeInto = (prev: StreamflixSource[]) => {
          const byId = new Map(prev.map((s) => [s.id, s]));
          for (const v of verified) {
            byId.set(v.id, { ...(byId.get(v.id) ?? {}), ...v });
          }
          // Prune every dead declared-language stub once probing finishes so
          // users never tap a broken dub entry (MeowTV/Vidzee advertise hardcoded
          // Hindi/regional servers even when the provider has no stream for this
          // title). Non-language extractors like Videasy keep their empty-URI
          // stubs because they are regular playback sources, not dub claims.
          return Array.from(byId.values()).filter(
            (s) =>
              s.id === activeStreamflixSourceId ||
              // Tooniboy and the catalog providers are
              // multi-hop extractors; a dub-probe timeout is not proof of death.
              s.extractor === 'tooniboy' ||
              isCatalogExtractor(s.extractor) ||
              !s.language?.trim() ||
              Boolean(s.uri) ||
              verifiedIds.has(s.id),
          );
        };
        if (usingRestResolver) {
          setStreamflixSources((prev) => mergeInto(prev));
          if (listedCacheRef.current) {
            listedCacheRef.current = {
              ...listedCacheRef.current,
              sources: mergeInto(listedCacheRef.current.sources),
            };
          }
        } else {
          setFallbackDubSources((prev) =>
            mergeInto(prev).filter(
              (s) => Boolean(s.language?.trim()) || s.dubOptions?.length,
            ),
          );
        }
      } catch {
        // Background dub probing is best-effort.
      } finally {
        if (!cancelled) setDubsLoading(false);
      }
    };
    void discover();
    return () => {
      cancelled = true;
      controller.abort();
    };
    // Only re-run when a new stream starts playing (not when `streamflixSources`
    // mutates from our own merge below).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    gateAuthorized,
    playingDownloaded,
    privateVault,
    directPlayback,
    source,
    usingStreamflix,
    usingFlixquest,
    item.id,
    type,
    season,
    episode,
    year,
    isAnime,
    seasonEpisodeCounts,
    routeAbsoluteEpisode,
  ]);

  // A stream that DID resolve but then failed to actually play (403,
  // decoder/DRM issue, etc.) — reported by `PlayerCore`'s native `<Video>`
  // error handler. Also fails over, preserving how far playback got.
  const handlePlaybackFailed = useCallback(
    (
      resumeFromSeconds: number,
      reason: FailureReason = 'error',
      detail?: string,
    ) => {
      // Direct (VIP) playback: walk the same-video candidate chain first.
      // Regular-server failover below can never resolve a synthetic VIP
      // item, and PlayerCore errors used to be swallowed entirely here
      // (onPlaybackFailed was undefined for direct), so one dead HLS URL
      // meant "buffering, then unavailable" for the whole section.
      if (directPlayback) {
        const failedIndex = directCandidateIndexRef.current;
        const nextIndex = failedIndex + 1;
        vipDebugLog('player:direct-failed', {
          index: failedIndex,
          total: directCandidates.length,
          reason,
          detail: detail ?? null,
          next: nextIndex < directCandidates.length ? nextIndex : null,
        });
        recordAttempt({ outcome: 'player-error', detail: detail ?? reason });
        setWatchdogArmed(false);
        if (nextIndex < directCandidates.length) {
          setEffectiveResumeFrom(resumeFromSeconds);
          setNoSource(false);
          for (let idx = nextIndex; idx < directCandidates.length; idx += 1) {
            if (mountDirectCandidate(idx)) return;
          }
        }
        committedSourceRef.current = null;
        retainedSourceRef.current = null;
        resolvedRef.current = false;
        setSource(null);
        setLastFailure({ label: null, reason });
        setNoSource(true);
        return;
      }
      recordAttempt({ outcome: 'player-error', detail: detail ?? reason });
      recordPlaybackFailover(reason);
      setWatchdogArmed(false);
      // A failure after confirmed playback starts a fresh chain (confirmed
      // playback reset it); a startup failure continues the current one.
      beginResolutionChain();

      // --- Seek-timeout escalation (Batch 11B, QA115 S1E2) ---------------
      // A large seek on a PLAYING stream timed out in recovery: remount
      // the same URI at target, then re-extract the same server, before
      // any full failover — and preserve the playing source as fallback
      // throughout instead of clearing it into no-servers-left.
      const seek = seekRecoveryRef.current;
      const playing = confirmedPlayingRef.current;
      const seekTarget = seek?.targetSeconds ?? resumeFromSeconds;
      const seekAction = decideSeekTimeoutRecovery({
        detail,
        hadConfirmedPlayback: Boolean(playing),
        hasPlayingSource: Boolean(playing?.source),
        attempts: seek?.attempts ?? 0,
        fromSeconds: seek?.fromSeconds,
        targetSeconds: seekTarget,
        msSinceSeekRecovery: seek ? Date.now() - seek.startedAtMs : null,
      });
      const preservePlayingFallback = Boolean(
        playing &&
          seek &&
          (seek.attempts > 0 || seekAction !== 'failover'),
      );
      if (seek && playing && seekAction !== 'failover') {
        seek.attempts += 1;
        seek.startedAtMs = Date.now();
        committedSourceRef.current = playing.source;
        retainedSourceRef.current = playing.source;
        retainedServerIdRef.current = playing.serverId;
        setEffectiveResumeFrom(seekTarget);
        if (seekAction === 'remount-same') {
          recordAttempt({
            outcome: 'seek-remount-same',
            detail: `target=${Math.round(seekTarget)}s`,
          });
          watchdogKindRef.current = 'seek_recovery';
          resolvedRef.current = true;
          setSource(playing.source);
          setMountSerial((n) => n + 1);
          setPlaybackRetryNonce((n) => n + 1);
          return;
        }
        recordAttempt({
          outcome: 'seek-reextract-same-server',
          detail: `target=${Math.round(seekTarget)}s`,
        });
        // Same server earns a fresh extraction: un-burn it for this
        // chain and drop stale extracted bookkeeping so a re-extracted
        // identical URL is not deduped away.
        racedWebviewIdsRef.current.delete(playing.serverId);
        listedWebviewIdsRef.current.delete(playing.serverId);
        setTriedServerIds((prev) => {
          const next = new Set(prev);
          next.delete(playing.serverId);
          return next;
        });
        mountedExtractedRef.current = null;
        extractedQueueRef.current = [];
        endWebviewRace(false);
        switchToServer(playing.serverId, seekTarget, {
          reason: 'automatic_failover',
          retainPlaying: true,
        });
        const playingServer = servers.find(
          (srv) => srv.id === playing.serverId,
        );
        if (
          playingServer &&
          !isStreamflixServer(playingServer) &&
          !isFlixQuestServer(playingServer)
        ) {
          if (smartPlayEnabled) {
            startWebviewRace('reextract', playing.serverId);
          } else {
            // Single-server scrape renders only on the loader; the
            // retained playing source stays the abandon-fallback.
            resolvedRef.current = false;
            setSource(null);
          }
        }
        setResolutionRetryNonce((n) => n + 1);
        return;
      }

      // --- Next extracted candidate (Batch 11B) ---------------------------
      // Uncertain-probe WebView mount died io: fail over to the NEXT
      // extracted candidate the race collected, or wait for it, instead
      // of restarting server selection.
      const failingExtracted = mountedExtractedRef.current;
      if (failingExtracted && !preservePlayingFallback) {
        failedExtractedUrlsRef.current.add(failingExtracted.url);
        const nextExtracted = selectNextExtractedCandidate(
          extractedQueueRef.current,
          failedExtractedUrlsRef.current,
        );
        if (nextExtracted) {
          recordAttempt({
            server: nextExtracted.serverName,
            outcome: 'webview-next-extracted',
            detail: detail ?? reason,
          });
          setEffectiveResumeFrom(resumeFromSeconds);
          if (
            mountExtractedCandidateRef.current(
              nextExtracted,
              'next-after-io',
            )
          ) {
            return;
          }
        }
        if (
          raceBatchRef.current.length > 0 &&
          terminalWebviewIdsRef.current.size < raceBatchRef.current.length
        ) {
          recordAttempt({
            outcome: 'webview-await-next-extracted',
            detail: detail ?? reason,
          });
          mountedExtractedRef.current = null;
          committedSourceRef.current = null;
          retainedSourceRef.current = null;
          resolvedRef.current = false;
          setSource(null);
          return;
        }
      }

      if (!usingRestResolver) {
        // WebView winner that mounted then failed/timed out is tried, and
        // its whole race batch stays excluded via racedWebviewIdsRef.
        racedWebviewIdsRef.current.add(activeServer.id);
      }
      // The committed stream failed in the player: drop this target's
      // cross-mount listing so the next mount re-lists instead of replaying
      // candidates that just proved dead. Same-mount failover below still
      // walks `listedCacheRef`, so this cannot break it.
      sharedListingCache.invalidate(
        resolvedSourceCacheKey({
          serverId: activeServer.id,
          itemId: item.id,
          type,
          season,
          episode,
          isAnime,
        }),
      );
      if (activeStreamflixSourceId) {
        // It failed in the player, so its dub is no longer probe-verified;
        // a later pick gets re-validated before tearing down playback again.
        setVerifiedDubIds((prev) => {
          if (!prev.has(activeStreamflixSourceId)) return prev;
          const next = new Set(prev);
          next.delete(activeStreamflixSourceId);
          return next;
        });
        setLanguageProvenDubIds((prev) => {
          if (!prev.has(activeStreamflixSourceId)) return prev;
          const next = new Set(prev);
          next.delete(activeStreamflixSourceId);
          return next;
        });
      }
      const failing = streamflixSources.find(
        (s) => s.id === activeStreamflixSourceId,
      );
      setLastFailure({ label: failing?.name ?? null, reason });
      if (preservePlayingFallback && playing) {
        // Seek-origin failure: the playing source stays the rollback
        // candidate through full failover (abandon restores it).
        committedSourceRef.current = playing.source;
        retainedSourceRef.current = playing.source;
        retainedServerIdRef.current = playing.serverId;
      } else {
        // The source that just failed is no longer a rollback candidate:
        // keeping it would "recover" onto the stream the player rejected.
        committedSourceRef.current = null;
        retainedSourceRef.current = null;
      }
      if (smartPlayEnabled && totalDeadlineExceededNow()) {
        toast.show({
          placement: 'top',
          duration: 3200,
          render: ({ id }) => (
            <Toast nativeID={id} action="warning" variant="solid">
              <ToastTitle>This stream could not play</ToastTitle>
              <ToastDescription>
                No other source is available for this title.
              </ToastDescription>
            </Toast>
          ),
        });
        if (preservePlayingFallback) {
          // Past the chain cap with a playing source preserved: keep it
          // mounted (the user can seek back) instead of no-source.
          setNoSource(false);
          return;
        }
        stopForTotalDeadline(activeServer.name);
        return;
      }
      if (
        smartPlayEnabled &&
        usingRestResolver &&
        activeStreamflixSourceId
      ) {
        markTriedStreamflix(activeStreamflixSourceId);
        noteSourceHealth(failing?.extractor, 'hard-failure', {
          host: hostOfUri(failing?.uri),
        });
        // Proven backup first: it already resolved + probed ok behind
        // the winner, so switching is a remount, not a re-resolution.
        // This is also the 7s stall-switch landing path.
        const backupKey = `${activeServer.id}:${item.id}:${type}:${season ?? ''}:${episode ?? ''}`;
        const backupPool =
          provenBackupsRef.current.key === backupKey
            ? provenBackupsRef.current.sources
            : [];
        const backup = backupPool.find(
          (b) =>
            b.id !== activeStreamflixSourceId &&
            !triedStreamflixIdsRef.current.has(b.id),
        );
        if (backup) {
          provenBackupsRef.current = {
            key: backupKey,
            sources: backupPool.filter((b) => b.id !== backup.id),
          };
          if (!provenBackupsRef.current.sources.length) {
            setProvenBackupTargetKey(null);
          }
          recordAttempt({
            outcome: 'proven-backup-switch',
            extractor: backup.extractor,
            sourceName: backup.name,
            detail: detail ?? reason,
          });
          debugResolution('backup-switch', {
            extractor: backup.extractor,
            uri: backup.uri,
            outcome: reason,
          });
          toast.show({
            placement: 'top',
            duration: 3200,
            render: ({ id }) => (
              <Toast nativeID={id} action="warning" variant="solid">
                <ToastTitle>This stream could not play</ToastTitle>
                <ToastDescription>
                  Switching to another source.
                </ToastDescription>
              </Toast>
            ),
          });
          handleSelectStreamflixSource(backup.id, resumeFromSeconds, {
            failover: true,
          });
          return;
        }
        const failedHost = hostOfUri(failing?.uri);
        const untried = streamflixSources.filter(
          (s) => !triedStreamflixIdsRef.current.has(s.id),
        );
        // Connection-failed hosts rarely recover for a sibling quality on
        // the same host; prefer a different host first.
        const next =
          untried.find(
            (s) =>
              !isCatalogExtractor(s.extractor) &&
              (!failedHost || hostOfUri(s.uri) !== failedHost),
          ) ??
          untried.find((s) => !isCatalogExtractor(s.extractor)) ??
          untried[0];
        if (next) {
          // Never substitute silently: the user watched something switch out
          // from under them with no explanation (a pinned 1080p rendition
          // failing over to a 480p source looked exactly like a broken
          // quality picker). Say what happened.
          toast.show({
            placement: 'top',
            duration: 3200,
            render: ({ id }) => (
              <Toast nativeID={id} action="warning" variant="solid">
                <ToastTitle>This stream could not play</ToastTitle>
                <ToastDescription>
                  Switching to another source.
                </ToastDescription>
              </Toast>
            ),
          });
          handleSelectStreamflixSource(next.id, resumeFromSeconds, {
            failover: true,
          });
          return;
        }
      }
      const queuedExtracted = selectNextExtractedCandidate(
        extractedQueueRef.current,
        failedExtractedUrlsRef.current,
      );
      if (queuedExtracted && !preservePlayingFallback) {
        recordAttempt({
          server: queuedExtracted.serverName,
          outcome: 'webview-next-extracted',
          detail: detail ?? reason,
        });
        setEffectiveResumeFrom(resumeFromSeconds);
        if (
          mountExtractedCandidateRef.current(queuedExtracted, 'next-after-io')
        ) {
          return;
        }
      }
      const hasNextServer =
        smartPlayEnabled &&
        servers.some(
          (srv) => srv.id !== activeServer.id && !triedServerIds.has(srv.id),
        );
      toast.show({
        placement: 'top',
        duration: 3200,
        render: ({ id }) => (
          <Toast nativeID={id} action="warning" variant="solid">
            <ToastTitle>This stream could not play</ToastTitle>
            <ToastDescription>
              {hasNextServer
                ? 'Switching to another server.'
                : 'No other source is available for this title.'}
            </ToastDescription>
          </Toast>
        ),
      });
      tryNextServer(resumeFromSeconds, [], {
        // Seek-origin: keep the playing source mounted as fallback while
        // the next server resolves (race batch renders alongside it).
        clearSource: !preservePlayingFallback,
      });
    },
    [
      smartPlayEnabled,
      usingRestResolver,
      activeStreamflixSourceId,
      streamflixSources,
      handleSelectStreamflixSource,
      tryNextServer,
      markTriedStreamflix,
      toast,
      servers,
      activeServer.id,
      activeServer.name,
      triedServerIds,
      item.id,
      type,
      season,
      episode,
      isAnime,
      recordAttempt,
      beginResolutionChain,
      totalDeadlineExceededNow,
      stopForTotalDeadline,
      switchToServer,
      startWebviewRace,
      endWebviewRace,
      directPlayback,
      directCandidates.length,
      mountDirectCandidate,
      noteSourceHealth,
    ],
  );

  // -------------------------------------------------------------------------
  // Pinned-quality retry. A broken rendition (1080p segments 404 while
  // 480/720 are fine) used to fail the whole source over, landing the user on
  // a lower quality from a different stream with no explanation. Instead,
  // remount the SAME stream once on adaptive quality; only a second failure
  // falls through to `handlePlaybackFailed` failover.
  // -------------------------------------------------------------------------
  const [qualityRetryNonce, setQualityRetryNonce] = useState(0);
  const [skipQualityPinForSourceId, setSkipQualityPinForSourceId] = useState<
    string | null
  >(null);
  const handlePinnedQualityFailed = useCallback(
    (resumeFrom: number, qualityLabel: string) => {
      toast.show({
        placement: 'top',
        duration: 3200,
        render: ({ id }) => (
          <Toast nativeID={id} action="warning" variant="solid">
            <ToastTitle>{`${qualityLabel} could not play`}</ToastTitle>
            <ToastDescription>
              Retrying this stream at adaptive quality.
            </ToastDescription>
          </Toast>
        ),
      });
      setSkipQualityPinForSourceId(activeStreamflixSourceId);
      setEffectiveResumeFrom(resumeFrom);
      watchdogKindRef.current = classifyWatchdogKind({
        retryDetail: 'pinned-quality-retry',
        hadConfirmedPlayback: playbackConfirmedRef.current,
      });
      setPlaybackRetryNonce((n) => n + 1);
      setQualityRetryNonce((n) => n + 1);
      // Remount the SAME committed source on adaptive quality. The player key
      // tracks committed sources, so the retry has to ask for the remount now.
      setMountSerial((n) => n + 1);
    },
    [activeStreamflixSourceId, toast],
  );

  // -------------------------------------------------------------------------
  // Truncated-stream failover. The loaded stream carries only part of the
  // title (a partial upload reads as a normal short stream). Prefer another
  // source that carries the whole film; when nothing better exists, keep
  // playing but tell the user why the movie "ends" early instead of leaving
  // them to discover it.
  //
  // A per-target failover limit prevents repeated source switching when every
  // candidate is truncated. The counter is reset with the other per-target
  // state (see `handleSelectEpisode` / `handleRetry` / `handleSelectServer`),
  // so switching episodes, servers or titles starts a fresh cycle. Playback
  // position is preserved across failover via `effectiveResumeFrom`.
  // -------------------------------------------------------------------------
  const handleTruncatedStream = useCallback(
    (durationSeconds: number, resumeFrom: number, reason: 'truncated' | 'wrong-content' = 'truncated') => {
      if (playingDownloaded || directPlayback) return;
      // Guests follow the host's stream; failing over on their own would
      // desync the room.
      if (roleRef.current === 'guest') return;
      // Per-session failover limit: stop switching once every candidate has
      // been tried and found truncated.
      if (truncatedFailoverCount >= TRUNCATED_FAILOVER_LIMIT) {
        const minutes = Math.max(1, Math.round(durationSeconds / 60));
        const expectedLabel = expectedRuntimeMinutes
          ? `a ~${expectedRuntimeMinutes}-minute title`
          : 'the full title';
        toast.show({
          placement: 'top',
          duration: 5000,
          render: ({ id }) => (
            <Toast nativeID={id} action="warning" variant="solid">
              <ToastTitle>{reason === 'wrong-content' ? `These copies look like the wrong title` : `These copies look incomplete`}</ToastTitle>
              <ToastDescription>{reason === 'wrong-content' ? `Every source checked runs about ${minutes} minutes instead of ${expectedLabel}, so it may be a different episode or title. Keep this source or try another server.` : `Every source checked seems to end after about ${minutes} minutes instead of ${expectedLabel}. Keep this source or try another server.`}</ToastDescription>
            </Toast>
          ),
        });
        return;
      }
      const minutes = Math.max(1, Math.round(durationSeconds / 60));
      const expectedLabel = expectedRuntimeMinutes
        ? `a ~${expectedRuntimeMinutes}-minute title`
        : 'the full title';
      if (
        smartPlayEnabled &&
        usingRestResolver &&
        activeStreamflixSourceId
      ) {
        markTriedStreamflix(activeStreamflixSourceId);
        const failedHost = hostOfUri(streamflixSources.find((x)=>x.id===activeStreamflixSourceId)?.uri);
        const untried = streamflixSources.filter(
          (s) => !triedStreamflixIdsRef.current.has(s.id),
        );
        // Connection-failed hosts rarely recover for a sibling quality on
        // the same host; prefer a different host first.
        const next =
          untried.find(
            (s) =>
              !isCatalogExtractor(s.extractor) &&
              (!failedHost || hostOfUri(s.uri) !== failedHost),
          ) ??
          untried.find((s) => !isCatalogExtractor(s.extractor)) ??
          untried[0];
        if (next) {
          setTruncatedFailoverCount((n) => n + 1);
          toast.show({
            placement: 'top',
            duration: 3600,
            render: ({ id }) => (
              <Toast nativeID={id} action="warning" variant="solid">
                <ToastTitle>{reason === 'wrong-content' ? `This copy looks like the wrong title` : `This copy looks incomplete`}</ToastTitle>
                <ToastDescription>{reason === 'wrong-content' ? `It runs about ${minutes} minutes instead of ${expectedLabel}. Trying another source for the right episode.` : `It seems to end after about ${minutes} minutes instead of ${expectedLabel}. Trying another source for the full version.`}</ToastDescription>
              </Toast>
            ),
          });
          handleSelectStreamflixSource(next.id, resumeFrom, {
            failover: true,
          });
          return;
        }
      }
      toast.show({
        placement: 'top',
        duration: 5000,
        render: ({ id }) => (
          <Toast nativeID={id} action="warning" variant="solid">
            <ToastTitle>{reason === 'wrong-content' ? `This copy looks like the wrong title` : `This copy looks incomplete`}</ToastTitle>
            <ToastDescription>{reason === 'wrong-content' ? `It runs about ${minutes} minutes instead of ${expectedLabel}. Try another server or source for the right episode.` : `It seems to end after about ${minutes} minutes instead of ${expectedLabel}. Try another server or source for the full version.`}</ToastDescription>
          </Toast>
        ),
      });
      // No switch happened, so the failover cap is not consumed.
    },
    [
      playingDownloaded,
      directPlayback,
      smartPlayEnabled,
      usingRestResolver,
      activeStreamflixSourceId,
      streamflixSources,
      markTriedStreamflix,
      handleSelectStreamflixSource,
      expectedRuntimeMinutes,
      toast,
      truncatedFailoverCount,
    ],
  );

  const handlePlaybackRetry = useCallback(
    (detail: string, targetSeconds?: number, fromSeconds?: number) => {
      // In-place recovery (seek rebuild / alternate-type retry): log it
      // and re-arm the watchdog for the rebuilt source, classified so a
      // timeout says seek_recovery_timeout / mid_playback_timeout instead
      // of looking like a cold-start failure.
      recordAttempt({ outcome: 'in-place-retry', detail });
      watchdogKindRef.current = classifyWatchdogKind({
        retryDetail: detail,
        hadConfirmedPlayback: playbackConfirmedRef.current,
      });
      if (watchdogKindRef.current === 'seek_recovery') {
        const target = targetSeconds ?? effectiveResumeFrom ?? 0;
        const prev = seekRecoveryRef.current;
        seekRecoveryRef.current = {
          targetSeconds: target,
          fromSeconds,
          startedAtMs: Date.now(),
          // A rebuild for the same target continues the escalation
          // budget; a new seek target starts a fresh one.
          attempts:
            prev && Math.abs(prev.targetSeconds - target) < 2
              ? prev.attempts
              : 0,
        };
        // Watchdog failover must resume at the seek target, not the
        // stale initial resume position.
        setEffectiveResumeFrom(target);
      }
      setPlaybackRetryNonce((n) => n + 1);
    },
    [recordAttempt, effectiveResumeFrom],
  );

  const handlePlaybackConfirmed = useCallback(() => {
    if (directPlayback) {
      vipDebugLog('player:direct-confirmed', {
        index: directCandidateIndexRef.current,
        total: directCandidates.length,
      });
    }
    recordAttempt({ outcome: 'playing' });
    playbackConfirmedRef.current = true;
    setWatchdogArmed(false);
    // Snapshot the playing source/server: seek-timeout escalation
    // remounts/re-extracts THIS and preserves it as fallback. Also ends
    // any collecting race + clears the extracted queue (stale candidates
    // must not be used after confirmed playback).
    if (committedSourceRef.current) {
      confirmedPlayingRef.current = {
        source: committedSourceRef.current,
        serverId:
          retainedServerIdRef.current ?? activeServerRef.current?.id ?? '',
      };
    }
    resetResolutionChain();
    // Remember what actually played this series so the next episode can
    // start from it (ranking boost + session server). Identity only:
    // server/extractor/host, never a URI.
    if (!playingDownloaded && !directPlayback) {
      const active = streamflixSources.find(
        (src) => src.id === activeStreamflixSourceId,
      );
      const next = setTitleSourceMemory(
        sourceMemoryRef.current,
        item.media_type,
        item.id,
        {
          serverId: activeServer.id,
          extractor: active?.extractor ?? '',
          host:
            hostOfSourceUri(active?.uri) ??
            hostOfSourceUri(
              typeof source === 'object' &&
                source &&
                typeof source.uri === 'string'
                ? source.uri
                : null,
            ),
        },
      );
      if (next !== sourceMemoryRef.current) {
        sourceMemoryRef.current = next;
        AsyncStorage.setItem(
          SOURCE_MEMORY_STORAGE_KEY,
          serializeSourceMemoryStore(next),
        ).catch(() => undefined);
      }
    }
    if (!playingDownloaded && !directPlayback) {
      const active = streamflixSources.find(
        (src) => src.id === activeStreamflixSourceId,
      );
      noteSourceHealth(active?.extractor, 'success', {
        host: hostOfSourceUri(active?.uri),
      });
    }
    setPlaybackConfirmed(true);
    setLastFailure(null);
    if (activeStreamflixSourceId) {
      setVerifiedDubIds((prev) => {
        if (prev.has(activeStreamflixSourceId)) return prev;
        const next = new Set(prev);
        next.add(activeStreamflixSourceId);
        return next;
      });
    }
  }, [
    activeStreamflixSourceId,
    recordAttempt,
    playingDownloaded,
    directPlayback,
    streamflixSources,
    item.media_type,
    item.id,
    activeServer.id,
    source,
    resetResolutionChain,
    directCandidates.length,
    noteSourceHealth,
  ]);

  const handleLongRebuffer = useCallback(
    (durationMs: number) => {
      const active = streamflixSources.find(
        (src) => src.id === activeStreamflixSourceId,
      );
      noteSourceHealth(active?.extractor, 'stall', {
        host: hostOfSourceUri(active?.uri),
        durationMs,
      });
      debugResolution('stall', {
        extractor: active?.extractor,
        uri: active?.uri,
        durationMs,
      });
      reportPlaybackIssue(
        'long_buffering',
        `Playback buffered for ${Math.round(durationMs / 1000)}s`,
        { extras: { stage: 'rebuffer', buffered_ms: durationMs } },
      );
    },
    [
      reportPlaybackIssue,
      streamflixSources,
      activeStreamflixSourceId,
      noteSourceHealth,
    ],
  );

  // For anime and VIP hentai, a claimed audio-language mismatch must never
  // auto-switch sources. Preserve the active player session and surface a
  // clear notice instead. Genuine playback-error and truncated-stream
  // recovery are handled by separate paths (handlePlaybackFailed,
  // handleTruncatedStream).
  const handleAudioLanguageMismatch = useCallback(
    (claimedLanguage: string, resumeFrom: number) => {
      if (playingDownloaded || directPlayback) return;
      if (isAnime) {
        recordPlaybackFailover('audio_mismatch_anime_ignored');
        reportPlaybackIssue(
          'dub_failure',
          `${claimedLanguage} audio not available on current stream`,
          {
            requestedLanguage: claimedLanguage,
            extras: { mode: 'anime_no_auto_switch' },
          },
        );
        toast.show({
          placement: 'top',
          duration: 3600,
          render: ({ id }) => (
            <Toast nativeID={id} action="warning" variant="solid">
              <ToastTitle>{`${claimedLanguage} audio not available`}</ToastTitle>
              <ToastDescription>
                {`The current stream does not provide ${claimedLanguage} audio. Playback continues with the selected source.`}
              </ToastDescription>
            </Toast>
          ),
        });
        return;
      }
      recordPlaybackFailover('audio_mismatch');
      const badId = activeStreamflixSourceId;
      if (badId) {
        markTriedStreamflix(badId);
      }
      const pool = usingRestResolver ? streamflixSources : fallbackDubSources;
      const norm = normalizeLanguageTag(claimedLanguage);
      const untried = pool.filter(
        (s) =>
          s.id !== badId &&
          !triedStreamflixIdsRef.current.has(s.id) &&
          !s.languageContradicted,
      );
      const alt =
        (norm
          ? untried.find(
              (s) =>
                s.provenLanguageCodes?.some(
                  (c) => normalizeLanguageTag(c) === norm,
                ) ||
                s.dubOptions?.some(
                  (o) => normalizeLanguageTag(o.languageCode) === norm,
                ),
            ) ??
            untried.find((s) => normalizeLanguageTag(s.language) === norm)
          : undefined) ?? undefined;
      reportPlaybackIssue(
        'dub_failure',
        alt
          ? `${claimedLanguage} audio missing; switched to an alternate source`
          : `${claimedLanguage} audio unavailable on this title`,
        {
          requestedLanguage: claimedLanguage,
          extras: { alternate_source: Boolean(alt) },
        },
      );
      if (alt) {
        handleSelectStreamflixSource(alt.id, resumeFrom, {
          failover: true,
          languageCode: norm ?? claimedLanguage,
        });
        return;
      }
      toast.show({
        placement: 'top',
        duration: 3600,
        render: ({ id }) => (
          <Toast nativeID={id} action="warning" variant="solid">
            <ToastTitle>{`${claimedLanguage} audio unavailable on this title`}</ToastTitle>
            <ToastDescription>
              {`The current source does not provide ${claimedLanguage} audio. Try another source or dub.`}
            </ToastDescription>
          </Toast>
        ),
      });
    },
    [
      isAnime,
      playingDownloaded,
      directPlayback,
      usingRestResolver,
      activeStreamflixSourceId,
      streamflixSources,
      fallbackDubSources,
      handleSelectStreamflixSource,
      triedStreamflixIdsRef,
      markTriedStreamflix,
      recordPlaybackFailover,
      reportPlaybackIssue,
      toast,
    ],
  );

  /**
   * What can honestly be claimed about the current attempt. `playing` requires a
   * player event, never just a URL, and `failed` is checked first so a source
   * left over from an earlier attempt can't read as live.
   */
  const stage = useMemo(
    () =>
      deriveStage({
        failed: noSource,
        hasSource: source != null,
        confirmed: playbackConfirmed,
        resolving: tryingStreamflixSource != null,
        candidatesPending: streamflixSources.length > 0,
      }),
    [
      noSource,
      source,
      playbackConfirmed,
      tryingStreamflixSource,
      streamflixSources.length,
    ],
  );

  // A host can hand over a URL and then stall without the native player ever
  // reporting an error — ExoPlayer simply sits in `loading`. Nothing else would
  // ever leave that state, so the attempt gets a bounded window to prove it
  // started before it is written off as timed out and failed over.
  //
  // Armed exactly once per mount / in-place retry (source + nonce), disarmed
  // by a real load confirmation. The failover callback and resume position
  // are read through refs: their identities churn with failover bookkeeping,
  // and when they were effect deps every churn restarted the timer, so the
  // effective window was accidental (QA111). PlayerCore reports no buffering
  // progress to this screen, so startup patience is a flat
  // PLAYBACK_STARTUP_BUDGET_MS; seek-recovery/mid-playback windows are the
  // unchanged recovery budget. The timeout detail names the kind
  // (startup_timeout / seek_recovery_timeout / mid_playback_timeout).
  const handlePlaybackFailedRef = useRef(handlePlaybackFailed);
  handlePlaybackFailedRef.current = handlePlaybackFailed;
  const effectiveResumeFromRef = useRef(effectiveResumeFrom);
  effectiveResumeFromRef.current = effectiveResumeFrom;
  useEffect(() => {
    if (!source || playingDownloaded || waitingForHost) {
      setWatchdogArmed(false);
      return;
    }
    setWatchdogArmed(true);
  }, [source, playbackRetryNonce, playingDownloaded, waitingForHost]);
  useEffect(() => {
    if (!watchdogArmed || !source) return;
    const kind = watchdogKindRef.current;
    const timer = setTimeout(() => {
      handlePlaybackFailedRef.current(
        effectiveResumeFromRef.current ?? 0,
        'timed_out',
        watchdogTimeoutDetail(kind),
      );
    }, watchdogBudgetMs(kind));
    return () => clearTimeout(timer);
    // source+nonce identify the attempt being timed; armed flips on
    // confirmation/failure. Nothing else may restart this timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchdogArmed, source, playbackRetryNonce]);

  /**
   * The secondary line on the pre-playback screen.
   *
   * It describes progress, not provenance. The old version named the candidate
   * the resolver was on ("Trying Nflix (Vidzee)…") and the server being failed
   * over to, which put provider names in front of every user on the screen that
   * was supposed to look like the app simply playing something. Names are still
   * recorded in `lastFailure` / `tryingStreamflixSource` for the developer-only
   * rail; they are just no longer what this line says.
   */
  const progressLine = useMemo(() => {
    if (lastFailure) {
      const why =
        lastFailure.reason === 'timed_out' ? 'timed out' : 'did not start';
      return `The last attempt ${why} — trying another source…`;
    }
    if (stage === 'resolving') return 'Opening a source…';
    if (streamflixSources.length > 0) {
      return `Found ${streamflixSources.length} source${
        streamflixSources.length === 1 ? '' : 's'
      } — choosing the best match…`;
    }
    if (triedServerIds.size > 0) return 'Trying your next server…';
    return 'Looking for something that plays…';
  }, [lastFailure, stage, streamflixSources.length, triedServerIds.size]);

  /**
   * Per-candidate "why is it in this order" strings, read only by the
   * developer-only rail. Built from the scorer's breakdown so a developer can see
   * the signals behind a pick without adding a second, drifting copy of the rules.
   */
  const rankingDetailById = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of sourceRanking) {
      map.set(entry.source.id, formatScoreBreakdown(entry.score));
    }
    return map;
  }, [sourceRanking]);

  /**
   * Retry from a clean slate after every candidate and server gave up. Without
   * this the failure screen's only exit was Back, and the rule for this flow is
   * "a clear error with a retry", not an apology the user has to leave.
   */
  const handleRetry = useCallback(() => {
    resetResolutionChain();
    if (directPlayback || privateVault) {
      const primary = directCandidates[0];
      const primaryAllowed =
        directPlayback &&
        Boolean(primary) &&
        directCandidateMatchesTarget(
          primary,
          { itemId: item.id, mediaType: type, season, episode },
          type === 'tv',
        );
      vipDebugLog('player:direct-retry', {
        total: directCandidates.length,
        allowed: primaryAllowed,
      });
      directCandidateIndexRef.current = 0;
      resolvedRef.current = false;
      setSource(null);
      if (!primaryAllowed) {
        setNoSource(true);
        return;
      }
      setNoSource(false);
      setDirectRetryNonce((n) => n + 1);
      return;
    }
    seekRecoveryRef.current = null;
    confirmedPlayingRef.current = null;
    mountedExtractedRef.current = null;
    attemptLogRef.current.reset();
    setDiagnosticsCount(0);
    explicitServerPickRef.current = false;
    setSessionServerId(null);
    setTriedServerIds(new Set());
    setTruncatedFailoverCount(0);
    listedCacheRef.current = null;
    // A manual retry is a request for fresh listings on every server, not
    // a replay of the ones that just exhausted.
    sharedListingCache.clear();
    resetTriedStreamflix();
    StreamflixService.resetTransientCaches();
    setPreferredStreamflixSourceId(null);
    setStreamflixSources([]);
    setFallbackDubSources([]);
    setVerifiedDubIds(new Set());
    setSourceRanking([]);
    setActiveStreamflixSourceId(null);
    setExtractorSubtitles([]);
    setLastFailure(null);
    resolvedRef.current = false;
    // A retry is a fresh target-independent attempt: nothing is playing any more.
    retainedSourceRef.current = null;
    retainedServerIdRef.current = null;
    committedSourceRef.current = null;
    setSource(null);
    setNoSource(false);
    setDebugStreamFound(false);
    setHandoff(initialHandoff(null));
  }, [
    resetTriedStreamflix,
    resetResolutionChain,
    directPlayback,
    privateVault,
    directCandidates,
    item.id,
    type,
    season,
    episode,
  ]);

  // Switch to a different episode without recreating the whole player screen:
  // reset the resolved source so `WebViewScraper` re-runs with new params, and
  // remount `PlayerCore` (via key on season/episode) once the new source lands.
  const handleSelectEpisode = useCallback(
    (nextSeason: number, ep: Episode) => {
      if (directPlayback || privateVault) return;
      const nextEpisode = ep.episode_number;
      if (season === nextSeason && episode === nextEpisode) return;
      // Next episode starts on the server that last played this series,
      // unless the user explicitly picked a server this session — an
      // explicit pick (and preferred-language ranking within the listing)
      // stays above memory.
      const remembered = explicitServerPickRef.current
        ? null
        : getTitleSourceMemory(
            sourceMemoryRef.current,
            item.media_type,
            item.id,
          );
      setSessionServerId(
        remembered && servers.some((srv) => srv.id === remembered.serverId)
          ? remembered.serverId
          : null,
      );
      resetResolutionChain();
      seekRecoveryRef.current = null;
      confirmedPlayingRef.current = null;
      mountedExtractedRef.current = null;
      setTriedServerIds(new Set());
      setTruncatedFailoverCount(0);
      listedCacheRef.current = null;
      resetTriedStreamflix();
      setPreferredStreamflixSourceId(null);
      setStreamflixSources([]);
      setFallbackDubSources([]);
      setVerifiedDubIds(new Set());
      probedDubIdsRef.current.clear();
      setSessionAudioLanguage(null);
      setSourceRanking([]);
      setActiveStreamflixSourceId(null);
      setExtractorSubtitles([]);
      resolvedRef.current = false;
      // Different episode: the old picture is no longer meaningful, so it is
      // dropped rather than kept as a rollback target (unlike a server switch).
      retainedSourceRef.current = null;
      retainedServerIdRef.current = null;
      committedSourceRef.current = null;
      setSource(null);
      setNoSource(false);
      setDebugStreamFound(false);
      setEffectiveResumeFrom(undefined);
      setSeason(nextSeason);
      setEpisode(nextEpisode);
      setTitle(`${getTitle(item)} — ${ep.name}`);
      setSubtitle(`S${nextSeason} E${nextEpisode}`);
      setHandoff(initialHandoff(null));
      if (role === 'host') {
        send({ type: 'episode', season: nextSeason, episode: nextEpisode });
      }
    },
    [item, season, episode, role, send, resetTriedStreamflix, servers, resetResolutionChain, directPlayback, privateVault],
  );

  const applyPartyEpisode = useCallback(
    (nextSeason: number, nextEpisode: number) => {
      if (directPlayback || privateVault) return;
      if (season === nextSeason && episode === nextEpisode) return;
      setSessionServerId(null);
      resetResolutionChain();
      seekRecoveryRef.current = null;
      confirmedPlayingRef.current = null;
      mountedExtractedRef.current = null;
      setTriedServerIds(new Set());
      setTruncatedFailoverCount(0);
      listedCacheRef.current = null;
      resetTriedStreamflix();
      setPreferredStreamflixSourceId(null);
      setStreamflixSources([]);
      setFallbackDubSources([]);
      setVerifiedDubIds(new Set());
      probedDubIdsRef.current.clear();
      setSessionAudioLanguage(null);
      setSourceRanking([]);
      setActiveStreamflixSourceId(null);
      setExtractorSubtitles([]);
      resolvedRef.current = false;
      retainedSourceRef.current = null;
      retainedServerIdRef.current = null;
      committedSourceRef.current = null;
      setSource(null);
      setNoSource(false);
      setDebugStreamFound(false);
      setEffectiveResumeFrom(undefined);
      setSeason(nextSeason);
      setEpisode(nextEpisode);
      setTitle(`${getTitle(item)} — S${nextSeason} E${nextEpisode}`);
      setSubtitle(`S${nextSeason} E${nextEpisode}`);
      setHandoff(initialHandoff(null));
    },
    [item, season, episode, resetTriedStreamflix, resetResolutionChain, directPlayback, privateVault],
  );

  const resetPlaybackForParty = useCallback(() => {
    resetResolutionChain();
    seekRecoveryRef.current = null;
    confirmedPlayingRef.current = null;
    mountedExtractedRef.current = null;
    setSessionServerId(null);
    setTriedServerIds(new Set());
    setTruncatedFailoverCount(0);
    listedCacheRef.current = null;
    resetTriedStreamflix();
    setPreferredStreamflixSourceId(null);
    setStreamflixSources([]);
    setFallbackDubSources([]);
    setVerifiedDubIds(new Set());
    setSourceRanking([]);
    setActiveStreamflixSourceId(null);
    setExtractorSubtitles([]);
    resolvedRef.current = false;
    retainedSourceRef.current = null;
    retainedServerIdRef.current = null;
    committedSourceRef.current = null;
    setSource(null);
    setNoSource(false);
    setDebugStreamFound(false);
    setEffectiveResumeFrom(undefined);
    setHandoff(initialHandoff(null));
  }, [resetTriedStreamflix, resetResolutionChain]);

  const applyPartyContent = useCallback(
    async (content: PartyContent) => {
      setWaitingForHost(false);
      try {
        const next = await mediaItemFromPartyContent(content);
        setItem(next);
        setSeason(content.season);
        setEpisode(content.episode);
        setTitle(
          content.season != null && content.episode != null
            ? `${getTitle(next)} — S${content.season} E${content.episode}`
            : getTitle(next),
        );
        setSubtitle(
          content.season != null && content.episode != null
            ? `S${content.season} E${content.episode}`
            : undefined,
        );
        resetPlaybackForParty();
      } catch {
        resetPlaybackForParty();
      }
    },
    [resetPlaybackForParty],
  );

  useEffect(() => {
    if (role !== 'host') return;
    send({
      type: 'content',
      content: partyContentFromItem(item, season, episode, imdbId),
    });
    // Title identity only — episode switches use the episode message.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, item.id, item.media_type]);

  useEffect(() => {
    return subscribe((msg) => {
      if (role === 'guest' && msg.type === 'episode') {
        applyPartyEpisode(msg.season, msg.episode);
      }
      if (role === 'guest' && msg.type === 'browse') {
        setWaitingForHost(true);
        resetPlaybackForParty();
      }
      if (role === 'guest' && msg.type === 'content') {
        void applyPartyContent(msg.content);
      }
      if (msg.type === 'ended' && role) {
        stayInRoomOnExitRef.current = false;
        navigation.goBack();
      }
    });
  }, [
    subscribe,
    role,
    applyPartyEpisode,
    applyPartyContent,
    resetPlaybackForParty,
    navigation,
  ]);

  useEffect(() => {
    return () => {
      // The call UI unmounts with this screen, so its camera, microphone and peer
      // connections have to go with it; a host staying in the room keeps the room, not an
      // open capture. `leaveCall` is already the app's idempotent teardown — it does
      // nothing when no call was joined.
      rtcRef.current.leaveCall();
      if (!stayInRoomOnExitRef.current) return;
      if (roleRef.current === 'host') {
        send({ type: 'browse' });
        return;
      }
      if (roleRef.current === 'guest') leaveRoom();
    };
    // Host stays in the room; guests leave. Role is read from a ref so this
    // only runs on unmount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLeaveParty = useCallback(() => {
    stayInRoomOnExitRef.current = false;
    void clearReopenResume();
    leaveRoom();
    navigation.goBack();
  }, [leaveRoom, navigation]);

  const handleBack = useCallback(() => {
    void clearReopenResume();
    navigation.goBack();
  }, [navigation]);

  useEffect(() => {
    const unsub = navigation.addListener('beforeRemove', () => {
      void clearReopenResume();
    });
    return unsub;
  }, [navigation]);

  /**
   * Identity of the currently mounted Player. Bumped on mount, invalidated on
   * teardown, so anything that awaited the network on this instance's behalf can
   * tell whether the screen it was going to navigate is still the one on screen.
   */
  const resolutionEpochRef = useRef(0);
  useEffect(() => {
    const epoch = resolutionEpochRef.current + 1;
    resolutionEpochRef.current = epoch;
    return () => {
      if (resolutionEpochRef.current === epoch) resolutionEpochRef.current = 0;
    };
  }, []);

  const handlePlayRecommendation = useCallback(
    async (next: MediaItem) => {
      if (privateVault) return;
      if (isMovie(next)) {
        navigation.replace('Player', {
          item: next,
          title: getTitle(next),
        });
        return;
      }
      // Captured before the network hop: `resolveFirstAiredEpisode` is a TMDB
      // lookup with no bound of its own, and until now whatever it answered with
      // called `navigation.replace` unconditionally — so a recommendation tapped
      // moments ago could pull the user into a title they had already left, or
      // replace a screen that had since become someone else's. Both the epoch
      // (this instance is gone) and focus (the user went elsewhere in the stack)
      // have to still say "this Player is the thing on screen" before navigating.
      const epoch = resolutionEpochRef.current;
      try {
        const first = await resolveFirstAiredEpisode(next);
        if (!first) return;
        if (epoch !== resolutionEpochRef.current || !navigation.isFocused()) {
          // eslint-disable-next-line no-console
          console.log('[Player]', 'stale recommendation dropped');
          return;
        }
        navigation.replace('Player', {
          item: next,
          title: `${getTitle(next)} — ${first.episode.name}`,
          season: first.season,
          episode: first.episode.episode_number,
          subtitle: `S${first.season} E${first.episode.episode_number}`,
        });
      } catch {
        // Leave the current player if we can't resolve an aired episode.
      }
    },
    [navigation, privateVault],
  );

  // Smart Play races are explicit state (`raceBatch`): they run while
  // REST resolves (hedge), behind an uncertain mount (collecting), and
  // alongside a retained playing source (seek re-extract / manual
  // switch). Debug and Smart-Play-off keep the single chosen server.
  const webviewBatch =
    blockedByOfflineMode ||
    playingDownloaded ||
    privateVault ||
    directPlayback ||
    waitingForHost ||
    noSource
      ? []
      : !smartPlayEnabled || scraperDebugEnabled
        ? usingRestResolver || source
          ? []
          : activeServer.id
            ? [activeServer]
            : []
        : raceBatch.filter((srv) => activeWebviewIds.has(srv.id));

  // Start a plain WebView race when the active server is a WebView
  // server and nothing is resolving/mounted for it yet. A pending
  // handoff (manual switch / failover with the old stream retained)
  // races alongside the retained source.
  useEffect(() => {
    if (
      !gateAuthorized ||
      blockedByOfflineMode ||
      playingDownloaded ||
      privateVault ||
      directPlayback ||
      usingRestResolver ||
      waitingForHost ||
      noSource ||
      !smartPlayEnabled ||
      scraperDebugEnabled ||
      raceBatch.length > 0 ||
      !activeServer.id ||
      isStreamflixServer(activeServer) ||
      isFlixQuestServer(activeServer)
    ) {
      return;
    }
    if (source && handoff.status !== 'pending') return;
    // Anime-first routing: a generic WebView server knows nothing about
    // anime, and a failed race burns the whole deadline before the
    // anime-capable Streamflix chain (Tooniboy) ever gets its turn — the
    // device race log showed 15 WebView attempts and a 45 s total deadline
    // with the anime chain never reached. When the session starts on a
    // plain WebView server for an anime title and the user has made no
    // explicit pick this session, hand the session to the Streamflix chain
    // first; Smart Play failover walks back into the WebView pool after.
    // A hand-picked source (detail-screen picker) needs the same routing:
    // its id lives in the Streamflix chain's listing, not in any WebView
    // server's scrape.
    if (
      (isAnime === true || initialSourceId != null) &&
      sessionServerId == null
    ) {
      const streamflixServer = servers.find(isStreamflixServer);
      if (streamflixServer) {
        setSessionServerId(streamflixServer.id);
        return;
      }
    }
    if (!startWebviewRace('webview')) {
      // Every WebView server already raced/tried this chain: fail over
      // instead of sitting on the loader with nothing scraping.
      onScrapeErrorRef.current([...racedWebviewIdsRef.current]);
    }
  }, [
    gateAuthorized,
    blockedByOfflineMode,
    playingDownloaded,
    privateVault,
    directPlayback,
    usingRestResolver,
    waitingForHost,
    noSource,
    smartPlayEnabled,
    scraperDebugEnabled,
    raceBatch.length,
    activeServer,
    source,
    handoff.status,
    startWebviewRace,
    resolutionRetryNonce,
    isAnime,
    initialSourceId,
    sessionServerId,
    servers,
    setSessionServerId,
  ]);

  const handleBatchScrapeError = useCallback(
    (serverId: string, failure?: ScrapeFailure) => {
      if (terminalWebviewIdsRef.current.has(serverId)) return;
      terminalWebviewIdsRef.current.add(serverId);
      racedWebviewIdsRef.current.add(serverId);
      // Batch 12A: reason per site (timeout/no-match/http-error/
      // js-error/…) + timing in diagnostics; __DEV__ log mirrors it.
      // Codes/counts only — no URLs or tokens.
      recordAttempt({
        server: servers.find((srv) => srv.id === serverId)?.name ?? serverId,
        outcome: 'webview-scrape-error',
        detail: failure ? formatScrapeFailureDetail(failure) : undefined,
        httpStatus: failure?.httpStatus ?? null,
        durationMs: failure?.elapsedMs ?? null,
      });
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.log(
          `[WebViewRace] scrape-error site=${serverId}` +
            (failure
              ? ` ${formatScrapeFailureDetail(failure)} elapsedMs=${failure.elapsedMs}`
              : ''),
        );
      }
      releaseWebviewSlot(serverId);
      if (!smartPlayEnabled || scraperDebugEnabled) {
        onScrapeError([serverId]);
        return;
      }
      checkRaceExhausted();
    },
    [
      smartPlayEnabled,
      scraperDebugEnabled,
      onScrapeError,
      recordAttempt,
      servers,
      checkRaceExhausted,
      releaseWebviewSlot,
    ],
  );

  /**
   * Phase 1.3: the four facts kept separate.
   *
   * `preferred` is the user's persisted choice (`useServers`), never the session
   * failover target — so the rail can state plainly that the app is playing a
   * server the user did not pick. `playing` requires an observed first frame;
   * a resolved source alone is not playback.
   *
   * This must stay ABOVE the early returns below. It used to sit after
   * `if (source)`, so a direct-play launch — which has a source on the very
   * first render — skipped it, and React aborted with "Rendered fewer hooks
   * than expected" instead of opening the player. Any hook added to this screen
   * belongs above the returns for the same reason.
   */
  const playbackStatus = useMemo(() => {
    const serverName = (id: string | null) =>
      id ? (servers.find((s) => s.id === id)?.name ?? id) : '—';
    const rows = describePlaybackStatus({
      preferredServerId: configuredServer.id ?? null,
      handoff,
      playing: playbackConfirmed,
    });
    return {
      preferred: serverName(rows.preferred === '—' ? null : rows.preferred),
      attempting: serverName(rows.attempting === '—' ? null : rows.attempting),
      playing: rows.playing === 'not playing' ? rows.playing : serverName(rows.playing),
      reason: rows.reason,
    };
  }, [configuredServer.id, servers, handoff, playbackConfirmed]);

  // Hidden scrapers render in BOTH branches: loader (race/hedge) and
  // alongside PlayerCore (collecting behind an uncertain mount, seek
  // re-extract, pending handoff). They are muted + opacity-0.
  const needsImdbForWebview = webviewBatch.some((srv) => {
    const pattern = type === 'tv' ? srv.tvUrlPattern : srv.movieUrlPattern;
    return Boolean(pattern?.includes('{imdbId}'));
  });
  const webviewReady = !needsImdbForWebview || imdbSettled;
  const webviewTimeoutFor = (srv: typeof activeServer) =>
    smartPlayEnabled && !scraperDebugEnabled
      ? scrapeBudgetSeconds(srv.scraperTimeoutSeconds)
      : srv.scraperTimeoutSeconds;
  const webviewScrapers =
    webviewReady &&
    webviewBatch.map((srv) => (
      <WebViewScraper
        key={srv.id}
        server={srv}
        tmdbId={item.id}
        imdbId={imdbId}
        type={type}
        season={season}
        episode={episode}
        title={getTitle(item)}
        onDataExtracted={(data) => onExtracted(data, srv)}
        onScrapeFailure={(failure) => handleBatchScrapeError(srv.id, failure)}
        serverName={srv.name}
        debug={scraperDebugEnabled}
        muted={!scraperDebugEnabled}
        autoTap={!scraperDebugEnabled}
        timeoutSeconds={webviewTimeoutFor(srv)}
      />
    ));

  if (!gateAuthorized) {
    return (
      <Box className="flex-1 bg-black">
        <StatusBar hidden />
      </Box>
    );
  }

  if (source) {
    return (
      <Box className="flex-1 bg-black">
      <PlayerCore
        // Keyed on the committed-source serial only. The old key included the
        // active server and source ids, so *starting* a switch remounted the
        // player around the stream that was already playing and restarted it
        // mid-scene (audit finding A3). A new key now happens exactly when
        // `finish` commits a replacement; the pinned-quality retry still bumps
        // it through `mountSerial` because that path re-resolves the source.
        key={`${type === 'tv' ? `${season}-${episode}` : `movie-${item.id}`}-${mountSerial}`}
        source={source}
        title={title}
        subtitle={subtitle}
        item={item}
        season={season}
        episode={episode}
        imdbId={imdbId}
        resumeFrom={effectiveResumeFrom}
        expectedRuntimeMinutes={expectedRuntimeMinutes}
        expectedRuntimeSettled={expectedRuntimeSettled}
        onTruncatedStream={
          playingDownloaded || directPlayback || privateVault
            ? undefined
            : handleTruncatedStream
        }
        onTruncatedDiagnostics={
          playingDownloaded || directPlayback || privateVault
            ? undefined
            : (payload) => {
          // Sanitized diagnostics: expected vs actual runtime, reason.
          // No URLs, keys, or credentials are included.
          if (__DEV__) {
            console.log(
              '[playback] truncated diagnostics:',
              JSON.stringify({
                expected: payload.expectedRuntimeMinutes,
                actualSeconds: payload.actualDurationSeconds,
                isVod: payload.isVod,
                reason: payload.reason,
              }),
            );
          }
        }}
        skipInitialQualityPin={
          qualityRetryNonce > 0 &&
          skipQualityPinForSourceId === activeStreamflixSourceId
        }
        onPinnedQualityFailed={
          playingDownloaded || directPlayback || privateVault
            ? undefined
            : handlePinnedQualityFailed
        }
        onBack={handleBack}
        onLeaveParty={handleLeaveParty}
        onSelectEpisode={
          type === 'tv' && role !== 'guest' && !directPlayback && !privateVault
            ? handleSelectEpisode
            : undefined
        }
        onSelectServer={
          playingDownloaded || directPlayback || privateVault
            ? undefined
            : handleSelectServer
        }
        streamflixSources={
          playingDownloaded || directPlayback || privateVault
            ? []
            : usingRestResolver
              ? streamflixSources
              : fallbackDubSources
        }
        activeStreamflixSourceId={activeStreamflixSourceId}
        onSelectStreamflixSource={
          playingDownloaded || directPlayback || privateVault
            ? undefined
            : handleSelectStreamflixSource
        }
        verifiedDubIds={verifiedDubIds}
        languageProvenDubIds={languageProvenDubIds}
        dubsLoading={dubsLoading}
        extractorSubtitles={extractorSubtitles}
        onPlaybackFailed={
          playingDownloaded
            ? undefined
            : (resumeFromSeconds, detail) =>
                handlePlaybackFailed(resumeFromSeconds, 'error', detail)
        }
        onPlaybackRetry={handlePlaybackRetry}
        onPlaybackConfirmed={handlePlaybackConfirmed}
        onAudioLanguageMismatch={handleAudioLanguageMismatch}
        onLongRebuffer={handleLongRebuffer}
        hasProvenBackup={
          provenBackupTargetKey ===
          `${activeServer.id}:${item.id}:${type}:${season ?? ''}:${episode ?? ''}`
        }
        privateVault={privateVault}
        preferredAudioLanguageOverride={sessionAudioLanguage}
        onManualAudioLanguageChange={handleManualAudioLanguageChange}
        switchingSourceLabel={switchingSourceLabel}
        localSubtitles={localSubtitles}
        isLocalDownload={playingDownloaded || routeIsLocalDownload}
        onPlayRecommendation={handlePlayRecommendation}
      />
      {webviewScrapers}
      </Box>
    );
  }

  // Scrape (or playback) failed on every configured server. Instead of
  // silently loading a sample video, let the user know nothing is playable
  // and give them a way back to the previous screen.
  if (waitingForHost) {
    return (
      <Box className="flex-1 bg-black">
        <StatusBar hidden />
        <PlaybackLoader
          title="Host is picking something else…"
          subtitle="Stay in the room. Playback starts when they choose a title."
        />
        <Pressable
          onPress={handleLeaveParty}
          hitSlop={16}
          style={{
            position: 'absolute',
            top: 24,
            left: Math.max(insets.left, 16),
            zIndex: 10,
          }}
        >
          <Icon as={ArrowLeft} size="xl" className="text-foreground" />
        </Pressable>
      </Box>
    );
  }

  if (blockedByOfflineMode) {
    return (
      <Box className="flex-1 bg-black">
        <StatusBar hidden />
        <Center
          className="flex-1"
          style={{
            paddingVertical: 16,
            paddingHorizontal: 32,
          }}
        >
          <Icon
            as={WifiOff}
            size="xl"
            className="mb-4 text-muted-foreground"
          />
          <Text size="lg" bold className="text-center text-foreground">
            Downloads only mode is on
          </Text>
          <Text size="sm" className="mt-2 text-center text-muted-foreground">
            This title isn&apos;t downloaded on this device. Streaming is paused
            while Offline playback is set to Downloads only.
          </Text>
          <Focusable
            onPress={() => navigation.navigate('Downloads')}
            hasTVPreferredFocus
            className="mt-6 rounded-full border border-border bg-card/95 px-5 py-3"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <HStack space="xs" className="items-center">
              <Icon as={Download} size="sm" className="text-foreground" />
              <Text size="sm" className="text-foreground">
                Open Downloads
              </Text>
            </HStack>
          </Focusable>
          <Focusable
            onPress={() => setStreamAnywayTargetKey(targetKey)}
            className="mt-3 rounded-full border border-border bg-card/95 px-5 py-3"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Text size="sm" className="text-foreground">
              Stream anyway (once)
            </Text>
          </Focusable>
          <Focusable
            onPress={() => setOfflineMode('prefer-downloads')}
            className="mt-3 rounded-full px-5 py-2"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Text size="xs" className="text-muted-foreground">
              Switch to Prefer downloads
            </Text>
          </Focusable>
        </Center>
        <Pressable
          onPress={() => navigation.goBack()}
          hitSlop={16}
          style={{
            position: 'absolute',
            top: 24,
            left: Math.max(insets.left, 16),
            zIndex: 10,
          }}
        >
          <Icon as={ArrowLeft} size="xl" className="text-foreground" />
        </Pressable>
      </Box>
    );
  }

  if (noSource) {
    return (
      <Box className="flex-1 bg-black">
        <StatusBar hidden />
        <Center
          className="flex-1"
          style={{
            paddingVertical: 16,
            paddingHorizontal: 32,
          }}
        >
          <Icon
            as={VideoOff}
            size="xl"
            className="mb-4 text-muted-foreground"
          />
          <Text size="lg" bold className="text-center text-foreground">
            No video available
          </Text>
          <Text size="sm" className="mt-2 text-center text-muted-foreground">
            {!smartPlayEnabled
              ? "We couldn't play this from the server you chose. Smart Play is off, so nothing else was tried — switch server in Settings, or turn Smart Play on."
              : classifyAvailability(
                    attemptLogRef.current
                      .entries()
                      .filter(
                        (e) =>
                          e.outcome === 'extract-miss' ||
                          e.outcome === 'probe-dead',
                      )
                      .map((e) => ({
                        outcome: e.outcome,
                        reason: e.detail,
                        httpStatus: e.httpStatus,
                      })),
                  ) === 'unavailable'
                ? "This episode isn't available from any configured source right now. Trying again in a few minutes won't change that — check back later or try another episode."
                : lastFailure
                ? 'Some sources were found, but none of them started playing.'
                : servers.length > 1
                  ? "We couldn't find a playable stream from any configured server."
                  : "We couldn't find a playable stream from the current server. Try a different server from Settings."}
          </Text>
          {/* A failure this screen cannot recover from on its own still has to
              offer a retry, not just a way out — otherwise the only answer to
              "everything failed" is to leave and tap Play again. */}
          <Focusable
            onPress={handleRetry}
            hasTVPreferredFocus
            className="mt-6 rounded-full border border-border bg-card/95 px-5 py-3"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <HStack space="xs" className="items-center">
              <Icon as={RefreshCw} size="sm" className="text-foreground" />
              <Text size="sm" className="text-foreground">
                Try again
              </Text>
            </HStack>
          </Focusable>
          {diagnosticsCount > 0 ? (
            <Focusable
              onPress={shareDiagnostics}
              className="mt-3 rounded-full border border-border bg-card/95 px-5 py-3"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Text size="sm" className="text-foreground">
                Share diagnostics
              </Text>
            </Focusable>
          ) : null}
        </Center>
        <Pressable
          onPress={() => navigation.goBack()}
          hitSlop={16}
          style={{
            position: 'absolute',
            top: 24,
            left: Math.max(insets.left, 16),
            zIndex: 10,
          }}
        >
          <Icon as={ArrowLeft} size="xl" className="text-foreground" />
        </Pressable>
      </Box>
    );
  }

  // The provider/source rail is developer diagnostics: it only mounts when the
  // resolver debug switch is explicitly on in Settings > Playback. Normal use
  // gets the clean full-screen state below, where no provider name can appear.
  const devRailVisible =
    scraperDebugEnabled && !playingDownloaded && !privateVault && !directPlayback;
  return (
    <Box className="flex-1 bg-black">
      <StatusBar hidden />
      {webviewScrapers}
      {scraperDebugEnabled && !usingRestResolver ? (
        // Debug: keep the WebView visible/interactive — once a stream is
        // found we deliberately keep showing it (see `onExtracted`) instead
        // of switching to the native player, so the page keeps playing the
        // video itself. Just a small status badge on top. Debug-only, so this
        // one badge is allowed to name the server it is waiting on.
        <Center
          className="absolute bottom-6 self-center rounded-full bg-black/80 px-4 py-2"
          pointerEvents="none"
        >
          <Text size="xs" className="text-muted-foreground">
            {debugStreamFound
              ? 'Stream found — playing in WebView (debug)'
              : `Finding stream… (debug, no timeout)${triedServerIds.size ? ` — trying ${activeServer.name}` : ''}`}
          </Text>
        </Center>
      ) : (
        <PlaybackLoader
          title="Preparing playback…"
          subtitle={progressLine}
          rightOffset={devRailVisible ? DEV_NAV_RAIL_WIDTH : 0}
        />
      )}
      {diagnosticsCount > 0 && !scraperDebugEnabled ? (
        <Pressable
          onPress={shareDiagnostics}
          hitSlop={12}
          style={{
            position: 'absolute',
            bottom: 28,
            alignSelf: 'center',
            zIndex: 10,
            borderWidth: 1,
            borderColor: 'rgba(255,255,255,0.25)',
            borderRadius: 999,
            paddingHorizontal: 16,
            paddingVertical: 8,
          }}
        >
          <Text size="xs" className="text-muted-foreground">
            Share diagnostics
          </Text>
        </Pressable>
      ) : null}
      {devRailVisible && (
        <ServerLoadingSideNav
          servers={servers}
          activeServerId={activeServer.id}
          status={playbackStatus}
          triedServerIds={triedServerIds}
          onSelectServer={(id) =>
            handleSelectServer(id, effectiveResumeFrom ?? 0)
          }
          streamflixSources={
            usingRestResolver
              ? streamflixSources.map((s) => ({
                  id: s.id,
                  name: s.name,
                  language: s.language,
                  detail: rankingDetailById.get(s.id),
                }))
              : []
          }
          tryingStreamflixSourceId={tryingStreamflixSource?.id ?? null}
          triedStreamflixIds={triedStreamflixIds}
          onSelectStreamflixSource={
            usingRestResolver
              ? (id) =>
                  handleSelectStreamflixSource(id, effectiveResumeFrom ?? 0)
              : undefined
          }
          canHide={scraperDebugEnabled && !usingRestResolver}
        />
      )}
      <Pressable
        onPress={() => navigation.goBack()}
        hitSlop={16}
        style={{
          position: 'absolute',
          top: 24,
          left: Math.max(insets.left, 16),
          zIndex: 10,
        }}
      >
        <Icon as={ArrowLeft} size="xl" className="text-foreground" />
      </Pressable>
    </Box>
  );
};
