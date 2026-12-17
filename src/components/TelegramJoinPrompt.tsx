import { Modal, StyleSheet } from 'react-native';
import { MessageCircle, X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Heading } from '@/components/ui/heading';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { Focusable } from '@/src/components/Focusable';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface TelegramJoinPromptProps {
  visible: boolean;
  onJoin: () => void;
  onDismiss: () => void;
}

/**
 * "Join our Telegram" prompt shown when the app is opened.
 *
 * The cross button is deliberate and load-bearing: this prompt appears on
 * every launch, so it must be dismissible in one tap. Dismissing hides it for
 * the rest of the calendar day (see `useTelegramPrompt`), never permanently —
 * a user who dismisses it by accident still sees it tomorrow.
 */
export const TelegramJoinPrompt = ({
  visible,
  onJoin,
  onDismiss,
}: TelegramJoinPromptProps) => {
  // Not mounted at all while hidden, so no native Modal host is kept alive on
  // the Home screen between launches.
  if (!visible) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onDismiss}>
      <Box className="flex-1 bg-background/80" style={StyleSheet.absoluteFill}>
        <Box className="flex-1 items-center justify-center px-6">
          <Box className="w-full max-w-sm rounded-2xl bg-card p-5">
            <HStack className="items-start justify-between">
              <VStack space="sm" className="flex-1 pr-2">
                <Heading size="md" bold className="text-foreground">
                  Join our Telegram
                </Heading>
                <Text size="sm" className="text-muted-foreground">
                  Get release announcements, fixes and support from the
                  StreamZ team.
                </Text>
              </VStack>
              <Focusable
                onPress={onDismiss}
                accessibilityLabel="Close"
                className="rounded-full p-1"
                focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
              >
                <Icon as={X} className="text-foreground" />
              </Focusable>
            </HStack>

            <HStack space="sm" className="mt-4">
              <Focusable
                onPress={onDismiss}
                className="flex-1 rounded-md border border-border px-4 py-2 items-center"
                focusedClassName={`bg-primary/10 ${TV_FOCUS_BORDER_CLASSNAME}`}
              >
                <Text className="text-foreground">Not now</Text>
              </Focusable>
              <Focusable
                onPress={onJoin}
                hasTVPreferredFocus
                className="flex-1 rounded-md bg-primary px-4 py-2"
              >
                <HStack space="xs" className="items-center justify-center">
                  <Icon as={MessageCircle} className="text-primary-foreground" />
                  <Text className="font-semibold text-primary-foreground">Join</Text>
                </HStack>
              </Focusable>
            </HStack>
          </Box>
        </Box>
      </Box>
    </Modal>
  );
};