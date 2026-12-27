/**
 * Download retry policy (Batch 5).
 *
 * Segment retries previously waited a flat 300/600ms, which hammers a host
 * that just failed and rarely outlasts a transient network blip. This pure
 * helper centralises the policy: exponential backoff with jitter, capped,
 * and a classifier so terminal failures (encryption, missing segments,
 * error documents) are never retried as if they were network weather.
 */

export const DOWNLOAD_RETRY_BASE_MS = 800;
export const DOWNLOAD_RETRY_MAX_MS = 30_000;

/**
 * Delay before retry `attempt` (1-based: the wait after the first failure
 * is attempt 1). Exponential: 800, 1600, 3200, ... capped at 30s, with
 * +/-25% jitter so parallel segment workers don't retry in lockstep.
 * `random` is injectable for tests.
 */
export function downloadRetryDelayMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt) || 1);
  const exponential = DOWNLOAD_RETRY_BASE_MS * 2 ** (safeAttempt - 1);
  const capped = Math.min(exponential, DOWNLOAD_RETRY_MAX_MS);
  const jitterFactor = 0.75 + Math.min(1, Math.max(0, random())) * 0.5;
  return Math.round(capped * jitterFactor);
}

const TERMINAL_PATTERNS: RegExp[] = [
  /encrypt/i,
  /no segments/i,
  /error page|error document/i,
  /unsupported|not supported/i,
  /invalid (url|playlist|manifest)/i,
  /\b(400|401|403|404|410)\b/,
];

const TRANSIENT_PATTERNS: RegExp[] = [
  /network|connection|connect|socket|dns/i,
  /timeout|timed out|aborted/i,
  /fetch failed/i,
  /\b(408|425|429|500|502|503|504)\b/,
  /temporarily|try again/i,
];

/**
 * True when a download failure looks transient (network, timeout, 429/5xx)
 * and a backoff retry could plausibly succeed. Terminal markers win over
 * transient ones: a 403 wrapped in a "network" message is still a 403.
 * Unknown errors are treated as transient — segment retries are bounded,
 * and giving up on a recoverable blip is the worse failure for downloads.
 */
export function isTransientDownloadError(
  error: unknown,
): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  if (!message) return true;
  if (TERMINAL_PATTERNS.some((pattern) => pattern.test(message))) {
    return false;
  }
  if (TRANSIENT_PATTERNS.some((pattern) => pattern.test(message))) {
    return true;
  }
  return true;
}
