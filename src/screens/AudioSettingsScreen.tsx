import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, AudioLines, Check } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Heading } from '@/components/ui/heading';
import { HStack } from '@/components/ui/hstack';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { VStack } from '@/components/ui/vstack';
import { ScrollView } from '@/components/ui/scroll-view';
import { Focusable } from '@/src/components/Focusable';
import { useAudioSettings } from '@/src/hooks/useAudioSettings';
import { AUDIO_LANGUAGES } from '@/src/utils/audioTracks';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

/**
 * Dedicated Audio preference screen, kept strictly separate from Subtitles so
 * picking an audio language never touches captions.
 */
export const AudioSettingsScreen = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { settings, setPreferredLanguage } = useAudioSettings();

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
          Audio
        </Heading>
      </HStack>

      <ScrollView
        className="flex-1 px-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        <Box className="mb-5 rounded-xl bg-card p-4">
          <HStack space="sm" className="items-center">
            <Icon as={AudioLines} size="md" className="text-primary" />
            <Heading size="sm" className="text-foreground">
              Preferred audio language
            </Heading>
          </HStack>
          <Text size="xs" className="mt-2 text-muted-foreground">
            StreamZ prioritizes sources and automatically selects embedded audio
            tracks matching your choice here. You can also switch tracks or dubs
            anytime inside the player settings under Audio.
          </Text>
        </Box>

        <VStack className="overflow-hidden rounded-xl bg-card">
          {AUDIO_LANGUAGES.map((lang, idx) => {
            const active = settings.preferredLanguage === lang.code;
            return (
              <Focusable
                key={lang.code || 'original'}
                onPress={() => setPreferredLanguage(lang.code)}
                className={`flex-row items-center justify-between px-4 py-3.5 ${
                  idx > 0 ? 'border-t border-border/40' : ''
                } ${active ? 'bg-primary/10' : ''}`}
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <Text
                  className={
                    active ? 'font-semibold text-foreground' : 'text-foreground'
                  }
                >
                  {lang.label}
                </Text>
                {active ? (
                  <Icon as={Check} size="sm" className="text-primary" />
                ) : null}
              </Focusable>
            );
          })}
        </VStack>
      </ScrollView>
    </Box>
  );
};
