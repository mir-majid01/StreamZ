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

/**
 * Batch 12A (QA116): six full-screen hidden WebViews raced at once and
 * ALL died `scrape-error` in the same instant (+23.2s = hedge start
 * + the flat 16s Smart Play cap), Rive alone in the next wave at +39s.
 * Identical death times = the cap, not six independent upstream
 * failures: the cap overrode every server's declared 20–45s budget,
 * the timer ran from mount (DNS/TLS/Cloudflare challenge/nested-iframe
 * promotion reload all inside it), and six concurrent embed pages —
 * each running a 500ms auto-click DOM scan, MutationObserver and
 * harvest/mute intervals — starved each other on a mid-range phone.
 *
 * Fix shape: at most {@link WEBVIEW_RACE_CONCURRENCY} scrapers live at
 * once, initial mounts staggered, the rest queued and promoted the
 * moment a slot frees (early HTTP/no-progress failures promote
 * immediately instead of holding a wave barrier), per-site budget
 * honoring the declared timeout within a Smart Play clamp, and a
 * structured failure reason per site so the next QA log distinguishes
 * timeout / no-match / http-error / js-error instead of one opaque
 * `webview-scrape-error`.
 */
export const WEBVIEW_RACE_CONCURRENCY = 3;
/** Delay between initial scraper mounts (thundering-herd guard). */
export const WEBVIEW_STAGGER_MS = 1_200;
/** Max candidates queued per race; failover races any remainder. */
export const WEBVIEW_RACE_QUEUE_MAX = 7;
/**
 * Do not start a fresh scraper this late in the resolution chain —
 * it cannot finish inside the 45s total deadline, and starting it
 * only delays the no-source settle. Queued servers past the gate are
 * marked terminal (`deadline`) so exhaustion still fires.
 */
export const WEBVIEW_PROMOTION_DEADLINE_MS = 40_000;

/**
 * Per-site Smart Play scrape budget (seconds). Honors the server's
 * declared `scraperTimeoutSeconds` (VidLink/ScreenScape/Rive 45,
 * VidFast/CineSrc 30, VixSrc/VidSrcCC 20) clamped to [18, 22] instead
 * of the old flat 16 that ignored the declaration entirely. `0`
 * (wait indefinitely, captcha servers) stays `0`.
 */
export function scrapeBudgetSeconds(
  declaredSeconds: number | null | undefined,
): number {
  if (declaredSeconds === 0) return 0;
  const declared =
    declaredSeconds != null && Number.isFinite(declaredSeconds)
      ? declaredSeconds
      : 30;
  return Math.min(22, Math.max(18, Math.round(declared)));
}

/**
 * Early no-progress deadline (ms): if neither the injected hook nor
 * page load has been seen by then, the embed is black-holed (e.g.
 * VidSrcCC's origin 522 after ~20s) and holding the slot only delays
 * the queued servers. A Cloudflare challenge still installs the hook
 * immediately, so challenged-but-alive pages are not cut.
 */
export function scrapeNoProgressMs(budgetSeconds: number): number {
  if (budgetSeconds <= 0) return 0;
  return Math.min(12_000, Math.max(8_000, budgetSeconds * 450));
}

export type ScrapeFailureReason =
  | 'timeout'
  | 'no-match'
  | 'http-error'
  | 'js-error'
  | 'load-error'
  | 'redirect-home'
  | 'deadline';

export interface ScrapeFailure {
  reason: ScrapeFailureReason;
  /** Main-frame HTTP status when one was observed, else null. */
  httpStatus: number | null;
  /** Page finished loading (loadEnd) before giving up. */
  loadEnded: boolean;
  /** Injected hook reported in (page JS ran our script). */
  hookSeen: boolean;
  /** Page JS errors observed (count only, messages never recorded). */
  jsErrorCount: number;
  elapsedMs: number;
}

/**
 * Classify a scrape that reached its budget with no stream:
 * loaded + hooked but nothing matched = `no-match` (site up, title
 * absent or extractor blind); never loaded = `timeout`; JS errors
 * with no load = `js-error`. HTTP/load errors fail fast in the
 * scraper and never reach this classifier.
 */
export function classifyScrapeTimeout(input: {
  loadEnded: boolean;
  hookSeen: boolean;
  jsErrorCount: number;
}): ScrapeFailureReason {
  if (input.loadEnded) return 'no-match';
  if (input.jsErrorCount > 0 && !input.hookSeen) return 'js-error';
  return 'timeout';
}

/**
 * Main-frame HTTP statuses that fail a scrape immediately. 403/429
 * are excluded: Cloudflare serves its JS challenge as a 403 document
 * that reloads to 200 once solved (ScreenScape/VixSrc/Rive all 403
 * to a plain fetch), so failing fast on 403 would kill exactly the
 * sites the WebView exists to get through. 404/410 (CineSrc TV
 * embeds) and 5xx (VidSrcCC 522) are terminal answers.
 */
export function isTerminalHttpStatus(status: number): boolean {
  return status >= 400 && status !== 403 && status !== 429;
}

/** Redacted one-line detail for diagnostics — codes/counts only, never URLs. */
export function formatScrapeFailureDetail(f: ScrapeFailure): string {
  return [
    `reason=${f.reason}`,
    f.httpStatus != null ? `http=${f.httpStatus}` : null,
    `loadEnd=${f.loadEnded ? 1 : 0}`,
    `hook=${f.hookSeen ? 1 : 0}`,
    f.jsErrorCount > 0 ? `jsErr=${f.jsErrorCount}` : null,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Next queued server to activate: first in queue order that is not
 * terminal and not already active, while a concurrency slot is free.
 * Returns null when the window is full or the queue is drained.
 */
export function nextQueuedWebviewId(
  queueIds: readonly string[],
  activeIds: ReadonlySet<string>,
  terminalIds: ReadonlySet<string>,
  concurrency: number = WEBVIEW_RACE_CONCURRENCY,
): string | null {
  if (activeIds.size >= concurrency) return null;
  return (
    queueIds.find((id) => !activeIds.has(id) && !terminalIds.has(id)) ?? null
  );
}

/** Whether a queued scraper may still start (see promotion deadline). */
export function canPromoteWebview(chainElapsedMs: number | null): boolean {
  return chainElapsedMs == null || chainElapsedMs < WEBVIEW_PROMOTION_DEADLINE_MS;
}
