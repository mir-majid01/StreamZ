import React, { useCallback, useState } from 'react';
import { Linking, Pressable } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Clock, Mail } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { VStack } from '@/components/ui/vstack';
import { StreamZButton, StreamZStateView } from '@/src/components/streamz';
import { BRAND } from '@/src/config/brand';
import { useSession } from '@/src/firebase/auth/SessionProvider';

/**
 * The maintenance dead end (PRD §33, §41). When the published service notice is in force every
 * device — signed in or not — lands here, and nothing on this screen offers a way around it:
 * no key activation, no retry that can answer anything but the same notice, no navigation tap.
 *
 * The only escape is the operator clearing the notice, which the listener reports instantly,
 * and "Check again", which forces a fresh server read so a lifted notice clears without a
 * cold restart. Copy names no collection, no SDK, no internals.
 *
 * Option C product surface: "Check again" plus a support mail, because a long window deserves
 * someone to ask — but neither lets the device back in while the notice stands.
 */
export const MaintenanceScreen = () => {
  const insets = useSafeAreaInsets();
  const { maintenanceText, maintenanceActive, retryMaintenance } = useSession();
  const [retrying, setRetrying] = useState(false);

  const onRetry = useCallback(async () => {
    if (retrying || !maintenanceActive) return;
    setRetrying(true);
    await retryMaintenance();
    setRetrying(false);
  }, [retrying, maintenanceActive, retryMaintenance]);

  const onSupport = useCallback(() => {
    const subject = encodeURIComponent(`${BRAND.name} maintenance`);
    Linking.openURL(
      `mailto:${BRAND.supportEmail ?? ''}?subject=${subject}&body=${encodeURIComponent(
        `My StreamZ app is showing maintenance mode and will not open.\n\nOperator message:\n${maintenanceText ?? '(no message provided)'}\n`,
      )}`,
    ).catch(() => undefined);
  }, [maintenanceText]);

  if (!maintenanceActive) return null;

  return (
    <Box className="flex-1 bg-background">
      <VStack
        className="flex-1 px-6"
        space="md"
        style={{ paddingBottom: insets.bottom + 24, paddingTop: insets.top + 24 }}
      >
        <StreamZStateView
          icon={Clock}
          title="Service Temporarily Unavailable"
          message={maintenanceText ?? 'StreamZ is being updated and will be back shortly. Thanks for your patience.'}
        />

        <VStack space="sm" className="px-8">
          <StreamZButton
            label="Check again"
            loading={retrying}
            onPress={onRetry}
            className="w-full"
          />
          <Pressable onPress={onSupport} className="w-full">
            <StreamZButton
              label="Contact support"
              variant="outline"
              icon={<Mail size={14} />}
              className="w-full"
            />
          </Pressable>
        </VStack>
      </VStack>
    </Box>
  );
};
