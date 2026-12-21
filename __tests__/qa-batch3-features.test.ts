jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
  },
}));

import {
  formatSleepTimer,
  sleepTimerDeadlineMs,
  sleepTimerRemainingMs,
} from '@/src/utils/sleepTimer';
import { effectiveTargetHeight } from '@/src/hooks/useVideoQuality';

describe('sleep timer', () => {
  it('off has no deadline', () => {
    expect(sleepTimerDeadlineMs(0, 1000)).toBeNull();
    expect(formatSleepTimer(0)).toBe('Off');
  });

  it('deadline and remaining math', () => {
    const deadline = sleepTimerDeadlineMs(15, 0);
    expect(deadline).toBe(15 * 60_000);
    expect(sleepTimerRemainingMs(deadline, 60_000)).toBe(14 * 60_000);
    expect(sleepTimerRemainingMs(deadline, 99 * 60_000)).toBe(0);
    expect(sleepTimerRemainingMs(null, 0)).toBe(0);
  });
});

describe('data saver quality cap', () => {
  it('caps auto and high tiers at 480p', () => {
    expect(effectiveTargetHeight('auto', true)).toBe(480);
    expect(effectiveTargetHeight('1080p', true)).toBe(480);
    expect(effectiveTargetHeight('360p', true)).toBe(360);
  });

  it('off preserves preference', () => {
    expect(effectiveTargetHeight('auto', false)).toBeNull();
    expect(effectiveTargetHeight('720p', false)).toBe(720);
  });
});
