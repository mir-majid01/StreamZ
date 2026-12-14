import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Clock, CloudOff, ExternalLink, KeyRound, ShieldX, MessageCircle, Mail, X, type LucideIcon } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { StreamZAmbient, StreamZButton, StreamZStateView, StreamZText } from '@/src/components/streamz';
import { BRAND } from '@/src/config/brand';
import { signOut } from '@/src/firebase/auth/googleAuth';
import { useSession } from '@/src/firebase/auth/SessionProvider';
import { activate } from '@/src/firebase/subscriptions/api';
import {
  consumePendingFreeKey,
  peekPendingFreeKey,
  requestFreeKeyLaunchUrl,
  subscribePendingFreeKey,
} from '@/src/firebase/subscriptions/freeKey';
import { formatKeyInput, looksPlausible } from '@/src/firebase/subscriptions/keyFormat';
import {
  keyOutcomeMessage,
  keyOutcomeOfActivateResult,
  keyOutcomeOfGate,
  keyOutcomeOfThrown,
  type KeyState,
} from '@/src/firebase/subscriptions/keyOutcome';

const SUPPORT_SUBJECT = encodeURIComponent(`${BRAND.name} access`);

/**
 * The icon and the heading are this screen's own; the sentence under them is not, and comes
 * from the same mapping as every other key outcome in the app. A state with no heading of its
 * own gets the neutral one — never "Access Revoked", which this screen used to say to anybody
 * it had no verdict for, including someone whose app had merely not finished checking.
 */
const HEADLINES: Partial<Record<KeyState, { icon: LucideIcon; title: string }>> & {
  default: { icon: LucideIcon; title: string };
} = {
  CHECK_UNREACHABLE: { icon: CloudOff, title: 'Waiting for the server' },
  CHECK_PENDING: { icon: CloudOff, title: 'Checking your subscription' },
  CHECK_UNEXPECTED: { icon: CloudOff, title: 'Check did not finish' },
  CHECK_REFUSED: { icon: ShieldX, title: 'Key could not be checked' },
  VERDICT_UNUSABLE: { icon: CloudOff, title: 'Status unavailable' },
  EXPIRED: { icon: Clock, title: 'Subscription Expired' },
  REVOKED: { icon: ShieldX, title: 'Key Revoked' },
  ACCOUNT_SUSPENDED: { icon: ShieldX, title: 'Account Suspended' },
  ACCOUNT_DISABLED: { icon: ShieldX, title: 'Account Disabled' },
  CEILING: { icon: ShieldX, title: 'Device Limit Reached' },
  UNAUTHENTICATED: { icon: ShieldX, title: 'Not Signed In' },
  default: { icon: ShieldX, title: 'Access Not Active' },
};

/**
 * The designed dead ends (PRD §33, §41). A device past its grace window needs a retry, not an
 * apology; an expired key needs renewal; a suspended account needs support. Copy names no SDK,
 * no collection, no internals — and it is the same mapping the activation panel and the Settings
 * account card read from, because this screen used to answer "Access Revoked" to everything,
 * including a check that had not finished yet. A verdict the app does not have is not a revocation.
 */
export const BlockedScreen = () => {
  const insets = useSafeAreaInsets();
  const { decision, access, integrityTampered, tamperReasons, refresh } = useSession();
  const [retrying, setRetrying] = useState(false);
  const [renewOpen, setRenewOpen] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [activating, setActivating] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [freeKeyBusy, setFreeKeyBusy] = useState(false);
  const [freeKeyError, setFreeKeyError] = useState<string | null>(null);

  const outcome = keyOutcomeOfGate(decision, access);
  const headline = HEADLINES[outcome.state] ?? HEADLINES.default;
  // Expiry is the one dead end the user can walk out of themselves: the account and its
  // sign-in are intact and only the term ran out, so a new key is the whole remedy. Without
  // this the screen offered "Try again" — which can only ever answer "expired" again — and
  // "Sign out", so renewing meant leaving the app to reach support while already holding
  // the replacement key.
  const canRenew = outcome.state === 'EXPIRED' || outcome.state === 'REVOKED';

  const activateKeyValue = useCallback(
    async (value: string) => {
      if (activating) return;
      if (!looksPlausible(value)) {
        setKeyError('Enter your complete 20-character access key.');
        return;
      }
      setActivating(true);
      setKeyError(null);
      try {
        const result = await activate(value);
        if (result.code === 'ACTIVATED' || result.code === 'ALREADY_OWNED') {
          setKeyInput('');
          setRenewOpen(false);
          await refresh();
          return;
        }
        setKeyError(keyOutcomeMessage(keyOutcomeOfActivateResult(result)));
      } catch (e) {
        setKeyError(keyOutcomeMessage(keyOutcomeOfThrown(e)));
      } finally {
        setActivating(false);
      }
    },
    [activating, refresh],
  );

  const onGetFreeKey = useCallback(async () => {
    if (freeKeyBusy || activating) return;
    setFreeKeyBusy(true);
    setFreeKeyError(null);
    const result = await requestFreeKeyLaunchUrl();
    if (!result.ok) {
      setFreeKeyError(result.message);
      setFreeKeyBusy(false);
      return;
    }
    try {
      await Linking.openURL(result.launchUrl);
    } catch {
      setFreeKeyError('Could not open your browser. Please try again.');
    } finally {
      setFreeKeyBusy(false);
    }
  }, [freeKeyBusy, activating]);

  useEffect(() => {
    if (integrityTampered || !canRenew) return;
    const consumeAndActivate = () => {
      const pending = consumePendingFreeKey();
      if (!pending) return;
      const formatted = formatKeyInput(pending);
      setKeyInput(formatted);
      setKeyError(null);
      setFreeKeyError(null);
      setRenewOpen(true);
      void activateKeyValue(formatted);
    };
    if (peekPendingFreeKey()) consumeAndActivate();
    return subscribePendingFreeKey((next) => {
      if (next) consumeAndActivate();
    });
  }, [integrityTampered, canRenew, activateKeyValue]);

  if (integrityTampered) {
    return (
      <Box className="flex-1 bg-background">
        <Box className="absolute inset-0" pointerEvents="none">
          <StreamZAmbient intensity={0.6} />
        </Box>
        <VStack
          className="flex-1 px-6"
          space="md"
          style={{ paddingBottom: insets.bottom + 24, paddingTop: insets.top + 24 }}
        >
          <StreamZStateView
            icon={ShieldX}
            title="Security Check Failed"
            message={`StreamZ detected modified app binaries or runtime tampering (${tamperReasons.join(', ') || 'integrity_mismatch'}). Please install an official unmodified build to continue.`}
          />
        </VStack>
      </Box>
    );
  }

  const onRetry = async () => {
    if (retrying) return;
    setRetrying(true);
    await refresh();
    setRetrying(false);
  };

  const onActivateNewKey = async () => {
    await activateKeyValue(keyInput);
  };

  return (
    <Box className="flex-1 bg-background">
      <Box className="absolute inset-0" pointerEvents="none">
        <StreamZAmbient intensity={0.6} />
      </Box>
      <VStack
        className="flex-1 px-6"
        space="md"
        style={{ paddingBottom: insets.bottom + 24, paddingTop: insets.top + 24 }}
      >
        <StreamZStateView
          icon={headline.icon}
          title={headline.title}
          message={keyOutcomeMessage(outcome)}
        />

        <VStack space="sm" className="px-8">
          {canRenew ? (
            <>
              <StreamZButton
                label="Enter a new key"
                onPress={() => {
                  setKeyError(null);
                  setRenewOpen(true);
                }}
              />
              <Pressable
                onPress={() => void onGetFreeKey()}
                disabled={freeKeyBusy || activating}
                accessibilityRole="button"
                accessibilityLabel="Get free 24-hour key"
                style={[styles.freeKeyBtn, (freeKeyBusy || activating) && styles.submitDisabled]}
              >
                {freeKeyBusy ? (
                  <ActivityIndicator color="#E50914" size="small" />
                ) : (
                  <ExternalLink size={16} color="#E50914" />
                )}
                <Text size="sm" bold className="text-white">
                  {freeKeyBusy ? 'Opening Link$terr…' : 'Get Free 24h Key'}
                </Text>
              </Pressable>
              {freeKeyError ? (
                <Text size="xs" style={{ color: '#F87171', textAlign: 'center' }}>
                  {freeKeyError}
                </Text>
              ) : null}
            </>
          ) : null}
          <StreamZButton
            variant={canRenew ? 'ghost' : 'accent'}
            label={retrying ? 'Checking…' : 'Try again'}
            loading={retrying}
            onPress={onRetry}
          />
          <StreamZButton variant="ghost" label="Sign out" onPress={() => void signOut()} />
        </VStack>

        <HStack space="xl" className="items-center justify-center">
          <Pressable
            onPress={() => Linking.openURL(BRAND.supportTelegramUrl)}
            hitSlop={8}
            accessibilityRole="link"
            className="flex-row items-center"
          >
            <MessageCircle size={16} className="mr-2 text-muted-foreground" />
            <StreamZText variant="secondary" className="text-muted-foreground">
              {BRAND.supportTelegram}
            </StreamZText>
          </Pressable>
          <Pressable
            onPress={() => Linking.openURL(`mailto:${BRAND.supportEmail}?subject=${SUPPORT_SUBJECT}`)}
            hitSlop={8}
            accessibilityRole="link"
            className="flex-row items-center"
          >
            <Mail size={16} className="mr-2 text-muted-foreground" />
            <StreamZText variant="secondary" className="text-muted-foreground">
              {BRAND.supportEmail}
            </StreamZText>
          </Pressable>
        </HStack>
      </VStack>

      <Modal
        visible={renewOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setRenewOpen(false)}
      >
        <View style={styles.backdrop}>
          <View style={styles.card}>
            <HStack className="items-center justify-between">
              <HStack space="sm" className="items-center">
                <View style={styles.iconPill}>
                  <KeyRound size={16} color="#E50914" />
                </View>
                <VStack>
                  <Text size="md" bold className="text-white">
                    Enter New Access Key
                  </Text>
                  <Text size="xs" style={{ color: '#9CA3AF' }}>
                    Activate a replacement subscription key
                  </Text>
                </VStack>
              </HStack>
              <Pressable onPress={() => setRenewOpen(false)} hitSlop={12}>
                <X size={20} color="#9CA3AF" />
              </Pressable>
            </HStack>

            <TextInput
              value={keyInput}
              onChangeText={(txt) => {
                setKeyInput(formatKeyInput(txt));
                setKeyError(null);
              }}
              placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
              placeholderTextColor="#52525B"
              autoCapitalize="characters"
              autoCorrect={false}
              editable={!activating}
              style={styles.input}
            />

            {keyError ? (
              <Text size="xs" style={{ color: '#F87171' }}>
                {keyError}
              </Text>
            ) : null}

            <Pressable
              onPress={() => void onActivateNewKey()}
              disabled={activating}
              style={[
                styles.submitBtn,
                (!looksPlausible(keyInput) || activating) && styles.submitDisabled,
              ]}
            >
              {activating ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <Text size="sm" bold className="text-white">
                  Activate Key
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </Modal>
    </Box>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.82)',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    backgroundColor: '#0D0D11',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    padding: 18,
    gap: 14,
  },
  iconPill: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: 'rgba(229,9,20,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    backgroundColor: '#050507',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: '#FFFFFF',
    fontSize: 14,
    letterSpacing: 1,
  },
  submitBtn: {
    backgroundColor: '#E50914',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  freeKeyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(229,9,20,0.45)',
    backgroundColor: 'rgba(229,9,20,0.1)',
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  submitDisabled: {
    opacity: 0.45,
  },
});
