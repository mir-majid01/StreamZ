import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Image,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Play, X } from 'lucide-react-native';
import { StreamZText, usePrefersReducedMotion } from '@/src/components/streamz';
import { TMDBService } from '@/src/services/TMDBService';
import { useSession } from '@/src/firebase/auth/SessionProvider';
import { getTitle } from '@/src/types';
import {
  consumeReopenResume,
  formatPlaybackTime,
  type ReopenResumeRecord,
} from '@/src/utils/reopenResume';
import { BORDER_COLOR, BRAND_COLOR, RADIUS, TEXT_COLOR } from '@/src/theme/tokens';
import type { RootStackParamList } from '@/src/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const AUTO_DISMISS_MS = 6500;

interface ReopenContinueToastProps {
  /** Distance from screen bottom (e.g. above the tab bar + safe area). */
  bottomOffset: number;
}

/**
 * Brief bottom resume banner shown once after reopening the app when playback
 * was interrupted before exiting cleanly. Auto-dismisses after a few seconds.
 */
export const ReopenContinueToast = ({ bottomOffset }: ReopenContinueToastProps) => {
  const { width } = useWindowDimensions();
  const navigation = useNavigation<Nav>();
  const reduced = usePrefersReducedMotion();
  const { decision } = useSession();

  const [record, setRecord] = useState<ReopenResumeRecord | null>(null);
  const [mounted, setMounted] = useState(false);

  const slideAnim = useRef(new Animated.Value(0)).current;
  const countdownAnim = useRef(new Animated.Value(1)).current;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismiss = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (reduced) {
      setMounted(false);
      setRecord(null);
      return;
    }
    Animated.timing(slideAnim, {
      toValue: 0,
      duration: 220,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: false,
    }).start(() => {
      setMounted(false);
      setRecord(null);
    });
  }, [reduced, slideAnim]);

  useEffect(() => {
    if (decision !== 'ready' && decision !== 'offlineCached') return;
    let cancelled = false;
    void consumeReopenResume().then((found) => {
      if (cancelled || !found) return;
      setRecord(found);
      setMounted(true);
    });
    return () => {
      cancelled = true;
    };
  }, [decision]);

  useEffect(() => {
    if (!mounted || !record) return;

    if (reduced) {
      slideAnim.setValue(1);
      countdownAnim.setValue(1);
    } else {
      slideAnim.setValue(0);
      countdownAnim.setValue(1);
      Animated.timing(slideAnim, {
        toValue: 1,
        duration: 280,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }).start();
      Animated.timing(countdownAnim, {
        toValue: 0,
        duration: AUTO_DISMISS_MS,
        easing: Easing.linear,
        useNativeDriver: false,
      }).start();
    }

    timerRef.current = setTimeout(() => {
      dismiss();
    }, AUTO_DISMISS_MS);

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [mounted, record, reduced, slideAnim, countdownAnim, dismiss]);

  if (!mounted || !record) return null;

  const title = getTitle(record.item);
  const posterUri = TMDBService.getImageUrl(record.item.poster_path, 'w185');
  const episodeTag =
    record.season != null && record.episode != null
      ? `S${record.season} E${record.episode} · `
      : '';
  const whereLabel = `${episodeTag}Left off at ${formatPlaybackTime(record.position)}`;
  const cardWidth = Math.min(width - 24, 460);

  const handleResume = () => {
    dismiss();
    navigation.navigate('Player', {
      item: record.item,
      title,
      season: record.season,
      episode: record.episode,
      subtitle:
        record.subtitle ??
        (record.season != null && record.episode != null
          ? `S${record.season} E${record.episode}`
          : undefined),
      resumeFrom: record.position,
    });
  };

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        styles.wrapper,
        {
          bottom: bottomOffset,
          opacity: slideAnim,
          transform: [
            {
              translateY: slideAnim.interpolate({
                inputRange: [0, 1],
                outputRange: [20, 0],
              }),
            },
          ],
        },
      ]}
    >
      <Pressable
        onPress={handleResume}
        style={[styles.card, { width: cardWidth }]}
        accessibilityRole="button"
        accessibilityLabel={`Continue watching ${title}`}
      >
        <View style={styles.row}>
          <View style={styles.posterWrap}>
            {posterUri ? (
              <Image
                source={{ uri: posterUri }}
                style={styles.poster}
                resizeMode="cover"
              />
            ) : null}
          </View>

          <View style={styles.meta}>
            <StreamZText variant="metadata" style={styles.kicker}>
              CONTINUE WATCHING
            </StreamZText>
            <StreamZText style={styles.title} numberOfLines={1}>
              {title}
            </StreamZText>
            <StreamZText variant="secondary" style={styles.subtitle} numberOfLines={1}>
              {whereLabel}
            </StreamZText>
          </View>

          <Pressable
            onPress={handleResume}
            hitSlop={6}
            style={styles.resumeBtn}
            accessibilityLabel="Resume playback"
          >
            <Play size={14} color="#FFFFFF" fill="#FFFFFF" />
            <StreamZText style={styles.resumeText}>Resume</StreamZText>
          </Pressable>

          <Pressable
            onPress={dismiss}
            hitSlop={10}
            style={styles.closeBtn}
            accessibilityLabel="Dismiss"
          >
            <X size={16} color={TEXT_COLOR.secondary} />
          </Pressable>
        </View>

        <View style={styles.track}>
          <Animated.View
            style={[
              styles.fill,
              {
                width: countdownAnim.interpolate({
                  inputRange: [0, 1],
                  outputRange: ['0%', '100%'],
                }),
              },
            ]}
          />
        </View>
      </Pressable>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 40,
  },
  card: {
    borderRadius: RADIUS.lg,
    backgroundColor: 'rgba(18, 20, 28, 0.96)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: BORDER_COLOR.strong,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.45,
    shadowRadius: 16,
    elevation: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 10,
  },
  posterWrap: {
    width: 36,
    height: 50,
    borderRadius: RADIUS.sm,
    backgroundColor: 'rgba(255,255,255,0.06)',
    overflow: 'hidden',
  },
  poster: {
    width: '100%',
    height: '100%',
  },
  meta: {
    flex: 1,
    minWidth: 0,
  },
  kicker: {
    fontSize: 9,
    letterSpacing: 1.4,
    color: BRAND_COLOR.primary,
  },
  title: {
    fontSize: 13.5,
    fontWeight: '700',
    color: TEXT_COLOR.primary,
    marginTop: 1,
  },
  subtitle: {
    fontSize: 11.5,
    color: TEXT_COLOR.secondary,
    marginTop: 1,
  },
  resumeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: BRAND_COLOR.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
  },
  resumeText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  closeBtn: {
    padding: 4,
  },
  track: {
    height: 2,
    width: '100%',
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  fill: {
    height: '100%',
    backgroundColor: BRAND_COLOR.primary,
  },
});
