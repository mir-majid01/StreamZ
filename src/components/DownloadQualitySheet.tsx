import { useState, useEffect } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Layers,
  Server,
} from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { Text } from '@/components/ui/text';
import { Heading } from '@/components/ui/heading';
import { VStack } from '@/components/ui/vstack';
import { Pressable } from '@/components/ui/pressable';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Focusable } from '@/src/components/Focusable';
import type { PlaybackServer } from '@/src/hooks/useServers';
import {
  formatAudioTrackLabel,
  getAudioLanguageLabel,
  normalizeAudioLanguageCode,
} from '@/src/utils/audioTracks';
import type { HlsAudioRendition, Variant } from '@/src/utils/hlsVariants';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import { estimateDownloadSizeBytes } from '@/src/utils/downloadSize';
import { formatBytes } from '@/src/services/DownloadService';

export interface DownloadQualityChoice {
  height: number;
  label: string;
  bandwidth?: number;
  audioRenditionUri?: string;
  audioRenditionName?: string;
  audioLanguage?: string;
}

export interface DownloadStreamflixSourceOption {
  id: string;
  name: string;
  language?: string;
  /** Alive (probe ok/uncertain). Not language proof. */
  verified?: boolean;
  alive?: boolean;
  languageProven?: boolean;
  provenLanguageCodes?: readonly string[];
  dubOptions?: readonly { languageCode: string; label: string }[];
}

export const audioRenditionKey = (
  r: HlsAudioRendition,
  idx: number,
): string => r.uri || `${r.groupId}:${r.name}:${r.language ?? ''}:${idx}`;

const formatRenditionLabel = (r: HlsAudioRendition): string => {
  const lang = r.language ? getAudioLanguageLabel(r.language) : '';
  const name = r.name ? formatAudioTrackLabel(r.name) : '';
  if (lang && name && lang.toLowerCase() !== name.toLowerCase()) {
    return `${lang} (${name})`;
  }
  return lang || name || 'Default audio';
};

type PickingPane = 'server' | 'source' | 'audio' | null;

interface DownloadQualitySheetProps {
  visible: boolean;
  servers: PlaybackServer[];
  selectedServerId: string;
  onSelectServer: (id: string) => void;
  /** Streamflix extractors (Vidrock / Videasy / Vidzee). Empty for other servers. */
  streamflixSources?: DownloadStreamflixSourceOption[];
  selectedStreamflixSourceId?: string | null;
  onSelectStreamflixSource?: (id: string) => void;
  verifiedSourceIds?: ReadonlySet<string>;
  /** Show the Source row even before the Streamflix list arrives. */
  showStreamflixSourcePicker?: boolean;
  /** Demuxed HLS audio renditions (`#EXT-X-MEDIA:TYPE=AUDIO`) if advertised. */
  audioRenditions?: HlsAudioRendition[];
  selectedAudioRenditionKey?: string | null;
  onSelectAudioRendition?: (key: string) => void;
  preferredAudioLanguage?: string;
  /** HLS variants, or an empty list for single-source MP4/MKV streams. */
  variants: Variant[];
  resolving: boolean;
  resolveError?: string | null;
  /** Runtime of the title being downloaded, in minutes. Drives the approximate
   *  size shown beside each quality; omitted or 0 hides the estimate. */
  durationMinutes?: number | null;
  onSelect: (choice: DownloadQualityChoice) => void;
  onClose: () => void;
}

const formatBitrate = (bps: number): string => {
  if (!bps) return '';
  const mbps = bps / 1_000_000;
  if (mbps >= 1) return `${mbps.toFixed(1)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
};

export const DownloadQualitySheet = ({
  visible,
  servers,
  selectedServerId,
  onSelectServer,
  streamflixSources = [],
  selectedStreamflixSourceId,
  onSelectStreamflixSource,
  verifiedSourceIds,
  showStreamflixSourcePicker = false,
  audioRenditions = [],
  selectedAudioRenditionKey,
  onSelectAudioRendition,
  preferredAudioLanguage,
  variants,
  resolving,
  resolveError,
  durationMinutes,
  onSelect,
  onClose,
}: DownloadQualitySheetProps) => {
  const [picking, setPicking] = useState<PickingPane>(null);

  useEffect(() => {
    if (!visible) setPicking(null);
  }, [visible]);

  if (!visible) return null;

  const selectedServer =
    servers.find((s) => s.id === selectedServerId) ?? servers[0];
  const selectedStreamflixSource =
    streamflixSources.find((s) => s.id === selectedStreamflixSourceId) ??
    streamflixSources[0];
  const showStreamflixSources =
    showStreamflixSourcePicker ||
    (streamflixSources.length > 0 && !!onSelectStreamflixSource);

  const preferredNorm = normalizeAudioLanguageCode(preferredAudioLanguage);
  const resolvedAudioEntry =
    audioRenditions.length > 0
      ? (() => {
          const keyed = selectedAudioRenditionKey
            ? audioRenditions.findIndex(
                (r, idx) => audioRenditionKey(r, idx) === selectedAudioRenditionKey,
              )
            : -1;
          if (keyed >= 0) {
            return { rendition: audioRenditions[keyed], idx: keyed };
          }
          if (preferredNorm) {
            const prefIdx = audioRenditions.findIndex(
              (r) =>
                normalizeAudioLanguageCode(r.language) === preferredNorm ||
                normalizeAudioLanguageCode(r.name) === preferredNorm,
            );
            if (prefIdx >= 0) {
              return { rendition: audioRenditions[prefIdx], idx: prefIdx };
            }
          }
          const defIdx = audioRenditions.findIndex((r) => r.isDefault);
          const idx = defIdx >= 0 ? defIdx : 0;
          return { rendition: audioRenditions[idx], idx };
        })()
      : null;

  const close = () => {
    setPicking(null);
    onClose();
  };

  const paneTitle =
    picking === 'server'
      ? 'Server'
      : picking === 'source'
        ? 'Source & Language'
        : picking === 'audio'
          ? 'Audio Language'
          : null;

  const activeAudioLang =
    resolvedAudioEntry?.rendition.language ??
    resolvedAudioEntry?.rendition.name ??
    selectedStreamflixSource?.language;

  // If no HLS variants were found, still surface a single actionable option
  // so nothing is downloaded silently.
  const rows: DownloadQualityChoice[] = variants.length
    ? variants.map((v) => ({
        height: v.height,
        label: v.label,
        bandwidth: v.bandwidth,
        audioRenditionUri: resolvedAudioEntry?.rendition.uri,
        audioRenditionName: resolvedAudioEntry?.rendition.name,
        audioLanguage: activeAudioLang,
      }))
    : [
        {
          height: 0,
          label: 'Source (best available)',
          audioRenditionUri: resolvedAudioEntry?.rendition.uri,
          audioRenditionName: resolvedAudioEntry?.rendition.name,
          audioLanguage: activeAudioLang,
        },
      ];

  return (
    <Box style={StyleSheet.absoluteFill} className="z-50">
      <Pressable style={StyleSheet.absoluteFill} onPress={close}>
        <Box className="h-full w-full bg-background/70" />
      </Pressable>
      <Box className="absolute bottom-0 left-0 right-0 max-h-[70%] rounded-t-2xl bg-card px-4 pb-8 pt-4">
        <HStack className="mb-3 items-center justify-between">
          {paneTitle ? (
            <Focusable
              onPress={() => setPicking(null)}
              className="rounded-full p-1"
              focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
            >
              <HStack className="items-center" space="xs">
                <Icon as={ChevronLeft} className="text-foreground" />
                <Heading size="md" className="text-foreground">
                  {paneTitle}
                </Heading>
              </HStack>
            </Focusable>
          ) : (
            <Heading size="md" className="text-foreground">
              Download
            </Heading>
          )}
        </HStack>
        <ScrollView>
          {picking === 'server' ? (
            <VStack space="xs">
              {servers.map((s, idx) => (
                <Focusable
                  key={s.id}
                  hasTVPreferredFocus={idx === 0}
                  onPress={() => {
                    onSelectServer(s.id);
                    setPicking(null);
                  }}
                  className={`rounded-md px-3 py-3 ${
                    s.id === selectedServerId ? 'bg-primary/20' : ''
                  }`}
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <Text
                    className={
                      s.id === selectedServerId
                        ? 'font-semibold text-foreground'
                        : 'text-muted-foreground'
                    }
                  >
                    {s.name}
                  </Text>
                </Focusable>
              ))}
            </VStack>
          ) : picking === 'source' ? (
            <VStack space="xs">
              {streamflixSources.map((s, idx) => {
                const isSelected = s.id === selectedStreamflixSourceId;
                const isReady = Boolean(verifiedSourceIds?.has(s.id) || s.verified);
                const provenLangs = s.dubOptions?.length
                  ? s.dubOptions.map((o) => o.label).join(' + ')
                  : s.languageProven && s.language
                    ? formatAudioTrackLabel(s.language)
                    : null;
                const lang =
                  provenLangs ??
                  (s.language
                    ? `${formatAudioTrackLabel(s.language)} (claimed)`
                    : null);
                return (
                  <Focusable
                    key={s.id}
                    hasTVPreferredFocus={idx === 0}
                    onPress={() => {
                      onSelectStreamflixSource?.(s.id);
                      setPicking(null);
                    }}
                    className={`rounded-md px-3 py-3 ${
                      isSelected ? 'bg-primary/20' : ''
                    }`}
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <HStack className="items-center justify-between" space="sm">
                      <Text
                        className={
                          isSelected
                            ? 'flex-1 font-semibold text-foreground'
                            : 'flex-1 text-muted-foreground'
                        }
                        numberOfLines={1}
                      >
                        {s.name}
                      </Text>
                      <HStack className="items-center" space="xs">
                        {lang ? (
                          <Box className="rounded bg-white/10 px-2 py-0.5">
                            <Text size="xs" className="font-medium text-foreground">
                              {lang}
                            </Text>
                          </Box>
                        ) : null}
                        {isReady ? (
                          <Text size="xs" className="text-emerald-400">
                            Ready
                          </Text>
                        ) : null}
                      </HStack>
                    </HStack>
                  </Focusable>
                );
              })}
            </VStack>
          ) : picking === 'audio' ? (
            <VStack space="xs">
              {audioRenditions.map((r, idx) => {
                const key = audioRenditionKey(r, idx);
                const selected = resolvedAudioEntry?.idx === idx;
                return (
                  <Focusable
                    key={key}
                    hasTVPreferredFocus={idx === 0}
                    onPress={() => {
                      onSelectAudioRendition?.(key);
                      setPicking(null);
                    }}
                    className={`rounded-md px-3 py-3 ${
                      selected ? 'bg-primary/20' : ''
                    }`}
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <HStack className="items-center justify-between" space="sm">
                      <Text
                        className={
                          selected
                            ? 'font-semibold text-foreground'
                            : 'text-muted-foreground'
                        }
                      >
                        {formatRenditionLabel(r)}
                      </Text>
                      {r.isDefault ? (
                        <Text size="xs" className="text-muted-foreground">
                          Default
                        </Text>
                      ) : null}
                    </HStack>
                  </Focusable>
                );
              })}
            </VStack>
          ) : (
            <VStack space="md">
              {servers.length > 0 && (
                <Focusable
                  hasTVPreferredFocus
                  onPress={() => setPicking('server')}
                  className="rounded-md"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <HStack className="items-center justify-between rounded-md px-3 py-3">
                    <HStack className="items-center" space="sm">
                      <Icon as={Server} className="text-foreground" />
                      <VStack>
                        <Text size="xs" className="text-muted-foreground">
                          Server
                        </Text>
                        <Text className="font-semibold text-foreground">
                          {selectedServer?.name ?? 'Unknown'}
                        </Text>
                      </VStack>
                    </HStack>
                    <Icon as={ChevronRight} className="text-muted-foreground" />
                  </HStack>
                </Focusable>
              )}

              {showStreamflixSources && (
                <Focusable
                  onPress={() => {
                    if (streamflixSources.length) setPicking('source');
                  }}
                  className="rounded-md"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <HStack className="items-center justify-between rounded-md px-3 py-3">
                    <HStack className="items-center" space="sm">
                      <Icon as={Layers} className="text-foreground" />
                      <VStack>
                        <Text size="xs" className="text-muted-foreground">
                          Source & Language
                        </Text>
                        <Text className="font-semibold text-foreground">
                          {selectedStreamflixSource
                            ? selectedStreamflixSource.language
                              ? `${selectedStreamflixSource.name} · ${formatAudioTrackLabel(selectedStreamflixSource.language)}`
                              : selectedStreamflixSource.name
                            : resolving
                              ? 'Finding sources…'
                              : 'Choose a source'}
                        </Text>
                      </VStack>
                    </HStack>
                    <Icon as={ChevronRight} className="text-muted-foreground" />
                  </HStack>
                </Focusable>
              )}

              {audioRenditions.length > 0 && (
                <Focusable
                  onPress={() => setPicking('audio')}
                  className="rounded-md"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  <HStack className="items-center justify-between rounded-md px-3 py-3">
                    <HStack className="items-center" space="sm">
                      <Icon as={AudioLines} className="text-foreground" />
                      <VStack>
                        <Text size="xs" className="text-muted-foreground">
                          Audio track
                        </Text>
                        <Text className="font-semibold text-foreground">
                          {resolvedAudioEntry
                            ? formatRenditionLabel(resolvedAudioEntry.rendition)
                            : 'Default'}
                        </Text>
                      </VStack>
                    </HStack>
                    <Icon as={ChevronRight} className="text-muted-foreground" />
                  </HStack>
                </Focusable>
              )}

              <VStack space="xs">
                <Text size="xs" className="px-3 text-muted-foreground">
                  Quality
                </Text>
                {resolving ? (
                  <HStack className="items-center px-3 py-3" space="sm">
                    <Spinner color="#E50914" />
                    <Text className="text-muted-foreground">
                      Finding stream…
                    </Text>
                  </HStack>
                ) : resolveError ? (
                  <Text size="sm" className="px-3 py-3 text-destructive">
                    {resolveError}
                  </Text>
                ) : (
                  rows.map((choice, idx) => (
                    <Focusable
                      key={`${choice.height}-${choice.label}`}
                      hasTVPreferredFocus={
                        servers.length === 0 &&
                        !showStreamflixSources &&
                        idx === 0
                      }
                      onPress={() => {
                        onSelect(choice);
                        close();
                      }}
                      className="rounded-md"
                      focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                    >
                      <Box className="rounded-md px-3 py-3">
                        <HStack className="items-center justify-between">
                          <Text className="font-semibold text-foreground">
                            {choice.label}
                          </Text>
                          {(() => {
                            const estimate = estimateDownloadSizeBytes(
                              choice.bandwidth ?? 0,
                              durationMinutes,
                            );
                            const bitrate = choice.bandwidth
                              ? formatBitrate(choice.bandwidth)
                              : '';
                            if (!bitrate && !estimate) return null;
                            const parts = [bitrate];
                            if (estimate) {
                              parts.push(`≈ ${formatBytes(estimate)}`);
                            }
                            return (
                              <Text size="xs" className="text-muted-foreground">
                                {parts.filter(Boolean).join(' · ')}
                              </Text>
                            );
                          })()}
                        </HStack>
                      </Box>
                    </Focusable>
                  ))
                )}
              </VStack>
            </VStack>
          )}
        </ScrollView>
      </Box>
    </Box>
  );
};
