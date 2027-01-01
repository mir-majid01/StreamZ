import AsyncStorage from '@react-native-async-storage/async-storage';

export const AI_DAILY_REQUEST_LIMIT = 40;
export const AI_MINUTE_REQUEST_LIMIT = 6;

const AI_QUOTA_STORAGE_PREFIX = 'streamz.aiQuota.v1.';
const MINUTE_WINDOW_MS = 60_000;
const CLOCK_SKEW_TOLERANCE_MS = 60_000;

export interface AiQuotaStatus {
  dailyUsed: number;
  dailyLimit: number;
  dailyRemaining: number;
  minuteUsed: number;
  minuteLimit: number;
  minuteRemaining: number;
  dayKey: string;
}

export interface AiQuotaCheckResult {
  allowed: boolean;
  code?: 'DAILY_CAP' | 'MINUTE_CAP';
  message?: string;
  retryAfterSec?: number;
  status: AiQuotaStatus;
}

interface StoredQuotaState {
  dayKey: string;
  dailyCount: number;
  recentTimestamps: number[];
  lastRequestAt: number;
}

const utcDayKey = (nowMs: number): string => new Date(nowMs).toISOString().slice(0, 10);

const quotaStorageKey = (uid?: string | null): string =>
  `${AI_QUOTA_STORAGE_PREFIX}${(uid || 'anon').replace(/[^A-Za-z0-9_.-]/g, '') || 'anon'}`;

const normalizeStoredQuota = (raw: string | null, nowMs: number): StoredQuotaState => {
  const dayKey = utcDayKey(nowMs);
  if (!raw) {
    return { dayKey, dailyCount: 0, recentTimestamps: [], lastRequestAt: 0 };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredQuotaState>;
    const validRecent = Array.isArray(parsed.recentTimestamps)
      ? parsed.recentTimestamps.filter(
          (ts): ts is number =>
            typeof ts === 'number' &&
            Number.isFinite(ts) &&
            ts <= nowMs + CLOCK_SKEW_TOLERANCE_MS &&
            nowMs - ts < MINUTE_WINDOW_MS,
        )
      : [];
    const sameDay = parsed.dayKey === dayKey;
    const dailyCount =
      sameDay &&
      typeof parsed.dailyCount === 'number' &&
      Number.isFinite(parsed.dailyCount) &&
      parsed.dailyCount >= 0
        ? Math.floor(parsed.dailyCount)
        : 0;
    const lastRequestAt =
      typeof parsed.lastRequestAt === 'number' &&
      Number.isFinite(parsed.lastRequestAt) &&
      parsed.lastRequestAt <= nowMs + CLOCK_SKEW_TOLERANCE_MS
        ? parsed.lastRequestAt
        : 0;
    return { dayKey, dailyCount, recentTimestamps: validRecent, lastRequestAt };
  } catch {
    return { dayKey, dailyCount: 0, recentTimestamps: [], lastRequestAt: 0 };
  }
};

const toQuotaStatus = (state: StoredQuotaState): AiQuotaStatus => ({
  dailyUsed: state.dailyCount,
  dailyLimit: AI_DAILY_REQUEST_LIMIT,
  dailyRemaining: Math.max(0, AI_DAILY_REQUEST_LIMIT - state.dailyCount),
  minuteUsed: state.recentTimestamps.length,
  minuteLimit: AI_MINUTE_REQUEST_LIMIT,
  minuteRemaining: Math.max(0, AI_MINUTE_REQUEST_LIMIT - state.recentTimestamps.length),
  dayKey: state.dayKey,
});

let quotaQueue: Promise<unknown> = Promise.resolve();

const enqueueQuotaOp = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = quotaQueue.then(fn, fn);
  quotaQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
};

export async function getAiQuotaStatus(
  uid?: string | null,
  nowMs = Date.now(),
): Promise<AiQuotaStatus> {
  const key = quotaStorageKey(uid);
  const raw = await AsyncStorage.getItem(key).catch(() => null);
  return toQuotaStatus(normalizeStoredQuota(raw, nowMs));
}

export async function checkAndConsumeAiQuota(
  uid?: string | null,
  nowMs = Date.now(),
): Promise<AiQuotaCheckResult> {
  return enqueueQuotaOp(async () => {
    const key = quotaStorageKey(uid);
    const raw = await AsyncStorage.getItem(key).catch(() => null);
    const state = normalizeStoredQuota(raw, nowMs);

    if (state.dailyCount >= AI_DAILY_REQUEST_LIMIT) {
      return {
        allowed: false,
        code: 'DAILY_CAP',
        message: `Daily AI limit reached (${AI_DAILY_REQUEST_LIMIT} requests/day). Resets at 00:00 UTC.`,
        status: toQuotaStatus(state),
      };
    }

    if (state.recentTimestamps.length >= AI_MINUTE_REQUEST_LIMIT) {
      const oldest = Math.min(...state.recentTimestamps);
      const retryAfterSec = Math.max(1, Math.ceil((MINUTE_WINDOW_MS - (nowMs - oldest)) / 1000));
      return {
        allowed: false,
        code: 'MINUTE_CAP',
        message: `Too many requests in a minute (${AI_MINUTE_REQUEST_LIMIT}/min). Please wait ${retryAfterSec}s.`,
        retryAfterSec,
        status: toQuotaStatus(state),
      };
    }

    const updated: StoredQuotaState = {
      dayKey: state.dayKey,
      dailyCount: state.dailyCount + 1,
      recentTimestamps: [...state.recentTimestamps, nowMs],
      lastRequestAt: nowMs,
    };
    await AsyncStorage.setItem(key, JSON.stringify(updated)).catch(() => undefined);
    return { allowed: true, status: toQuotaStatus(updated) };
  });
}

export function resetAiQuotaForTest(): void {
  quotaQueue = Promise.resolve();
}
