import AsyncStorage from '@react-native-async-storage/async-storage';
import type { MediaItem } from '@/src/types';

export const REOPEN_RESUME_KEY = 'streamz.reopenResume.v1';
export const REOPEN_RESUME_MAX_AGE_MS = 7 * 24 * 3_600_000;
export const REOPEN_RESUME_MIN_SECONDS = 10;
export const REOPEN_RESUME_FINISHED_RATIO = 0.95;

export interface ReopenResumeRecord {
  item: MediaItem;
  position: number;
  duration: number;
  season?: number;
  episode?: number;
  subtitle?: string;
  updatedAt: number;
}

let consumedThisLaunch = false;

export const formatPlaybackTime = (totalSeconds: number): string => {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = sec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
};

export const shouldOfferReopenResume = (
  record: ReopenResumeRecord | null | undefined,
  nowMs: number = Date.now(),
): record is ReopenResumeRecord => {
  if (!record || !record.item || !Number.isFinite(record.position)) return false;
  if (record.position < REOPEN_RESUME_MIN_SECONDS) return false;
  if (
    record.duration > 0 &&
    record.position / record.duration > REOPEN_RESUME_FINISHED_RATIO
  ) {
    return false;
  }
  if (!Number.isFinite(record.updatedAt)) return false;
  if (nowMs - record.updatedAt > REOPEN_RESUME_MAX_AGE_MS || record.updatedAt > nowMs + 60_000) {
    return false;
  }
  return true;
};

export const saveReopenResume = async (
  record: Omit<ReopenResumeRecord, 'updatedAt'> & { updatedAt?: number },
): Promise<void> => {
  const payload: ReopenResumeRecord = {
    ...record,
    updatedAt: record.updatedAt ?? Date.now(),
  };
  if (!shouldOfferReopenResume(payload, payload.updatedAt)) return;
  try {
    await AsyncStorage.setItem(REOPEN_RESUME_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage errors */
  }
};

export const clearReopenResume = async (): Promise<void> => {
  try {
    await AsyncStorage.removeItem(REOPEN_RESUME_KEY);
  } catch {
    /* ignore */
  }
};

/**
 * Consume the interrupted-playback resume checkpoint once per app launch.
 */
export const consumeReopenResume = async (
  nowMs: number = Date.now(),
): Promise<ReopenResumeRecord | null> => {
  if (consumedThisLaunch) return null;
  consumedThisLaunch = true;
  try {
    const raw = await AsyncStorage.getItem(REOPEN_RESUME_KEY);
    if (!raw) return null;
    await AsyncStorage.removeItem(REOPEN_RESUME_KEY);
    const parsed = JSON.parse(raw) as ReopenResumeRecord;
    return shouldOfferReopenResume(parsed, nowMs) ? parsed : null;
  } catch {
    return null;
  }
};

export const resetReopenSessionForTests = (): void => {
  consumedThisLaunch = false;
};
