/**
 * Pure policy for the WebView race / parallel hedge (Batch 11B, QA115).
 *
 * QA115 shape: Streamflix extractors burned ~13s dead, only then did the
 * WebView race start; its winner (ScreenScape -> cineflix.tech) mounted
 * UNPROBED at +21.8s and died `player-error io progressive` at +26.1s,
 * and failover restarted server selection from zero because every other
 * extracted candidate had been thrown away when the winner mounted.
 *
 * Three rules live here so PlayerScreen wiring stays mechanical:
 *
 *  1. Hedge: once the Streamflix listing is in, the WebView race starts
 *     in parallel after a short grace ({@link WEBVIEW_HEDGE_DELAY_MS})
 *     if no proven candidate has mounted yet — immediately when every
 *     listed extractor is circuit-broken for an anime/movie, because
 *     waiting only re-spends a known-dead extraction window. Losers are
 *     cancelled on a proven mount; a hedge cancelled by a REST mount
 *     does NOT burn its servers (they never got their chance, so a later
 *     failover may still race them).
 *  2. Probe gate: a WebView-extracted URL is probed before it mounts.
 *     `dead` never mounts while another candidate can still arrive;
 *     `uncertain`/`timeout` mounts (probe-dead can be a fingerprint
 *     rejection, and uncertain is not proof of death) but the race keeps
 *     collecting behind it, so an io error fails over to the NEXT
 *     extracted candidate instead of restarting server selection.
 *  3. Queue order: next candidate is best probe verdict first
 *     (ok > uncertain > timeout), extraction order within a verdict,
 *     skipping URLs that already failed in the player. Probe-dead
 *     candidates are a last resort only, mounted unverified when the
 *     race is exhausted and no untried server remains — the same
 *     false-dead courtesy the REST fallback already gets.
 */
import type { SourceContainer } from '@/src/utils/sourceFormat';

export const WEBVIEW_HEDGE_DELAY_MS = 2_500;

export type ExtractedProbeStatus = 'ok' | 'uncertain' | 'dead' | 'timeout';

export interface ExtractedCandidate {
  serverId: string;
  serverName: string;
  url: string;
  /** MIME the embed player declared (video.js `type`), when captured. */
  mimeType?: string | null;
  probeStatus: ExtractedProbeStatus;
  probeStage?: string | null;
  httpStatus?: number | null;
  contentType?: string | null;
  container?: SourceContainer | null;
  /** Playback headers for the mount (embed referer/origin/UA). */
  headers?: Record<string, string>;
  extractedAtMs: number;
}

/**
 * Whether every listed candidate is an extractor stub whose extractor is
 * circuit-broken (negative-cached) and no direct-URI candidate exists to
 * probe. An empty listing is not "circuit-broken" — it fails over at the
 * server level immediately through the existing path.
 */
export function extractorsCircuitBroken(
  candidates: readonly { uri?: string; extractor?: string }[],
  isUnavailable: (extractor: string) => boolean,
): boolean {
  if (candidates.length === 0) return false;
  return candidates.every(
    (c) => !c.uri && Boolean(c.extractor) && isUnavailable(c.extractor ?? ''),
  );
}

/**
 * Delay before the hedge race starts, measured from listing completion.
 * Circuit-broken extractors on an anime/movie start immediately (the
 * listing already told us extraction cannot succeed); everything else
 * gets the grace window so a healthy fast REST candidate still wins
 * without spawning six hidden WebViews on every play.
 */
export function webviewHedgeDelayMs(input: {
  circuitBroken: boolean;
  isAnime?: boolean;
  mediaType?: 'movie' | 'tv';
}): number {
  if (input.circuitBroken && (input.isAnime || input.mediaType === 'movie')) {
    return 0;
  }
  return WEBVIEW_HEDGE_DELAY_MS;
}

export type ExtractedMountDecision =
  | 'mount-proven'
  | 'mount-uncertain'
  | 'reject-dead'
  | 'queue';

export function decideExtractedMount(input: {
  probeStatus: ExtractedProbeStatus;
  /** A source is already mounted (collecting behind it / REST won). */
  alreadyMounted: boolean;
}): ExtractedMountDecision {
  if (input.alreadyMounted) return 'queue';
  if (input.probeStatus === 'ok') return 'mount-proven';
  if (input.probeStatus === 'dead') return 'reject-dead';
  return 'mount-uncertain';
}

const VERDICT_RANK: Record<ExtractedProbeStatus, number> = {
  ok: 0,
  uncertain: 1,
  timeout: 2,
  dead: 3,
};

/**
 * Next extracted candidate to mount after a failure. Never returns a
 * probe-dead candidate unless `allowDeadLastResort` — dead mounts only
 * when nothing else (race or untried server) can still arrive.
 */
export function selectNextExtractedCandidate(
  queue: readonly ExtractedCandidate[],
  failedUrls: ReadonlySet<string>,
  opts: { allowDeadLastResort?: boolean } = {},
): ExtractedCandidate | null {
  const eligible = queue
    .filter((c) => !failedUrls.has(c.url))
    .filter((c) => opts.allowDeadLastResort || c.probeStatus !== 'dead')
    .slice()
    .sort(
      (a, b) =>
        VERDICT_RANK[a.probeStatus] - VERDICT_RANK[b.probeStatus] ||
        a.extractedAtMs - b.extractedAtMs,
    );
  return eligible[0] ?? null;
}

/** Append to the queue, deduped by URL (first extraction wins). */
export function enqueueExtractedCandidate(
  queue: readonly ExtractedCandidate[],
  candidate: ExtractedCandidate,
): ExtractedCandidate[] {
  if (queue.some((c) => c.url === candidate.url)) return [...queue];
  return [...queue, candidate];
}
