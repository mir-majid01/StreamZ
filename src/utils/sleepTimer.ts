/** Sleep-timer options in minutes; 0 means off. Session-only by design. */
export const SLEEP_TIMER_OPTIONS_MINUTES = [0, 15, 30, 45, 60] as const;

export type SleepTimerMinutes = (typeof SLEEP_TIMER_OPTIONS_MINUTES)[number];

export const sleepTimerDeadlineMs = (
  minutes: number,
  nowMs: number,
): number | null => (minutes > 0 ? nowMs + minutes * 60_000 : null);

export const sleepTimerRemainingMs = (
  deadlineMs: number | null,
  nowMs: number,
): number => (deadlineMs == null ? 0 : Math.max(0, deadlineMs - nowMs));

export const isSleepTimerExpired = (
  deadlineMs: number | null,
  nowMs: number,
): boolean => deadlineMs != null && nowMs >= deadlineMs;

export const sleepTimerNextDelayMs = (
  deadlineMs: number | null,
  nowMs: number,
): number | null =>
  deadlineMs == null ? null : Math.max(0, deadlineMs - nowMs);

export const formatSleepTimer = (minutes: number): string =>
  minutes <= 0 ? 'Off' : `${minutes} min`;
