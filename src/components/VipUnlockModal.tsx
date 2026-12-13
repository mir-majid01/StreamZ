import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { Check, Lock, ShieldAlert, X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { activateVipKey, type VipActivateCode } from '@/src/firebase/vip/api';
import { canonicalVipPlaintext, formatVipKeyInput } from '@/src/firebase/vip/vipKeyFormat';

interface VipUnlockModalProps {
  visible: boolean;
  initialMessage?: string | null;
  onClose: () => void;
  onUnlocked: () => void;
}

const errorForCode = (code: VipActivateCode): string => {
  switch (code) {
    case 'NOT_FOUND':
      return 'That VIP key was not found. Double-check the characters and try again.';
    case 'REVOKED':
      return 'This VIP key has been revoked.';
    case 'EXPIRED':
      return 'This VIP key has expired.';
    case 'ALREADY_BOUND':
      return 'This VIP key is already bound to another account or device.';
    case 'ACTIVATION_REFUSED':
      return 'VIP activation could not be authorized for this account.';
    case 'UNAUTHENTICATED':
      return 'Please sign in first to activate a VIP key.';
    default:
      return 'Unable to verify VIP key.';
  }
};

export const VipUnlockModal = ({
  visible,
  initialMessage,
  onClose,
  onUnlocked,
}: VipUnlockModalProps) => {
  const [keyInput, setKeyInput] = useState('');
  const [confirmed18Plus, setConfirmed18Plus] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialMessage ?? null);

  useEffect(() => {
    if (visible) {
      setError(initialMessage ?? null);
    }
  }, [visible, initialMessage]);

  const validFormat = canonicalVipPlaintext(keyInput) !== null;

  const handleActivate = async () => {
    if (submitting) return;
    if (!confirmed18Plus) {
      setError('Confirm that you are 18+ years old to continue.');
      return;
    }
    if (!validFormat) {
      setError('Enter a full 20-character VIP key (VIP-XXXXX-XXXXX-XXXXX-XXXXX).');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await activateVipKey(keyInput);
      if (res.code === 'ACTIVATED' || res.code === 'ALREADY_OWNED') {
        setKeyInput('');
        setConfirmed18Plus(false);
        onUnlocked();
        return;
      }
      setError(errorForCode(res.code));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to activate VIP key.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <Box style={styles.card}>
          <HStack className="items-center justify-between">
            <HStack space="sm" className="items-center">
              <View style={styles.iconPill}>
                <Lock size={16} color="#E50914" />
              </View>
              <VStack>
                <Text size="md" bold className="text-white">
                  18+ VIP Vault
                </Text>
                <Text size="xs" style={{ color: '#9CA3AF' }}>
                  Separate VIP key required
                </Text>
              </VStack>
            </HStack>
            <Pressable onPress={onClose} hitSlop={12}>
              <X size={20} color="#9CA3AF" />
            </Pressable>
          </HStack>

          <Box style={styles.noticeBox}>
            <HStack space="sm" className="items-start">
              <ShieldAlert size={16} color="#E50914" style={{ marginTop: 2 }} />
              <Text size="xs" style={{ color: '#D1D5DB', flex: 1, lineHeight: 18 }}>
                This private section contains 18+ mature content and stays hidden from
                Home, Search, Watch History, and Continue Watching.
              </Text>
            </HStack>
          </Box>

          <VStack space="xs">
            <Text size="xs" style={{ color: '#9CA3AF' }}>
              VIP Key
            </Text>
            <TextInput
              value={keyInput}
              onChangeText={(txt) => {
                setKeyInput(formatVipKeyInput(txt));
                setError(null);
              }}
              placeholder="VIP-XXXXX-XXXXX-XXXXX-XXXXX"
              placeholderTextColor="#52525B"
              autoCapitalize="characters"
              autoCorrect={false}
              editable={!submitting}
              style={styles.input}
            />
          </VStack>

          <Pressable
            onPress={() => {
              setConfirmed18Plus((v) => !v);
              setError(null);
            }}
            style={styles.checkRow}
          >
            <View style={[styles.checkbox, confirmed18Plus && styles.checkboxActive]}>
              {confirmed18Plus ? <Check size={13} color="#FFFFFF" strokeWidth={3} /> : null}
            </View>
            <Text size="xs" style={{ color: '#E5E7EB', flex: 1 }}>
              I confirm I am at least 18 years old and want to unlock this private section.
            </Text>
          </Pressable>

          {error ? (
            <Text size="xs" style={{ color: '#F87171' }}>
              {error}
            </Text>
          ) : null}

          <Pressable
            onPress={() => void handleActivate()}
            disabled={submitting}
            style={[
              styles.submitBtn,
              (!confirmed18Plus || !validFormat || submitting) && styles.submitDisabled,
            ]}
          >
            {submitting ? (
              <ActivityIndicator color="#FFFFFF" size="small" />
            ) : (
              <Text size="sm" bold className="text-white">
                Unlock VIP Vault
              </Text>
            )}
          </Pressable>
        </Box>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.82)',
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
    backgroundColor: 'rgba(229, 9, 20, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  noticeBox: {
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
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
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: '#6B7280',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxActive: {
    backgroundColor: '#E50914',
    borderColor: '#E50914',
  },
  submitBtn: {
    backgroundColor: '#E50914',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitDisabled: {
    opacity: 0.5,
  },
});
