import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet } from 'react-native';
import {
  AudioLines,
  Captions,
  ChevronLeft,
  ChevronRight,
  Gauge,
  Layers,
  Moon,
  Ratio,
  Server,
  Settings2,
  X,
} from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { Heading } from '@/components/ui/heading';
import { HStack } from '@/components/ui/hstack';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { VStack } from '@/components/ui/vstack';
import { Focusable } from '@/src/components/Focusable';
import type { PlaybackServer } from '@/src/hooks/useServers';
import {
  getAspectLabel,
  VIDEO_ASPECT_OPTIONS,
  type VideoAspect,
} from '@/src/hooks/useVideoAspect';
import {
  describeAudioTrackOption,
  formatAudioTrackLabel,
  getAudioLanguageLabel,
  isGenericAudioLabel,
  preferredAudioNotice,
  type AudioTrackOption,
} from '@/src/utils/audioTracks';
import type { Variant } from '@/src/utils/hlsVariants';
import {
  describeSubtitleSync,
  formatSubtitleSync,
} from '@/src/utils/subtitleSync';
import type { StreamQualitySourceOption } from '@/src/utils/streamQuality';
import {
  buildDubRows,
  provenCodesOf,
  type DubRenditionOption,
} from '@/src/utils/dubEvidence';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import {
  formatSleepTimer,
  SLEEP_TIMER_OPTIONS_MINUTES,
  type SleepTimerMinutes,
} from '@/src/utils/sleepTimer';

/** Session-only — resets to `1` (Normal) every time a new video is opened,
 * matching the `PlayerCore` state it backs. See the flick-player-controls
 * skill's "session-only vs per-server vs persisted" table for why. */
export const PLAYBACK_SPEED_OPTIONS = [
  0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
] as const;

export type PlaybackSpeed = (typeof PLAYBACK_SPEED_OPTIONS)[number];

export const formatPlaybackSpeed = (speed: number): string =>
  speed === 1 ? 'Normal' : `${speed}x`;

/** A single selectable subtitle entry, decoupled from how it's ultimately
 * rendered (drawn by our own `SubtitleOverlay` vs. handed to
 * react-native-video as a native sidecar text track — see
 * `useSubtitleSettings`'s `renderMode`). */
export interface SubtitleTrackOption {
  id: string;
  label: string;
}

const OFFSET_STEP = 0.25;
const OFFSET_MIN = -1000;
const OFFSET_MAX = 1000;

/**
 * How the sync control is laid out.
 *
 * The drawer is 45% of the screen, so on a phone it is barely wider than the
 * old single row of `[-0.25s] [value] [+0.25s]` needed — that row overflowed
 * and the right-hand button was clipped. The controls are now two rows of
 * three short buttons, which fit the narrowest drawer and still cover the
 * two corrections people actually need: a whole second and a bad file.
 */
const OFFSET_BUTTONS: {
  label: string;
  direction: 1 | -1;
  step: number;
}[] = [
  { label: '−5s', direction: -1, step: 5 },
  { label: '−1s', direction: -1, step: 1 },
  { label: '−0.25s', direction: -1, step: OFFSET_STEP },
  { label: '+0.25s', direction: 1, step: OFFSET_STEP },
  { label: '+1s', direction: 1, step: 1 },
  { label: '+5s', direction: 1, step: 5 },
];

const formatBitrate = (bps: number): string => {
  if (!bps) return '';
  const mbps = bps / 1_000_000;
  if (mbps >= 1) return `${mbps.toFixed(1)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
};

type SettingsCategory =
  | 'server'
  | 'source'
  | 'quality'
  | 'aspect'
  | 'speed'
  | 'audio'
  | 'subtitles'
  | 'sleep';

const CATEGORY_LABELS: Record<SettingsCategory, string> = {
  server: 'Server',
  source: 'Source',
  quality: 'Video quality',
  aspect: 'Aspect ratio',
  speed: 'Playback speed',
  audio: 'Audio',
  subtitles: 'Subtitles',
  sleep: 'Sleep timer',
};

export interface StreamflixSourceOption {
  id: string;
  name: string;
  /** The provider's own label for this server's audio language, if it claims one. */
  language?: string;
  /**
   * True when probe/extraction confirmed this stream resolves & responds
   * (alive). Alive is not language proof — see `languageProven`.
   */
  verified?: boolean;
  alive?: boolean;
  /** The claimed language was confirmed in the stream's own track list. */
  languageProven?: boolean;
  provenLanguageCodes?: readonly string[];
  /** Per-rendition language options the stream itself declared. */
  dubOptions?: readonly DubRenditionOption[];
  languageContradicted?: boolean;
}

interface PlayerSettingsDrawerProps {
  visible: boolean;
  onClose: () => void;
  servers: PlaybackServer[];
  activeServerId: string;
  /** Omit to hide the Server setting entirely (e.g. while playing a local
   * download, where there's no scraper to re-run against a different
   * server). */
  onSelectServer?: (id: string) => void;
  streamflixSources?: StreamflixSourceOption[];
  activeStreamflixSourceId?: string | null;
  /** `languageCode` is the explicit dub intent when a dub row was picked. */
  onSelectStreamflixSource?: (id: string, languageCode?: string) => void;
  dubsLoading?: boolean;
  audioTracks?: AudioTrackOption[];
  /** Shown in place of the track rows when there are none, saying which kind of
   * "none" this is. Computed by `PlayerCore` from what the player reported. */
  audioTracksNotice?: string | null;
  /** The track actually playing, or `null` when the user has not picked one and
   * the player never reported which of its tracks it chose. */
  selectedAudioIndex?: number | null;
  /** `null` hands the choice back to the player's default track selection. */
  onSelectAudio?: (index: number | null) => void;
  /** User's preferred audio language code for context in the Audio drawer. */
  preferredAudioLanguage?: string;
  /** Currently active audio track language code so multi-audio dub rows only mark the playing language. */
  activeAudioLanguageCode?: string | null;
  /** Proven language codes parsed from the active multi-audio HLS master manifest (>= 2 languages). */
  liveAudioProvenCodes?: readonly string[];
  variants: Variant[];
  /** `null` means "Auto" (master ABR). */
  selectedVariantUri: string | null;
  onSelectQuality: (variant: Variant | null) => void;
  /** Alternative resolution-labeled stream sources for single-bitrate streams. */
  qualitySources?: StreamQualitySourceOption[];
  onSelectQualitySource?: (sourceId: string) => void;
  /** Current stream pixel height label measured after player load (e.g. `"720p"`). */
  currentResolutionLabel?: string | null;
  aspect: VideoAspect;
  onSelectAspect: (next: VideoAspect) => void;
  playbackRate: PlaybackSpeed;
  onSelectSpeed: (next: PlaybackSpeed) => void;
  /** Omit to hide (e.g. watch party, where pausing syncs to everyone). */
  sleepTimerMinutes?: SleepTimerMinutes;
  onSelectSleepTimer?: (next: SleepTimerMinutes) => void;
  subtitleTracks: SubtitleTrackOption[];
  selectedSubtitleId: string | null;
  subtitlesLoading?: boolean;
  /** True while the selected subtitle's cue file is downloading/parsing. */
  subtitlesCueLoading?: boolean;
  subtitlesError?: string | null;
  /** Non-fatal provider problem shown while tracks are still listed. */
  subtitlesWarning?: string | null;
  onSelectSubtitle: (id: string | null) => void;
  /** Current subtitle sync offset in seconds. Only meaningful (and shown)
   * once a track is selected. */
  subtitleOffsetSeconds: number;
  /**
   * Sync steppers callback. Component mode shifts cue lookup; native mode
   * rewrites the local VTT sidecar timestamps in `PlayerCore`.
   */
  onChangeSubtitleOffset?: (next: number) => void;
}

/**
 * Right-sidebar settings drawer — same shell as `PlayerEpisodeDrawer`
 * (`w-[45%]`, full height, scrim backdrop, no enter/exit animation).
 * Consolidates what used to be four separate bottom sheets (quality,
 * aspect, speed, subtitles) into one grouped main menu with per-category
 * drill-down submenus, all sharing this single sidebar shell. See the
 * flick-player-controls skill for how to add a new category here instead
 * of a new standalone sheet.
 *
 * Picking an option returns to the main menu (drawer stays open) rather
 * than closing outright, since settings are grouped together here — the
 * user can tweak more than one before dismissing via the scrim or the
 * header `X`, both of which reset back to the main menu on close so the
 * drawer never reopens deep in a submenu.
 */
export const PlayerSettingsDrawer = ({
  visible,
  onClose,
  servers,
  activeServerId,
  onSelectServer,
  streamflixSources = [],
  activeStreamflixSourceId,
  onSelectStreamflixSource,
  dubsLoading = false,
  audioTracks = [],
  audioTracksNotice,
  selectedAudioIndex,
  onSelectAudio,
  preferredAudioLanguage,
  activeAudioLanguageCode = null,
  liveAudioProvenCodes = [],
  variants,
  selectedVariantUri,
  onSelectQuality,
  qualitySources = [],
  onSelectQualitySource,
  currentResolutionLabel,
  aspect,
  onSelectAspect,
  playbackRate,
  onSelectSpeed,
  sleepTimerMinutes = 0,
  onSelectSleepTimer,
  subtitleTracks,
  selectedSubtitleId,
  subtitlesLoading,
  subtitlesCueLoading = false,
  subtitlesError,
  subtitlesWarning,
  onSelectSubtitle,
  subtitleOffsetSeconds,
  onChangeSubtitleOffset,
}: PlayerSettingsDrawerProps) => {
  const [activeCategory, setActiveCategory] =
    useState<SettingsCategory | null>(null);

  if (!visible) return null;

  const handleClose = () => {
    setActiveCategory(null);
    onClose();
  };

  const bumpOffset = (dir: -1 | 1, step: number = OFFSET_STEP) => {
    if (!onChangeSubtitleOffset) return;
    const next =
      Math.round((subtitleOffsetSeconds + dir * step) * 100) / 100;
    onChangeSubtitleOffset(Math.min(OFFSET_MAX, Math.max(OFFSET_MIN, next)));
  };

  const activeServerName =
    servers.find((s) => s.id === activeServerId)?.name ?? 'Unknown';
  const activeQualitySource = qualitySources.find((q) => q.active);
  const qualityValue =
    selectedVariantUri != null
      ? variants.find((v) => v.uri === selectedVariantUri)?.label ??
        currentResolutionLabel ??
        'Auto'
      : activeQualitySource
        ? activeQualitySource.label
        : currentResolutionLabel
          ? variants.length > 1
            ? `Auto · ${currentResolutionLabel}`
            : currentResolutionLabel
          : 'Auto';
  const subtitleValue =
    selectedSubtitleId == null
      ? 'Off'
      : `${subtitleTracks.find((t) => t.id === selectedSubtitleId)?.label ?? 'On'}${
          subtitleOffsetSeconds !== 0
            ? ` · ${formatSubtitleSync(subtitleOffsetSeconds)}`
            : ''
        }`;
  const activeSource = streamflixSources.find(
    (s) => s.id === activeStreamflixSourceId,
  );
  const activeSourceName =
    activeSource?.name ?? streamflixSources[0]?.name ?? 'Auto';
  // A provider's language claim is only a hint until the stream itself
  // declares that language. Alive (probe ok) earns a tappable row; only
  // proven earns the bare label. The active source gets no bypass: an
  // active claim-only source is shown in its own Now-playing line, never
  // in Available dubs, where listing it asserted the claim.
  const { available: dubRows, nowPlayingClaim } = buildDubRows(
    streamflixSources,
    activeStreamflixSourceId,
    activeAudioLanguageCode,
  );
  const activeAudioTrack =
    selectedAudioIndex != null
      ? audioTracks.find((t) => t.index === selectedAudioIndex)
      : undefined;
  // Track labels go through the evidence gate, not straight from the
  // track tag: a single muxed track tagged "en" on a source with no
  // proven language is "English (claimed)", never bare "English"
  // (QA115: ScreenScape Hindi audio under an English row; a WebView
  // server has no active source here, so the tag was the whole claim).
  const activeProvenCodes = Array.from(
    new Set([
      ...(activeSource ? provenCodesOf(activeSource) : []),
      ...liveAudioProvenCodes,
    ]),
  );
  const describeTrack = (track: AudioTrackOption) =>
    describeAudioTrackOption(track, {
      trackCount: audioTracks.length,
      provenLanguageCodes: activeProvenCodes,
    });
  const activeTrackDisplay = activeAudioTrack
    ? describeTrack(activeAudioTrack)
    : undefined;
  // Header honesty: the gated track label, else a single proven source
  // language / its default rendition, else "language not stated". Never
  // the bare provider claim — that is how a muxed Hindi track read as
  // "English". An untagged single track says "language not confirmed"
  // rather than hiding behind "Default".
  const activeDefaultDub = activeSource?.dubOptions?.find((o) => o.isDefault);
  const audioValue =
    activeAudioTrack &&
    (activeTrackDisplay?.languageCode ||
      !isGenericAudioLabel(activeAudioTrack.label))
      ? activeTrackDisplay!.label
      : activeAudioTrack && audioTracks.length === 1
        ? 'language not confirmed'
        : activeDefaultDub
          ? activeDefaultDub.label
          : activeProvenCodes.length === 1
            ? getAudioLanguageLabel(activeProvenCodes[0])
            : activeSource
              ? 'language not stated'
              : 'Default';
  const preferredNotice = preferredAudioNotice(
    preferredAudioLanguage,
    activeTrackDisplay,
  );

  return (
    <Box style={StyleSheet.absoluteFill} className="z-50">
      {/* Scrim: closes the drawer (back to the main menu) on tap. */}
      <Pressable style={StyleSheet.absoluteFill} onPress={handleClose}>
        <Box className="h-full w-full bg-background/70" />
      </Pressable>

      <Box className="absolute bottom-0 right-0 top-0 w-[45%] bg-card">
        <HStack className="items-center justify-between px-4 py-3">
          <HStack space="sm" className="items-center">
            {activeCategory != null && (
              <Focusable
                onPress={() => setActiveCategory(null)}
                className="rounded-full p-1"
                focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
              >
                <Icon as={ChevronLeft} className="text-foreground" />
              </Focusable>
            )}
            <Heading size="md" className="text-foreground">
              {activeCategory != null
                ? CATEGORY_LABELS[activeCategory]
                : 'Settings'}
            </Heading>
          </HStack>
          <Focusable
            onPress={handleClose}
            className="rounded-full p-1"
            focusedClassName={`bg-primary ${TV_FOCUS_BORDER_CLASSNAME}`}
          >
            <Icon as={X} className="text-foreground" />
          </Focusable>
        </HStack>

        <ScrollView className="flex-1 px-4 pb-6">
          {activeCategory == null && (
            <VStack space="lg">
              {(onSelectServer && servers.length > 1) ||
              (onSelectStreamflixSource && streamflixSources.length > 1) ? (
                <SettingsSection title="Source">
                  {onSelectServer && servers.length > 1 && (
                    <SettingsMenuRow
                      icon={Server}
                      label="Server"
                      value={activeServerName}
                      onPress={() => setActiveCategory('server')}
                    />
                  )}
                  {onSelectStreamflixSource && streamflixSources.length > 1 && (
                    <SettingsMenuRow
                      icon={Layers}
                      label="Source"
                      value={activeSourceName}
                      onPress={() => setActiveCategory('source')}
                    />
                  )}
                </SettingsSection>
              ) : null}

              <SettingsSection title="Video">
                <SettingsMenuRow
                  icon={Settings2}
                  label="Quality"
                  value={qualityValue}
                  onPress={() => setActiveCategory('quality')}
                />
                <SettingsMenuRow
                  icon={Ratio}
                  label="Aspect ratio"
                  value={getAspectLabel(aspect)}
                  onPress={() => setActiveCategory('aspect')}
                />
              </SettingsSection>

              <SettingsSection title="Audio">
                {onSelectAudio || dubRows.length > 0 || nowPlayingClaim || dubsLoading ? (
                  <SettingsMenuRow
                    icon={AudioLines}
                    label="Audio track"
                    value={audioValue}
                    onPress={() => setActiveCategory('audio')}
                  />
                ) : null}
              </SettingsSection>

              <SettingsSection title="Subtitles">
                <SettingsMenuRow
                  icon={Captions}
                  label="Subtitles"
                  value={subtitleValue}
                  onPress={() => setActiveCategory('subtitles')}
                />
              </SettingsSection>

              <SettingsSection title="Playback">
                <SettingsMenuRow
                  icon={Gauge}
                  label="Speed"
                  value={formatPlaybackSpeed(playbackRate)}
                  onPress={() => setActiveCategory('speed')}
                />
                {onSelectSleepTimer ? (
                  <SettingsMenuRow
                    icon={Moon}
                    label="Sleep timer"
                    value={formatSleepTimer(sleepTimerMinutes)}
                    onPress={() => setActiveCategory('sleep')}
                  />
                ) : null}
              </SettingsSection>
            </VStack>
          )}

          {activeCategory === 'server' && (
            <VStack space="xs">
              {servers.map((s, idx) => (
                <OptionRow
                  key={s.id}
                  label={s.name}
                  active={s.id === activeServerId}
                  hasTVPreferredFocus={idx === 0}
                  onPress={() => {
                    setActiveCategory(null);
                    onClose();
                    onSelectServer?.(s.id);
                  }}
                />
              ))}
            </VStack>
          )}

          {activeCategory === 'source' && (
            <VStack space="xs">
              {streamflixSources.map((s, idx) => (
                <OptionRow
                  key={s.id}
                  label={s.name}
                  hint={
                    s.language?.trim()
                      ? provenCodesOf(s).length &&
                        s.languageProven
                        ? formatAudioTrackLabel(s.language)
                        : `${formatAudioTrackLabel(s.language)} (claimed)`
                      : undefined
                  }
                  active={s.id === activeStreamflixSourceId}
                  hasTVPreferredFocus={idx === 0}
                  onPress={() => {
                    setActiveCategory(null);
                    onClose();
                    onSelectStreamflixSource?.(s.id);
                  }}
                />
              ))}
            </VStack>
          )}

          {activeCategory === 'audio' && (
            <VStack space="md">
              <VStack space="xs">
                <Text
                  size="2xs"
                  bold
                  className="px-2 uppercase tracking-wide text-muted-foreground"
                >
                  Stream audio tracks
                </Text>
                <OptionRow
                  label="Default"
                  hint="Player's choice"
                  active={selectedAudioIndex == null}
                  hasTVPreferredFocus={audioTracks.length <= 1}
                  onPress={() => {
                    onSelectAudio?.(null);
                    setActiveCategory(null);
                  }}
                />
                {audioTracks.map((track, idx) => {
                  const display = describeTrack(track);
                  return (
                  <OptionRow
                    key={track.index}
                    label={display.label}
                    detail={
                      [
                        track.isDefault ? 'Default' : null,
                        display.note,
                        track.quality,
                      ]
                        .filter(Boolean)
                        .join(' · ') || undefined
                    }
                    active={track.index === selectedAudioIndex}
                    hasTVPreferredFocus={idx === 0 && audioTracks.length > 1}
                    onPress={() => {
                      onSelectAudio?.(track.index);
                      setActiveCategory(null);
                    }}
                  />
                  );
                })}
                {audioTracksNotice ? (
                  <Text size="xs" className="px-2 py-1 text-muted-foreground">
                    {audioTracksNotice}
                  </Text>
                ) : null}
              </VStack>

              {preferredNotice ? (
                <Text size="xs" className="px-2 text-muted-foreground">
                  {preferredNotice}
                </Text>
              ) : null}

              {onSelectStreamflixSource &&
              (dubRows.length > 0 ||
                nowPlayingClaim ||
                dubsLoading ||
                streamflixSources.length > 1) ? (
                <VStack space="xs" className="border-t border-border/50 pt-3">
                  {nowPlayingClaim ? (
                    <VStack space="xs" className="pb-2">
                      <Text
                        size="2xs"
                        bold
                        className="px-2 uppercase tracking-wide text-muted-foreground"
                      >
                        Now playing
                      </Text>
                      <Text size="sm" className="px-2 text-foreground">
                        {`${nowPlayingClaim.label} (claimed)`}
                      </Text>
                      <Text size="xs" className="px-2 text-muted-foreground">
                        {`${nowPlayingClaim.name} · language not confirmed`}
                      </Text>
                    </VStack>
                  ) : null}
                  <Text
                    size="2xs"
                    bold
                    className="px-2 uppercase tracking-wide text-muted-foreground"
                  >
                    Available language dubs
                  </Text>
                  {dubRows.map((row) => (
                    <OptionRow
                      key={row.key}
                      label={row.claimed ? `${row.label} (claimed)` : row.label}
                      hint={
                        row.active
                          ? 'Playing'
                          : row.isDefault
                            ? 'Default track'
                            : undefined
                      }
                      detail={
                        row.active
                          ? row.claimed
                            ? `${row.name} · language not confirmed`
                            : row.name
                          : row.claimed
                            ? `${row.name} · language not confirmed`
                            : `${row.name} · Ready`
                      }
                      active={row.active}
                      onPress={() => {
                        setActiveCategory(null);
                        onClose();
                        onSelectStreamflixSource(row.sourceId, row.languageCode);
                      }}
                    />
                  ))}
                  {dubsLoading ? (
                    <Text size="xs" className="px-2 py-1 text-muted-foreground">
                      Checking available language dubs…
                    </Text>
                  ) : null}
                  {!dubsLoading && dubRows.length === 0 ? (
                    <Text size="xs" className="px-2 py-1 text-muted-foreground">
                      No verified language dubs found for this title. You can switch servers under Source.
                    </Text>
                  ) : null}
                </VStack>
              ) : null}
            </VStack>
          )}

          {activeCategory === 'quality' && (
            <VStack space="md">
              {variants.length > 1 ? (
                <VStack space="xs">
                  <OptionRow
                    label="Auto"
                    hint={currentResolutionLabel ? `Adaptive · ${currentResolutionLabel}` : 'Adaptive'}
                    active={selectedVariantUri == null}
                    hasTVPreferredFocus
                    onPress={() => {
                      onSelectQuality(null);
                      setActiveCategory(null);
                    }}
                  />
                  {variants.map((v) => (
                    <OptionRow
                      key={v.uri}
                      label={v.label}
                      hint={formatBitrate(v.bandwidth)}
                      active={selectedVariantUri === v.uri}
                      onPress={() => {
                        onSelectQuality(v);
                        setActiveCategory(null);
                      }}
                    />
                  ))}
                </VStack>
              ) : null}

              {onSelectQualitySource && qualitySources.length > 1 ? (
                <VStack
                  space="xs"
                  className={variants.length > 1 ? 'border-t border-border/50 pt-3' : undefined}
                >
                  <Text
                    size="2xs"
                    bold
                    className="px-2 uppercase tracking-wide text-muted-foreground"
                  >
                    {variants.length > 1 ? 'Other quality streams' : 'Available qualities'}
                  </Text>
                  {qualitySources.map((q, idx) => (
                    <OptionRow
                      key={q.sourceId}
                      label={q.label}
                      hint={q.hint}
                      active={q.active}
                      hasTVPreferredFocus={variants.length <= 1 && idx === 0}
                      onPress={() => {
                        setActiveCategory(null);
                        onClose();
                        onSelectQualitySource(q.sourceId);
                      }}
                    />
                  ))}
                </VStack>
              ) : variants.length <= 1 ? (
                <VStack space="sm">
                  <OptionRow
                    label={currentResolutionLabel ? `${currentResolutionLabel}` : 'Original quality'}
                    hint={
                      variants[0]?.bandwidth
                        ? formatBitrate(variants[0].bandwidth)
                        : 'Current stream'
                    }
                    active
                    hasTVPreferredFocus
                    onPress={() => setActiveCategory(null)}
                  />
                  <Text size="xs" className="px-2 text-muted-foreground">
                    This stream provides a single resolution.
                    {onSelectStreamflixSource && streamflixSources.length > 1
                      ? ' You can try another source or server for more quality options.'
                      : ''}
                  </Text>
                  {onSelectStreamflixSource && streamflixSources.length > 1 ? (
                    <OptionRow
                      label="Browse other sources"
                      hint={`${streamflixSources.length} available`}
                      active={false}
                      onPress={() => setActiveCategory('source')}
                    />
                  ) : null}
                </VStack>
              ) : null}
            </VStack>
          )}

          {activeCategory === 'aspect' && (
            <VStack space="xs">
              {VIDEO_ASPECT_OPTIONS.map((opt, idx) => (
                <OptionRow
                  key={opt.value}
                  label={opt.label}
                  hint={opt.hint}
                  active={aspect === opt.value}
                  hasTVPreferredFocus={idx === 0}
                  onPress={() => {
                    onSelectAspect(opt.value);
                    setActiveCategory(null);
                  }}
                />
              ))}
            </VStack>
          )}

          {activeCategory === 'speed' && (
            <VStack space="xs">
              {PLAYBACK_SPEED_OPTIONS.map((speed, idx) => (
                <OptionRow
                  key={speed}
                  label={formatPlaybackSpeed(speed)}
                  active={playbackRate === speed}
                  hasTVPreferredFocus={idx === 0}
                  onPress={() => {
                    onSelectSpeed(speed);
                    setActiveCategory(null);
                  }}
                />
              ))}
            </VStack>
          )}

          {activeCategory === 'sleep' && (
            <VStack space="xs">
              {SLEEP_TIMER_OPTIONS_MINUTES.map((minutes, idx) => (
                <OptionRow
                  key={minutes}
                  label={formatSleepTimer(minutes)}
                  active={sleepTimerMinutes === minutes}
                  hasTVPreferredFocus={idx === 0}
                  onPress={() => {
                    onSelectSleepTimer?.(minutes);
                    setActiveCategory(null);
                  }}
                />
              ))}
            </VStack>
          )}

          {activeCategory === 'subtitles' && (
            <VStack space="xs">
              {/* Sync lives above the track list — it's a property of
                  whatever track is already selected, not another track
                  option, so it reads better as its own section up top
                  rather than tacked on after the list. */}
              {selectedSubtitleId != null && (
                <Box className="mb-3 border-b border-border pb-3">
                  <HStack className="items-center justify-between">
                    <Text size="sm" className="text-muted-foreground">
                      Subtitle sync
                    </Text>
                    {onChangeSubtitleOffset && subtitleOffsetSeconds !== 0 && (
                      <Pressable onPress={() => onChangeSubtitleOffset(0)}>
                        <Text size="xs" className="text-primary">
                          Reset
                        </Text>
                      </Pressable>
                    )}
                  </HStack>
                  {onChangeSubtitleOffset ? (
                    <>
                      <Text size="2xs" className="mt-1 text-muted-foreground">
                        Captions running late? Raise the offset. Running early?
                        Lower it.
                      </Text>
                      <Text
                        size="sm"
                        bold
                        className="mt-2 text-center text-foreground"
                      >
                        {describeSubtitleSync(subtitleOffsetSeconds)}
                      </Text>
                      <VStack space="xs" className="mt-2">
                        {[0, 1].map((row) => (
                          <HStack key={row} space="xs">
                            {OFFSET_BUTTONS.slice(row * 3, row * 3 + 3).map(
                              (btn) => (
                                <Button
                                  key={btn.label}
                                  size="sm"
                                  variant="outline"
                                  className="flex-1"
                                  onPress={() =>
                                    bumpOffset(btn.direction, btn.step)
                                  }
                                  isDisabled={
                                    btn.direction < 0
                                      ? subtitleOffsetSeconds <= OFFSET_MIN
                                      : subtitleOffsetSeconds >= OFFSET_MAX
                                  }
                                >
                                  <ButtonText>{btn.label}</ButtonText>
                                </Button>
                              ),
                            )}
                          </HStack>
                        ))}
                      </VStack>
                    </>
                  ) : (
                    <Text size="xs" className="mt-1 text-muted-foreground">
                      Sync is not available for this track.
                    </Text>
                  )}
                </Box>
              )}

              {subtitlesLoading ? (
                <Text className="py-2 text-muted-foreground">
                  {subtitleTracks.length
                    ? 'Loading more tracks…'
                    : 'Searching for subtitles…'}
                </Text>
              ) : null}
              {subtitlesCueLoading && selectedSubtitleId != null ? (
                <Text className="py-2 text-muted-foreground">
                  Downloading the selected subtitle…
                </Text>
              ) : null}
              {subtitlesWarning && !subtitlesError ? (
                <Text size="sm" className="py-2 text-muted-foreground">
                  {subtitlesWarning}
                </Text>
              ) : null}
              {subtitlesError ? (
                <Text size="sm" className="py-2 text-muted-foreground">
                  {subtitlesError}
                </Text>
              ) : null}
              <OptionRow
                label="Off"
                active={selectedSubtitleId == null}
                hasTVPreferredFocus
                onPress={() => {
                  onSelectSubtitle(null);
                  setActiveCategory(null);
                }}
              />
              {subtitleTracks.map((track) => (
                <OptionRow
                  key={track.id}
                  label={track.label}
                  active={selectedSubtitleId === track.id}
                  onPress={() => {
                    onSelectSubtitle(track.id);
                    setActiveCategory(null);
                  }}
                />
              ))}
              {!subtitlesLoading && !subtitlesError && !subtitleTracks.length ? (
                <Text size="sm" className="py-2 text-muted-foreground">
                  No subtitles found for this title.
                </Text>
              ) : null}
            </VStack>
          )}
        </ScrollView>
      </Box>
    </Box>
  );
};

const SettingsSection = ({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) => (
  <VStack space="xs">
    <Text
      size="2xs"
      bold
      className="px-2 uppercase tracking-wide text-muted-foreground"
    >
      {title}
    </Text>
    <VStack className="overflow-hidden rounded-xl bg-background/40">
      {children}
    </VStack>
  </VStack>
);

const SettingsMenuRow = ({
  icon,
  label,
  value,
  onPress,
}: {
  icon: typeof Settings2;
  label: string;
  value: string;
  onPress: () => void;
}) => (
  <Focusable
    onPress={onPress}
    className="flex-row items-center px-3 py-3"
    focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
  >
    <Icon as={icon} size="sm" className="text-muted-foreground" />
    <Text className="ml-3 flex-1 text-foreground">{label}</Text>
    <Text
      size="sm"
      className="mr-1 text-muted-foreground"
      numberOfLines={1}
    >
      {value}
    </Text>
    <Icon as={ChevronRight} size="sm" className="text-muted-foreground" />
  </Focusable>
);

const OptionRow = ({
  label,
  hint,
  detail,
  active,
  hasTVPreferredFocus,
  onPress,
}: {
  label: string;
  hint?: string;
  /**
   * A second line under the label.
   *
   * The drawer is 45% of the screen, so on a phone a long label and a long
   * hint cannot share one line without either overflowing the drawer or
   * truncating the name of the track. The audio list puts the quality
   * readout here for exactly that reason.
   */
  detail?: string;
  active: boolean;
  hasTVPreferredFocus?: boolean;
  onPress: () => void;
}) => (
  <Focusable
    onPress={onPress}
    hasTVPreferredFocus={hasTVPreferredFocus}
    className={`rounded-md px-3 py-3 ${active ? 'bg-primary/20' : ''}`}
    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
  >
    <HStack className="items-center justify-between">
      <Text
        numberOfLines={1}
        className={`flex-1 ${active ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}
      >
        {label}
      </Text>
      {!!hint && (
        <Text size="xs" className="ml-2 shrink-0 text-muted-foreground">
          {hint}
        </Text>
      )}
    </HStack>
    {!!detail && (
      <Text size="2xs" className="mt-0.5 text-muted-foreground">
        {detail}
      </Text>
    )}
  </Focusable>
);
