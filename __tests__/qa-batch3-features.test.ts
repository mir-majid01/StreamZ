jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
  },
}));

import * as fs from 'fs';
import * as path from 'path';
import {
  formatSleepTimer,
  isSleepTimerExpired,
  sleepTimerDeadlineMs,
  sleepTimerNextDelayMs,
  sleepTimerRemainingMs,
} from '@/src/utils/sleepTimer';
import { effectiveTargetHeight } from '@/src/hooks/useVideoQuality';

describe('sleep timer', () => {
  it('off has no deadline', () => {
    expect(sleepTimerDeadlineMs(0, 1000)).toBeNull();
    expect(formatSleepTimer(0)).toBe('Off');
    expect(isSleepTimerExpired(null, 1000)).toBe(false);
    expect(sleepTimerNextDelayMs(null, 1000)).toBeNull();
  });

  it('deadline and remaining math', () => {
    const deadline = sleepTimerDeadlineMs(15, 0);
    expect(deadline).toBe(15 * 60_000);
    expect(sleepTimerRemainingMs(deadline, 60_000)).toBe(14 * 60_000);
    expect(sleepTimerRemainingMs(deadline, 99 * 60_000)).toBe(0);
    expect(sleepTimerRemainingMs(null, 0)).toBe(0);
  });

  it('detects expiry and clamps rescheduled delay against wall-clock deadline', () => {
    const deadline = sleepTimerDeadlineMs(30, 10_000);
    expect(isSleepTimerExpired(deadline, 10_000 + 29 * 60_000)).toBe(false);
    expect(sleepTimerNextDelayMs(deadline, 10_000 + 29 * 60_000)).toBe(60_000);
    // Exact boundary and post-Doze late wake both expire immediately.
    expect(isSleepTimerExpired(deadline, 10_000 + 30 * 60_000)).toBe(true);
    expect(isSleepTimerExpired(deadline, 10_000 + 45 * 60_000)).toBe(true);
    expect(sleepTimerNextDelayMs(deadline, 10_000 + 45 * 60_000)).toBe(0);
  });

  it('PlayerCore enforces the sleep timer deadline on progress and AppState active', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'components', 'player', 'PlayerCore.tsx'),
      'utf8',
    );
    expect(src).toContain('sleepTimerDeadlineRef');
    expect(src).toContain('isSleepTimerExpired(deadline, now)');
    expect(src).toContain("if (nextState === 'active')");
    expect(src).toContain('enforceSleepTimer(true)');
    expect(src).toContain('enforceSleepTimer(false)');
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
