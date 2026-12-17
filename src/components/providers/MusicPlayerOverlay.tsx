import { useCallback, useState } from 'react';
import { Image, Linking, StyleSheet } from 'react-native';
import Video from 'react-native-video';
import { X, ExternalLink } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Heading } from '@/components/ui/heading';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Focusable } from '@/src/components/Focusable';
import { TrailerWebView } from '@/src/components/TrailerWebView';
import type { MusicEntity } from '@/src/services/MusicCatalogService';
import type { MusicPlayback } from '@/src/utils/musicPlayback';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface MusicPlayerOverlayProps {
  playback: MusicPlayback;
  entity: MusicEntity;
  onClose: () => void;
}

/**
 * In-app music playback.
 *
 * Two very different things live behind one sheet, and the difference is
 * deliberate and visible:
 *
 * - A **YouTube Music** track is a full track, played through the same embed
 *   the trailers tab uses.
 * - An **Apple Music / Spotify** item is a 30-second `previewUrl`. It is shown
 *   as a preview with an explicit "Open full track" affordance, because
 *   presenting a 30-second clip as if it were the song would be a lie — full
 *   playback needs a licence StreamZ does not have.
 *
 * The overlay is unmounted entirely when closed, so neither the embed nor the
 * ExoPlayer instance survives a dismissal.
 */
export const MusicPlayerOverlay = ({
  playback,
  entity,
  onClose,
}: MusicPlayerOverlayProps) => {
  const [previewEnded, setPreviewEnded] = useState(false);

  const openFull = useCallback(() => {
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

        {playback.kind === 'youtube' ? (
          <VStack space="md">
            <Box className="w-full overflow-hidden rounded-xl" style={{ aspectRatio: 16 / 9 }}>
              <TrailerWebView youtubeKey={playback.videoId} preview={false} muted={false} />
            </Box>
            {/* A label can refuse embedding for some tracks, which shows up as
                a dead player with no explanation. Keep a hand-off visible so the
                user is never stuck staring at it. */}
            <Focusable
              onPress={openFull}
              className="self-start rounded-md border border-border px-3 py-2"
              focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
            >
              <HStack space="xs" className="items-center">
                <Icon as={ExternalLink} className="text-foreground" />
                <Text size="sm" className="text-foreground">
                  Won't play? Open in YouTube Music
                </Text>
              </HStack>
            </Focusable>
          </VStack>
        ) : (
          <VStack space="md" className="flex-1 items-center justify-center">
            {/* The player is always mounted so the preview plays even when the
                catalog has no artwork for the item; the artwork layers on top
                when there is one. */}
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
                onEnd={() => setPreviewEnded(true)}
              />
              {!!entity.artworkUrl && (
                <Image
                  source={{ uri: entity.artworkUrl }}
                  style={StyleSheet.absoluteFill}
                  resizeMode="cover"
                />
              )}
            </Box>
            <Text size="sm" className="text-muted-foreground">
              {previewEnded
                ? 'Preview finished — this is a 30-second sample.'
                : 'Playing a 30-second preview.'}
            </Text>
            <Focusable
              onPress={openFull}
              className="rounded-md border border-border px-4 py-2"
              focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
            >
              <HStack space="xs" className="items-center">
                <Icon as={ExternalLink} className="text-foreground" />
                <Text className="text-foreground">Open full track</Text>
              </HStack>
            </Focusable>
          </VStack>
        )}
      </VStack>
    </Box>
  );
};