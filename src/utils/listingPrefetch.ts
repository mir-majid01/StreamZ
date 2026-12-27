/**
 * Detail-dwell listing prefetch + the shared candidate-listing cache.
 *
 * The listing call is the first expensive hop of playback (wave 1
 * cannot race until candidates exist). When the user dwells on a
 * detail screen, listing speculatively overlaps that hop with reading
 * time, so Play goes straight to ranking/probing. Deliberately
 * listing-only: speculative extraction/probing would hammer providers
 * for titles never played and signed URLs would rot before use.
 *
 * The cache itself is the existing `ResolvedSourceCache` (90s TTL,
 * candidates only, invalidate-on-failure in PlayerScreen); it lives
 * here so DetailScreen can populate what PlayerScreen reads.
 */
import type { StreamflixSource } from '@/src/services/StreamflixService';
import { ResolvedSourceCache } from '@/src/utils/resolvedSourceCache';

/** Shared across Player mounts (and Detail prefetch); see cache docs. */
export const sharedListingCache = new ResolvedSourceCache<StreamflixSource[]>();

/** Dwell before speculative listing starts (research: 0.8–1.5s). */
export const DETAIL_DWELL_PREFETCH_MS = 1_200;

const inFlight = new Map<string, Promise<StreamflixSource[] | null>>();

/**
 * List `key` once and cache a non-empty result. Coalesces concurrent
 * calls for the same key (dwell effect re-runs, season flips back);
 * a fresh cached listing is returned without listing again. Failures
 * and empty listings cache nothing and resolve null — prefetch must
 * never surface an error or poison the cache PlayerScreen replays.
 */
export function prefetchListing(
  key: string,
  list: (signal: AbortSignal) => Promise<StreamflixSource[]>,
  signal?: AbortSignal,
): Promise<StreamflixSource[] | null> {
  const cached = sharedListingCache.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal?.aborted) return Promise.resolve(null);
  signal?.addEventListener('abort', onAbort, { once: true });
  const promise = (async (): Promise<StreamflixSource[] | null> => {
    try {
      const listed = await list(controller.signal);
      if (!listed.length || controller.signal.aborted) return null;
      sharedListingCache.set(key, listed.slice());
      return listed;
    } catch {
      return null;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, promise);
  return promise;
}

/** Test hook: forget in-flight prefetches (cache has its own clear). */
export function resetListingPrefetchForTests(): void {
  inFlight.clear();
}
