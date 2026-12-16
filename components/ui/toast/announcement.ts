import { AccessibilityInfo } from 'react-native';

/**
 * Toast title announcements.
 *
 * Gluestack v5's `ToastTitle` (see `@gluestack-ui/core/toast/creator`) hands the
 * raw React children straight to `AccessibilityInfo.announceForAccessibility`.
 * That native method only accepts a string: passing an array or an element
 * makes Android throw
 *
 *   JavascriptException: Error: Exception in HostFunction: Expected argument 0
 *   of method "announceForAccessibility" to be a string, but got an object
 *
 * which is uncaught and kills the app (two such crashes are recorded on the
 * test device for release build 2.3.19). The app therefore renders its own
 * title wrapper and announces a plain string derived from the children.
 */

export type ToastAnnounce = (message: string) => void;

const isElementLike = (value: unknown): value is { props?: { children?: unknown } } =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  'props' in (value as Record<string, unknown>);

/**
 * Flattens toast children into a single announceable string.
 *
 * Strings and numbers are used as-is, arrays are joined with a space, and React
 * elements contribute their own children. Anything else (null, booleans,
 * objects) contributes nothing.
 */
export const toastAnnouncementText = (children: unknown): string => {
  if (typeof children === 'string') return children.trim();
  if (typeof children === 'number') return String(children);
  if (Array.isArray(children)) {
    return children
      .map((child) => toastAnnouncementText(child))
      .filter((part) => part.length > 0)
      .join(' ')
      .trim();
  }
  if (isElementLike(children)) {
    return toastAnnouncementText(children.props?.children);
  }
  return '';
};

/**
 * Announces a toast title. Returns whether the announcement was delivered.
 *
 * Never throws: an announcement failure must not take the app down with it.
 */
export const announceToastTitle = (
  children: unknown,
  announce: ToastAnnounce = (message) => AccessibilityInfo.announceForAccessibility(message),
): boolean => {
  const text = toastAnnouncementText(children);
  if (!text) return false;
  try {
    announce(text);
    return true;
  } catch {
    return false;
  }
};
