import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Cpu, FlaskConical, RotateCcw } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { VStack } from '@/components/ui/vstack';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { Button, ButtonIcon, ButtonText } from '@/components/ui/button';
import { ScrollView } from '@/components/ui/scroll-view';
import { Focusable } from '@/src/components/Focusable';
import { usePlaybackSettings } from '@/src/hooks/usePlaybackSettings';
import { usePlayerDebugSettings } from '@/src/hooks/usePlayerDebugSettings';
import {
  FORWARD_BUFFER_STEP_SECONDS,
  MAX_FORWARD_BUFFER_SECONDS,
  MIN_FORWARD_BUFFER_SECONDS,
  formatMemoryGb,
} from '@/src/utils/deviceRecommendations';
import { HLS_TEST_ASSETS } from '@/src/utils/hlsTestAssets';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

const formatSeconds = (seconds: number): string => {
  if (seconds < 60) return `${seconds}s`;
  const minutes = seconds / 60;
  return Number.isInteger(minutes)
    ? `${minutes}m`
    : `${minutes.toFixed(1)}m`;
};

export const PlaybackPerformanceScreen = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const {
    deviceTotalMemory,
    recommendedForwardBufferSeconds,
    forwardBufferSeconds,
    effectiveForwardBufferSeconds,
    setForwardBufferSeconds,
  } = usePlaybackSettings();
  const {
    smartPlayEnabled,
    setSmartPlayEnabled,
    scraperDebugEnabled,
    setScraperDebugEnabled,
  } = usePlayerDebugSettings();

  const isAuto = forwardBufferSeconds == null;

  const bump = (dir: -1 | 1) => {
    const base = forwardBufferSeconds ?? recommendedForwardBufferSeconds;
    setForwardBufferSeconds(base + dir * FORWARD_BUFFER_STEP_SECONDS);
  };

  return (
    <Box className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <HStack space="md" className="items-center px-4 py-3">
        <Focusable
          onPress={() => navigation.goBack()}
          hitSlop={12}
          className="rounded-full"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Icon as={ArrowLeft} size="xl" className="text-foreground" />
        </Focusable>
        <Heading size="xl" bold className="text-foreground">
          Playback
        </Heading>
      </HStack>

      <ScrollView className="flex-1 px-4">
        <VStack space="xl" className="pb-10">
          <HStack space="sm" className="items-center rounded-lg bg-card p-4">
            <Icon as={Cpu} className="text-muted-foreground" />
            <VStack className="flex-1">
              <Text size="sm" className="text-foreground">
                This device has {formatMemoryGb(deviceTotalMemory)} of RAM.
              </Text>
              <Text size="xs" className="text-muted-foreground">
                Recommended forward buffer:{' '}
                {formatSeconds(recommendedForwardBufferSeconds)}
              </Text>
            </VStack>
          </HStack>

          <VStack space="sm">
            <Text className="text-muted-foreground">Smart Play</Text>
            <Text size="sm" className="text-muted-foreground">
              When a server hands back a stream that won&apos;t start, Smart
              Play moves on to the next source, then the next server, until
              something actually begins playing. Turn it off to stay on exactly
              the server you picked — playback failures are then reported
              instead of being fixed behind your back, and switching server by
              hand still works.
            </Text>

            <HStack space="sm" className="mt-2">
              <Button
                size="sm"
                variant={smartPlayEnabled ? 'default' : 'outline'}
                onPress={() => setSmartPlayEnabled(true)}
              >
                <ButtonText
                  className={
                    smartPlayEnabled
                      ? 'text-primary-foreground'
                      : 'text-foreground'
                  }
                >
                  Smart Play
                </ButtonText>
              </Button>
              <Button
                size="sm"
                variant={!smartPlayEnabled ? 'default' : 'outline'}
                onPress={() => setSmartPlayEnabled(false)}
              >
                <ButtonText
                  className={
                    !smartPlayEnabled
                      ? 'text-primary-foreground'
                      : 'text-foreground'
                  }
                >
                  Only my server
                </ButtonText>
              </Button>
            </HStack>
          </VStack>

          <VStack space="sm">
            <Text className="text-muted-foreground">Resolver view</Text>
            <Text size="sm" className="text-muted-foreground">
              Normally the page a server embeds is loaded invisibly and the
              video address it produces is handed to this app&apos;s own
              player. Turn this on to watch that page instead — it stays on
              screen and interactive, so a challenge it asks you can be solved
              by hand, and what actually plays is the page&apos;s own player
              rather than ours. Use it when a server refuses to start; leave it
              off otherwise, because the player here loses the controls,
              subtitles, and downloads that our own player has.
            </Text>

            <HStack space="sm" className="mt-2">
              <Button
                size="sm"
                variant={!scraperDebugEnabled ? 'default' : 'outline'}
                onPress={() => setScraperDebugEnabled(false)}
              >
                <ButtonText
                  className={
                    !scraperDebugEnabled
                      ? 'text-primary-foreground'
                      : 'text-foreground'
                  }
                >
                  Normal player
                </ButtonText>
              </Button>
              <Button
                size="sm"
                variant={scraperDebugEnabled ? 'default' : 'outline'}
                onPress={() => setScraperDebugEnabled(true)}
              >
                <ButtonText
                  className={
                    scraperDebugEnabled
                      ? 'text-primary-foreground'
                      : 'text-foreground'
                  }
                >
                  Show the page
                </ButtonText>
              </Button>
            </HStack>
          </VStack>

          <VStack space="sm">
            <Text className="text-muted-foreground">Forward buffer</Text>
            <Text size="sm" className="text-muted-foreground">
              How much upcoming video the player reads ahead of the playhead.
              A larger window means fewer stalls on spotty connections, but
              uses more memory — the recommendation above is tuned for this
              device&apos;s RAM so it shouldn&apos;t need changing on most
              devices.
            </Text>

            <HStack space="sm" className="mt-2">
              <Button
                size="sm"
                variant={isAuto ? 'default' : 'outline'}
                onPress={() => setForwardBufferSeconds(null)}
              >
                <ButtonText
                  className={
                    isAuto ? 'text-primary-foreground' : 'text-foreground'
                  }
                >
                  Auto (recommended)
                </ButtonText>
              </Button>
              <Button
                size="sm"
                variant={!isAuto ? 'default' : 'outline'}
                onPress={() =>
                  setForwardBufferSeconds(
                    forwardBufferSeconds ?? recommendedForwardBufferSeconds,
                  )
                }
              >
                <ButtonText
                  className={
                    !isAuto ? 'text-primary-foreground' : 'text-foreground'
                  }
                >
                  Custom
                </ButtonText>
              </Button>
            </HStack>

            {!isAuto && (
              <HStack space="md" className="mt-2 items-center">
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => bump(-1)}
                  isDisabled={
                    effectiveForwardBufferSeconds <= MIN_FORWARD_BUFFER_SECONDS
                  }
                >
                  <ButtonText>-{FORWARD_BUFFER_STEP_SECONDS}s</ButtonText>
                </Button>
                <Text className="min-w-16 text-center text-foreground">
                  {formatSeconds(effectiveForwardBufferSeconds)}
                </Text>
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => bump(1)}
                  isDisabled={
                    effectiveForwardBufferSeconds >= MAX_FORWARD_BUFFER_SECONDS
                  }
                >
                  <ButtonText>+{FORWARD_BUFFER_STEP_SECONDS}s</ButtonText>
                </Button>
              </HStack>
            )}
          </VStack>

          <Button
            variant="outline"
            className="mt-4"
            onPress={() => setForwardBufferSeconds(null)}
          >
            <ButtonIcon as={RotateCcw} />
            <ButtonText>Reset to recommended</ButtonText>
          </Button>

          {/* Phase 1 verification. The playback-integrity claims this branch
              makes — startup, audio renditions, subtitles, quality tiers — have
              to be observable against a stream nobody can change under us.
              These are the published reference playlists, opened through the
              app's own player path, so a claim can be re-checked at will. */}
          <VStack space="sm" className="pt-4">
            <HStack space="xs" className="items-center">
              <Icon as={FlaskConical} size="sm" className="text-muted-foreground" />
              <Text className="text-muted-foreground">Verification streams</Text>
            </HStack>
            <Text size="sm" className="text-muted-foreground">
              Public reference playlists with known audio, subtitle and quality
              renditions. Playing one exercises the same player, audio picker and
              subtitle path as a normal title — with a manifest that cannot change
              between runs. Nothing here contacts a scraper.
            </Text>
            <VStack space="sm" className="mt-2">
              {HLS_TEST_ASSETS.map((asset) => (
                <VStack key={asset.id} space="xs" className="rounded-lg bg-card p-3">
                  <Text size="sm" className="text-foreground">
                    {asset.title}
                  </Text>
                  <Text size="xs" className="text-muted-foreground">
                    Proves: {asset.proves}
                  </Text>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-1 self-start"
                    onPress={() =>
                      navigation.navigate('Player', {
                        // A synthetic item: these assets are not a catalogue
                        // title, and pretending they are (seasons, resume
                        // points, history rows) would be worse than saying so.
                        item: {
                          id: -1,
                          title: asset.title,
                          overview: 'Controlled HLS verification stream.',
                          poster_path: null,
                          backdrop_path: null,
                          media_type: 'movie',
                        },
                        title: asset.title,
                        videoUrl: asset.url,
                        directPlayback: true,
                      })
                    }
                  >
                    <ButtonText>Play and verify</ButtonText>
                  </Button>
                </VStack>
              ))}
            </VStack>
          </VStack>
        </VStack>
      </ScrollView>
    </Box>
  );
};
