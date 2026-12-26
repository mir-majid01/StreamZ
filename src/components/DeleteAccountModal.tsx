import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Mail,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react-native';
import { Focusable } from '@/src/components/Focusable';
import {
  cancelAccountDeletionRequest,
  checkAccountDeletionStatus,
  finalizeDeletedAccountLocally,
  requestAccountDeletionEmail,
} from '@/src/firebase/auth/accountDeletion';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import {
  BORDER_COLOR,
  BRAND_COLOR,
  FONT,
  RADIUS,
  SPACE,
  SURFACE,
  TEXT_COLOR,
} from '@/src/theme/tokens';

const DELETION_REASONS = [
  'Switching Google account',
  'Not using StreamZ anymore',
  'Playback / quality issues',
  'Privacy concerns',
  'Other',
] as const;

interface DeleteAccountModalProps {
  visible: boolean;
  uid: string | null;
  email: string | null;
  onClose: () => void;
}

export const DeleteAccountModal = ({
  visible,
  uid,
  email,
  onClose,
}: DeleteAccountModalProps) => {
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<'confirm' | 'sent'>('confirm');
  const [acknowledged, setAcknowledged] = useState(false);
  const [deleteDownloads, setDeleteDownloads] = useState(true);
  const [reason, setReason] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [sentEmail, setSentEmail] = useState<string>(email ?? '');
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  useEffect(() => {
    if (!visible) return;
    setError(null);
    setStatusMessage(null);
    setSentEmail(email ?? '');
    let active = true;
    void checkAccountDeletionStatus().then((res) => {
      if (!active) return;
      if (res.deleted) {
        void finalizeDeletedAccountLocally({ uid, deleteDownloads });
        return;
      }
      if (res.status === 'pending' || res.status === 'processing') {
        setStep('sent');
        if (res.email) setSentEmail(res.email);
        if (res.status === 'processing') {
          setStatusMessage('Deletion is in progress. This can take a moment.');
        }
      } else {
        setStep('confirm');
      }
    });
    return () => {
      active = false;
    };
  }, [visible, uid, email, deleteDownloads]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setTimeout(() => setResendCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  const handleClose = () => {
    if (busy || checking) return;
    setError(null);
    setStatusMessage(null);
    onClose();
  };

  const handleSendEmail = async () => {
    if (busy) return;
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      const outcome = await requestAccountDeletionEmail({
        reason,
        keepDownloads: !deleteDownloads,
      });
      if (!outcome.ok) {
        setError(outcome.message);
        if (outcome.retryAfterSec) setResendCooldown(outcome.retryAfterSec);
        return;
      }
      setSentEmail(outcome.email);
      setStep('sent');
      setResendCooldown(60);
      setStatusMessage(
        'Confirmation email sent. Open it to finish deleting your account.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCheckConfirmed = async () => {
    if (checking) return;
    setError(null);
    setStatusMessage(null);
    setChecking(true);
    try {
      const res = await checkAccountDeletionStatus();
      if (res.deleted) {
        await finalizeDeletedAccountLocally({ uid, deleteDownloads });
        onClose();
        return;
      }
      if (res.status === 'expired') {
        setStep('confirm');
        setError('Your confirmation link expired. You can request a new email below.');
        return;
      }
      if (res.status === 'processing') {
        setError('Deletion is in progress. Wait a moment and check again.');
        return;
      }
      if (res.status === 'cancelled') {
        setStep('confirm');
        setError('The pending request was cancelled.');
        return;
      }
      setError(
        'Confirmation not completed yet. Open the email sent to ' +
          (sentEmail || 'your inbox') +
          ' (check Spam/Junk too) and click Confirm inside it first.',
      );
    } finally {
      setChecking(false);
    }
  };

  const handleCancelRequest = async () => {
    if (busy || checking) return;
    setBusy(true);
    setError(null);
    try {
      await cancelAccountDeletionRequest();
      setStep('confirm');
      setAcknowledged(false);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const actions =
    step === 'confirm' ? (
      <View style={styles.actions}>
        <Focusable
          disabled={!acknowledged || busy}
          onPress={() => void handleSendEmail()}
          className="rounded-xl"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <View
            style={[
              styles.dangerBtn,
              (!acknowledged || busy) && styles.btnDisabled,
            ]}
          >
            {busy ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Trash2 size={17} color="#FFFFFF" />
            )}
            <Text style={styles.dangerBtnText}>
              {busy ? 'Sending confirmation email…' : 'Send Confirmation Email'}
            </Text>
          </View>
        </Focusable>

        <Focusable
          onPress={handleClose}
          className="rounded-xl"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <View style={styles.secondaryBtn}>
            <Text style={styles.secondaryBtnText}>Keep My Account</Text>
          </View>
        </Focusable>
      </View>
    ) : (
      <View style={styles.actions}>
        <Focusable
          disabled={checking}
          onPress={() => void handleCheckConfirmed()}
          className="rounded-xl"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <View style={[styles.dangerBtn, checking && styles.btnDisabled]}>
            {checking ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <CheckCircle2 size={17} color="#FFFFFF" />
            )}
            <Text style={styles.dangerBtnText}>
              {checking ? 'Checking status…' : 'I Confirmed via Email — Finish'}
            </Text>
          </View>
        </Focusable>

        <Focusable
          disabled={busy || resendCooldown > 0}
          onPress={() => void handleSendEmail()}
          className="rounded-xl"
        >
          <View
            style={[
              styles.secondaryBtn,
              (busy || resendCooldown > 0) && styles.btnDisabled,
            ]}
          >
            <RefreshCw size={15} color={TEXT_COLOR.primary} />
            <Text style={styles.secondaryBtnText}>
              {resendCooldown > 0
                ? `Resend email in ${resendCooldown}s`
                : 'Resend Confirmation Email'}
            </Text>
          </View>
        </Focusable>

        <Focusable
          disabled={busy || checking}
          onPress={() => void handleCancelRequest()}
          className="rounded-xl"
        >
          <View style={styles.ghostBtn}>
            <Text style={styles.ghostBtnText}>Cancel Deletion Request</Text>
          </View>
        </Focusable>
      </View>
    );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={handleClose}
    >
      <View
        style={[
          styles.backdrop,
          {
            paddingTop: Math.max(24, insets.top + 12),
            paddingBottom: Math.max(24, insets.bottom + 12),
          },
        ]}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={handleClose} />
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <View style={styles.iconCircle}>
                {step === 'confirm' ? (
                  <AlertTriangle size={20} color="#FF5C66" />
                ) : (
                  <Mail size={20} color="#FF5C66" />
                )}
              </View>
              <View>
                <Text style={styles.title}>
                  {step === 'confirm' ? 'Delete Account' : 'Check Your Email'}
                </Text>
                <Text style={styles.subtitle}>
                  {step === 'confirm'
                    ? 'Permanent action · Requires email confirmation'
                    : 'Confirmation link expires in 30 minutes'}
                </Text>
              </View>
            </View>
            <Focusable
              accessibilityLabel="Close dialog"
              hitSlop={10}
              onPress={handleClose}
              className="rounded-full p-1"
              focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
            >
              <X size={20} color={TEXT_COLOR.secondary} />
            </Focusable>
          </View>

          <ScrollView
            style={styles.bodyScroll}
            contentContainerStyle={styles.bodyContent}
            showsVerticalScrollIndicator={false}
          >
            {step === 'confirm' ? (
              <View style={styles.stack}>
                <View style={styles.warningBox}>
                  <Text style={styles.warningTitle}>
                    This will permanently delete your account & app data:
                  </Text>
                  <Text style={styles.bullet}>
                    • Your Google sign-in profile & StreamZ account access
                  </Text>
                  <Text style={styles.bullet}>
                    • Active or saved subscription key & device registration
                  </Text>
                  <Text style={styles.bullet}>
                    • Watch History, Continue Watching, My List & Manga progress
                  </Text>
                  <Text style={styles.bullet}>
                    • Your AI chat history & Watch Party profile
                  </Text>
                </View>

                <View style={styles.sectionBlock}>
                  <Text style={styles.sectionLabel}>Reason (optional)</Text>
                  <View style={styles.chipWrap}>
                    {DELETION_REASONS.map((item) => {
                      const active = reason === item;
                      return (
                        <Focusable
                          key={item}
                          onPress={() => setReason(active ? '' : item)}
                          className="rounded-full"
                        >
                          <View
                            style={[
                              styles.reasonChip,
                              active && styles.reasonChipActive,
                            ]}
                          >
                            <Text
                              style={[
                                styles.reasonChipText,
                                active && styles.reasonChipTextActive,
                              ]}
                            >
                              {item}
                            </Text>
                          </View>
                        </Focusable>
                      );
                    })}
                  </View>
                </View>

                <Pressable
                  onPress={() => setDeleteDownloads((v) => !v)}
                  style={styles.checkRow}
                >
                  <View
                    style={[
                      styles.checkbox,
                      deleteDownloads && styles.checkboxChecked,
                    ]}
                  >
                    {deleteDownloads ? <Check size={13} color="#FFFFFF" /> : null}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.checkLabel}>
                      Also delete offline downloaded videos on this device
                    </Text>
                    <Text style={styles.checkHint}>
                      Uncheck if you want to keep downloaded media files stored offline.
                    </Text>
                  </View>
                </Pressable>

                <Pressable
                  onPress={() => setAcknowledged((v) => !v)}
                  style={styles.checkRow}
                >
                  <View
                    style={[
                      styles.checkbox,
                      acknowledged && styles.checkboxChecked,
                    ]}
                  >
                    {acknowledged ? <Check size={13} color="#FFFFFF" /> : null}
                  </View>
                  <Text style={styles.checkLabel}>
                    I understand deleting my account is permanent and cannot be undone.
                  </Text>
                </Pressable>

                {error ? (
                  <View style={styles.errorBox}>
                    <Text style={styles.errorText}>{error}</Text>
                  </View>
                ) : null}
              </View>
            ) : (
              <View style={styles.stack}>
                <View style={styles.infoBox}>
                  <Text style={styles.infoTitle}>
                    Confirmation email sent to:
                  </Text>
                  <Text style={styles.infoEmail}>
                    {sentEmail || email || 'your Google email'}
                  </Text>
                  <Text style={styles.infoBody}>
                    Open the email and tap{' '}
                    <Text style={{ color: '#FFFFFF', fontFamily: FONT.bodySemiBold }}>
                      Confirm Account Deletion
                    </Text>{' '}
                    to permanently erase your account. Your account remains active
                    until you confirm in your email.
                  </Text>
                </View>

                <View style={styles.spamBox}>
                  <ShieldAlert size={18} color="#FBBF24" />
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={styles.spamTitle}>Check your Spam / Junk folder</Text>
                    <Text style={styles.spamBody}>
                      If you don&apos;t see the message in your Inbox within a minute,
                      open your Spam, Junk, or Promotions tab and search for
                      &ldquo;StreamZ&rdquo;.
                    </Text>
                  </View>
                </View>

                {statusMessage ? (
                  <Text style={styles.statusOkText}>{statusMessage}</Text>
                ) : null}

                {error ? (
                  <View style={styles.errorBox}>
                    <Text style={styles.errorText}>{error}</Text>
                  </View>
                ) : null}
              </View>
            )}
          </ScrollView>
          <View style={styles.footer}>{actions}</View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.82)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    paddingVertical: 24,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '100%',
    flexShrink: 1,
    backgroundColor: SURFACE.low,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: BORDER_COLOR.strong,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexShrink: 0,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
    borderBottomWidth: 1,
    borderBottomColor: BORDER_COLOR.subtle,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  iconCircle: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: 'rgba(229, 9, 20, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    color: TEXT_COLOR.primary,
    fontFamily: FONT.displayMedium,
    fontSize: 17,
  },
  subtitle: {
    color: TEXT_COLOR.tertiary,
    fontFamily: FONT.body,
    fontSize: 11,
    marginTop: 1,
  },
  bodyScroll: {
    flexShrink: 1,
  },
  bodyContent: {
    padding: SPACE.lg,
  },
  footer: {
    flexShrink: 0,
    paddingHorizontal: SPACE.lg,
    paddingTop: SPACE.sm,
    paddingBottom: SPACE.lg,
    borderTopWidth: 1,
    borderTopColor: BORDER_COLOR.subtle,
    backgroundColor: SURFACE.low,
  },
  stack: {
    gap: 14,
  },
  warningBox: {
    padding: 14,
    borderRadius: RADIUS.md,
    backgroundColor: 'rgba(229, 9, 20, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(229, 9, 20, 0.35)',
    gap: 6,
  },
  warningTitle: {
    color: '#FF7A82',
    fontFamily: FONT.bodySemiBold,
    fontSize: 13,
    marginBottom: 2,
  },
  bullet: {
    color: TEXT_COLOR.secondary,
    fontFamily: FONT.body,
    fontSize: 12,
    lineHeight: 18,
  },
  sectionBlock: {
    gap: 8,
  },
  sectionLabel: {
    color: TEXT_COLOR.tertiary,
    fontFamily: FONT.bodyMedium,
    fontSize: 12,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  reasonChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: RADIUS.pill,
    backgroundColor: SURFACE.mid,
    borderWidth: 1,
    borderColor: BORDER_COLOR.subtle,
  },
  reasonChipActive: {
    backgroundColor: BRAND_COLOR.primary,
    borderColor: BRAND_COLOR.primary,
  },
  reasonChipText: {
    color: TEXT_COLOR.secondary,
    fontFamily: FONT.body,
    fontSize: 12,
  },
  reasonChipTextActive: {
    color: TEXT_COLOR.primary,
    fontFamily: FONT.bodySemiBold,
  },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingVertical: 4,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: BORDER_COLOR.strong,
    backgroundColor: SURFACE.mid,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  checkboxChecked: {
    backgroundColor: BRAND_COLOR.primary,
    borderColor: BRAND_COLOR.primary,
  },
  checkLabel: {
    flex: 1,
    color: TEXT_COLOR.primary,
    fontFamily: FONT.bodyMedium,
    fontSize: 13,
    lineHeight: 18,
  },
  checkHint: {
    color: TEXT_COLOR.tertiary,
    fontFamily: FONT.body,
    fontSize: 11,
    marginTop: 2,
  },
  infoBox: {
    padding: 14,
    borderRadius: RADIUS.md,
    backgroundColor: SURFACE.mid,
    borderWidth: 1,
    borderColor: BORDER_COLOR.subtle,
    gap: 6,
  },
  infoTitle: {
    color: TEXT_COLOR.tertiary,
    fontFamily: FONT.body,
    fontSize: 12,
  },
  infoEmail: {
    color: TEXT_COLOR.primary,
    fontFamily: FONT.bodySemiBold,
    fontSize: 14,
  },
  infoBody: {
    color: TEXT_COLOR.secondary,
    fontFamily: FONT.body,
    fontSize: 13,
    lineHeight: 19,
    marginTop: 4,
  },
  spamBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 13,
    borderRadius: RADIUS.md,
    backgroundColor: 'rgba(251, 191, 36, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.35)',
  },
  spamTitle: {
    color: '#FDE68A',
    fontFamily: FONT.bodySemiBold,
    fontSize: 13,
  },
  spamBody: {
    color: TEXT_COLOR.secondary,
    fontFamily: FONT.body,
    fontSize: 12,
    lineHeight: 17,
  },
  errorBox: {
    padding: 11,
    borderRadius: RADIUS.md,
    backgroundColor: 'rgba(229, 9, 20, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(229, 9, 20, 0.4)',
  },
  errorText: {
    color: '#FCA5A5',
    fontFamily: FONT.body,
    fontSize: 12,
    lineHeight: 17,
  },
  statusOkText: {
    color: '#86EFAC',
    fontFamily: FONT.bodyMedium,
    fontSize: 12,
  },
  actions: {
    gap: 10,
  },
  dangerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    borderRadius: RADIUS.md,
    backgroundColor: BRAND_COLOR.primary,
  },
  dangerBtnText: {
    color: '#FFFFFF',
    fontFamily: FONT.bodySemiBold,
    fontSize: 14,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: RADIUS.md,
    backgroundColor: SURFACE.mid,
    borderWidth: 1,
    borderColor: BORDER_COLOR.subtle,
  },
  secondaryBtnText: {
    color: TEXT_COLOR.primary,
    fontFamily: FONT.bodyMedium,
    fontSize: 13,
  },
  ghostBtn: {
    alignItems: 'center',
    paddingVertical: 10,
  },
  ghostBtnText: {
    color: TEXT_COLOR.tertiary,
    fontFamily: FONT.body,
    fontSize: 12,
  },
  btnDisabled: {
    opacity: 0.48,
  },
});
