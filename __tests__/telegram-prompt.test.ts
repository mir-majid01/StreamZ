/**
 * The "join our Telegram" prompt.
 *
 * Product decision: it appears every time the app is opened, and its cross
 * button dismisses it for the rest of that calendar day. The once-per-day rule
 * lives in `src/utils/telegramPrompt.ts` as pure date logic so it can be
 * tested without mounting the app; these tests pin that rule and the wiring
 * that makes the prompt dismissible at all.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import {
  TELEGRAM_PROMPT_DISMISS_KEY,
  shouldShowTelegramPrompt,
  telegramPromptDayKey,
} from '@/src/utils/telegramPrompt';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('telegramPromptDayKey', () => {
  it('formats a local calendar day, zero-padded', () => {
    expect(telegramPromptDayKey(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(telegramPromptDayKey(new Date(2026, 11, 17))).toBe('2026-12-17');
  });

  it('is a local day, not UTC — a late-evening dismissal must not flip early', () => {
    // 23:30 local on 17 Dec. In a timezone ahead of UTC this is already the
    // 18th in UTC; keying on UTC would make the prompt reappear the same
    // evening it was dismissed.
    const lateEvening = new Date(2026, 11, 17, 23, 30);
    expect(telegramPromptDayKey(lateEvening)).toBe('2026-12-17');
    expect(shouldShowTelegramPrompt('2026-12-17', lateEvening)).toBe(false);
  });
});

describe('shouldShowTelegramPrompt', () => {
  it('shows when the prompt has never been dismissed', () => {
    expect(shouldShowTelegramPrompt(null, new Date(2026, 11, 17))).toBe(true);
    expect(shouldShowTelegramPrompt(undefined, new Date(2026, 11, 17))).toBe(true);
    expect(shouldShowTelegramPrompt('', new Date(2026, 11, 17))).toBe(true);
  });

  it('stays hidden for the rest of the day it was dismissed', () => {
    const now = new Date(2026, 11, 17, 9, 0);
    expect(shouldShowTelegramPrompt('2026-12-17', now)).toBe(false);
    // Later the same day, still hidden.
    expect(shouldShowTelegramPrompt('2026-12-17', new Date(2026, 11, 17, 23, 59))).toBe(false);
  });

  it('shows again the next calendar day', () => {
    expect(shouldShowTelegramPrompt('2026-12-17', new Date(2026, 11, 18))).toBe(true);
    // And the day after that.
    expect(shouldShowTelegramPrompt('2026-12-17', new Date(2026, 11, 19, 8))).toBe(true);
  });

  it('shows again after a month or year boundary', () => {
    expect(shouldShowTelegramPrompt('2026-12-31', new Date(2027, 0, 1))).toBe(true);
    expect(shouldShowTelegramPrompt('2026-01-31', new Date(2026, 1, 1))).toBe(true);
  });

  it('treats a malformed stored value as "never dismissed" rather than silencing forever', () => {
    // A corrupted or hand-edited entry must not permanently suppress the prompt.
    expect(shouldShowTelegramPrompt('not-a-date', new Date(2026, 11, 17))).toBe(true);
    expect(shouldShowTelegramPrompt('2026-13-45', new Date(2026, 11, 17))).toBe(true);
  });
});

describe('the prompt is dismissible', () => {
  const component = read('src/components/TelegramJoinPrompt.tsx');
  const hook = read('src/hooks/useTelegramPrompt.ts');
  const home = read('src/screens/HomeScreen.tsx');

  it('renders a close affordance, not just an action', () => {
    // The cross button is the requirement; assert it is actually rendered and
    // labelled so a screen reader or D-pad user can reach it.
    expect(component).toContain('accessibilityLabel="Close"');
    expect(component).toMatch(/onDismiss/);
  });

  it('is not mounted while hidden, so no Modal host is kept alive', () => {
    expect(component).toMatch(/if\s*\(!visible\)\s*return null/);
  });

  it('stores the dismissal as a day key, so it returns the next day', () => {
    expect(hook).toContain('TELEGRAM_PROMPT_DISMISS_KEY');
    expect(hook).toContain('telegramPromptDayKey');
    // ...and re-evaluates when the app comes back to the foreground.
    expect(hook).toMatch(/AppState\.addEventListener/);
  });

  it('is wired into Home so it appears on launch', () => {
    expect(home).toContain('useTelegramPrompt');
    expect(home).toContain('<TelegramJoinPrompt');
    expect(home).toMatch(/onDismiss=\{telegramPrompt\.dismiss\}/);
  });

  it('uses a namespaced storage key that cannot collide with other stores', () => {
    expect(TELEGRAM_PROMPT_DISMISS_KEY).toContain('streamz.');
    expect(TELEGRAM_PROMPT_DISMISS_KEY).toContain('telegram');
  });

  it('promotes the announcements channel, not the support profile', () => {
    // The launch prompt is for the public channel; `supportTelegramUrl` stays
    // the support contact used by the blocked/support screens.
    const brand = read('src/config/brand.ts');
    expect(brand).toContain("telegramChannelUrl: 'https://t.me/StreamZorg'");
    expect(hook).toContain('BRAND.telegramChannelUrl');
  });
});