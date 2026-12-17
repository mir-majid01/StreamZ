/**
 * The "join our Telegram" prompt.
 *
 * Product decision (2026-12-17): the prompt appears every time the app is
 * opened, and the cross button dismisses it **for the rest of that calendar
 * day** rather than forever. Keeping the rule here — pure, keyed on a local
 * calendar day, no React — means the once-per-day behaviour is testable
 * without mounting the app, and the same key can be reused if the prompt is
 * ever extended (for example to a "don't show again" option).
 */

/** Local-calendar-day key, e.g. `2026-12-17`. Not UTC: a prompt dismissed at
 *  23:30 local must not reappear at 00:30 UTC the same evening. */
export const telegramPromptDayKey = (date: Date): string => {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/**
 * True when the prompt should be shown: it has never been dismissed, or it was
 * last dismissed on a different calendar day than `now`.
 *
 * A malformed stored value is treated as "never dismissed" so a corrupted or
 * hand-edited entry can never permanently silence the prompt.
 */
export const shouldShowTelegramPrompt = (
  dismissedDayKey: string | null | undefined,
  now: Date,
): boolean => {
  if (!dismissedDayKey) return true;
  return dismissedDayKey !== telegramPromptDayKey(now);
};

/** Storage key for the dismissal day. Namespaced so it cannot collide with
 *  the release-policy cache or the saved-key store. */
export const TELEGRAM_PROMPT_DISMISS_KEY = 'streamz.telegramPrompt.dismissedDay';