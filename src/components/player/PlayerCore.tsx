import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Video, {
  SelectedTrackType,
  SelectedVideoTrackType,
  TextTrackType,
  type AudioTrack,
  type BufferConfig,
  type ISO639_1,
  type OnAudioTracksData,
  type OnLoadData,
  type OnProgressData,
  type OnPictureInPictureStatusChangedData,
  type OnTextTracksData,
  type OnVideoErrorData,
  type OnVideoTracksData,
  type ReactVideoSource,
  type SelectedTrack,
  type TextTrack,
  type TextTracks,
  type VideoRef,
  type VideoTrack,
} from 'react-native-video';
import {
  Gesture,
  GestureDetector,
} from 'react-native-gesture-handler';
import { FastForward, RotateCcw, RotateCw } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Center } from '@/components/ui/center';
import { HStack } from '@/components/ui/hstack';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import {
  markPlayback,
  recordPlaybackBufferState,
  recordPlaybackError,
  recordPlayerMount,
} from '@/src/utils/playbackTelemetry';
import { LONG_BUFFERING_REBUFFER_MS } from '@/src/utils/issueReport';
import {
  Toast,
  ToastDescription,
  ToastTitle,
  useToast,
} from '@/components/ui/toast';
import { PlaybackOrb } from '@/src/components/player/PlaybackLoader';
import { PlayerControls } from '@/src/components/player/PlayerControls';
import { PlayerEpisodeDrawer } from '@/src/components/player/PlayerEpisodeDrawer';
import { PlayerLockOverlay } from '@/src/components/player/PlayerLockOverlay';
import { PartyLobbyModal } from '@/src/components/party/PartyLobbyModal';
import { PlayerChatDrawer } from '@/src/components/party/PlayerChatDrawer';
import { PlayerChatToast } from '@/src/components/party/PlayerChatToast';
import { PartyCallOverlay } from '@/src/components/party/PartyCallOverlay';
import { PlayerPartyDrawer } from '@/src/components/party/PlayerPartyDrawer';
import { PlayerReactionOverlay } from '@/src/components/party/PlayerReactionOverlay';
import {
  appendFloatingReaction,
  isPartyReaction,
  type FloatingReaction,
} from '@/src/components/party/partyReactions';
import { WatchPartyIntroModal } from '@/src/components/party/WatchPartyIntroModal';
import { partyContentFromItem } from '@/src/party/content';
import {
  PlayerSettingsDrawer,
  type PlaybackSpeed,
  type StreamflixSourceOption,
} from '@/src/components/player/PlayerSettingsDrawer';
import {
  PIP_SUBTITLE_FONT_SIZE,
  SubtitleOverlay,
} from '@/src/components/player/SubtitleOverlay';
import {
  SeriesEndOverlay,
  UpNextOverlay,
  WatchNextOverlay,
} from '@/src/components/player/UpNextOverlay';
import { useControlsVisibility } from '@/src/components/player/useControlsVisibility';
import { formatTime, useTVRemote } from '@/src/components/player/useTVRemote';
import {
  isRtlLanguage,
  languageFromLabel,
} from '@/src/constants/languages';
import {
  detectSubtitleFormatFromUri,
  parseSubtitleText,
} from '@/src/utils/subtitles';
import {
  SUBTITLE_TOAST_MESSAGE,
  claimSubtitleToast,
  combineSubtitleErrors,
  loadFirstReadableSubtitle,
  subtitleCandidateUrls,
  subtitleMediaKey,
} from '@/src/utils/subtitleSearch';
import {
  classifyPlaybackError,
  playbackErrorMessage,
  shouldRetryPinnedQuality,
} from '@/src/utils/playbackErrorMessage';
import {
  decideSeekErrorRecovery,
  isRecoveryDuplicateError,
  seekRecoveryDiagnosticDetail,
  SEEK_RECOVERY_WATCHDOG_MS,
  type LastSeek,
} from '@/src/utils/seekErrorRecovery';
import {
  alternateSourceType,
  isHlsPathname,
  sourceTypeLabel,
  type OnDemandSourceType,
} from '@/src/utils/sourceFormat';
import { clampSubtitleSync } from '@/src/utils/subtitleSync';
import {
  isSleepTimerExpired,
  sleepTimerDeadlineMs,
  sleepTimerNextDelayMs,
  type SleepTimerMinutes,
} from '@/src/utils/sleepTimer';
import {
  AUDIO_SWITCH_CONFIRM_TIMEOUT_MS,
  AUDIO_SWITCH_MAX_PROGRESS_EXTENSIONS,
  audioTracksNotice,
  describeAudioTrackOption,
  enrichAudioTrackOptions,
  evaluateAudioLanguageMismatch,
  evaluateAudioSwitch,
  findPreferredAudioTrackIndex,
  formatAudioTrackLabel,
  hasAudioTrackIndex,
  normalizeAudioLanguageCode,
  resolveActiveAudioIndex,
  shouldExtendAudioSwitchDeadline,
} from '@/src/utils/audioTracks';
import {
  computeHorizontalDragTarget,
  DOUBLE_TAP_ACCUMULATE_WINDOW_MS,
  DOUBLE_TAP_SEEK_SECONDS,
  formatSignedSeekOffset,
  HOLD_TO_2X_MIN_DURATION_MS,
  HORIZONTAL_DRAG_MAX_Y,
  HORIZONTAL_DRAG_MIN_X,
  type HorizontalDragPreview,
  nextSeekFeedbackState,
  resolveDoubleTapZone,
  resolveEffectivePlaybackRate,
  type SeekFeedbackState,
} from '@/src/utils/playerGestures';
import {
  parseStoredSpeed,
  PLAYBACK_SPEED_STORAGE_KEY,
  serializePlaybackSpeed,
} from '@/src/utils/playbackSpeed';
import {
  decideStallAction,
  STALL_BACKUP_FAILOVER_MS,
  STALL_CAP_DOWN_MS,
  STALL_FAILOVER_MS,
} from '@/src/utils/stallPolicy';
import { clearReopenResume, saveReopenResume } from '@/src/utils/reopenResume';
import { useAudioSettings } from '@/src/hooks/useAudioSettings';
import {
  dubOptionsFromRenditions,
  hasProvenDub,
  provenCodesOf,
} from '@/src/utils/dubEvidence';
import { hindiSubtitleFallbackOrder } from '@/src/utils/subtitleSearch';
import { useSubtitleSync } from '@/src/hooks/useSubtitleSync';
import { useContinueWatching } from '@/src/hooks/useContinueWatching';
import { useWatchHistory } from '@/src/hooks/useWatchHistory';
import { useWatchSession } from '@/src/hooks/useWatchSession';
import { useWatchParty } from '@/src/hooks/useWatchParty';
import { useDevicePlaybackLevels } from '@/src/hooks/useDevicePlaybackLevels';
import {
  PARTY_URI_MAX,
  isPartyStreamUri,
  partySourceKind,
  predictedHostTime,
  type PartyChatLine,
} from '@/src/party/protocol';
import {
  UP_NEXT_LEAD_SECONDS,
  useNextEpisode,
} from '@/src/hooks/useNextEpisode';
import { useWatchNextRecommendation } from '@/src/hooks/useWatchNextRecommendation';
import {
  getAndroidBufferConfigValues,
} from '@/src/utils/deviceRecommendations';
import { usePlaybackSettings } from '@/src/hooks/usePlaybackSettings';
import { useServers } from '@/src/hooks/useServers';
import { useSubtitles } from '@/src/hooks/useSubtitles';
import { useSubtitleSettings } from '@/src/hooks/useSubtitleSettings';
import { toResizeMode, useVideoAspect } from '@/src/hooks/useVideoAspect';
import {
  mountQualityCapHeight,
  shouldApplyInitialQuality,
  useVideoQuality,
} from '@/src/hooks/useVideoQuality';
import { File } from 'expo-file-system';
import {
  fetchHlsMasterInfo,
  fetchHlsPlaylistClassification,
  formatResolutionLabel,
  type HlsAudioRendition,
  type HlsPlaylistType,
  type Variant,
} from '@/src/utils/hlsVariants';
import {
  buildPlaybackIdentityKey,
  evaluateTruncation,
  evaluateEndedEarly,
  isTruncationDecisionPending,
  type TruncationReason,
} from '@/src/utils/truncationGuard';
import {
  buildSiblingQualitySources,
  mergeVideoVariants,
  type NativeVariant,
} from '@/src/utils/streamQuality';
import { playbackHeadersFor } from '@/src/services/playbackHeaders';
import type {
  StreamflixSource,
  StreamflixSubtitle,
} from '@/src/services/StreamflixService';
import type { WyzieSubtitle } from '@/src/services/WyzieService';
import { writeNativeVttCache } from '@/src/utils/nativeSubtitleCache';
import { WyzieError, WyzieService } from '@/src/services/WyzieService';
import type { LocalDownloadedSubtitle } from '@/src/services/DownloadService';
import type { Episode, MediaItem } from '@/src/types';
import { isTV } from '@/src/utils/tv';

interface PlayerCoreProps {
  source: ReactVideoSource;
  title: string;
  subtitle?: string;
  item: MediaItem;
  season?: number;
  episode?: number;
  imdbId?: string | null;
  resumeFrom?: number;
  onBack: () => void;
  onLeaveParty?: () => void;
  /** TV only: called when the user picks a different episode from the drawer. */
  onSelectEpisode?: (season: number, episode: Episode) => void;
  /**
   * Called when the user picks a different server from the Settings
   * drawer, with the current playhead so `PlayerScreen` can resume near
   * where playback was after re-resolving against the new server. Omit to
   * hide the Server setting entirely (e.g. while playing a local download,
   * where there's no scraper to re-run).
   */
  onSelectServer?: (serverId: string, resumeFrom: number) => void;
  streamflixSources?: StreamflixSource[];
  activeStreamflixSourceId?: string | null;
  onSelectStreamflixSource?: (
    id: string,
    resumeFrom: number,
    opts?: { languageCode?: string },
  ) => void;
  /** Alive (probe ok/uncertain) dub source ids. Not language proof. */
  verifiedDubIds?: ReadonlySet<string>;
  /** Source ids whose claimed language the stream itself declared. */
  languageProvenDubIds?: ReadonlySet<string>;
  dubsLoading?: boolean;
  extractorSubtitles?: StreamflixSubtitle[];
  /**
   * Called when the resolved stream fails to actually play (native
   * `<Video>` error) with the current playhead, so `PlayerScreen` can fail
   * over to another server instead of leaving the inline error card up.
   */
  onPlaybackFailed?: (resumeFrom: number, detail?: string) => void;
  /**
   * Fired when the player recovers IN PLACE instead of failing over: a
   * seek-shaped error rebuilt at the seek target, or a parsing error
   * retried once with the alternate container type. Carries a redacted
   * diagnostics detail (error kind / types only) so the screen can log
   * the attempt and re-arm its startup watchdog for the rebuild.
   */
  onPlaybackRetry?: (
    detail: string,
    targetSeconds?: number,
    fromSeconds?: number,
  ) => void;
  /**
   * Fired the first time the native player reports a real load (`onLoad`) for
   * the source it was mounted with. This is the only signal that distinguishes
   * "a host handed us a URL" from "playback actually started", so
   * `PlayerScreen` uses it to close its startup watchdog.
   */
  onPlaybackConfirmed?: () => void;
  /**
   * Offline captions bundled with a completed download. When present,
   * `useSubtitles` skips the Wyzie network search and loads these files.
   */
  localSubtitles?: LocalDownloadedSubtitle[];
  /**
   * Playing a completed download. Native decode errors then tell the user
   * to delete and re-download instead of implying a stream/server failure.
   */
  isLocalDownload?: boolean;
  /** Mobile: play a recommended title after the current video ends. */
  onPlayRecommendation?: (item: MediaItem) => void;
  /** Private VIP mode: exclude playback from Continue Watching, Watch History, resume, and telemetry. */
  privateVault?: boolean;
  /** Immediate per-session audio language override set when switching dub sources. */
  preferredAudioLanguageOverride?: string | null;
  /** Called when the user explicitly selects an audio track or switches dub language in-place. */
  onManualAudioLanguageChange?: (languageCode: string | null) => void;
  /**
   * Fired when a source claimed a specific audio dub language (e.g. Hindi)
   * but the loaded media tracks do not include that language at all.
   */
  onAudioLanguageMismatch?: (claimedLanguage: string, resumeFrom: number) => void;
  /**
   * Fired once when a mid-playback rebuffer lasts at least
   * LONG_BUFFERING_REBUFFER_MS, so the screen can file a long-buffering issue.
   */
  onLongRebuffer?: (durationMs: number) => void;
  /**
   * A proven backup source is already resolved for this target:
   * a continuous stall then switches at STALL_BACKUP_FAILOVER_MS
   * (7s) instead of cap-down at 10s / failover at 30s.
   */
  hasProvenBackup?: boolean;
  /**
   * Expected length of this title in minutes (TMDB runtime / episode runtime).
   * When set, a stream whose reported duration is drastically shorter is
   * treated as truncated and reported via `onTruncatedStream` so the screen
   * can fail over to a source that actually carries the full film.
   */
  expectedRuntimeMinutes?: number | null;
  /**
   * True once the expected-runtime lookup has settled — either it returned a
   * runtime or it failed. While this is false the truncation guard waits
   * instead of deciding, so a runtime that arrives late is still used.
   */
  expectedRuntimeSettled?: boolean;
  /**
   * The loaded stream's duration is drastically shorter than the title's
   * expected runtime (e.g. 20 min of a 3-hour movie). Fires once per mounted
   * source with the stream's duration and the current playhead.
   */
  onTruncatedStream?: (
    durationSeconds: number,
    resumeFrom: number,
    reason?: 'truncated' | 'wrong-content',
  ) => void;
  /**
   * Sanitized diagnostics for truncated-stream detection. Receives the
   * expected and actual runtimes plus a machine-readable reason so the screen
   * can log or surface the detection without leaking URLs or keys.
   */
  onTruncatedDiagnostics?: (
    payload: {
      expectedRuntimeMinutes: number | null;
      actualDurationSeconds: number | null;
      isVod: boolean;
      reason: TruncationReason;
    },
  ) => void;
  /**
   * Skip re-applying the persisted preferred-quality pin on this mount. Used
   * by the pinned-quality retry: when a pinned rendition errors, the screen
   * remounts the SAME stream with this flag so playback restarts on adaptive
   * quality instead of pinning the rendition that just failed.
   */
  skipInitialQualityPin?: boolean;
  /**
   * The user's pinned quality rendition failed in the native player (while
   * the stream itself may be perfectly fine at other renditions). The screen
   * gets one chance to remount the same stream on adaptive quality before
   * failing the whole source over.
   */
  onPinnedQualityFailed?: (resumeFrom: number, qualityLabel: string) => void;
  /** Non-blocking indicator label shown while a manual source or dub switch resolves in the background. */
  switchingSourceLabel?: string | null;
}

/** Android has no PiP concept below API 26; iOS/tvOS support it wherever the
 * OS itself does. There's no react-native-video free function for this,
 * unlike expo-video's `isPictureInPictureSupported()`. */
const isPipSupported = (): boolean =>
  Platform.OS === 'ios' ||
  (Platform.OS === 'android' && Number(Platform.Version) >= 26);

/** Approximates expo-video's old `preferredForwardBufferDuration` (seconds)
 * as ExoPlayer `bufferConfig` (ms-based) for Android. iOS uses the RNV
 * top-level `preferredForwardBufferDuration` prop directly instead.
 * `cacheSizeMB` approximates the old `useCaching: true` — expo-video's
 * persistent cache only ever worked for HLS on Android anyway (iOS/
 * AVFoundation never supported HLS caching), so this preserves that half
 * of the behavior without needing a per-request opt-in.
 *
 * The ms bounds are clamped to a RAM-derived ceiling in
 * `getAndroidBufferConfigValues`: `minBufferMs`/`maxBufferMs` are resident
 * buffers, so a long forward-buffer setting on a small device used to ask for
 * more memory than the handset had (audit finding B1). */
const toAndroidBufferConfig = (
  forwardBufferSeconds: number,
  totalMemoryBytes: number | null,
): BufferConfig => getAndroidBufferConfigValues(forwardBufferSeconds, totalMemoryBytes);

type PlaybackStatus = 'loading' | 'ready' | 'error';

/** Prefix on a subtitle picker id that came from the stream rather than a sidecar file. */
const EMBEDDED_PREFIX = 'embedded:';

/**
 * Owns the react-native-video player instance and all playback UI. Created
 * once with a final, resolved source so the player is never recreated
 * mid-playback — sidecar subtitle tracks arriving go through the
 * imperative `VideoRef.setSource()` call instead of changing the `source`
 * prop. HLS quality stays on the master URI and is pinned with
 * `selectedVideoTrack` / `maxBitRate`.
 */
export const PlayerCore = ({
  source,
  title,
  subtitle,
  item,
  season,
  episode,
  imdbId,
  resumeFrom,
  onBack,
  onLeaveParty,
  onSelectEpisode,
  onSelectServer,
  streamflixSources = [],
  activeStreamflixSourceId,
  onSelectStreamflixSource,
  verifiedDubIds,
  languageProvenDubIds,
  dubsLoading = false,
  extractorSubtitles = [],
  onPlaybackFailed,
  onPlaybackRetry,
  onPlaybackConfirmed,
  localSubtitles,
  isLocalDownload = false,
  onPlayRecommendation,
  privateVault = false,
  preferredAudioLanguageOverride = null,
  onManualAudioLanguageChange,
  onAudioLanguageMismatch,
  onLongRebuffer,
  hasProvenBackup = false,
  expectedRuntimeMinutes = null,
  expectedRuntimeSettled = false,
  onTruncatedStream,
  onTruncatedDiagnostics,
  skipInitialQualityPin = false,
  onPinnedQualityFailed,
  switchingSourceLabel = null,
}: PlayerCoreProps) => {
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const isFocused = useIsFocused();
  const { servers, activeServer } = useServers();
  const { upsert, advanceEpisode } = useContinueWatching();
  const { recordWatch } = useWatchHistory();
  const {
    settings: audioSettings,
    loaded: audioSettingsLoaded,
    getTitleLanguage,
    rememberTitleLanguage,
  } = useAudioSettings();
  // Per-session explicit dub pick beats persisted memory, which beats the
  // global preference; all beat a source's claimed dub language.
  const wantedAudioLanguage =
    preferredAudioLanguageOverride ??
    getTitleLanguage(item.media_type, item.id) ??
    audioSettings.preferredLanguage;
  const wantedAudioLanguageRef = useRef(wantedAudioLanguage);
  wantedAudioLanguageRef.current = wantedAudioLanguage;
  const toast = useToast();
  const { note: noteWatchSession } = useWatchSession(item, season, episode);
  const {
    enabled: partyEnabled,
    role: partyRole,
    room: partyRoom,
    memberId: partyMemberId,
    chat: partyChat,
    displayName: partyDisplayName,
    send: sendParty,
    subscribe: subscribeParty,
    leaveRoom,
    rtc,
    joinNotice,
  } = useWatchParty();
  const [partyOpen, setPartyOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [chatToast, setChatToast] = useState<PartyChatLine | null>(null);
  const prevChatLen = useRef(0);
  const [partyIntroOpen, setPartyIntroOpen] = useState(false);
  const [partyLobbyOpen, setPartyLobbyOpen] = useState(false);
  const [callTilesHidden, setCallTilesHidden] = useState(false);
  const waitingForGuestsRef = useRef(false);
  const lastSavedRef = useRef(0);
  const didResumeRef = useRef(false);
  // Set right before autoplay hands off to the next episode. Guards the
  // unmount cleanup below from clobbering the Continue Watching entry we
  // just re-pointed at the next episode (see `playNextEpisode`).
  const advancingRef = useRef(false);
  // Latest position/duration mirrored into refs so unmount cleanup never
  // touches the (already released) player during back navigation.
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [pipActive, setPipActive] = useState(false);
  // Session-only, like the subtitle offset: a screen left locked would be worse
  // than useless the next time something plays here. `PlayerScreen` remounts
  // `PlayerCore` on any source or episode change, which is what resets it.
  const [locked, setLocked] = useState(false);
  // Persisted app-wide (`flick.playbackSpeed`): the speed picked in the
  // settings drawer carries into the next video. Hydrated once per mount
  // below; hold-to-2x stays a transient override on top of this base rate.
  const [playbackRate, setPlaybackRate] = useState<PlaybackSpeed>(1);
  // Set when the user picks a speed this mount, so a late hydration read
  // (or joining a watch party) never stomps their explicit choice.
  const speedTouchedRef = useRef(false);
  const partyRoleRef = useRef(partyRole);
  partyRoleRef.current = partyRole;
  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(PLAYBACK_SPEED_STORAGE_KEY)
      .then((raw) => {
        if (cancelled || speedTouchedRef.current) return;
        // Watch party playback is clock-synced to the host: a persisted
        // personal rate would fight the sync, so party mounts stay Normal.
        if (partyRoleRef.current) return;
        const stored = parseStoredSpeed(raw);
        if (stored != null) setPlaybackRate(stored);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  // Joining a party after the persisted rate was applied: fall back to
  // Normal for sync, unless the user explicitly picked a speed this mount.
  useEffect(() => {
    if (partyRole && !speedTouchedRef.current) setPlaybackRate(1);
  }, [partyRole]);
  const handleSelectSpeed = useCallback((speed: PlaybackSpeed) => {
    speedTouchedRef.current = true;
    setPlaybackRate(speed);
    const serialized = serializePlaybackSpeed(speed);
    if (serialized != null) {
      AsyncStorage.setItem(PLAYBACK_SPEED_STORAGE_KEY, serialized).catch(
        () => {},
      );
    }
  }, []);
  const [sleepTimerMinutes, setSleepTimerMinutes] =
    useState<SleepTimerMinutes>(0);
  const sleepTimerDeadlineRef = useRef<number | null>(null);
  const sleepTimerHandleRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const clearSleepTimerHandle = useCallback(() => {
    if (sleepTimerHandleRef.current != null) {
      clearTimeout(sleepTimerHandleRef.current);
      sleepTimerHandleRef.current = null;
    }
  }, []);
  const enforceSleepTimer = useCallback(
    (reschedule = false) => {
      const deadline = sleepTimerDeadlineRef.current;
      if (deadline == null) return false;
      const now = Date.now();
      if (isSleepTimerExpired(deadline, now)) {
        clearSleepTimerHandle();
        sleepTimerDeadlineRef.current = null;
        setSleepTimerMinutes(0);
        setPaused(true);
        return true;
      }
      // Only reschedule on resume / early timeout wakeup so onProgress ticks
      // stay a single timestamp comparison with no timer churn.
      if (reschedule) {
        clearSleepTimerHandle();
        const delay = sleepTimerNextDelayMs(deadline, now);
        if (delay != null) {
          sleepTimerHandleRef.current = setTimeout(() => {
            enforceSleepTimer(true);
          }, delay);
        }
      }
      return false;
    },
    [clearSleepTimerHandle],
  );
  useEffect(() => {
    const deadline = sleepTimerDeadlineMs(sleepTimerMinutes, Date.now());
    sleepTimerDeadlineRef.current = deadline;
    clearSleepTimerHandle();
    if (deadline == null) return;
    const delay = sleepTimerNextDelayMs(deadline, Date.now());
    if (delay != null) {
      sleepTimerHandleRef.current = setTimeout(() => {
        enforceSleepTimer(true);
      }, delay);
    }
    return () => {
      clearSleepTimerHandle();
      sleepTimerDeadlineRef.current = null;
    };
  }, [sleepTimerMinutes, clearSleepTimerHandle, enforceSleepTimer]);
  const [holding2x, setHolding2x] = useState(false);
  const [seekFeedback, setSeekFeedback] = useState<SeekFeedbackState | null>(null);
  const seekFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const [adjustingControl, setAdjustingControl] = useState(false);
  const [dragSeekPreview, setDragSeekPreview] = useState<HorizontalDragPreview | null>(null);
  const dragSeekStartRef = useRef(0);
  const dragSeekTargetRef = useRef<number | null>(null);
  const optimisticSeekRef = useRef<{ target: number; expiresAt: number } | null>(null);
  const effectivePlaybackRate = resolveEffectivePlaybackRate(
    playbackRate,
    holding2x,
  );
  const {
    volume,
    setVolume,
    brightness,
    onBrightnessChange: handleBrightnessChange,
    videoVolume,
  } = useDevicePlaybackLevels();
  const { aspect, setAspect } = useVideoAspect();
  const videoRef = useRef<VideoRef>(null);
  const isTVShow = item.media_type === 'tv';
  const pipSupported = isPipSupported();
  const enterPip = useCallback(() => {
    videoRef.current?.enterPictureInPicture();
  }, []);

  // The Settings drawer only needs to hand back a server id — the live
  // playhead (for resuming near the same spot after the switch) is read
  // from the ref `PlayerScreen` doesn't have access to. Close the Modal
  // first and defer the unmount-triggering parent switch slightly so
  // Android's WindowManager never ANRs tearing down an open Modal + Video.
  const switchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (switchTimerRef.current) clearTimeout(switchTimerRef.current);
    };
  }, []);

  useEffect(() => {
    // Count every mount: `player_mount` keeps its first-occurrence meaning for
    // the startup timeline, while the session summary reports how many times
    // this target actually mounted the player (audit finding F1).
    recordPlayerMount();
  }, []);

  const handleSelectServer = useCallback(
    (id: string) => {
      const resumeAt = currentTimeRef.current;
      setSettingsOpen(false);
      if (switchTimerRef.current) clearTimeout(switchTimerRef.current);
      switchTimerRef.current = setTimeout(() => {
        switchTimerRef.current = null;
        onSelectServer?.(id, resumeAt);
      }, 90);
    },
    [onSelectServer],
  );

  const [audioTracks, setAudioTracks] = useState<AudioTrack[]>([]);
  const [hlsAudioRenditions, setHlsAudioRenditions] = useState<
    HlsAudioRendition[]
  >([]);
  // Whether the player has answered at all. Without it an empty menu cannot tell
  // "this stream has no separable audio" from "tracks have not arrived yet".
  const [audioTracksReported, setAudioTracksReported] = useState(false);
  const [selectedAudioIndex, setSelectedAudioIndex] = useState<number | null>(
    null,
  );
  const selectedAudioIndexRef = useRef<number | null>(null);
  selectedAudioIndexRef.current = selectedAudioIndex;
  const audioTracksRef = useRef<AudioTrack[]>([]);
  const hlsAudioRenditionsRef = useRef<HlsAudioRendition[]>([]);
  // Language codes actually detected in the loaded media's native audio tracks,
  // distinct from the source metadata's claimed language. Used to report
  // availability accurately: a provider may claim "Hindi" while the stream
  // only contains Japanese.
  const detectedLanguagesRef = useRef<Set<string>>(new Set());
  const hlsRenditionsSettledRef = useRef(false);
  const manualAudioPickRef = useRef(false);
  const [manualAudioPickState, setManualAudioPickState] = useState(false);
  const defaultAudioIndexRef = useRef<number | null>(null);
  const [defaultAudioFallbackIndex, setDefaultAudioFallbackIndex] = useState<number | null>(null);
  const audioMismatchFiredRef = useRef(false);
  const onManualAudioLanguageChangeRef = useRef(onManualAudioLanguageChange);
  onManualAudioLanguageChangeRef.current = onManualAudioLanguageChange;
  const onAudioLanguageMismatchRef = useRef(onAudioLanguageMismatch);
  onAudioLanguageMismatchRef.current = onAudioLanguageMismatch;
  const onLongRebufferRef = useRef(onLongRebuffer);
  onLongRebufferRef.current = onLongRebuffer;
  const longRebufferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const stallFailoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const stallBackupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const hasProvenBackupRef = useRef(hasProvenBackup);
  hasProvenBackupRef.current = hasProvenBackup;
  const clearLongRebufferTimer = useCallback(() => {
    if (longRebufferTimerRef.current) {
      clearTimeout(longRebufferTimerRef.current);
      longRebufferTimerRef.current = null;
    }
    if (stallFailoverTimerRef.current) {
      clearTimeout(stallFailoverTimerRef.current);
      stallFailoverTimerRef.current = null;
    }
    if (stallBackupTimerRef.current) {
      clearTimeout(stallBackupTimerRef.current);
      stallBackupTimerRef.current = null;
    }
  }, []);
  useEffect(() => clearLongRebufferTimer, [clearLongRebufferTimer]);
  const audioSwitchTokenRef = useRef(0);
  const pendingAudioSwitchRef = useRef<{
    token: number;
    targetIndex: number | null;
    targetLabel: string;
    previousSelected: number | null;
    /** How many times the deadline has been extended on observed progress. */
    progressReports: number;
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);
  const claimedSourceLanguage = useMemo(() => {
    const active = streamflixSources?.find((s) => s.id === activeStreamflixSourceId);
    return active?.language?.trim() || null;
  }, [streamflixSources, activeStreamflixSourceId]);
  const claimedSourceLanguageRef = useRef(claimedSourceLanguage);
  claimedSourceLanguageRef.current = claimedSourceLanguage;
  // Proven language codes of the active source (inspected renditions),
  // for the same evidence gate the drawer labels tracks with. A WebView
  // server (e.g. ScreenScape) has no active Streamflix source, so this
  // is empty and a single muxed track's tag stays a claim (QA115).
  const liveMultiAudioOptions = useMemo(
    () => dubOptionsFromRenditions(hlsAudioRenditions),
    [hlsAudioRenditions],
  );
  // Only multi-audio masters (>= 2 distinct declared languages) corroborate
  // tracks directly in PlayerCore; single-rendition streams stay gated by
  // probe evidence (QA115: never upgrade a sole muxed track tag).
  const liveAudioProvenCodes = useMemo(
    () =>
      liveMultiAudioOptions.length >= 2
        ? liveMultiAudioOptions.map((o) => o.languageCode)
        : [],
    [liveMultiAudioOptions],
  );
  const activeProvenCodesRef = useRef<string[]>([]);
  {
    const active = streamflixSources?.find(
      (s) => s.id === activeStreamflixSourceId,
    );
    const sourceCodes = active
      ? provenCodesOf({
          ...active,
          languageProven: Boolean(
            languageProvenDubIds?.has(active.id) || active.languageProven,
          ),
        })
      : [];
    activeProvenCodesRef.current = Array.from(
      new Set([...sourceCodes, ...liveAudioProvenCodes]),
    );
  }

  const clearPendingAudioSwitch = useCallback(() => {
    const pending = pendingAudioSwitchRef.current;
    if (pending?.timer != null) clearTimeout(pending.timer);
    pendingAudioSwitchRef.current = null;
  }, []);

  useEffect(() => () => clearPendingAudioSwitch(), [clearPendingAudioSwitch]);

  const showAudioSwitchProblem = useCallback(
    (description: string) => {
      toast.show({
        placement: 'top',
        duration: 3200,
        render: ({ id }) => (
          <Toast nativeID={id} action="warning" variant="solid">
            <ToastTitle>Audio track unavailable</ToastTitle>
            <ToastDescription>{description}</ToastDescription>
          </Toast>
        ),
      });
    },
    [toast],
  );

  const restoreAudioSelection = useCallback((previousSelected: number | null) => {
    const restored =
      previousSelected != null &&
      hasAudioTrackIndex(audioTracksRef.current, previousSelected)
        ? previousSelected
        : null;
    selectedAudioIndexRef.current = restored;
    setSelectedAudioIndex(restored);
    return restored;
  }, []);

  const armAudioSwitchTimer = useCallback(
    (token: number, targetLabel: string) =>
      setTimeout(() => {
        const current = pendingAudioSwitchRef.current;
        if (!current || current.token !== token) return;
        const verdict =
          current.targetIndex != null
            ? evaluateAudioSwitch(audioTracksRef.current, current.targetIndex)
            : 'failed';
        // Silence must NOT self-extend the timer — only fresh `pending`
        // reports observed in `onAudioTracks` extend the deadline.
        pendingAudioSwitchRef.current = null;
        if (verdict === 'confirmed' || verdict === 'unconfirmed') return;
        restoreAudioSelection(current.previousSelected);
        showAudioSwitchProblem(
          `Couldn't confirm “${targetLabel}”. Restored the previous audio track.`,
        );
      }, AUDIO_SWITCH_CONFIRM_TIMEOUT_MS),
    [restoreAudioSelection, showAudioSwitchProblem],
  );

  const beginAudioSwitch = useCallback(
    (
      targetIndex: number | null,
      previousSelected: number | null,
      targetLabel: string,
    ) => {
      const existing = pendingAudioSwitchRef.current;
      if (existing?.timer != null) clearTimeout(existing.timer);
      const token = audioSwitchTokenRef.current + 1;
      audioSwitchTokenRef.current = token;
      if (targetIndex == null) {
        pendingAudioSwitchRef.current = null;
        return;
      }
      pendingAudioSwitchRef.current = {
        token,
        targetIndex,
        targetLabel,
        previousSelected,
        progressReports: 0,
        timer: armAudioSwitchTimer(token, targetLabel),
      };
    },
    [armAudioSwitchTimer],
  );

  const evaluateAudioMismatch = useCallback(() => {
    if (audioMismatchFiredRef.current) return;
    const claimed = claimedSourceLanguageRef.current?.trim();
    if (!claimed) return;
    const claimedNorm = normalizeAudioLanguageCode(claimed);
    if (!claimedNorm) return;
    // If the claimed language is actually detected in the loaded media's
    // native audio tracks, it is genuinely available — no mismatch.
    if (detectedLanguagesRef.current.has(claimedNorm)) return;
    // Wait for the master manifest: native callbacks can arrive before the
    // HLS audio renditions are known, and firing early caused false failovers.
    const mismatch = evaluateAudioLanguageMismatch({
      claimedLanguage: claimedSourceLanguageRef.current,
      tracks: audioTracksRef.current,
      hlsRenditions: hlsAudioRenditionsRef.current,
      hlsSettled: hlsRenditionsSettledRef.current,
    });
    if (!mismatch) return;
    audioMismatchFiredRef.current = true;
    onAudioLanguageMismatchRef.current?.(mismatch, currentTimeRef.current);
  }, []);

  const onAudioTracks = useCallback(
    (data: OnAudioTracksData) => {
      const tracks = data.audioTracks ?? [];
      audioTracksRef.current = tracks;
      setAudioTracks(tracks);
      setAudioTracksReported(true);
      // Rebuild the set of languages actually present in this stream.
      const detected = new Set<string>();
      for (const track of tracks) {
        const code =
          normalizeAudioLanguageCode(track.language) ||
          normalizeAudioLanguageCode(track.title);
        if (code) detected.add(code);
      }
      detectedLanguagesRef.current = detected;

      // Transient empty callbacks during period transitions or sidecar subtitle
      // reloads must NOT wipe the user's manual selection or trigger re-auto-select.
      if (tracks.length === 0) {
        evaluateAudioMismatch();
        return;
      }

      // Default index is a fallback for the "Default" pick; it must stay valid
      // when the native track list changes, not stay frozen at first report.
      if (
        defaultAudioIndexRef.current == null ||
        !hasAudioTrackIndex(tracks, defaultAudioIndexRef.current)
      ) {
        const nextDefault =
          tracks.find((t) => t.selected)?.index ?? tracks[0]?.index ?? null;
        defaultAudioIndexRef.current = nextDefault;
        setDefaultAudioFallbackIndex(nextDefault);
      }

      const pending = pendingAudioSwitchRef.current;
      if (pending) {
        if (pending.targetIndex == null) {
          clearPendingAudioSwitch();
        } else {
          const verdict = evaluateAudioSwitch(tracks, pending.targetIndex);
          if (verdict === 'confirmed' || verdict === 'unconfirmed') {
            clearPendingAudioSwitch();
          } else if (
            verdict === 'pending' &&
            shouldExtendAudioSwitchDeadline(pending.progressReports)
          ) {
            if (pending.timer != null) clearTimeout(pending.timer);
            pending.progressReports += 1;
            pending.timer = armAudioSwitchTimer(
              pending.token,
              pending.targetLabel,
            );
          }
        }
      }

      const selected = selectedAudioIndexRef.current;
      if (selected != null && !hasAudioTrackIndex(tracks, selected)) {
        const failedPending =
          pending != null && pending.targetIndex === selected;
        clearPendingAudioSwitch();
        if (failedPending) {
          restoreAudioSelection(pending.previousSelected);
          const keepManual = selectedAudioIndexRef.current != null;
          manualAudioPickRef.current = keepManual;
          setManualAudioPickState(keepManual);
          showAudioSwitchProblem(
            'That audio track disappeared before it could be confirmed. Restored the previous audio track.',
          );
        } else if (manualAudioPickRef.current) {
          selectedAudioIndexRef.current = null;
          setSelectedAudioIndex(null);
          manualAudioPickRef.current = false;
          setManualAudioPickState(false);
          showAudioSwitchProblem(
            'The selected audio track is no longer available.',
          );
        }
      }

      // Respect explicit '' ("Original / Default") instead of falling through
      // to a provider's claimed language.
      const targetLang =
        wantedAudioLanguageRef.current === ''
          ? ''
          : wantedAudioLanguageRef.current || claimedSourceLanguageRef.current;
      if (!manualAudioPickRef.current && targetLang) {
        const preferred = findPreferredAudioTrackIndex(tracks, targetLang);
        if (preferred !== null) {
          selectedAudioIndexRef.current = preferred;
          setSelectedAudioIndex(preferred);
          evaluateAudioMismatch();
          return;
        }
      }
      evaluateAudioMismatch();
    },
    [
      armAudioSwitchTimer,
      clearPendingAudioSwitch,
      evaluateAudioMismatch,
      restoreAudioSelection,
      showAudioSwitchProblem,
    ],
  );

  // If the native player omitted ISO language tags on its reported audio tracks
  // but the HLS master manifest (#EXT-X-MEDIA:TYPE=AUDIO) named them, resolve
  // the user's preferred audio track as soon as both lists are available.
  useEffect(() => {
    if (
      manualAudioPickRef.current ||
      selectedAudioIndex != null ||
      (!audioSettingsLoaded && preferredAudioLanguageOverride == null) ||
      !wantedAudioLanguage ||
      !audioTracks.length ||
      !hlsAudioRenditions.length
    ) {
      return;
    }
    const targetCode = normalizeAudioLanguageCode(wantedAudioLanguage);
    if (!targetCode) return;
    const enriched = enrichAudioTrackOptions(audioTracks, hlsAudioRenditions);
    const match = enriched.find(
      (opt) =>
        opt.languageCode === targetCode ||
        normalizeAudioLanguageCode(opt.label) === targetCode,
    );
    if (match != null) {
      selectedAudioIndexRef.current = match.index;
      setSelectedAudioIndex(match.index);
    }
  }, [
    audioTracks,
    hlsAudioRenditions,
    audioSettingsLoaded,
    preferredAudioLanguageOverride,
    wantedAudioLanguage,
    selectedAudioIndex,
  ]);

  // Settings/memory may hydrate after native tracks were already reported
  // (cold start straight into the player): re-run auto-selection once the
  // wanted language is known, unless the user already picked manually.
  useEffect(() => {
    if ((!audioSettingsLoaded && preferredAudioLanguageOverride == null) || manualAudioPickRef.current) return;
    const tracks = audioTracksRef.current;
    if (!tracks.length || !wantedAudioLanguage) return;
    const preferred = findPreferredAudioTrackIndex(
      tracks,
      wantedAudioLanguage,
    );
    if (preferred !== null && preferred !== selectedAudioIndexRef.current) {
      selectedAudioIndexRef.current = preferred;
      setSelectedAudioIndex(preferred);
    }
  }, [audioSettingsLoaded, preferredAudioLanguageOverride, wantedAudioLanguage]);

  const handleSelectAudio = useCallback(
    (index: number | null) => {
      const previousSelected = selectedAudioIndexRef.current;
      if (index != null && !hasAudioTrackIndex(audioTracksRef.current, index)) {
        showAudioSwitchProblem(
          'That audio track is not available on this stream.',
        );
        return;
      }
      manualAudioPickRef.current = true;
      setManualAudioPickState(true);
      if (index == null) {
        selectedAudioIndexRef.current = null;
        setSelectedAudioIndex(null);
        onManualAudioLanguageChangeRef.current?.(null);
        const defaultIndex = hasAudioTrackIndex(
          audioTracksRef.current,
          defaultAudioIndexRef.current,
        )
          ? defaultAudioIndexRef.current
          : null;
        if (defaultIndex != null && previousSelected !== null) {
          beginAudioSwitch(defaultIndex, previousSelected, 'Default');
        } else {
          clearPendingAudioSwitch();
        }
        return;
      }
      const target = audioTracksRef.current.find(
        (track, position) => (track.index ?? position) === index,
      );
      // Only a confirmed language is remembered for the title — never a
      // source claim, and never a single muxed track's own tag, which is
      // the same claim wearing the stream's clothes (QA115: Hindi audio
      // tagged English). `describeAudioTrackOption` is the drawer's
      // gate; memory must not be more credulous than the label.
      const rememberPickedLanguage = () => {
        const option = enrichAudioTrackOptions(
          audioTracksRef.current,
          hlsAudioRenditionsRef.current,
        ).find((opt) => opt.index === index);
        const display = option
          ? describeAudioTrackOption(option, {
              trackCount: audioTracksRef.current.length,
              provenLanguageCodes: activeProvenCodesRef.current,
            })
          : undefined;
        // Clear any stale sessionAudioLanguage override from an earlier dub
        // switch when the user manually switches tracks in-player.
        onManualAudioLanguageChangeRef.current?.(
          display?.languageConfirmed ? (display.languageCode ?? null) : null,
        );
        if (privateVault) return;
        rememberTitleLanguage(
          item.media_type,
          item.id,
          display?.languageConfirmed ? display.languageCode : undefined,
        );
      };
      if (target?.selected === true) {
        // The player already confirms this track is active; still make the
        // explicit pick sticky so auto-selection can never overwrite it.
        clearPendingAudioSwitch();
        selectedAudioIndexRef.current = index;
        setSelectedAudioIndex(index);
        rememberPickedLanguage();
        return;
      }
      selectedAudioIndexRef.current = index;
      setSelectedAudioIndex(index);
      rememberPickedLanguage();
      const label = formatAudioTrackLabel(
        target?.title || target?.language || `Track ${index + 1}`,
      );
      beginAudioSwitch(index, previousSelected, label);
    },
    [beginAudioSwitch, clearPendingAudioSwitch, item.id, item.media_type, privateVault, rememberTitleLanguage, showAudioSwitchProblem],
  );

  const handleSelectStreamflixSource = useCallback(
    (id: string, languageCode?: string) => {
      const targetCode = normalizeAudioLanguageCode(languageCode);
      // Multi-audio streams list every proven language under the same sourceId.
      // Switching to another language on the active source must change the
      // native audio track directly instead of no-oping or relaunching.
      if (activeStreamflixSourceId && id === activeStreamflixSourceId && targetCode) {
        const match = enrichAudioTrackOptions(
          audioTracksRef.current,
          hlsAudioRenditionsRef.current,
        ).find(
          (opt) =>
            opt.languageCode === targetCode ||
            normalizeAudioLanguageCode(opt.label) === targetCode,
        );
        if (match != null) {
          onManualAudioLanguageChangeRef.current?.(targetCode);
          handleSelectAudio(match.index);
        } else {
          showAudioSwitchProblem(
            'That audio language is not available on the current stream.',
          );
        }
        return;
      }
      const resumeAt = currentTimeRef.current;
      setSettingsOpen(false);
      if (switchTimerRef.current) clearTimeout(switchTimerRef.current);
      switchTimerRef.current = setTimeout(() => {
        switchTimerRef.current = null;
        onSelectStreamflixSource?.(id, resumeAt, { languageCode });
      }, 90);
    },
    [
      activeStreamflixSourceId,
      handleSelectAudio,
      onSelectStreamflixSource,
      showAudioSwitchProblem,
    ],
  );

  // What the Audio row reports and highlights. `selectedAudioIndex` is only the
  // user's override, so before they touch anything this falls back to the
  // track the player itself marked selected — and to nothing at all if the
  // player never said, in which case the drawer shows "Default" instead of
  // claiming the first track is what you're hearing.
  const activeAudioIndex = useMemo(
    () => resolveActiveAudioIndex(audioTracks, selectedAudioIndex),
    [audioTracks, selectedAudioIndex],
  );

  const audioTrackOptions = useMemo(
    () => enrichAudioTrackOptions(audioTracks, hlsAudioRenditions),
    [audioTracks, hlsAudioRenditions],
  );

  const selectedAudioTrack = useMemo(
    () =>
      selectedAudioIndex != null
        ? { type: SelectedTrackType.INDEX, value: selectedAudioIndex }
        : manualAudioPickState && defaultAudioFallbackIndex != null
          ? { type: SelectedTrackType.INDEX, value: defaultAudioFallbackIndex }
          : undefined,
    [selectedAudioIndex, manualAudioPickState, defaultAudioFallbackIndex],
  );

  const activeAudioLanguageCode = useMemo(() => {
    if (activeAudioIndex == null) return null;
    const match = audioTrackOptions.find((o) => o.index === activeAudioIndex);
    return (
      match?.languageCode ||
      (match?.label ? normalizeAudioLanguageCode(match.label) : null) ||
      null
    );
  }, [activeAudioIndex, audioTrackOptions]);

  const siblingQualityOptions = useMemo(
    () =>
      buildSiblingQualitySources({
        sources: streamflixSources,
        activeSourceId: activeStreamflixSourceId,
        verifiedSourceIds: [
          ...(verifiedDubIds ?? []),
          ...(activeStreamflixSourceId ? [activeStreamflixSourceId] : []),
        ],
      }),
    [streamflixSources, activeStreamflixSourceId, verifiedDubIds],
  );

  const drawerStreamflixSources = useMemo<StreamflixSourceOption[]>(
    () =>
      streamflixSources.map((s) => {
        const isActiveMultiAudio =
          Boolean(activeStreamflixSourceId && s.id === activeStreamflixSourceId) &&
          liveMultiAudioOptions.length >= 2;
        const mergedProvenCodes = isActiveMultiAudio
          ? Array.from(
              new Set([
                ...(s.provenLanguageCodes ?? []),
                ...liveAudioProvenCodes,
              ]),
            )
          : s.provenLanguageCodes;
        const mergedDubOptions =
          isActiveMultiAudio && !(s.dubOptions && s.dubOptions.length >= 2)
            ? liveMultiAudioOptions
            : s.dubOptions;
        return {
          id: s.id,
          name: s.name,
          language: s.language,
          // Alive only. Language proof travels separately so the drawer
          // can label claim-only rows "(claimed)".
          verified: Boolean(verifiedDubIds?.has(s.id) || s.alive),
          alive: Boolean(verifiedDubIds?.has(s.id) || s.alive),
          languageProven: Boolean(
            languageProvenDubIds?.has(s.id) ||
              s.languageProven ||
              isActiveMultiAudio,
          ),
          provenLanguageCodes: mergedProvenCodes,
          dubOptions: mergedDubOptions,
          languageContradicted: s.languageContradicted,
        };
      }),
    [
      streamflixSources,
      verifiedDubIds,
      languageProvenDubIds,
      activeStreamflixSourceId,
      liveMultiAudioOptions,
      liveAudioProvenCodes,
    ],
  );

  // Subtitle tracks the *stream itself* carries (embedded HLS/MP4 subtitle
  // groups). These are surfaced by react-native-video's onTextTracks and
  // selected natively via selectedTextTrack {type:'index'} — distinct from the
  // sidecar/Wyzie track below, which is a separate .srt/.vtt file we convert and
  // attach. The Subtitles menu lists these verbatim: nothing is offered that the
  // player did not report.
  const [textTracks, setTextTracks] = useState<TextTrack[]>([]);
  const [selectedTextIndex, setSelectedTextIndex] = useState<number | null>(
    null,
  );
  const onTextTracks = useCallback((data: OnTextTracksData) => {
    setTextTracks(data.textTracks ?? []);
  }, []);

  // A previously chosen embedded track index is only valid while the player
  // still reports that index. Clear a stale selection instead of passing a
  // dead index to `selectedTextTrack` after the track list changes.
  useEffect(() => {
    if (selectedTextIndex == null) return;
    const exists = textTracks.some(
      (track, position) => (track.index ?? position) === selectedTextIndex,
    );
    if (!exists) setSelectedTextIndex(null);
  }, [textTracks, selectedTextIndex]);

  const extraSubtitleTracks = useMemo<WyzieSubtitle[]>(
    () =>
      extractorSubtitles
        .filter((t) => t.file)
        .map((t, i) => ({
          id: `stream:${i}:${t.file}`,
          url: t.file,
          display: `${t.label} (stream)`,
          // Normalize from the human label rather than slicing two chars
          // (which produced "po" for Portuguese, "cc" for "CC English").
          language:
            normalizeAudioLanguageCode(t.label) || languageFromLabel(t.label),
          // Detect the real container instead of hard-coding SRT: extractors
          // serve VTT/ASS sidecars too.
          format: detectSubtitleFormatFromUri(t.file),
        })),
    [extractorSubtitles],
  );

  // "Up Next" autoplay, gated on `onSelectEpisode` being provided (the
  // caller opts a TV show into episode switching at all — see
  // `PlayerScreen.tsx`). `useNextEpisode` takes this flag directly instead
  // of re-deriving its own gating, so there's a single source of truth for
  // "should autoplay-next run at all" — passing a mismatched gate here vs.
  // inside the hook is exactly what caused next-episode lookups to always
  // resolve to "nothing" even when more episodes existed.
  const autoplayNextEnabled = isTVShow && !!onSelectEpisode;
  const {
    nextEpisode: nextEpisodeInfo,
    loading: nextEpisodeLoading,
    error: nextEpisodeError,
  } =
    useNextEpisode(item, season, episode, autoplayNextEnabled);
  const [upNextDismissed, setUpNextDismissed] = useState(false);
  const [seriesEnded, setSeriesEnded] = useState(false);
  // Set when the video plays to its natural end; the actual advance/"series
  // end" decision is deferred to the effect below until `useNextEpisode` has
  // definitively resolved things (not just "hasn't found one yet") —
  // otherwise a still-loading result gets misread as a confirmed finale.
  const [pendingAdvance, setPendingAdvance] = useState(false);
  const watchNextEnabled =
    !privateVault && !isTV && !partyRoom && !!onPlayRecommendation;
  const { recommendation, loading: recommendationLoading } =
    useWatchNextRecommendation(item, watchNextEnabled);
  const [showWatchNext, setShowWatchNext] = useState(false);
  const [pendingWatchNext, setPendingWatchNext] = useState(false);

  // HLS-variant state. The master URI is captured once from the initial
  // `source` prop so quality swaps can always jump back to Auto.
  const sourceObj = typeof source === 'object' && source ? source : null;
  const masterUri = typeof sourceObj?.uri === 'string' ? sourceObj.uri : null;
  const isHls =
    !!masterUri && (sourceObj?.type === 'm3u8' || isHlsPathname(masterUri));
  const [hlsVariants, setHlsVariants] = useState<Variant[]>([]);
  /**
   * Playlist classification for the manifest we probed.
   *
   * It is scoped to `mediaKey` (the manifest identity) and carries a
   * `resolved` flag, because "not classified yet" and "classified as
   * UNKNOWN" are different states: the first must not be mistaken for the
   * second, or the truncation guard would finalise its one-shot decision
   * before the manifest probe ever finished.
   */
  const [hlsClassification, setHlsClassification] = useState<{
    mediaKey: string;
    type: HlsPlaylistType;
    resolved: boolean;
    /** Playlist #EXTINF sum corroborating (or refuting) native duration. */
    totalDurationSeconds: number | null;
    /**
     * False when this media has no playlist at all — a remote progressive
     * file (mp4/mkv) is VOD by construction and its native duration is
     * definitive, so the truncation guard must not wait for playlist
     * corroboration that can never exist.
     */
    hasPlaylist: boolean;
  }>({
    mediaKey: '',
    type: 'UNKNOWN',
    resolved: false,
    totalDurationSeconds: null,
    hasPlaylist: true,
  });
  const [nativeVideoTracks, setNativeVideoTracks] = useState<VideoTrack[]>([]);
  const [detectedResolutionLabel, setDetectedResolutionLabel] = useState<string | null>(null);
  const [selectedVariantUri, setSelectedVariantUri] = useState<string | null>(
    null,
  );
  const selectedVariantUriRef = useRef<string | null>(null);
  selectedVariantUriRef.current = selectedVariantUri;
  const droppedPinForStallRef = useRef(false);
  // Stall escalation (see `stallPolicy`): cap-down applies once until the
  // user picks a quality manually; failover fires at most once per mount.
  const stallCapDownAppliedRef = useRef(false);
  const stallFailoverFiredRef = useRef(false);
  const variantsRef = useRef<NativeVariant[]>([]);
  const nativeVideoTracksRef = useRef<VideoTrack[]>([]);
  const [isBuffering, setIsBuffering] = useState(false);
  const variants = useMemo<NativeVariant[]>(
    () => mergeVideoVariants(hlsVariants, nativeVideoTracks, masterUri),
    [hlsVariants, nativeVideoTracks, masterUri],
  );
  variantsRef.current = variants;
  nativeVideoTracksRef.current = nativeVideoTracks;
  /**
   * Fingerprint of the request headers. Using the header *contents* rather
   * than the object identity keeps the manifest effect from re-running (and
   * re-downloading the master) when the parent hands down an equivalent but
   * freshly allocated headers object.
   */
  const sourceHeadersFingerprint = useMemo(() => {
    const headers = sourceObj?.headers;
    if (!headers) return '';
    return Object.keys(headers)
      .sort()
      .map((key) => `${key}=${headers[key]}`)
      .join('&');
  }, [sourceObj?.headers]);
  /**
   * Identity of the manifest we probe. Changing it invalidates the previous
   * classification — a stale VOD verdict must never survive into another
   * stream.
   */
  const mediaIdentityKey = useMemo(
    () => `${masterUri ?? ''}#${sourceHeadersFingerprint}`,
    [masterUri, sourceHeadersFingerprint],
  );
  /**
   * Identity of the *playback* the truncation guard is scoped to. This is
   * deliberately wider than `mediaIdentityKey`: the same master URL can be
   * reused for another title, episode or session, and the one-shot decision
   * must be re-made for each of them.
   */
  const playbackIdentityKey = useMemo(
    () =>
      buildPlaybackIdentityKey({
        itemId: item?.id != null ? String(item.id) : null,
        mediaType: item?.media_type ?? null,
        title: title ?? null,
        season: season ?? null,
        episode: episode ?? null,
        imdbId: imdbId ?? null,
        masterUri: masterUri ?? null,
        sourceUri:
          typeof sourceObj?.uri === 'string' ? sourceObj.uri : null,
        headersFingerprint: sourceHeadersFingerprint,
      }),
    [
      item?.id,
      item?.media_type,
      title,
      season,
      episode,
      imdbId,
      masterUri,
      sourceObj?.uri,
      sourceHeadersFingerprint,
    ],
  );
  const didApplyInitialQualityRef = useRef(false);
  // Retired once the initial pin lands, the user picks a quality, or a
  // stall drops the pin — after that, "no selected variant" means the user
  // (or the stall path) chose Auto and the mount cap must not re-apply.
  const [mountCapRetired, setMountCapRetired] = useState(false);
  const {
    pickInitial: pickInitialVariant,
    hydrated: qualityHydrated,
    effectiveTargetHeight: qualityTargetHeight,
  } = useVideoQuality();

  // Settings > "Buffering" — user-editable forward-buffer window, defaulting
  // to a recommendation derived from the device's RAM (see
  // `deviceRecommendations.ts`). Snapshotted once here: like `resumeFrom`
  // and the other options below, this only applies at player-creation time
  // (the player is never recreated mid-playback — see the class doc
  // comment above).
  const { effectiveForwardBufferSeconds, deviceTotalMemory } =
    usePlaybackSettings();
  const initialForwardBufferSecondsRef = useRef(effectiveForwardBufferSeconds);
  const androidBufferConfigRef = useRef<BufferConfig | undefined>(
    Platform.OS === 'android'
      ? toAndroidBufferConfig(
          initialForwardBufferSecondsRef.current,
          deviceTotalMemory,
        )
      : undefined,
  );

  const { settings: subtitleSettings } = useSubtitleSettings();
  const nativeSubtitlesEnabled = subtitleSettings.renderMode === 'native';
  // Sidecar (native OS) subtitle rendering via react-native-video's
  // `source.textTracks` works on Android always, but NOT with HLS playlists
  // on iOS (AVFoundation limitation — sidecar text tracks are only
  // supported for individual files there, not HLS manifests). Since this
  // app's scraped streams are virtually always HLS, that one
  // platform+format combination falls back to the exact same
  // component-mode rendering path below (Wyzie SRT fetched/parsed and
  // drawn by `SubtitleOverlay`) instead of showing nothing, which is what
  // "native" mode did before this migration (there was never anything
  // embedded to select).
  const useNativeSidecar =
    nativeSubtitlesEnabled && !(Platform.OS === 'ios' && isHls);

  // Online: Wyzie SRT search drives the picker (format=vtt often returns an
  // empty list). Offline: `localSubtitles` skips the network. Cue parse is
  // skipped in native mode — we convert the selected SRT to a local VTT
  // file instead and hand that to RNV (same pattern as the working sample).
  const {
    tracks: wyzieTracks,
    selectedId: wyzieSelectedId,
    selectedTrack: selectedWyzieTrack,
    selectTrack: selectWyzieTrack,
    cueAt,
    loading: loadingWyzieTracks,
    loadingCues: loadingSubtitleCues,
    error: wyzieError,
    warning: wyzieWarning,
    cueError: wyzieCueError,
  } = useSubtitles({
    fallbackLanguages: hindiSubtitleFallbackOrder({
      wantedAudioLanguage,
      hasProvenHindiDub:
        hasProvenDub(streamflixSources, 'hi') ||
        audioTrackOptions.some((t) => t.languageCode === 'hi') ||
        hlsAudioRenditions.some(
          (r) => normalizeAudioLanguageCode(r.language ?? r.name) === 'hi',
        ) ||
        // Discovery still running: "no proven Hindi yet" is not "none".
        dubsLoading,
    }),
    enabled: !privateVault,
    tmdbId: item.id,
    mediaType: item.media_type === 'tv' ? 'tv' : 'movie',
    season,
    episode,
    loadCues: !useNativeSidecar,
    defaultLanguage: subtitleSettings.defaultLanguage,
    localTracks: localSubtitles,
    format: 'srt',
    extraTracks: extraSubtitleTracks,
  });

  // The picker list is identical in both render modes.
  // Memoized on the track list: <Video> re-renders on every progress event, and a fresh
  // array each time made the flat list below rebuild its identity as often.
  const subtitleTrackOptions = useMemo(
    () =>
      wyzieTracks.map((t) => ({
        id: t.id,
        label: `${t.display}${t.isHearingImpaired ? ' (CC)' : ''}`,
      })),
    [wyzieTracks],
  );
  const subtitlesActive = wyzieSelectedId != null;

  // Embedded (stream-carried) subtitle tracks lead the menu, keyed by the
  // player's own index so selection maps straight back to selectedTextTrack.
  const embeddedSubtitleOptions = useMemo(
    () =>
      textTracks.map((t, position) => {
        const index = t.index ?? position;
        return {
          id: `${EMBEDDED_PREFIX}${index}`,
          label: t.title || t.language || `Subtitle ${index + 1}`,
        };
      }),
    [textTracks],
  );

  // One flat list feeds the drawer: embedded first, then sidecar/Wyzie. Each id
  // is unambiguous, so a single handler routes a pick to the right subsystem.
  const allSubtitleOptions = useMemo(
    () => [...embeddedSubtitleOptions, ...subtitleTrackOptions],
    [embeddedSubtitleOptions, subtitleTrackOptions],
  );

  // The drawer highlights one row: whichever subsystem currently holds the
  // selection. Embedded wins if the user picked one, else the Wyzie/sidecar id.
  const selectedSubtitleId =
    selectedTextIndex != null
      ? `${EMBEDDED_PREFIX}${selectedTextIndex}`
      : wyzieSelectedId;

  const handleSelectSubtitle = useCallback(
    (id: string | null) => {
      if (id == null) {
        // "Off": clear both subsystems.
        setSelectedTextIndex(null);
        selectWyzieTrack(null);
        return;
      }
      if (id.startsWith(EMBEDDED_PREFIX)) {
        const index = Number(id.slice(EMBEDDED_PREFIX.length));
        setSelectedTextIndex(Number.isFinite(index) ? index : null);
        // Embedded and sidecar can't both render; drop any sidecar selection.
        selectWyzieTrack(null);
        return;
      }
      // A sidecar/Wyzie track: select it and clear any embedded override.
      setSelectedTextIndex(null);
      selectWyzieTrack(id);
    },
    [selectWyzieTrack],
  );

  // Stable ids for native sidecar effects — avoid refetch/cancel races when
  // the track object identity changes but the selection did not.
  const selectedWyzieTrackId = selectedWyzieTrack?.id ?? null;
  const selectedWyzieIsLocal =
    selectedWyzieTrack != null && 'localUri' in selectedWyzieTrack;
  const selectedWyzieSourceUri = selectedWyzieTrack
    ? selectedWyzieIsLocal
      ? selectedWyzieTrack.localUri
      : selectedWyzieTrack.url
    : null;

  // Drives the consolidated Settings button's "something's customized"
  // highlight (see `PlayerSettingsDrawer`) now that quality/aspect/speed/
  // subtitles no longer each get their own top-bar icon to flag at a
  // glance.
  const settingsActive =
    playbackRate !== 1 ||
    subtitlesActive ||
    selectedAudioIndex != null ||
    selectedVariantUri != null ||
    aspect !== 'contain';

  /**
   * Sync offset (seconds) for the currently selected track.
   *
   * Component mode applies it in the cue lookup; native mode rewrites the
   * local VTT sidecar timestamps (see effects below). The correction belongs
   * to one subtitle *file*, so it is stored per (title, track) and restored
   * when the same track is picked again — a provider whose file runs 3s late
   * does not become in-sync because the app was restarted, and the fix is
   * never carried over to a different track that was never measured.
   */
  const subtitleSyncMediaKey = subtitleMediaKey(
    item.id,
    item.media_type === 'tv' ? 'tv' : 'movie',
    season,
    episode,
  );
  const {
    offset: savedSubtitleOffset,
    setOffset: persistSubtitleOffset,
  } = useSubtitleSync(subtitleSyncMediaKey, wyzieSelectedId);
  const [subtitleOffsetSeconds, setSubtitleOffsetSeconds] = useState(0);
  useEffect(() => {
    setSubtitleOffsetSeconds(savedSubtitleOffset);
  }, [savedSubtitleOffset]);

  const handleChangeSubtitleOffset = useCallback(
    (next: number) => {
      const clamped = clampSubtitleSync(next);
      setSubtitleOffsetSeconds(clamped);
      persistSubtitleOffset(clamped);
    },
    [persistSubtitleOffset],
  );

  /**
   * The correction can only be applied to a sidecar/Wyzie track: the app
   * looks those cues up itself (or rewrites the sidecar file). A track that
   * is embedded in the stream is rendered by the native player, whose timing
   * the app cannot shift, so the sync control stays off for it.
   */
  const subtitleSyncAvailable =
    selectedTextIndex == null && wyzieSelectedId != null;

  useEffect(() => {
    if (partyRole !== 'host') return;
    const uri = masterUri;
    if (!uri || !isPartyStreamUri(uri)) return;
    const headers = playbackHeadersFor(activeServer);
    sendParty({
      type: 'source',
      uri: uri.slice(0, PARTY_URI_MAX),
      kind: partySourceKind(uri),
      referer: headers.Referer.slice(0, PARTY_URI_MAX),
      origin: headers.Origin.slice(0, PARTY_URI_MAX),
      ...(activeStreamflixSourceId
        ? { sourceId: activeStreamflixSourceId.slice(0, 80) }
        : {}),
    });
  }, [
    partyRole,
    masterUri,
    sendParty,
    activeServer,
    activeStreamflixSourceId,
  ]);

  useEffect(() => {
    if (partyRole !== 'host') return;
    if (!selectedWyzieTrack || selectedWyzieIsLocal) {
      sendParty({ type: 'subtitles', subtitles: null });
      return;
    }
    sendParty({
      type: 'subtitles',
      subtitles: {
        url: selectedWyzieTrack.url.slice(0, PARTY_URI_MAX),
        language: selectedWyzieTrack.language,
        display: selectedWyzieTrack.display,
        offsetSeconds: subtitleOffsetSeconds,
      },
    });
  }, [
    partyRole,
    selectedWyzieTrack,
    selectedWyzieIsLocal,
    subtitleOffsetSeconds,
    sendParty,
  ]);

  // Local WebVTT URI for the currently selected native track (converted
  // from Wyzie/offline SRT/VTT). Raw text is kept so sync offset changes can
  // rewrite the sidecar without re-fetching.
  const [nativeRawText, setNativeRawText] = useState<string | null>(null);
  const [nativeVttUri, setNativeVttUri] = useState<string | null>(null);
  const [nativeVttTrackId, setNativeVttTrackId] = useState<string | null>(null);
  // Native mode downloads the cue file here rather than in `useSubtitles`, so the
  // failure has to be reported here too — otherwise the one render mode that hands
  // captions to ExoPlayer is the one that can fail without saying so.
  const [nativeSubtitleError, setNativeSubtitleError] = useState<string | null>(null);
  const [nativeSubtitleLoading, setNativeSubtitleLoading] = useState(false);

  useEffect(() => {
    if (!useNativeSidecar || !selectedWyzieTrackId || !selectedWyzieSourceUri) {
      setNativeRawText(null);
      setNativeVttUri(null);
      setNativeVttTrackId(null);
      setNativeSubtitleError(null);
      setNativeSubtitleLoading(false);
      return;
    }

    const trackId = selectedWyzieTrackId;
    const sourceUri = selectedWyzieSourceUri;
    const isLocal = selectedWyzieIsLocal;
    let cancelled = false;
    setNativeSubtitleError(null);
    setNativeSubtitleLoading(true);

    void (async () => {
      try {
        const candidateUrls = isLocal
          ? [sourceUri]
          : selectedWyzieTrack
            ? subtitleCandidateUrls(selectedWyzieTrack)
            : [sourceUri];
        // Same failover as component mode: a dead primary URL must not hide a
        // working alternate copy of the same English/language row.
        const loaded = await loadFirstReadableSubtitle(
          candidateUrls.length > 0 ? candidateUrls : [sourceUri],
          (url) =>
            isLocal
              ? new File(url).text()
              : WyzieService.fetchSubtitleText(url),
          parseSubtitleText,
          () => cancelled,
        );
        if (cancelled || !loaded) return;
        setNativeRawText(loaded.text);
        setNativeVttTrackId(trackId);
        setNativeSubtitleLoading(false);
      } catch (err) {
        if (!cancelled) {
          setNativeRawText(null);
          setNativeVttUri(null);
          setNativeVttTrackId(null);
          setNativeSubtitleLoading(false);
          // Only WyzieError messages are drawer-safe (fixed friendly strings);
          // a local file read or parser failure can carry raw paths/exception
          // text, so those collapse to a generic download failure.
          setNativeSubtitleError(
            err instanceof WyzieError
              ? err.message
              : 'Subtitle download failed.',
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    useNativeSidecar,
    selectedWyzieTrackId,
    selectedWyzieSourceUri,
    selectedWyzieIsLocal,
    selectedWyzieTrack,
  ]);

  // Rewrite the local VTT whenever raw text or sync offset changes so ExoPlayer
  // loads a new sidecar URI (filename includes the offset). Debounce offset
  // bumps so rapid +/- taps coalesce into one setSource.
  useEffect(() => {
    if (
      !useNativeSidecar ||
      !selectedWyzieTrackId ||
      !nativeRawText ||
      nativeVttTrackId !== selectedWyzieTrackId
    ) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const uri = await writeNativeVttCache(
            selectedWyzieTrackId,
            nativeRawText,
            subtitleOffsetSeconds,
          );
          if (!cancelled) setNativeVttUri(uri);
        } catch {
          if (!cancelled) {
            setNativeVttUri(null);
            // Filesystem errors carry cache paths and platform exception
            // text — never show them; one generic sentence is all the
            // drawer needs.
            setNativeSubtitleError('Could not write the subtitle file.');
          }
        }
      })();
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    useNativeSidecar,
    selectedWyzieTrackId,
    nativeRawText,
    nativeVttTrackId,
    subtitleOffsetSeconds,
  ]);

  // Single local VTT sidecar — matches the probe that rendered successfully.
  const sidecarTextTracks = useMemo<TextTracks | undefined>(() => {
    if (!useNativeSidecar || !nativeVttUri || !selectedWyzieTrack) {
      return undefined;
    }
    // Only apply once the cache matches the currently selected track.
    if (nativeVttTrackId !== selectedWyzieTrack.id) return undefined;
    const language = /^[a-z]{2}$/i.test(selectedWyzieTrack.language)
      ? selectedWyzieTrack.language.toLowerCase()
      : 'en';
    return [
      {
        title: selectedWyzieTrack.display,
        language: language as ISO639_1,
        type: TextTrackType.VTT,
        uri: nativeVttUri,
      },
    ];
  }, [useNativeSidecar, nativeVttUri, nativeVttTrackId, selectedWyzieTrack]);

  const selectedTextTrack: SelectedTrack | undefined = useMemo(() => {
    // An embedded (stream-carried) pick wins: select it by the player's own
    // index. This is native rendering and needs no source rewrite.
    if (selectedTextIndex != null) {
      return { type: SelectedTrackType.INDEX, value: selectedTextIndex };
    }
    if (!useNativeSidecar) return undefined;
    if (!selectedWyzieTrack || !sidecarTextTracks?.length) {
      return { type: SelectedTrackType.DISABLED };
    }
    return { type: SelectedTrackType.INDEX, value: 0 };
  }, [
    selectedTextIndex,
    useNativeSidecar,
    selectedWyzieTrack,
    sidecarTextTracks,
  ]);

  // Subtitle failures otherwise only surface inside the settings drawer, so
  // "nothing shows up" looks like a broken player rather than a subtitle
  // problem. Toast once per media identity per app session — deduped at
  // module level (`claimSubtitleToast`) because server failover remounts this
  // component and a per-mount ref re-toasted the same failure every time.
  // The toast text is fixed and generic; the (sanitized) detail stays in the
  // settings drawer, never in a toast.
  useEffect(() => {
    if (privateVault) return;
    const message = nativeSubtitleError ?? wyzieCueError ?? wyzieError;
    if (!message) return;
    if (!claimSubtitleToast(subtitleSyncMediaKey)) return;
    toast.show({
      placement: 'top',
      duration: 3600,
      render: ({ id }) => (
        <Toast nativeID={id} action="warning" variant="solid">
          <ToastTitle>Subtitles unavailable</ToastTitle>
          <ToastDescription>{SUBTITLE_TOAST_MESSAGE}</ToastDescription>
        </Toast>
      ),
    });
  }, [
    privateVault,
    nativeSubtitleError,
    wyzieCueError,
    wyzieError,
    subtitleSyncMediaKey,
    toast,
  ]);

  // -------------------------------------------------------------------------
  // Player state (mirrors what expo-video's `useEvent`/`player.*` used to
  // expose, now derived from react-native-video's declarative props/events).
  // -------------------------------------------------------------------------
  const [paused, setPaused] = useState(partyRole === 'guest');
  const pausedRef = useRef(false);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  const isPlaying = !paused;
  const [status, setStatus] = useState<PlaybackStatus>('loading');
  const statusRef = useRef<PlaybackStatus>('loading');
  statusRef.current = status;
  const onPlaybackFailedRef = useRef(onPlaybackFailed);
  onPlaybackFailedRef.current = onPlaybackFailed;
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Latch for the native error handler: ExoPlayer can emit onError repeatedly
  // for one failure, and each emission used to re-fire the failover callback
  // (stacked server-switch toasts). One handling per mount; reset when a load
  // succeeds (`onLoad`) or the playback identity changes without a remount,
  // so a later, genuinely new failure is still handled.
  const playbackErrorLatchedRef = useRef(false);
  // Seek-error recovery (see `seekErrorRecovery`): the last committed seek,
  // whether real progress has ever been observed on this mount, and the
  // in-flight in-place rebuild (seek recovery or alternate-type retry).
  const lastSeekRef = useRef<LastSeek | null>(null);
  const hasProgressRef = useRef(false);
  const inPlaceRetryRef = useRef<{
    kind: 'seek-recovery' | 'alternate-type';
    startedAtMs: number;
    targetSeconds: number;
    fromSeconds?: number;
    sawProgress: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);
  const alternateTypeRetriedRef = useRef(false);
  const clearInPlaceRetry = useCallback(() => {
    if (inPlaceRetryRef.current?.timer) {
      clearTimeout(inPlaceRetryRef.current.timer);
    }
    inPlaceRetryRef.current = null;
  }, []);
  useEffect(() => clearInPlaceRetry, [clearInPlaceRetry]);
  useEffect(() => {
    playbackErrorLatchedRef.current = false;
  }, [playbackIdentityKey]);
  // A manual quality switch is a new rendition attempt: if the previous one
  // errored (latched), this one's failure must still be handled.
  useEffect(() => {
    playbackErrorLatchedRef.current = false;
  }, [selectedVariantUri]);
  const [duration, setDuration] = useState(0);
  // Bumped when playback runs to its natural end; re-runs the truncation
  // guard effect so an ended-early verdict is evaluated with the same
  // one-shot/identity discipline as the duration-based one.
  const [endedEarlyNonce, setEndedEarlyNonce] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playableDuration, setPlayableDuration] = useState(0);
  const buffered =
    duration > 0 && playableDuration > 0 ? playableDuration / duration : 0;

  // Component mode (or the iOS+HLS native fallback): drive `SubtitleOverlay`
  // off the playhead ourselves. Positive offset = captions appear later
  // (delayed), so we look up the cue as of `currentTime - offset`.
  const activeCue = useNativeSidecar
    ? null
    : cueAt(currentTime - subtitleOffsetSeconds);

  const controlsHold =
    settingsOpen ||
    episodesOpen ||
    partyOpen ||
    chatOpen ||
    partyIntroOpen ||
    partyLobbyOpen ||
    adjustingControl;
  const { visible, show, toggle } = useControlsVisibility(
    isPlaying,
    controlsHold,
  );

  // Opening an already-open drawer only re-affirms it, and `show()` is what keeps the
  // controls from timing out behind it. Stable identities: <Video> re-renders on every
  // progress event and these are handed to PlayerControls.
  const openSettings = useCallback(() => {
    setSettingsOpen(true);
    show();
  }, [show]);

  const openEpisodes = useCallback(() => {
    setEpisodesOpen(true);
    show();
  }, [show]);

  // Locking has to dismiss whatever is open, otherwise a drawer that was
  // already on screen stays live on top of the lock and every one of its rows
  // remains pressable — a lock you can play through isn't a lock.
  const handleLock = useCallback(() => {
    setSettingsOpen(false);
    setEpisodesOpen(false);
    setPartyOpen(false);
    setChatOpen(false);
    setPartyIntroOpen(false);
    setPartyLobbyOpen(false);
    setLocked(true);
  }, []);

  const handleUnlock = useCallback(() => {
    setLocked(false);
    show();
  }, [show]);

  // Back is the only exit we cannot remove, so while locked it has to release
  // the lock rather than leave the user one gesture away from an un-exitable
  // screen. Only the locked state installs the listener; unlocked, the system
  // Back behaves exactly as it did before this feature existed.
  useEffect(() => {
    if (!locked) return;
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        handleUnlock();
        return true;
      },
    );
    return () => subscription.remove();
  }, [locked, handleUnlock]);

  // Seconds left in the episode; `Infinity` until the player reports a real
  // duration so the Up Next card never flashes on load.
  const remaining = duration > 0 ? duration - currentTime : Infinity;
  const showUpNext =
    autoplayNextEnabled &&
    !!nextEpisodeInfo &&
    !upNextDismissed &&
    !seriesEnded &&
    remaining <= UP_NEXT_LEAD_SECONDS &&
    remaining > 0;

  const playNextEpisode = useCallback(() => {
    if (nextEpisodeInfo) {
      // Re-point the show's Continue Watching entry at the next episode
      // *before* handing off, so it never disappears mid-transition (the
      // outgoing PlayerCore's unmount save would otherwise remove it, since
      // it finished this episode at ~100%). See `advancingRef` below.
      advancingRef.current = true;
      advanceEpisode(
        item,
        nextEpisodeInfo.season,
        nextEpisodeInfo.episode.episode_number,
      );
      onSelectEpisode?.(nextEpisodeInfo.season, nextEpisodeInfo.episode);
    }
  }, [nextEpisodeInfo, onSelectEpisode, advanceEpisode, item]);

  // Fires once when the video plays through to its natural end. Just flags
  // that an advance decision is due — the actual decision is made by the
  // effect below, once `nextEpisodeLoading` confirms we actually know
  // whether there's a next episode (see comment on `pendingAdvance` above).
  const onEnd = useCallback(() => {
    // The stream ran to its natural end. If the truncation guard never
    // got enough evidence to decide (UNKNOWN classification, missing
    // playlist corroboration), this is the one signal that cannot lie:
    // a real movie never ends at 15 minutes. Record the position; the
    // guard effect converts it into a failover when it is far short of
    // the expected runtime (evaluateEndedEarly).
    endedEarlyRef.current = true;
    setEndedEarlyNonce((n) => n + 1);
    if (autoplayNextEnabled) {
      setPendingAdvance(true);
      return;
    }
    if (watchNextEnabled) setPendingWatchNext(true);
  }, [autoplayNextEnabled, watchNextEnabled]);

  const offerWatchNext = useCallback(() => {
    if (recommendation) {
      setPaused(true);
      setShowWatchNext(true);
      return true;
    }
    return false;
  }, [recommendation]);

  // Resolve the pending advance: autoplay straight into the next episode
  // (unless the user already cancelled the Up Next card), or — only once
  // we've definitively confirmed there's nothing left to play — show a
  // brief "caught up" state before backing out to Detail. While
  // `nextEpisodeLoading` is true this intentionally does nothing and waits
  // for the next run once loading settles.
  useEffect(() => {
    if (!pendingAdvance || nextEpisodeLoading) return;
    if (!nextEpisodeInfo && watchNextEnabled && recommendationLoading) return;
    setPendingAdvance(false);
    if (nextEpisodeInfo) {
      if (!upNextDismissed) playNextEpisode();
    } else if (nextEpisodeError) {
      // Fetch failed: unknown, not a finale. Stay on the ended player
      // (controls/back still work) instead of declaring series end.
    } else if (!watchNextEnabled || !offerWatchNext()) {
      setSeriesEnded(true);
    }
  }, [
    pendingAdvance,
    nextEpisodeLoading,
    nextEpisodeInfo,
    nextEpisodeError,
    upNextDismissed,
    playNextEpisode,
    watchNextEnabled,
    recommendationLoading,
    offerWatchNext,
  ]);

  useEffect(() => {
    if (!pendingWatchNext || recommendationLoading) return;
    setPendingWatchNext(false);
    if (!offerWatchNext()) {
      // No similar title — leave the last frame; controls can come back.
    }
  }, [pendingWatchNext, recommendationLoading, offerWatchNext]);

  // Series finale: hold the "caught up" card briefly, then return to Detail.
  useEffect(() => {
    if (!seriesEnded) return;
    const timer = setTimeout(onBack, 2500);
    return () => clearTimeout(timer);
  }, [seriesEnded, onBack]);

  // Mirror the latest position/duration into refs for safe cleanup reads.
  useEffect(() => {
    currentTimeRef.current = currentTime;
    durationRef.current = duration;
  }, [currentTime, duration]);

  // Fetch HLS variants once per remote source. Offline playlists (file://
  // on Android, loopback HTTP on iOS) are already a single downloaded media
  // playlist — fetching them would try the CDN and break airplane mode.
  const isOfflineSource =
    !!masterUri &&
    (masterUri.startsWith('file:') ||
      /^https?:\/\/127\.0\.0\.1(?::\d+)?\//i.test(masterUri) ||
      /^https?:\/\/localhost(?::\d+)?\//i.test(masterUri));
  useEffect(() => {
    setNativeVideoTracks([]);
    setDetectedResolutionLabel(null);
    // Any manifest change invalidates the previous classification. The
    // `resolved: false` state means "not classified yet", which is distinct
    // from "classified as UNKNOWN" — the truncation guard waits for it.
    setHlsClassification({
      mediaKey: mediaIdentityKey,
      type: 'UNKNOWN',
      resolved: false,
      totalDurationSeconds: null,
      hasPlaylist: true,
    });
    if (!isHls || !masterUri || isOfflineSource) {
      setHlsVariants([]);
      setHlsAudioRenditions([]);
      hlsAudioRenditionsRef.current = [];
      hlsRenditionsSettledRef.current = true;
      // A remote progressive file (mp4/mkv) has no manifest to classify, but
      // it is VOD by construction — a single self-contained media file cannot
      // be a sliding live window, and the player reads its duration straight
      // from the container. Leaving it unclassified kept the truncated-stream
      // guard pending forever, which is how a 20-minute sample/teaser played
      // to the end as a full movie. Offline sources stay unclassified: local
      // downloads are excluded from the guard anyway.
      if (!isOfflineSource && masterUri) {
        setHlsClassification({
          mediaKey: mediaIdentityKey,
          type: 'VOD',
          resolved: true,
          totalDurationSeconds: null,
          hasPlaylist: false,
        });
      }
      evaluateAudioMismatch();
      return;
    }
    let cancelled = false;
    hlsRenditionsSettledRef.current = false;
    fetchHlsMasterInfo(masterUri, sourceObj?.headers, undefined, {
      // Classify from the child media playlists: the VOD/LIVE markers live
      // there, never on the master.
      classifyFromChildren: true,
      // Reuse the manifest the detail screen already probed instead of
      // downloading it a second time.
      reuseCached: true,
    }).then((info) => {
      if (!cancelled) {
        if (info.ok) markPlayback('manifest');
        hlsAudioRenditionsRef.current = info.audioRenditions;
        hlsRenditionsSettledRef.current = true;
        setHlsVariants(info.variants);
        setHlsAudioRenditions(info.audioRenditions);
        setHlsClassification({
          mediaKey: mediaIdentityKey,
          type: info.playlistType,
          resolved: true,
          totalDurationSeconds: info.playlistDurationSeconds,
          hasPlaylist: true,
        });
        evaluateAudioMismatch();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    isHls,
    masterUri,
    isOfflineSource,
    sourceObj?.headers,
    mediaIdentityKey,
    evaluateAudioMismatch,
  ]);

  // Re-probe an UNKNOWN classification once, after playback has settled.
  // The first probe races the player's own manifest fetch; a slow child
  // playlist (or a 9s probe timeout) leaves UNKNOWN, which the guard
  // treats as "never decide" — exactly how a 15-minute stub played to
  // the end. Wait for real playback evidence (duration > 0), then retry
  // with a fresh fetch (not the 60s cache) pinned to the rendition the
  // player is actually playing when one is known.
  useEffect(() => {
    if (!isHls || !masterUri || isOfflineSource) return;
    if (hlsClassification.mediaKey !== mediaIdentityKey) return;
    if (!hlsClassification.resolved || hlsClassification.type !== 'UNKNOWN') return;
    if (unknownReprobedRef.current === mediaIdentityKey) return;
    if (!(duration > 0)) return;
    unknownReprobedRef.current = mediaIdentityKey;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      fetchHlsMasterInfo(
        masterUri,
        sourceObj?.headers,
        undefined,
        {
          classifyFromChildren: true,
          reuseCached: false,
          preferredVariantUri: selectedVariantUri ?? undefined,
        },
      )
        .then((info) => {
          if (cancelled || !info.ok) return;
          setHlsClassification((current) => {
            if (current.mediaKey !== mediaIdentityKey) return current;
            if (current.type === info.playlistType && current.resolved) {
              return current;
            }
            return {
              mediaKey: mediaIdentityKey,
              type: info.playlistType,
              resolved: true,
              totalDurationSeconds: info.playlistDurationSeconds,
              hasPlaylist: true,
            };
          });
        })
        .catch(() => undefined);
    }, 4_000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    isHls,
    masterUri,
    isOfflineSource,
    hlsClassification,
    mediaIdentityKey,
    duration,
    selectedVariantUri,
    sourceObj?.headers,
  ]);

  /**
   * Re-classify from the rendition the player is actually pinned to.
   *
   * The manifest probe classifies from the child playlists of every variant
   * (all of them must agree). When the user pins a quality — or the stored
   * preference pins one at mount — that rendition's child playlist is the one
   * being played, so its own verdict is authoritative. The child response was
   * already downloaded during the probe, so this costs no extra request.
   *
   * Only a URI that really is one of the master's variants is used: the
   * merged quality list also contains synthetic track URIs for native-only
   * tracks, which are not fetchable.
   */
  useEffect(() => {
    if (!selectedVariantUri) return;
    if (!hlsVariants.some((variant) => variant.uri === selectedVariantUri)) return;
    if (hlsClassification.mediaKey !== mediaIdentityKey) return;
    let cancelled = false;
    fetchHlsPlaylistClassification(
      selectedVariantUri,
      sourceObj?.headers,
      undefined,
      { reuseCached: true },
    ).then(({ type, totalDurationSeconds }) => {
      if (cancelled) return;
      setHlsClassification((current) => {
        if (current.mediaKey !== mediaIdentityKey) return current;
        if (
          current.resolved &&
          current.type === type &&
          current.totalDurationSeconds === totalDurationSeconds
        ) {
          return current;
        }
        return {
          mediaKey: mediaIdentityKey,
          type,
          resolved: true,
          totalDurationSeconds,
          hasPlaylist: true,
        };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    selectedVariantUri,
    hlsVariants,
    hlsClassification.mediaKey,
    mediaIdentityKey,
    sourceObj?.headers,
  ]);

  // -------------------------------------------------------------------------
  // Source construction. The `source` PROP given to `<Video>` is built ONCE
  // at mount (`initialSource` below) and never changed afterwards — sidecar
  // text tracks arriving go through the imperative
  // `videoRef.current.setSource()` (see the sidecar-apply effect). HLS
  // quality stays on the master URI and is pinned with `selectedVideoTrack`
  // / `maxBitRate` so demuxed AUDIO groups keep working.
  // -------------------------------------------------------------------------
  const activeUriRef = useRef<string | null>(masterUri);
  const activeTextTracksRef = useRef<TextTracks | undefined>(undefined);
  const pendingSeekRef = useRef<number | null>(null);
  // Native sync/offset sidecar reloads call setSource and briefly jump to 0 —
  // freeze the real playhead here so onProgress cannot clobber it.
  const sidecarReloadInFlightRef = useRef(false);
  const sidecarResumeSecRef = useRef<number | null>(null);
  const sidecarWasPlayingRef = useRef(false);

  const buildSource = useCallback(
    (
      uri: string,
      textTracks: TextTracks | undefined,
      startPositionSec?: number,
      typeOverride?: { type: OnDemandSourceType },
    ): ReactVideoSource => ({
      ...(sourceObj ?? {}),
      // Alternate-type retry: the override replaces (or removes) the
      // container hint the source was mounted with. `undefined` must
      // DELETE the key — spreading `type: undefined` over `type: 'm3u8'`
      // is exactly the progressive retry, and RNV reads absence and
      // undefined the same way.
      ...(typeOverride ? { type: typeOverride.type } : {}),
      uri,
      // Start buffering at the resume point instead of buffering from 0 and
      // seeking after load (which rebuffers and clears the startup watchdog
      // before the resume point has any data).
      ...(startPositionSec != null && startPositionSec > 0
        ? { startPosition: Math.round(startPositionSec * 1000) }
        : {}),
      bufferConfig: androidBufferConfigRef.current,
      // Chunkless preparation (RNV default) never registers subtitle/audio
      // renditions whose codec is absent from the master CODECS attribute,
      // so embedded HLS subtitles never list. Force chunkful preparation.
      textTracksAllowChunklessPreparation: false,
      textTracks,
    }),
    [sourceObj],
  );

  const [initialSource] = useState<ReactVideoSource>(() =>
    buildSource(masterUri ?? '', undefined, resumeFrom),
  );

  const selectedVariant = useMemo(
    () => variants.find((v) => v.uri === selectedVariantUri) ?? null,
    [variants, selectedVariantUri],
  );

  // Before variants land (and before the initial pin), cap ABR at the
  // persisted preference/data-saver height so the first segments are not
  // fetched at full height only to be pinned down a moment later.
  const mountCapHeight = mountQualityCapHeight({
    hydrated: qualityHydrated,
    effectiveTargetHeight: qualityTargetHeight,
    skipInitialQualityPin,
    hasSelectedVariant: selectedVariant != null,
    mountCapRetired,
  });

  const selectedVideoTrack = useMemo(() => {
    if (Platform.OS !== 'android') return undefined;
    if (!selectedVariant) {
      if (isHls && mountCapHeight != null) {
        return {
          type: SelectedVideoTrackType.RESOLUTION,
          value: mountCapHeight,
        };
      }
      return isHls ? { type: SelectedVideoTrackType.AUTO } : undefined;
    }
    if (typeof selectedVariant.trackIndex === 'number') {
      return {
        type: SelectedVideoTrackType.INDEX,
        value: selectedVariant.trackIndex,
      };
    }
    if (selectedVariant.height > 0) {
      return {
        type: SelectedVideoTrackType.RESOLUTION,
        value: selectedVariant.height,
      };
    }
    return isHls ? { type: SelectedVideoTrackType.AUTO } : undefined;
  }, [isHls, selectedVariant, mountCapHeight]);

  const maxBitRate =
    Platform.OS === 'ios' && isHls
      ? selectedVariant?.bandwidth ?? 0
      : undefined;

  // Apply the persisted preferred quality once variants land. `pickInitial`
  // returns null for `auto` so we leave ABR on the master URI. The latch
  // waits for quality hydration: variants can land before the stored
  // preference read settles, and latching then would pin the `auto`
  // default and never apply the user's stored choice.
  useEffect(() => {
    if (
      !shouldApplyInitialQuality({
        hydrated: qualityHydrated,
        variantCount: variants.length,
        alreadyApplied: didApplyInitialQualityRef.current,
      })
    ) {
      return;
    }
    didApplyInitialQualityRef.current = true;
    setMountCapRetired(true);
    // Pinned-quality retry mount: the preferred rendition just errored, so
    // start this mount on adaptive quality instead of pinning it again.
    if (skipInitialQualityPin) return;
    const initial = pickInitialVariant(variants);
    if (!initial) return;
    setSelectedVariantUri(initial.uri);
  }, [variants, pickInitialVariant, skipInitialQualityPin, qualityHydrated]);

  const onSelectQuality = useCallback((variant: Variant | null) => {
    // A manual pick (including Auto) wins over the pending initial pin
    // and retires the mount cap, so Auto really means Auto.
    didApplyInitialQualityRef.current = true;
    setMountCapRetired(true);
    // A fresh manual choice also re-arms stall cap-down for the new pin.
    stallCapDownAppliedRef.current = false;
    setSelectedVariantUri(variant?.uri ?? null);
  }, []);

  const finishSidecarResume = useCallback(() => {
    const resumeAt =
      sidecarResumeSecRef.current ?? pendingSeekRef.current ?? null;
    if (resumeAt != null && resumeAt > 0) {
      videoRef.current?.seek(resumeAt);
      currentTimeRef.current = resumeAt;
      setCurrentTime(resumeAt);
    }
    pendingSeekRef.current = null;
    sidecarResumeSecRef.current = null;
    if (sidecarReloadInFlightRef.current) {
      sidecarReloadInFlightRef.current = false;
      if (sidecarWasPlayingRef.current) {
        setPaused(false);
      }
      sidecarWasPlayingRef.current = false;
    }
  }, []);

  // Apply (or clear) the local-VTT sidecar whenever the converted file is
  // ready or the user turns captions Off / changes sync offset. Preserve
  // playhead across setSource so native sync does not jump to 0.
  const lastSidecarKeyRef = useRef<string>('__none__');
  useEffect(() => {
    if (!useNativeSidecar) return;
    const tracks =
      sidecarTextTracks && sidecarTextTracks.length
        ? sidecarTextTracks
        : undefined;
    const key = tracks?.map((t) => t.uri).join('|') ?? '__none__';
    if (key === lastSidecarKeyRef.current) return;
    lastSidecarKeyRef.current = key;
    activeTextTracksRef.current = tracks;
    const uri = activeUriRef.current;
    if (!uri) return;

    let cancelled = false;
    void (async () => {
      let resumeAt = currentTimeRef.current;
      try {
        const pos = await videoRef.current?.getCurrentPosition?.();
        if (typeof pos === 'number' && Number.isFinite(pos) && pos > 0) {
          resumeAt = pos;
        }
      } catch {
        // Keep currentTimeRef snapshot.
      }
      if (cancelled) return;

      // Mid-playback reload (sync offset / track swap) — freeze playhead.
      // First attach near 0 leaves resumeFrom / pendingSeek alone.
      if (resumeAt > 1) {
        sidecarReloadInFlightRef.current = true;
        sidecarResumeSecRef.current = resumeAt;
        sidecarWasPlayingRef.current = !pausedRef.current;
        pendingSeekRef.current = resumeAt;
        currentTimeRef.current = resumeAt;
        setCurrentTime(resumeAt);
        setPaused(true);
      }

      videoRef.current?.setSource(
        buildSource(uri, tracks, resumeAt > 1 ? resumeAt : undefined),
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [useNativeSidecar, sidecarTextTracks, buildSource]);

  const onLoad = useCallback(
    (e: OnLoadData) => {
      markPlayback('native_load');
      // A successful load ends any previous failure episode: a mid-playback
      // error after this is a new failure, not a repeat of the latched one.
      playbackErrorLatchedRef.current = false;
      setStatus('ready');
      setDuration(e.duration);
      if (Array.isArray(e.videoTracks) && e.videoTracks.length > 0) {
        setNativeVideoTracks(e.videoTracks);
      }
      const natW = e.naturalSize?.width ?? 0;
      const natH = e.naturalSize?.height ?? 0;
      if (natW > 0 || natH > 0) {
        setDetectedResolutionLabel(formatResolutionLabel(natW, natH, 0));
      } else if (Array.isArray(e.videoTracks) && e.videoTracks.length > 0) {
        const chosen = e.videoTracks.find((t) => t.selected) ?? e.videoTracks[0];
        if (
          chosen &&
          ((chosen.width ?? 0) > 0 || (chosen.height ?? 0) > 0 || (chosen.bitrate ?? 0) > 0)
        ) {
          setDetectedResolutionLabel(
            formatResolutionLabel(chosen.width ?? 0, chosen.height ?? 0, chosen.bitrate ?? 0),
          );
        }
      }
      // Only ever fired for the source this mount was created with: the screen
      // remounts PlayerCore (key) on every source change.
      onPlaybackConfirmed?.();
      if (
        sidecarReloadInFlightRef.current ||
        pendingSeekRef.current != null
      ) {
        finishSidecarResume();
      } else if (!didResumeRef.current && resumeFrom != null && resumeFrom > 0) {
        didResumeRef.current = true;
        videoRef.current?.seek(resumeFrom);
      }
    },
    [resumeFrom, finishSidecarResume, onPlaybackConfirmed],
  );

  // Live rendition updates: ABR switches (and pins taking effect) report
  // through `onVideoTracks` long after `onLoad`, so the settings drawer's
  // "current resolution" label and the merged variant list track the
  // rendition actually playing instead of the one at load time.
  const onVideoTracks = useCallback((data: OnVideoTracksData) => {
    const rawTracks: unknown = data?.videoTracks;
    if (!Array.isArray(rawTracks) || rawTracks.length === 0) return;
    // Guard malformed payloads: only object entries reach state, so
    // `mergeVideoVariants` never dereferences a null/garbage track.
    const tracks = rawTracks.filter(
      (track): track is VideoTrack =>
        track != null && typeof track === 'object',
    );
    if (tracks.length === 0) return;
    // Skip identical re-reports so the merged variant list (and every
    // consumer keyed on it) does not churn on duplicate native events.
    const previous = nativeVideoTracksRef.current;
    const unchanged =
      previous.length === tracks.length &&
      tracks.every((track, index) => {
        const prev = previous[index];
        return (
          prev != null &&
          prev.index === track.index &&
          prev.selected === track.selected &&
          prev.width === track.width &&
          prev.height === track.height &&
          prev.bitrate === track.bitrate
        );
      });
    if (!unchanged) setNativeVideoTracks(tracks);
    const selected = tracks.find((track) => track.selected);
    if (!selected) return; // No selection reported: keep the last label.
    const width =
      typeof selected.width === 'number' && Number.isFinite(selected.width)
        ? Math.max(0, selected.width)
        : 0;
    const height =
      typeof selected.height === 'number' && Number.isFinite(selected.height)
        ? Math.max(0, selected.height)
        : 0;
    const bitrate =
      typeof selected.bitrate === 'number' &&
      Number.isFinite(selected.bitrate)
        ? Math.max(0, selected.bitrate)
        : 0;
    if (width > 0 || height > 0 || bitrate > 0) {
      setDetectedResolutionLabel(formatResolutionLabel(width, height, bitrate));
    }
  }, []);

  // -------------------------------------------------------------------------
  // Truncated-stream guard. A scraped source can hand back a file that only
  // carries part of the title — a partial upload reads as a perfectly normal
  // 20-minute stream. When the loaded duration is drastically shorter than
  // the title's known runtime, report it once so `PlayerScreen` can fail over
  // to a source that carries the whole film instead of letting the user watch
  // a stub to its (false) end.
  //
  // Safeguards:
  //   * VOD only — the playlist must be classified as VOD (EXT-X-ENDLIST or
  //     EXT-X-PLAYLIST-TYPE:VOD). LIVE and UNKNOWN playlists are skipped
  //     entirely because live HLS playlists can report finite sliding-window
  //     durations that are not the title's full runtime.
  //   * The decision is scoped to `playbackIdentityKey`, so a previous title's
  //     verdict never suppresses a new one.
  //   * A "pending" evaluation is NOT a decision: while the manifest
  //     classification, the player duration or the expected runtime is still
  //     outstanding the guard waits. Finalising early (on the first render,
  //     where the duration is 0 and the type is unknown) is what used to make
  //     this guard dead code.
  //   * Conservative thresholds avoid false positives on legitimate shorter
  //     cuts (theatrical vs extended, TV edits) or inaccurate metadata.
  //   * Diagnostics are reported (expected, actual, reason) without URLs/keys.
  //   * The screen enforces a per-session failover cap via maxTruncatedFailovers.
  // -------------------------------------------------------------------------
  const decidedTruncationIdentityRef = useRef<string | null>(null);
  const reportedSkippedTruncationRef = useRef<string | null>(null);
  // One-shot re-probe when the manifest classification came back UNKNOWN
  // (a child playlist fetch failed or renditions disagreed). Without it
  // the guard stays skipped forever and a truncated stub plays to its
  // natural end — the Doomsday "ends after ~15 minutes" report.
  const unknownReprobedRef = useRef<string | null>(null);
  // Set when the stream reached its natural end early; consumed by the
  // guard effect so the ended-early verdict obeys the one-shot/identity
  // rules instead of firing side effects from the onEnd handler.
  const endedEarlyRef = useRef(false);
  const onTruncatedStreamRef = useRef(onTruncatedStream);
  const onTruncatedDiagnosticsRef = useRef(onTruncatedDiagnostics);
  onTruncatedStreamRef.current = onTruncatedStream;
  onTruncatedDiagnosticsRef.current = onTruncatedDiagnostics;

  useEffect(() => {
    if (isLocalDownload) return;
    // Already decided for this exact playback (title / episode / source /
    // session). A different identity gets its own decision.
    if (
      !isTruncationDecisionPending(
        decidedTruncationIdentityRef.current,
        playbackIdentityKey,
      )
    ) {
      return;
    }
    // The manifest classification must belong to the media we are playing.
    if (hlsClassification.mediaKey !== mediaIdentityKey) return;
    const evaluation = evaluateTruncation({
      playlistType: hlsClassification.resolved ? hlsClassification.type : null,
      durationSeconds: duration,
      expectedRuntimeMinutes,
      expectedRuntimeSettled: expectedRuntimeSettled === true,
      // A playlist-less progressive file has no #EXTINF sum to corroborate
      // with — `undefined` tells the guard the native container duration is
      // the whole story, while a probed-but-unknown playlist (`null`) still
      // means "wait for corroboration".
      playlistDurationSeconds: hlsClassification.hasPlaylist
        ? hlsClassification.resolved
          ? hlsClassification.totalDurationSeconds
          : undefined
        : undefined,
    });
    // Last-resort evidence: playback reached its natural end far short of
    // the expected runtime. No manifest metadata can argue with that, so
    // it overrides a pending/skipped duration comparison (UNKNOWN
    // classification, missing playlist corroboration, live-suspected
    // playlists) — the Doomsday "plays ~15 minutes then stops" shape.
    if (endedEarlyRef.current) {
      const endedEarly = evaluateEndedEarly({
        endedAtSeconds: currentTimeRef.current,
        expectedRuntimeMinutes,
      });
      if (endedEarly.status === 'checked') {
        decidedTruncationIdentityRef.current = playbackIdentityKey;
        onTruncatedDiagnosticsRef.current?.({
          expectedRuntimeMinutes,
          actualDurationSeconds: duration,
          isVod: hlsClassification.type === 'VOD',
          reason: endedEarly.reason,
        });
        if (
          endedEarly.reason === 'truncated' ||
          endedEarly.reason === 'wrong-content'
        ) {
          onTruncatedStreamRef.current?.(
            duration,
            currentTimeRef.current,
            endedEarly.reason,
          );
        }
        return;
      }
    }
    // Still waiting for evidence — do NOT consume the one-shot decision.
    if (evaluation.status === 'pending') return;

    if (evaluation.status === 'skipped') {
      // A skip (live/unknown/missing runtime) is not a verdict: do not
      // consume the one-shot, so a later classification (pinned variant,
      // settled runtime) can still decide. Diagnostics deduped per reason.
      const skipKey = `${playbackIdentityKey}:${evaluation.reason}`;
      if (reportedSkippedTruncationRef.current === skipKey) return;
      reportedSkippedTruncationRef.current = skipKey;
      onTruncatedDiagnosticsRef.current?.({
        expectedRuntimeMinutes:
          expectedRuntimeMinutes != null && Number.isFinite(expectedRuntimeMinutes)
            ? expectedRuntimeMinutes
            : null,
        actualDurationSeconds:
          Number.isFinite(duration) && duration > 0 ? duration : null,
        isVod: hlsClassification.type === 'VOD',
        reason: evaluation.reason,
      });
      return;
    }

    // Only a checked comparison consumes the one-shot decision.
    decidedTruncationIdentityRef.current = playbackIdentityKey;
    onTruncatedDiagnosticsRef.current?.({
      expectedRuntimeMinutes,
      actualDurationSeconds: duration,
      isVod: true,
      reason: evaluation.reason,
    });
    if (
      evaluation.reason === 'truncated' ||
      evaluation.reason === 'wrong-content'
    ) {
      onTruncatedStreamRef.current?.(
        duration,
        currentTimeRef.current,
        evaluation.reason,
      );
    }
  }, [
    duration,
    endedEarlyNonce,
    expectedRuntimeMinutes,
    expectedRuntimeSettled,
    isLocalDownload,
    hlsClassification,
    mediaIdentityKey,
    playbackIdentityKey,
  ]);

  const onError = useCallback(
    (e: OnVideoErrorData) => {
      const nowMs = Date.now();
      const errorKind = classifyPlaybackError(e.error);
      // An in-place rebuild is already running: repeat emissions inside
      // the grace window are the original failure echoing (ExoPlayer
      // emits onError repeatedly for one failure), not a second failure.
      // A genuine second error after the grace falls through to failover.
      const inFlight = inPlaceRetryRef.current;
      if (inFlight && isRecoveryDuplicateError(inFlight.startedAtMs, nowMs)) {
        return;
      }
      // Once per mount (see `playbackErrorLatchedRef`): repeat emissions for
      // the same failure must not re-fire failover or re-toast.
      if (playbackErrorLatchedRef.current) return;
      playbackErrorLatchedRef.current = true;
      recordPlaybackError(e);
      if (isLocalDownload) {
        clearInPlaceRetry();
        setStatus('error');
        setErrorMessage(
          "This download can't be decoded on this device — delete it and re-download.",
        );
        return;
      }

      const activeUri = activeUriRef.current ?? masterUri;
      const startInPlaceRetry = (
        kind: 'seek-recovery' | 'alternate-type',
        targetSeconds: number,
        detail: string,
        typeOverride?: { type: OnDemandSourceType },
        fromSeconds?: number,
      ): boolean => {
        if (!activeUri) return false;
        clearInPlaceRetry();
        const retry = {
          kind,
          startedAtMs: nowMs,
          targetSeconds,
          fromSeconds,
          sawProgress: false,
          timer: null as ReturnType<typeof setTimeout> | null,
        };
        inPlaceRetryRef.current = retry;
        // No toast, no error status: from the user's seat this is a
        // brief rebuffer at the place they already were.
        setStatus('loading');
        setErrorMessage(null);
        // Reset the error latch so a genuine second error is handled
        // (and fails over) instead of being swallowed as a repeat.
        playbackErrorLatchedRef.current = false;
        pendingSeekRef.current = targetSeconds > 0 ? targetSeconds : null;
        // A bare seek() does not recover an ExoPlayer that has already
        // errored; rebuilding the source at the target does.
        videoRef.current?.setSource(
          buildSource(
            activeUri,
            activeTextTracksRef.current,
            targetSeconds > 0 ? targetSeconds : undefined,
            typeOverride,
          ),
        );
        onPlaybackRetry?.(detail, targetSeconds, fromSeconds);
        if (kind === 'seek-recovery') {
          retry.timer = setTimeout(() => {
            // Zero progress inside the watchdog window: the rebuild did
            // not take, so the existing failover owns the stream now.
            if (inPlaceRetryRef.current !== retry || retry.sawProgress) return;
            if (pausedRef.current) return;
            clearInPlaceRetry();
            playbackErrorLatchedRef.current = true;
            setStatus('error');
            setErrorMessage(playbackErrorMessage(e.error));
            onPlaybackFailed?.(
              targetSeconds,
              `seek-recovery-watchdog kind=${errorKind}`,
            );
          }, SEEK_RECOVERY_WATCHDOG_MS);
        }
        return true;
      };

      // Seek-shaped error on a stream that was already playing: recover
      // in place at the seek target instead of killing the stream and
      // failing over to another server. Policy (window, exclusions) is
      // pure in `seekErrorRecovery`.
      const seekDecision = decideSeekErrorRecovery({
        nowMs,
        lastSeek: lastSeekRef.current,
        paused: pausedRef.current,
        isLocalDownload,
        partyRole,
        alreadyRecovering: inFlight != null,
      });
      if (seekDecision.recover) {
        const started = startInPlaceRetry(
          'seek-recovery',
          seekDecision.targetSeconds,
          seekRecoveryDiagnosticDetail(errorKind, seekDecision.targetSeconds),
          undefined,
          lastSeekRef.current?.fromSeconds,
        );
        if (started) return;
      }

      // Parsing error: the bytes are not what the container hint claimed
      // (extensionless file typed HLS, or playlist typed progressive).
      // Retry the SAME candidate once with the alternate type before
      // burning it — the candidate may be perfectly playable.
      if (
        errorKind === 'parsing' &&
        !alternateTypeRetriedRef.current &&
        inFlight == null
      ) {
        const currentType = (sourceObj?.type ?? undefined) as
          | OnDemandSourceType
          | string;
        const alternate =
          currentType === 'm3u8' || currentType === undefined
            ? alternateSourceType(currentType)
            : null;
        if (alternate) {
          alternateTypeRetriedRef.current = true;
          const targetSeconds =
            currentTimeRef.current > 0
              ? currentTimeRef.current
              : (resumeFrom ?? 0);
          const started = startInPlaceRetry(
            'alternate-type',
            targetSeconds,
            `alternate-type-retry from=${sourceTypeLabel(
              currentType as OnDemandSourceType,
            )} to=${sourceTypeLabel(alternate.type)} kind=${errorKind}`,
            alternate,
          );
          if (started) return;
        }
      }

      clearInPlaceRetry();
      // A pinned rendition can be broken while the rest of the stream plays
      // fine (1080p segments 404 while 480/720 are healthy). Failing the
      // whole source over here is how "switched to 1080p, ended up watching
      // 480p from somewhere else" happens — hand the screen a chance to
      // remount this SAME stream on adaptive quality first. Connection/IO
      // failures are excluded: the stream itself could not be reached or
      // read, so replaying it at another quality only delays failing over.
      if (
        selectedVariantUri != null &&
        onPinnedQualityFailed &&
        shouldRetryPinnedQuality(e.error)
      ) {
        const failedLabel = selectedVariant?.label ?? 'That quality';
        setStatus('loading');
        setErrorMessage(null);
        onPinnedQualityFailed(currentTimeRef.current, failedLabel);
        return;
      }
      setStatus('error');
      // Fixed friendly sentence per failure kind — never the raw native
      // errorString/localizedDescription (ExoPlayer codes, Java exception
      // names, hosts/IPs).
      setErrorMessage(playbackErrorMessage(e.error));
      // Let `PlayerScreen` fail over to another server — this inline error
      // card gets unmounted anyway once it nulls `source` and remounts a
      // fresh `PlayerCore` against the next one.
      onPlaybackFailed?.(
        currentTimeRef.current,
        `player-error kind=${errorKind} type=${sourceTypeLabel(
          (sourceObj?.type ?? undefined) as OnDemandSourceType,
        )}`,
      );
    },
    [
      onPlaybackFailed,
      onPlaybackRetry,
      isLocalDownload,
      selectedVariantUri,
      selectedVariant,
      onPinnedQualityFailed,
      buildSource,
      clearInPlaceRetry,
      masterUri,
      partyRole,
      resumeFrom,
      sourceObj?.type,
    ],
  );

  const onProgress = useCallback(
    (e: OnProgressData) => {
      if (enforceSleepTimer(false)) return;
      if (e.currentTime > 0) {
        markPlayback('first_progress');
        hasProgressRef.current = true;
        // Progress after an in-place rebuild means it took: cancel the
        // watchdog and let later errors be judged fresh.
        if (inPlaceRetryRef.current) {
          inPlaceRetryRef.current.sawProgress = true;
          clearInPlaceRetry();
        }
      }
      setPlayableDuration(e.playableDuration);
      if (sidecarReloadInFlightRef.current) {
        const resumeAt = sidecarResumeSecRef.current;
        // Backup seek if onLoad missed and we're still at the reload origin.
        if (resumeAt != null && resumeAt > 1 && e.currentTime < 1) {
          videoRef.current?.seek(resumeAt);
          return;
        }
        if (resumeAt != null && Math.abs(e.currentTime - resumeAt) < 1.5) {
          finishSidecarResume();
          return;
        }
        // Keep scrubber frozen at the resume target while reloading.
        return;
      }
      const optimistic = optimisticSeekRef.current;
      if (optimistic) {
        if (
          Math.abs(e.currentTime - optimistic.target) < 2 ||
          Date.now() >= optimistic.expiresAt
        ) {
          optimisticSeekRef.current = null;
        } else {
          return;
        }
      }
      setCurrentTime(e.currentTime);
    },
    [enforceSleepTimer, finishSidecarResume, clearInPlaceRetry],
  );

  const onPipStatusChanged = useCallback(
    (e: OnPictureInPictureStatusChangedData) => {
      setPipActive(e.isActive);
    },
    [],
  );

  // Persist continue-watching, watch-history, and reopen-resume checkpoints. Reads ONLY from refs.
  const saveProgress = useCallback(
    (allowReopenCheckpoint = true) => {
      if (privateVault) return;
      const pos = currentTimeRef.current;
      const dur = durationRef.current;
      noteWatchSession(pos, dur);
      if (pos < 5) return;
      upsert({ item, position: pos, duration: dur, season, episode });
      if (pos >= 10) {
        recordWatch({ item, position: pos, duration: dur, season, episode });
        if (dur > 0 && pos / dur > 0.95) {
          void clearReopenResume();
        } else if (allowReopenCheckpoint) {
          void saveReopenResume({
            item,
            position: pos,
            duration: dur,
            season,
            episode,
            subtitle,
          });
        }
      }
    },
    [privateVault, upsert, recordWatch, item, season, episode, subtitle, noteWatchSession],
  );

  useEffect(() => {
    if (currentTime - lastSavedRef.current < 5) return;
    lastSavedRef.current = currentTime;
    saveProgress(true);
  }, [currentTime, saveProgress]);

  // Flush exact position immediately when the user switches away or closes
  // the app while watching so reopen-resume lands at the right timestamp.
  // On resume, re-check the sleep timer wall-clock deadline so Android Doze
  // or background timer suspension never delays the pause.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        enforceSleepTimer(true);
      } else if (nextState === 'background' || nextState === 'inactive') {
        saveProgress(true);
      }
    });
    return () => sub.remove();
  }, [enforceSleepTimer, saveProgress]);

  useEffect(() => {
    return () => {
      // Skip the "episode finished" save when we're mid-handoff to the next
      // episode — `playNextEpisode` already re-pointed the Continue
      // Watching entry at the new episode, and this call's ratio>0.95
      // removal would otherwise immediately delete it again (same
      // per-show dedupe key). Unmount does not re-create reopen checkpoints.
      if (advancingRef.current) return;
      saveProgress(false);
    };
  }, [saveProgress]);

  const togglePlay = useCallback(() => {
    if (partyRole === 'guest') return;
    setPaused((p) => {
      const next = !p;
      if (partyRole === 'host') {
        sendParty({ type: next ? 'pause' : 'play' });
      }
      return next;
    });
    show();
  }, [show, partyRole, sendParty]);

  const commitSeekSeconds = useCallback(
    (rawSeconds: number) => {
      if (partyRole === 'guest') return;
      const dur = durationRef.current;
      const clamped = dur > 0 ? Math.min(dur, Math.max(0, rawSeconds)) : Math.max(0, rawSeconds);
      optimisticSeekRef.current = { target: clamped, expiresAt: Date.now() + 1800 };
      // Remember the seek so an error landing right after it can be
      // recognised as seek-shaped and recovered in place (see onError).
      lastSeekRef.current = {
        targetSeconds: clamped,
        fromSeconds: currentTimeRef.current,
        atMs: Date.now(),
        hadPriorProgress: hasProgressRef.current,
      };
      currentTimeRef.current = clamped;
      setCurrentTime(clamped);
      videoRef.current?.seek(clamped);
      if (partyRole === 'host') {
        sendParty({ type: 'seek', positionSeconds: clamped });
      }
    },
    [partyRole, sendParty],
  );

  const seekBy = useCallback(
    (seconds: number, opts?: { showControls?: boolean }) => {
      if (partyRole === 'guest') return;
      commitSeekSeconds(currentTimeRef.current + seconds);
      if (opts?.showControls !== false) {
        show();
      }
    },
    [show, partyRole, commitSeekSeconds],
  );

  const seekToFraction = useCallback(
    (value: number) => {
      if (partyRole === 'guest') return;
      if (duration > 0) {
        commitSeekSeconds(value * duration);
      }
    },
    [duration, partyRole, commitSeekSeconds],
  );

  useEffect(() => {
    if (partyRole !== 'host') return;
    const id = setInterval(() => {
      sendParty({
        type: 'heartbeat',
        positionSeconds: currentTimeRef.current,
        paused: pausedRef.current,
      });
    }, 2000);
    return () => clearInterval(id);
  }, [partyRole, sendParty]);

  useEffect(() => {
    return subscribeParty((msg) => {
      if (msg.type === 'clock' && partyRole === 'guest') {
        setPaused(msg.clock.paused);
        const target = predictedHostTime(msg.clock);
        if (Math.abs(currentTimeRef.current - target) > 1.5) {
          videoRef.current?.seek(target);
        }
      }
      if (msg.type === 'control' && partyRole === 'host') {
        if (msg.action === 'play') {
          setPaused(false);
          sendParty({ type: 'play' });
        } else if (msg.action === 'pause') {
          setPaused(true);
          sendParty({ type: 'pause' });
        } else if (msg.action === 'seek' && msg.positionSeconds != null) {
          videoRef.current?.seek(msg.positionSeconds);
          sendParty({ type: 'seek', positionSeconds: msg.positionSeconds });
        }
      }
    });
  }, [subscribeParty, partyRole, sendParty]);

  useEffect(() => {
    if (partyRole !== 'host' || !partyRoom) return;
    const waiting = partyRoom.members.some(
      (m) => m.buffering && m.id !== partyMemberId,
    );
    if (waiting && !pausedRef.current) {
      waitingForGuestsRef.current = true;
      setPaused(true);
      sendParty({ type: 'pause' });
    } else if (!waiting && waitingForGuestsRef.current) {
      waitingForGuestsRef.current = false;
      setPaused(false);
      sendParty({ type: 'play' });
    }
  }, [partyRole, partyRoom, partyMemberId, sendParty]);

  const onBuffer = useCallback(
    (e: { isBuffering?: boolean }) => {
      const buffering = Boolean(e.isBuffering);
      setIsBuffering(buffering);
      recordPlaybackBufferState(buffering);
      clearLongRebufferTimer();
      if (buffering) {
        // Captured at stall start: escalation only owns stalls that began
        // on Auto. A stall that began pinned keeps the existing
        // drop-to-Auto behaviour below and never failovers from here.
        const pinnedByUserAtStallStart =
          selectedVariantUriRef.current != null &&
          !stallCapDownAppliedRef.current;
        const stallInput = (stallMs: number) => ({
          stallMs,
          paused: pausedRef.current,
          inParty: partyRoleRef.current != null,
          isLocalDownload,
          ready: statusRef.current === 'ready',
          pinnedByUserAtStallStart,
          capDownApplied: stallCapDownAppliedRef.current,
          failoverFired: stallFailoverFiredRef.current,
          hasProvenBackup: hasProvenBackupRef.current,
          currentHeight:
            nativeVideoTracksRef.current.find((track) => track.selected)
              ?.height ?? null,
          availableHeights: variantsRef.current.map(
            (variant) => variant.height,
          ),
        });
        // Proven backup waiting: switch at 7s of continuous stall
        // instead of cap-down (10s) then failover (30s). Same guards
        // via decideStallAction (pinned/party/local/paused stay out).
        stallBackupTimerRef.current = setTimeout(() => {
          stallBackupTimerRef.current = null;
          const action = decideStallAction(
            stallInput(STALL_BACKUP_FAILOVER_MS),
          );
          if (action.type === 'failover') {
            stallFailoverFiredRef.current = true;
            onPlaybackFailedRef.current?.(currentTimeRef.current);
          }
        }, STALL_BACKUP_FAILOVER_MS);
        longRebufferTimerRef.current = setTimeout(() => {
          longRebufferTimerRef.current = null;
          onLongRebufferRef.current?.(LONG_BUFFERING_REBUFFER_MS);
          // A pinned rendition that stalls this long is beyond the link:
          // drop to adaptive once per mount instead of rebuffering forever.
          if (
            selectedVariantUriRef.current != null &&
            !droppedPinForStallRef.current &&
            !stallCapDownAppliedRef.current
          ) {
            droppedPinForStallRef.current = true;
            setMountCapRetired(true);
            setSelectedVariantUri(null);
            return;
          }
          // Auto stall: cap one tier down through the normal pin
          // mechanism instead of spinning at a height the link cannot
          // sustain. The pin is ours, so the drop-to-Auto branch above
          // must not immediately undo it on a later stall.
          const action = decideStallAction(stallInput(STALL_CAP_DOWN_MS));
          if (action.type === 'cap-down') {
            const target = variantsRef.current
              .filter((variant) => variant.height === action.targetHeight)
              .sort((a, b) => b.bandwidth - a.bandwidth)[0];
            if (target) {
              stallCapDownAppliedRef.current = true;
              setMountCapRetired(true);
              setSelectedVariantUri(target.uri);
            }
          }
        }, LONG_BUFFERING_REBUFFER_MS);
        stallFailoverTimerRef.current = setTimeout(() => {
          stallFailoverTimerRef.current = null;
          const action = decideStallAction(stallInput(STALL_FAILOVER_MS));
          if (action.type === 'failover') {
            stallFailoverFiredRef.current = true;
            onPlaybackFailedRef.current?.(currentTimeRef.current);
          }
        }, STALL_FAILOVER_MS);
      }
      if (!partyRole) return;
      sendParty({ type: 'buffering', buffering });
    },
    [partyRole, sendParty, clearLongRebufferTimer, isLocalDownload],
  );

  useEffect(() => {
    if (chatOpen) {
      setChatToast(null);
      prevChatLen.current = partyChat.length;
      return;
    }
    if (partyChat.length <= prevChatLen.current) {
      prevChatLen.current = partyChat.length;
      return;
    }
    prevChatLen.current = partyChat.length;
    const line = partyChat[partyChat.length - 1];
    if (!line) return;
    setChatToast(line);
    const id = setTimeout(() => setChatToast(null), 4000);
    return () => clearTimeout(id);
  }, [partyChat, chatOpen]);

  const enqueueReaction = useCallback((from: string, emoji: string) => {
    if (!isPartyReaction(emoji)) return;
    setReactions((prev) => appendFloatingReaction(prev, { from, emoji }));
  }, []);

  const expireReaction = useCallback((id: string) => {
    setReactions((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const sendReaction = useCallback(
    (emoji: string) => {
      if (!isPartyReaction(emoji)) return;
      sendParty({ type: 'reaction', emoji });
      enqueueReaction(partyDisplayName, emoji);
      show();
    },
    [enqueueReaction, partyDisplayName, sendParty, show],
  );

  useEffect(() => {
    if (!rtc.joined) setCallTilesHidden(false);
  }, [rtc.joined]);

  useEffect(() => {
    if (!partyRoom) {
      setReactions([]);
      return;
    }
    return subscribeParty((msg) => {
      if (msg.type === 'reaction') enqueueReaction(msg.from, msg.emoji);
    });
  }, [enqueueReaction, partyRoom, subscribeParty]);

  // On Android TV, `TVEventHandler`'s raw remote-event feed and the native
  // focus engine's own "click the focused view" handling both react to the
  // same physical Select/D-pad press. With this hook always listening, a
  // Select press on a row inside one of the drawers below (episode list,
  // settings menu/submenu) gets consumed here as a global "toggle controls"
  // instead of reaching that row's own onPress — so the row visibly focuses
  // but never actually selects. Suspend every handler here while any of
  // those overlays are open so their own Focusable rows own
  // Select/Left/Right/Up/Down uncontested. The Up Next card and the
  // series-end state get the same treatment for the same reason.
  const overlayOpen =
    settingsOpen ||
    episodesOpen ||
    partyOpen ||
    chatOpen ||
    partyIntroOpen ||
    partyLobbyOpen ||
    locked ||
    showUpNext ||
    seriesEnded ||
    showWatchNext;

  useTVRemote({
    // The hidden-state fallback `Pressable` (focusable, hasTVPreferredFocus,
    // onPress={show}) already covers "Select while hidden" on its own, and
    // while visible, Select should only ever fire whichever button is
    // currently focused (e.g. the Settings gear) — a global `toggle` here
    // would flip the whole HUD's visibility on top of that in the same
    // press. Always leave Select unhandled globally.
    onSelect: undefined,
    onPlayPause: overlayOpen ? undefined : togglePlay,
    // Only steal Left/Right for the seek shortcut while controls are
    // hidden, where there's nothing else to focus horizontally anyway.
    // Once visible, leave Left/Right to the native focus engine so D-pad
    // can reach every top-bar/transport button (seeking is still available
    // there via the focusable RotateCcw/RotateCw buttons).
    onLeft: overlayOpen || visible ? undefined : () => seekBy(-10),
    onRight: overlayOpen || visible ? undefined : () => seekBy(10),
    onUp: overlayOpen ? undefined : show,
    onDown: overlayOpen ? undefined : show,
  });

  const [scrubPreview, setScrubPreview] = useState<number | null>(null);
  const displayTime =
    scrubPreview != null
      ? scrubPreview * duration
      : dragSeekPreview != null
        ? dragSeekPreview.targetSeconds
        : currentTime;

  const canHold2x =
    !isTV &&
    isFocused &&
    !paused &&
    status === 'ready' &&
    !locked &&
    !pipActive &&
    !overlayOpen &&
    partyRole !== 'guest';

  const canHorizontalDrag =
    !isTV &&
    isFocused &&
    status === 'ready' &&
    !locked &&
    !pipActive &&
    !overlayOpen &&
    partyRole !== 'guest' &&
    duration > 0;

  // Ensure hold-to-2x can never remain latched if the screen pauses, locks,
  // enters PiP, or opens a modal drawer mid-press.
  useEffect(() => {
    if (!canHold2x) setHolding2x(false);
  }, [canHold2x]);

  useEffect(() => {
    return () => {
      if (seekFeedbackTimerRef.current) {
        clearTimeout(seekFeedbackTimerRef.current);
      }
    };
  }, []);

  const triggerSeekFeedback = useCallback(
    (direction: 'backward' | 'forward') => {
      setSeekFeedback((prev) => nextSeekFeedbackState(prev, direction));
      if (seekFeedbackTimerRef.current) {
        clearTimeout(seekFeedbackTimerRef.current);
      }
      seekFeedbackTimerRef.current = setTimeout(() => {
        setSeekFeedback(null);
      }, DOUBLE_TAP_ACCUMULATE_WINDOW_MS);
    },
    [],
  );

  const handleSurfaceDoubleTap = useCallback(
    (tapX: number) => {
      if (overlayOpen || locked || pipActive) return;
      const zone = resolveDoubleTapZone(tapX, windowWidth);
      if (!zone) return;
      if (zone === 'toggle') {
        togglePlay();
        return;
      }
      if (partyRole === 'guest') return;
      const delta =
        zone === 'backward'
          ? -DOUBLE_TAP_SEEK_SECONDS
          : DOUBLE_TAP_SEEK_SECONDS;
      seekBy(delta, { showControls: false });
      triggerSeekFeedback(zone);
    },
    [
      overlayOpen,
      locked,
      pipActive,
      windowWidth,
      partyRole,
      togglePlay,
      seekBy,
      triggerSeekFeedback,
    ],
  );

  useEffect(() => {
    if (!canHorizontalDrag) {
      dragSeekTargetRef.current = null;
      setDragSeekPreview(null);
    }
  }, [canHorizontalDrag]);

  const canHorizontalDragRef = useRef(canHorizontalDrag);
  canHorizontalDragRef.current = canHorizontalDrag;
  const canHold2xRef = useRef(canHold2x);
  canHold2xRef.current = canHold2x;
  const windowWidthRef = useRef(windowWidth);
  windowWidthRef.current = windowWidth;
  const commitSeekSecondsRef = useRef(commitSeekSeconds);
  commitSeekSecondsRef.current = commitSeekSeconds;
  const handleSurfaceDoubleTapRef = useRef(handleSurfaceDoubleTap);
  handleSurfaceDoubleTapRef.current = handleSurfaceDoubleTap;
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;

  const surfaceGesture = useMemo(() => {
    const horizontalDrag = Gesture.Pan()
      .enabled(true)
      .activeOffsetX([-HORIZONTAL_DRAG_MIN_X, HORIZONTAL_DRAG_MIN_X])
      .failOffsetY([-HORIZONTAL_DRAG_MAX_Y, HORIZONTAL_DRAG_MAX_Y])
      .runOnJS(true)
      .onStart(() => {
        setHolding2x(false);
        if (!canHorizontalDragRef.current) return;
        dragSeekStartRef.current = currentTimeRef.current;
        dragSeekTargetRef.current = currentTimeRef.current;
        setDragSeekPreview({
          startSeconds: currentTimeRef.current,
          targetSeconds: currentTimeRef.current,
          deltaSeconds: 0,
        });
      })
      .onUpdate((e) => {
        if (!canHorizontalDragRef.current) return;
        const preview = computeHorizontalDragTarget({
          startSeconds: dragSeekStartRef.current,
          deltaX: e.translationX,
          containerWidth: windowWidthRef.current,
          durationSeconds: durationRef.current,
        });
        dragSeekTargetRef.current = preview.targetSeconds;
        setDragSeekPreview(preview);
      })
      .onEnd((_e, success) => {
        if (success && canHorizontalDragRef.current && dragSeekTargetRef.current != null) {
          commitSeekSecondsRef.current(dragSeekTargetRef.current);
        }
      })
      .onFinalize(() => {
        dragSeekTargetRef.current = null;
        setDragSeekPreview(null);
      });

    const longPress = Gesture.LongPress()
      .minDuration(HOLD_TO_2X_MIN_DURATION_MS)
      .maxDistance(36)
      .runOnJS(true)
      .onStart(() => {
        if (canHold2xRef.current) setHolding2x(true);
      })
      .onEnd(() => {
        setHolding2x(false);
      })
      .onFinalize(() => {
        setHolding2x(false);
      });

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDelay(220)
      .maxDuration(250)
      .runOnJS(true)
      .onEnd((e, success) => {
        if (success) handleSurfaceDoubleTapRef.current(e.x);
      });

    const singleTap = Gesture.Tap()
      .numberOfTaps(1)
      .maxDuration(250)
      .runOnJS(true)
      .onEnd((_e, success) => {
        if (success) toggleRef.current();
      });

    return Gesture.Race(
      horizontalDrag,
      Gesture.Exclusive(longPress, doubleTap, singleTap),
    );
  }, []);

  return (
    <Box className={`flex-1 bg-black ${isTV ? '' : 'overflow-hidden'}`}>
      <StatusBar hidden />
      {isFocused && (
        <Video
          ref={videoRef}
          source={initialSource}
          style={
            isTV
              ? StyleSheet.absoluteFill
              : { width: windowWidth, height: windowHeight }
          }
          controls={false}
          resizeMode={toResizeMode(aspect)}
          pointerEvents="none"
          paused={paused}
          rate={effectivePlaybackRate}
          volume={videoVolume}
          progressUpdateInterval={500}
          preferredForwardBufferDuration={
            Platform.OS === 'ios'
              ? initialForwardBufferSecondsRef.current
              : undefined
          }
          selectedTextTrack={selectedTextTrack}
          subtitleStyle={{
            // PiP window is tiny — force a small caption size so native
            // SubtitleView doesn't dominate the mini player (Android).
            fontSize: pipActive
              ? Math.min(PIP_SUBTITLE_FONT_SIZE, subtitleSettings.fontSize)
              : subtitleSettings.fontSize,
            // RNV sets SubtitleView to GONE when opacity === 0. App-caption
            // "background opacity" of 0% must not hide native cues. iOS only
            // honors 0/1 — always fully visible there.
            opacity:
              Platform.OS === 'ios'
                ? 1
                : Math.min(
                    1,
                    Math.max(0.2, subtitleSettings.backgroundOpacity || 1),
                  ),
            // Lift cues above the control bar when it's visible; hug the
            // bottom edge in PiP where there are no controls.
            paddingBottom: pipActive
              ? 8
              : Platform.OS === 'android'
                ? visible
                  ? 96
                  : 40
                : visible
                  ? 72
                  : 24,
            // Cover/fill crop the video frame — keep captions on the player
            // bounds instead (requires the ExoPlayerView patch).
            subtitlesFollowVideo: aspect === 'contain',
          }}
          enterPictureInPictureOnLeave
          onLoadStart={() => {
            setStatus('loading');
            markPlayback('native_load_start');
          }}
          onLoad={onLoad}
          onReadyForDisplay={() => {
            markPlayback('ready');
            markPlayback('first_frame');
          }}
          onAudioTracks={onAudioTracks}
          onVideoTracks={onVideoTracks}
          onTextTracks={onTextTracks}
          selectedAudioTrack={selectedAudioTrack}
          selectedVideoTrack={selectedVideoTrack}
          maxBitRate={maxBitRate}
          onError={onError}
          onEnd={onEnd}
          onProgress={onProgress}
          onBuffer={onBuffer}
          onPictureInPictureStatusChanged={onPipStatusChanged}
        />
      )}

      {(status === 'loading' ||
        (status === 'ready' && isBuffering && !paused)) && (
        <Center style={StyleSheet.absoluteFill} pointerEvents="none">
          <PlaybackOrb />
        </Center>
      )}

      {status === 'error' && (
        <Center
          style={StyleSheet.absoluteFill}
          className="px-8"
          pointerEvents="none"
        >
          <Text className="text-center text-foreground" bold>
            Unable to play this video
          </Text>
          <Text size="sm" className="mt-2 text-center text-muted-foreground">
            {errorMessage ?? 'The source could not be loaded.'}
          </Text>
        </Center>
      )}

      {/*
        SubtitleOverlay stays mounted even while `pipActive` so Android's
        activity-level PiP renders our SRT captions inside the mini window.
        NOTE: on iOS the AVKit PiP window shows only the video surface, so
        RN overlays like this cannot appear there. Fixing that would require
        burning subtitles into the stream (out of scope).
      */}
      <SubtitleOverlay
        text={activeCue?.text ?? null}
        controlsVisible={visible}
        pipActive={pipActive}
        rtl={isRtlLanguage(selectedWyzieTrack?.language ?? '')}
      />

      {!pipActive && seriesEnded && <SeriesEndOverlay />}

      {/* Up Next / Watch Next offer a Play button, so they are suppressed while
        locked rather than stacked over the lock. Auto-advance is driven by the
        end-of-playback effect, not by this card, so hiding it costs nothing. */}
      {!pipActive && !locked && !seriesEnded && showWatchNext && recommendation && (
        <WatchNextOverlay
          item={recommendation}
          onPlay={() => onPlayRecommendation?.(recommendation)}
          onClose={() => setShowWatchNext(false)}
        />
      )}

      {!pipActive && !locked && !seriesEnded && showUpNext && nextEpisodeInfo && (
        <UpNextOverlay
          season={nextEpisodeInfo.season}
          episode={nextEpisodeInfo.episode}
          secondsRemaining={remaining}
          onPlayNow={playNextEpisode}
          onCancel={() => setUpNextDismissed(true)}
        />
      )}

      {/* `locked` is tested before the Up Next / Watch Next / series-end
        conditions, not alongside them. Those flags only hide the transport
        controls, so gating the lock chrome on them too would leave a locked
        screen with no visible Unlock the moment an episode neared its end. */}
      {!pipActive &&
        (locked ? (
          <PlayerLockOverlay onUnlock={handleUnlock} />
        ) : seriesEnded || showWatchNext || showUpNext ? null : visible ? (
          <PlayerControls
            title={title}
            subtitle={subtitle}
            playing={isPlaying}
            currentTime={displayTime}
            duration={duration}
            buffered={buffered}
            backdropGesture={isTV ? undefined : surfaceGesture}
            onOverlayPress={toggle}
            onBack={onBack}
            onTogglePlay={togglePlay}
            onSeekBy={seekBy}
            onScrubStart={() => setAdjustingControl(true)}
            onScrub={(v) => {
              setScrubPreview(v);
            }}
            onScrubEnd={(v) => {
              setAdjustingControl(false);
              seekToFraction(v);
              setScrubPreview(null);
            }}
            onAdjustingChange={setAdjustingControl}
            onOpenEpisodes={isTVShow && onSelectEpisode ? openEpisodes : undefined}
            onOpenSettings={openSettings}
            settingsActive={settingsActive}
            volume={volume}
            onVolumeChange={setVolume}
            brightness={brightness}
            onBrightnessChange={
              brightness != null ? handleBrightnessChange : undefined
            }
            onEnterPip={pipSupported ? enterPip : undefined}
            onLock={handleLock}
            partyCode={partyRoom?.code}
            partyLocked={partyRole === 'guest'}
            onOpenParty={
              partyEnabled
                ? () => {
                    if (partyRoom) setPartyOpen(true);
                    else setPartyIntroOpen(true);
                    show();
                  }
                : undefined
            }
            onOpenChat={
              partyRoom
                ? () => {
                    setChatOpen(true);
                    show();
                  }
                : undefined
            }
            onSelectReaction={partyRoom ? sendReaction : undefined}
          />
        ) : overlayOpen ? null : isTV ? (
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={show}
            focusable
            hasTVPreferredFocus
          />
        ) : (
          <GestureDetector gesture={surfaceGesture}>
            <Box style={StyleSheet.absoluteFill} collapsable={false} />
          </GestureDetector>
        ))}

      {!pipActive && switchingSourceLabel && !holding2x && (
        <Box
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: visible ? 58 : 24,
            alignSelf: 'center',
            zIndex: 40,
            backgroundColor: 'rgba(10, 10, 12, 0.88)',
            borderColor: 'rgba(255, 255, 255, 0.18)',
            borderWidth: 1,
            borderRadius: 999,
            paddingHorizontal: 14,
            paddingVertical: 7,
          }}
        >
          <HStack space="xs" className="items-center">
            <ActivityIndicator size="small" color="#FFFFFF" />
            <Text size="xs" bold numberOfLines={1} className="text-white">
              {switchingSourceLabel}
            </Text>
          </HStack>
        </Box>
      )}

      {!pipActive && holding2x && (
        <Box
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 24,
            alignSelf: 'center',
            zIndex: 40,
            backgroundColor: 'rgba(10, 10, 12, 0.86)',
            borderColor: 'rgba(229, 9, 20, 0.55)',
            borderWidth: 1,
            borderRadius: 999,
            paddingHorizontal: 14,
            paddingVertical: 6,
          }}
        >
          <HStack space="xs" className="items-center">
            <Icon as={FastForward} size="xs" className="text-primary" />
            <Text size="xs" bold className="text-white">
              2× Speed
            </Text>
          </HStack>
        </Box>
      )}

      {!pipActive && seekFeedback && (
        <Box
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: '50%',
            marginTop: -28,
            ...(seekFeedback.direction === 'backward'
              ? { left: '14%' }
              : { right: '14%' }),
            zIndex: 35,
            backgroundColor: 'rgba(10, 10, 12, 0.78)',
            borderColor: 'rgba(255, 255, 255, 0.14)',
            borderWidth: 1,
            borderRadius: 999,
            paddingHorizontal: 16,
            paddingVertical: 10,
          }}
        >
          <HStack space="xs" className="items-center">
            <Icon
              as={seekFeedback.direction === 'backward' ? RotateCcw : RotateCw}
              size="sm"
              className="text-white"
            />
            <Text size="sm" bold className="text-white">
              {seekFeedback.direction === 'backward' ? '-' : '+'}
              {seekFeedback.totalSeconds}s
            </Text>
          </HStack>
        </Box>
      )}

      {!pipActive && dragSeekPreview && (
        <Center style={StyleSheet.absoluteFill} pointerEvents="none">
          <Box
            style={{
              minWidth: 176,
              backgroundColor: 'rgba(10, 10, 12, 0.88)',
              borderColor: 'rgba(255, 255, 255, 0.16)',
              borderWidth: 1,
              borderRadius: 16,
              paddingHorizontal: 18,
              paddingVertical: 12,
              alignItems: 'center',
              gap: 6,
            }}
          >
            <HStack space="sm" className="items-baseline">
              <Text size="md" bold className="text-white">
                {formatTime(dragSeekPreview.targetSeconds)}
              </Text>
              <Text
                size="sm"
                bold
                style={{
                  color:
                    dragSeekPreview.deltaSeconds === 0
                      ? '#9CA3AF'
                      : dragSeekPreview.deltaSeconds > 0
                        ? '#E50914'
                        : '#E5E7EB',
                }}
              >
                ({formatSignedSeekOffset(dragSeekPreview.deltaSeconds)})
              </Text>
            </HStack>
            <Box
              style={{
                width: 140,
                height: 3,
                borderRadius: 999,
                backgroundColor: 'rgba(255, 255, 255, 0.2)',
                overflow: 'hidden',
              }}
            >
              <Box
                style={{
                  height: '100%',
                  width: `${
                    duration > 0
                      ? Math.min(100, Math.max(0, (dragSeekPreview.targetSeconds / duration) * 100))
                      : 0
                  }%`,
                  backgroundColor: '#E50914',
                }}
              />
            </Box>
          </Box>
        </Center>
      )}

      <PlayerSettingsDrawer
        visible={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        servers={servers}
        activeServerId={activeServer.id}
        onSelectServer={onSelectServer ? handleSelectServer : undefined}
        streamflixSources={drawerStreamflixSources}
        activeStreamflixSourceId={activeStreamflixSourceId}
        onSelectStreamflixSource={
          onSelectStreamflixSource ? handleSelectStreamflixSource : undefined
        }
        dubsLoading={dubsLoading}
        audioTracks={audioTrackOptions}
        audioTracksNotice={audioTracksNotice(audioTracks.length, audioTracksReported)}
        selectedAudioIndex={activeAudioIndex}
        onSelectAudio={handleSelectAudio}
        preferredAudioLanguage={wantedAudioLanguage}
        activeAudioLanguageCode={activeAudioLanguageCode}
        liveAudioProvenCodes={liveAudioProvenCodes}
        variants={variants}
        selectedVariantUri={selectedVariantUri}
        onSelectQuality={onSelectQuality}
        qualitySources={siblingQualityOptions}
        onSelectQualitySource={
          onSelectStreamflixSource ? handleSelectStreamflixSource : undefined
        }
        currentResolutionLabel={detectedResolutionLabel}
        aspect={aspect}
        onSelectAspect={setAspect}
        playbackRate={playbackRate}
        onSelectSpeed={handleSelectSpeed}
        sleepTimerMinutes={sleepTimerMinutes}
        onSelectSleepTimer={partyRole ? undefined : setSleepTimerMinutes}
        subtitleTracks={allSubtitleOptions}
        selectedSubtitleId={selectedSubtitleId}
        subtitlesLoading={loadingWyzieTracks}
        subtitlesCueLoading={loadingSubtitleCues || nativeSubtitleLoading}
        subtitlesError={combineSubtitleErrors([
          wyzieError,
          wyzieCueError,
          nativeSubtitleError,
        ])}
        subtitlesWarning={wyzieWarning}
        onSelectSubtitle={handleSelectSubtitle}
        subtitleOffsetSeconds={subtitleOffsetSeconds}
        onChangeSubtitleOffset={
          subtitleSyncAvailable ? handleChangeSubtitleOffset : undefined
        }
      />

      {isTVShow && onSelectEpisode && (
        <PlayerEpisodeDrawer
          visible={episodesOpen}
          item={item}
          currentSeason={season}
          currentEpisode={episode}
          onSelect={(s, ep) => {
            setEpisodesOpen(false);
            onSelectEpisode(s, ep);
          }}
          onClose={() => setEpisodesOpen(false)}
        />
      )}

      {partyRoom && partyRole && !pipActive && rtc.joined && (
        <PartyCallOverlay
          localStreamURL={rtc.localStreamURL}
          remotes={rtc.remotes}
          camOff={rtc.camOff}
          hidden={callTilesHidden}
          onToggleHidden={() => setCallTilesHidden((prev) => !prev)}
        />
      )}

      {partyRoom && partyRole && !pipActive && (
        <PlayerReactionOverlay items={reactions} onExpire={expireReaction} />
      )}

      {partyRoom && partyRole && !pipActive && (
        <PlayerChatToast
          line={
            joinNotice
              ? { from: joinNotice, text: 'joined' }
              : chatToast
          }
          onOpen={() => setChatOpen(true)}
        />
      )}

      {partyRoom && partyRole && (
        <>
          <PlayerPartyDrawer
            visible={partyOpen}
            room={partyRoom}
            role={partyRole}
            rtc={rtc}
            tilesHidden={callTilesHidden}
            onToggleTilesHidden={() => setCallTilesHidden((prev) => !prev)}
            onLeave={() => {
              setPartyOpen(false);
              setChatOpen(false);
              setReactions([]);
              if (onLeaveParty) {
                onLeaveParty();
                return;
              }
              leaveRoom();
              onBack();
            }}
            onClose={() => setPartyOpen(false)}
          />
          <PlayerChatDrawer
            visible={chatOpen}
            chat={partyChat}
            onSend={(text) => sendParty({ type: 'chat', text })}
            onClose={() => setChatOpen(false)}
          />
        </>
      )}
      <WatchPartyIntroModal
        visible={partyIntroOpen}
        presentation="overlay"
        onContinue={() => {
          setPartyIntroOpen(false);
          setPartyLobbyOpen(true);
        }}
        onDismiss={() => setPartyIntroOpen(false)}
      />
      <PartyLobbyModal
        visible={partyLobbyOpen}
        presentation="overlay"
        content={
          partyLobbyOpen
            ? partyContentFromItem(item, season, episode, imdbId)
            : null
        }
        clock={{
          positionSeconds: currentTimeRef.current,
          paused: pausedRef.current,
          updatedAt: Date.now(),
        }}
        playTogetherLabel="Done"
        onPlayTogether={() => {
          setPartyLobbyOpen(false);
          setPartyOpen(true);
        }}
        onClose={() => setPartyLobbyOpen(false)}
      />
    </Box>
  );
};
