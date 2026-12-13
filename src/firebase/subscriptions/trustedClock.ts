import { getMonotonicUptimeMs } from '@/src/utils/apkIntegrity';

/** Clock rollback tolerance before network/monotonic time takes over (5 minutes). */
export const CLOCK_SKEW_TOLERANCE_MS = 5 * 60_000;

export interface MonotonicClockAnchor {
  wallMs: number;
  monotonicMs: number;
}

let sessionAnchor: MonotonicClockAnchor | null = null;
let lastNetworkTimeAt = 0;
let lastNetworkWallMs: number | null = null;

const TIME_ENDPOINTS = [
  'https://clients3.google.com/generate_204',
  'https://firestore.googleapis.com/',
] as const;

export const parseHttpDateHeader = (raw: string | null | undefined): number | null => {
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) && parsed > 1_500_000_000_000 ? parsed : null;
};

/**
 * Resolve the highest trustworthy current wall-clock time.
 *
 * If the user rolled their device clock backwards past `CLOCK_SKEW_TOLERANCE_MS`
 * relative to either a verified HTTPS response `Date` header or the process
 * monotonic clock (`SystemClock.elapsedRealtime()`), expiry checks use the
 * non-rolled-back clock instead.
 */
export const resolveTrustedNowMs = (
  deviceNowMs: number,
  networkNowMs: number | null,
  anchor: MonotonicClockAnchor | null,
  monotonicNowMs: number | null,
): number => {
  let candidate = deviceNowMs;

  if (
    anchor &&
    monotonicNowMs !== null &&
    monotonicNowMs >= anchor.monotonicMs
  ) {
    const monotonicEstimatedWall =
      anchor.wallMs + (monotonicNowMs - anchor.monotonicMs);
    if (monotonicEstimatedWall - deviceNowMs > CLOCK_SKEW_TOLERANCE_MS) {
      candidate = Math.max(candidate, monotonicEstimatedWall);
    }
  }

  if (
    networkNowMs !== null &&
    networkNowMs - deviceNowMs > CLOCK_SKEW_TOLERANCE_MS
  ) {
    candidate = Math.max(candidate, networkNowMs);
  }

  return candidate;
};

const safeMonotonicMs = (): number | null =>
  typeof getMonotonicUptimeMs === 'function' ? getMonotonicUptimeMs() : null;

export const recordClockAnchor = (
  wallMs: number,
  monotonicMs: number | null = safeMonotonicMs(),
): void => {
  if (monotonicMs === null || !Number.isFinite(wallMs) || wallMs <= 0) return;
  if (
    !sessionAnchor ||
    monotonicMs < sessionAnchor.monotonicMs ||
    wallMs >
      sessionAnchor.wallMs + (monotonicMs - sessionAnchor.monotonicMs)
  ) {
    sessionAnchor = { wallMs, monotonicMs };
  }
};

export const fetchNetworkTimeMs = async (timeoutMs = 2500): Promise<number | null> => {
  const nowMonotonic = safeMonotonicMs();
  if (
    lastNetworkWallMs !== null &&
    Date.now() - lastNetworkTimeAt < 60_000 &&
    nowMonotonic !== null &&
    sessionAnchor
  ) {
    return resolveTrustedNowMs(Date.now(), lastNetworkWallMs, sessionAnchor, nowMonotonic);
  }
  if (typeof fetch !== 'function') return null;
  if (
    typeof process !== 'undefined' &&
    process.env?.JEST_WORKER_ID &&
    !(fetch as unknown as { mock?: unknown }).mock
  ) {
    return null;
  }

  for (const url of TIME_ENDPOINTS) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, {
        method: 'HEAD',
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      });
      const dateMs = parseHttpDateHeader(res.headers?.get?.('date'));
      if (dateMs !== null) {
        lastNetworkWallMs = dateMs;
        lastNetworkTimeAt = Date.now();
        recordClockAnchor(dateMs, safeMonotonicMs());
        return dateMs;
      }
    } catch {
      // Try next endpoint cleanly without failing validation on offline paths.
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return null;
};

export const trustedNowMs = async (): Promise<number> => {
  const deviceNow = Date.now();
  const mono = safeMonotonicMs();
  const netMs = await fetchNetworkTimeMs();
  const resolved = resolveTrustedNowMs(deviceNow, netMs, sessionAnchor, mono);
  recordClockAnchor(resolved, mono);
  return resolved;
};

export const trustedNowSyncMs = (): number => {
  const deviceNow = Date.now();
  const mono = safeMonotonicMs();
  return resolveTrustedNowMs(deviceNow, null, sessionAnchor, mono);
};

export const resetTrustedClockForTests = (): void => {
  sessionAnchor = null;
  lastNetworkTimeAt = 0;
  lastNetworkWallMs = null;
};
