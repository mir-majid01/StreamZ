import { useCallback } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  StyleSheet,
} from 'react-native';
import Video from 'react-native-video';
import {
  AlertCircle,
  ExternalLink,
  Music2,
  Play,
  RefreshCw,
  X,
} from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Heading } from '@/components/ui/heading';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Focusable } from '@/src/components/Focusable';
import { TrailerWebView } from '@/src/components/TrailerWebView';
import type { MusicEntity } from '@/src/services/MusicCatalogService';
import { isSafeHttpsUrl } from '@/src/services/providerDiscovery';
import type { MusicPlayback } from '@/src/utils/musicPlayback';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

export type MusicPlayerStatus =
  | 'loading'
  | 'playing'
  | 'collection'
  | 'error';

export interface MusicPlayerSession {
  entity: MusicEntity;
  status: MusicPlayerStatus;
  playback?: MusicPlayback;
  /** Full-song results when a collection was opened. */
  tracks?: MusicEntity[];
  message?: string;
}

interface MusicPlayerOverlayProps {
  session: MusicPlayerSession;
  providerName: string;
  onClose: () => void;
  onSelectTrack: (track: MusicEntity) => void;
  onRetry: () => void;
}

/**
 * In-app music playback.
 *
 * Everything stays inside this sheet:
 * - a resolved **full track** (native YouTube Music, or a YouTube Music match
 *   for an Apple Music / Spotify song) plays through the same YouTube embed
 *   the trailers tab uses;
 * - a **collection** opens as a list of full songs to pick from;
 * - a 30-second **preview** is only shown as a labelled fallback when no full
 *   match could be found, with a manual (never automatic) link to the service.
 *
 * The overlay is unmounted entirely when closed, so neither the embed nor the
 * ExoPlayer instance survives a dismissal.
 */
export const MusicPlayerOverlay = ({
  session,
  providerName,
  onClose,
  onSelectTrack,
  onRetry,
}: MusicPlayerOverlayProps) => {
  const { entity, status, playback, tracks = [], message } = session;

  const openExternal = useCallback(() => {
    if (!isSafeHttpsUrl(entity.externalUrl)) return;
    void Linking.openURL(entity.externalUrl).catch(() => {});
  }, [entity.externalUrl]);

  return (
    <Box style={StyleSheet.absoluteFill} className="z-50 bg-background">
      <VStack space="md" className="flex-1 px-4 pt-4">
        <HStack className="items-center justify-between">
          <VStack space="xs" className="flex-1 pr-2">
            <Heading size="md" bold numberOfLines={1} className="text-foreground">
              {entity.title}
            </Heading>
            {!!entity.subtitle && (
              <Text size="sm" numberOfLines={1} className="text-muted-foreground">
                {entity.subtitle}
              </Text>
            )}
          </VStack>
          <Focusable
            onPress={onClose}
            accessibilityLabel="Close player"
            className="rounded-full p-2"
            focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
          >
            <Icon as={X} className="text-foreground" />
          </Focusable>
        </HStack>

        {status === 'loading' ? (
          <VStack
            space="sm"
            className="flex-1 items-center justify-center px-6"
          >
            <ActivityIndicator size="large" color="#E50914" />
            <Text size="sm" className="text-center text-foreground">
              Finding the full song…
            </Text>
            <Text size="xs" className="text-center text-muted-foreground">
              Looking up “{entity.title}” on YouTube Music
            </Text>
          </VStack>
        ) : status === 'error' ? (
          <VStack
            space="md"
            className="flex-1 items-center justify-center px-6"
          >
            <Icon as={AlertCircle} className="text-muted-foreground" size="xl" />
            <Text size="sm" className="text-center text-foreground">
              {message ?? 'This title could not be played inside StreamZ.'}
            </Text>
            <Focusable
              onPress={onRetry}
              accessibilityLabel="Try again"
              className="rounded-md bg-primary px-4 py-2"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <HStack space="xs" className="items-center">
                <Icon as={RefreshCw} className="text-foreground" />
                <Text size="sm" className="font-semibold text-foreground">
                  Try again
                </Text>
              </HStack>
            </Focusable>
            {isSafeHttpsUrl(entity.externalUrl) ? (
              <Focusable
                onPress={openExternal}
                accessibilityLabel={`Open in ${providerName}`}
                className="rounded-md border border-border px-4 py-2"
                focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
              >
                <Text size="xs" className="text-muted-foreground">
                  Open in {providerName}
                </Text>
              </Focusable>
            ) : null}
          </VStack>
        ) : status === 'collection' ? (
          <VStack space="sm" className="flex-1">
            <Text size="sm" className="text-muted-foreground">
              {message ?? 'Choose a full song to play'}
            </Text>
            <FlatList
              data={tracks}
              keyExtractor={(item) => item.id}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingBottom: 28, gap: 8 }}
              renderItem={({ item }) => (
                <Focusable
                  onPress={() => onSelectTrack(item)}
                  accessibilityLabel={`Play ${item.title}${item.subtitle ? ` by ${item.subtitle}` : ''}`}
                  className="rounded-xl"
                  focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                >
                  {(focused) => (
                    <HStack
                      space="md"
                      className={`items-center rounded-xl border p-2 ${
                        focused
                          ? 'border-primary bg-secondary'
                          : 'border-border bg-card'
                      }`}
                    >
                      <Box className="h-12 w-12 overflow-hidden rounded-md bg-secondary">
                        {item.artworkUrl ? (
                          <Image
                            source={{ uri: item.artworkUrl }}
                            resizeMode="cover"
                            style={{ width: '100%', height: '100%' }}
                          />
                        ) : (
                          <Box className="h-full w-full items-center justify-center">
                            <Icon
                              as={Music2}
                              className="text-muted-foreground"
                            />
                          </Box>
                        )}
                      </Box>
                      <VStack className="flex-1">
                        <Text
                          size="sm"
                          numberOfLines={1}
                          className="font-semibold text-foreground"
                        >
                          {item.title}
                        </Text>
                        {!!item.subtitle && (
                          <Text
                            size="xs"
                            numberOfLines={1}
                            className="text-muted-foreground"
                          >
                            {item.subtitle}
                          </Text>
                        )}
                      </VStack>
                      <Icon as={Play} className="text-foreground" />
                    </HStack>
                  )}
                </Focusable>
              )}
            />
          </VStack>
        ) : playback?.kind === 'youtube' ? (
          <VStack space="md">
            <Box
              className="w-full overflow-hidden rounded-xl"
              style={{ aspectRatio: 16 / 9 }}
            >
              <TrailerWebView
                youtubeKey={playback.videoId}
                preview={false}
                muted={false}
              />
            </Box>
            {!!message && (
              <Text size="sm" className="text-muted-foreground">
                {message}
              </Text>
            )}
            {/* A label can refuse embedding for some tracks, which shows up as
                a dead player with no explanation. Keep a manual hand-off
                visible so the user is never stuck staring at it. */}
            <Focusable
              onPress={openExternal}
              className="self-start rounded-md border border-border px-3 py-2"
              focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
            >
              <HStack space="xs" className="items-center">
                <Icon as={ExternalLink} className="text-foreground" />
                <Text size="sm" className="text-foreground">
                  Won&apos;t play? Open in {providerName}
                </Text>
              </HStack>
            </Focusable>
          </VStack>
        ) : playback?.kind === 'preview' ? (
          <VStack space="md" className="flex-1 items-center justify-center">
            <Box
              className="overflow-hidden rounded-xl bg-card"
              style={{ width: 224, height: 224 }}
            >
              <Video
                source={{ uri: playback.url }}
                rate={1}
                volume={1}
                muted={false}
                paused={false}
                repeat={false}
                resizeMode="contain"
                style={StyleSheet.absoluteFill}
              />
              {!!entity.artworkUrl && (
                <Image
                  source={{ uri: entity.artworkUrl }}
                  style={StyleSheet.absoluteFill}
                  resizeMode="cover"
                />
              )}
            </Box>
            <Text size="sm" className="text-center text-muted-foreground">
              {message ?? 'Playing a 30-second preview.'}
            </Text>
            <Focusable
              onPress={openExternal}
              className="rounded-md border border-border px-4 py-2"
              focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
            >
              <HStack space="xs" className="items-center">
                <Icon as={ExternalLink} className="text-foreground" />
                <Text className="text-foreground">
                  Open full track in {providerName}
                </Text>
              </HStack>
            </Focusable>
          </VStack>
        ) : (
          <VStack
            space="md"
            className="flex-1 items-center justify-center px-6"
          >
            <Text size="sm" className="text-center text-foreground">
              This track could not be played inside StreamZ.
            </Text>
            <Focusable
              onPress={onRetry}
              accessibilityLabel="Try again"
              className="rounded-md bg-primary px-4 py-2"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <Text size="sm" className="font-semibold text-foreground">
                Try again
              </Text>
            </Focusable>
          </VStack>
        )}
      </VStack>
    </Box>
  );
};
