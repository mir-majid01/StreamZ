/**
 * A playback attempt has four genuinely different outcomes that the UI must not
 * conflate: the title is in the catalogue, hosts returned candidate streams, one
 * candidate yielded a URL, and the player actually started from that URL.
 * `deriveStage` collapses the screen's signals into the stage that is provably
 * true right now, so nothing is ever reported as playing on the strength of a
 * returned URL alone.
 */
export type SourceStage =
  | 'checking'
  | 'available'
  | 'resolving'
  | 'starting'
  | 'playing'
  | 'failed';

/**
 * Why the most recent attempt gave up. Kept apart from the stage because the
 * stage says where we are and this says what happened to the candidate before.
 * 'unknown' from the requirement set is deliberately absent: every exit in this
 * pipeline is either a host error or a wall-clock overrun, so there is nothing
 * yet that can only be described as indeterminate.
 */
export type FailureReason = 'error' | 'timed_out';

export interface StageSignals {
  /** Every server/candidate for this target has been exhausted. */
  failed: boolean;
  /** A resolved source has been handed to the player. */
  hasSource: boolean;
  /** The player emitted a real load event for *that* source. */
  confirmed: boolean;
  /** A specific candidate is being resolved right now. */
  resolving: boolean;
  /** Candidates exist for the target, none being resolved yet. */
  candidatesPending: boolean;
}

export function deriveStage(signals: StageSignals): SourceStage {
  if (signals.failed) return 'failed';
  if (signals.hasSource) return signals.confirmed ? 'playing' : 'starting';
  if (signals.resolving) return 'resolving';
  if (signals.candidatesPending) return 'available';
  return 'checking';
}

export class BudgetExceededError extends Error {
  constructor(budgetMs: number) {
    super(`Attempt exceeded its ${budgetMs}ms budget`);
    this.name = 'BudgetExceededError';
  }
}

export class RequestAbortedError extends Error {
  constructor() {
    super('Attempt aborted');
    this.name = 'AbortError';
  }
}

/**
 * Run `task` with a wall-clock budget and pass it an `AbortSignal` that aborts
 * if the budget expires or `parentSignal` aborts, so underlying `fetch` calls
 * tear down immediately instead of lingering in the socket pool. Callers that
 * ignore the signal remain supported; their late results are still dropped.
 */
export function withinBudget<T>(
  task: (signal: AbortSignal) => Promise<T>,
  budgetMs: number,
  parentSignal?: AbortSignal,
): Promise<T> {
  if (parentSignal?.aborted) {
    return Promise.reject(new RequestAbortedError());
  }
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      parentSignal?.removeEventListener('abort', onParentAbort);
    };
    const onParentAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      controller.abort();
      reject(new RequestAbortedError());
    };
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      controller.abort();
      reject(new BudgetExceededError(budgetMs));
    }, budgetMs);
    parentSignal?.addEventListener('abort', onParentAbort, { once: true });
    let pending: Promise<T>;
    try {
      pending = task(controller.signal);
    } catch (error: unknown) {
      settled = true;
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    pending.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

export function isBudgetFailure(error: unknown): boolean {
  return error instanceof BudgetExceededError;
}

/**
 * Slowest provider that answered at all, measured from the network this app is
 * developed on: `enc-dec.app` 1.30s, `vidrock.net` 1.50s, `player.vidzee.wtf`
 * 1.69s. The providers that never answered — `api.themoviedb.org`,
 * `api.videasy.net`, `player.videasy.net` — completed no TCP connect at all in
 * 8s and 15s+ probes.
 */
const SLOWEST_LIVE_PROVIDER_MS = 1_690;

/**
 * Deadline for the first attempt at a stage of resolution.
 *
 * Three times the slowest provider that answered, rounded up to 5s: a host that
 * has not returned anything by then is not a slow host on this network, it is a
 * host that never connected — and the next candidate may be playing in 1.5s.
 * The rounding leaves room for a budget phone's TLS handshake and a cold CDN
 * that is merely behind, and the patient budget below is still there for it.
 */
export const FIRST_CONTACT_BUDGET_MS = 5_000;

/**
 * The budget for attempt `attempt` of a stage: one short first attempt, then the
 * screen's full patience. A short deadline on its own would cut off a host that
 * is alive but slow, so the fast attempt is an addition to the patient one, not
 * a replacement.
 */
export function budgetForAttempt(attempt: number, patientMs: number): number {
  return attempt <= 0 ? Math.min(FIRST_CONTACT_BUDGET_MS, patientMs) : patientMs;
}

/**
 * How many candidates get a patient turn after the fast pass timed out on them.
 *
 * One, and the best-ranked one: the plausible "alive but slow" case is a single
 * cold host, while being patient with every candidate that failed fast would
 * re-spend the old 60s-per-candidate wall on a title where nothing works at all
 * — the exact wait this change exists to shorten.
 */
export const PATIENT_RETRY_CANDIDATES = 1;

import { isCatalogExtractor } from '@/src/services/catalog/providers';

/**
 * Catalog providers are a fallback wave only (qa-2 regression: 14 Hindi-claimed
 * multi-hop stubs with top-band priors filled the first racing batches and
 * each earned a sequential patient budget, starving proven fast sources).
 * At most this many catalog candidates are ever attempted per resolution.
 * Batch 13C: only the five catalog providers with observed probe-ok yield
 * are listed at all (nine zero-yield providers delisted in
 * `catalog/providers.ts`); the cap stays as the deadline guard.
 */
export const CATALOG_FALLBACK_MAX_CANDIDATES = 3;

/**
 * Videasy is fallback-only too (Batch 13C, sweep-b12): listed on 6 movie
 * titles across 3 runs, extract timeout/negative-cache every time, zero
 * probe-ok. Unlike the delisted catalog nine (which answered empty), the
 * Videasy failure shape is a connect timeout from VM egress, which may
 * not reproduce on-device — so one candidate is retained as a last
 * resort, behind every normal and catalog candidate, never in an early
 * wave and never on a patient budget.
 */
export const VIDEASY_FALLBACK_MAX_CANDIDATES = 1;

/** Extractors that may only run after every normal candidate's wave. */
export function isFallbackOnlyExtractor(extractor: string | undefined): boolean {
  return extractor === 'videasy' || isCatalogExtractor(extractor ?? '');
}

export function capCatalogCandidates<T extends { extractor?: string; id?: string }>(
  candidates: readonly T[],
  keepId?: string | null,
): T[] {
  let catalogKept = 0;
  let videasyKept = 0;
  return candidates.filter((candidate) => {
    if (keepId && candidate.id === keepId) return true;
    if (candidate.extractor === 'videasy') {
      videasyKept += 1;
      return videasyKept <= VIDEASY_FALLBACK_MAX_CANDIDATES;
    }
    if (!isCatalogExtractor(candidate.extractor ?? '')) return true;
    catalogKept += 1;
    return catalogKept <= CATALOG_FALLBACK_MAX_CANDIDATES;
  });
}

/** Alias naming what the cap now covers: catalog + Videasy fallback. */
export const capFallbackCandidates = capCatalogCandidates;

/** Dedupe direct candidates by host+path (volatile query stripped) before
 * probing: mirrors of the same file waste wave slots. Rank order preserved,
 * explicit pick always kept. Extractable stubs (no uri) pass through. */
export function dedupeCandidates<T extends { uri?: string; id?: string }>(
  candidates: readonly T[],
  keepId?: string | null,
): T[] {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    if (!candidate.uri || (keepId && candidate.id === keepId)) return true;
    let key = candidate.uri;
    try {
      const parsed = new URL(candidate.uri);
      key = `${parsed.host}${parsed.pathname}`;
    } catch {
      // Unparseable URI: dedupe on the raw string.
    }
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Tooniboy (search->episode->embed->master) cannot finish inside the 5s
 * first-contact budget by construction, so it gets the patient budget up
 * front. Catalog extractors deliberately do NOT: they run only in the
 * fallback wave, inside the first-contact budget, so a slow multi-hop chain
 * can never hold the selection deadline hostage. */
export function budgetForExtractor(
  extractor: string | undefined,
  attempt: number,
  patientMs: number,
  explicitPick = false,
): number {
  // Tooniboy is the only Hindi-anime extractor, and its chain is four
  // sequential hops with per-hop budgets (3.2s search + 3.6s page + 3.6s
  // embed + 3.6s master) — it cannot finish inside the 5s first-contact
  // budget by construction, so the 5s cap made the anime's best source
  // time out on every attempt before it ever reached the manifest. Give
  // it the patient budget up front (the wave interleaver still caps it
  // at 2 candidates per wave, so it cannot starve the others).
  if (extractor === 'tooniboy') return patientMs;
  // Batch 13C: zero-yield fallback extractors (Videasy, catalog) never
  // earn the patient retry during automatic discovery — sweep-b12 showed
  // their failures are timeouts/empty answers. When the user explicitly
  // picked this source/dub, grant the patient budget so a multi-hop
  // catalog chain (e.g. HDHub4u) is not cut off at 5s.
  if (isFallbackOnlyExtractor(extractor)) {
    return explicitPick ? patientMs : Math.min(FIRST_CONTACT_BUDGET_MS, patientMs);
  }
  return budgetForAttempt(attempt, patientMs);
}

/**
 * Batch 11A wave cap: reorder ranked candidates so each wave of
 * `waveSize` holds at most `perExtractorCap` (2) candidates per
 * extractor, interleaving extractors instead of letting one provider's
 * stub list (13 Vidzee, 5 MeowTV…) fill the whole first wave. Rank
 * order is preserved within each extractor; `keepFirstId` (explicit
 * user pick) stays at the head. Candidates deferred by the cap lead
 * the next wave.
 */
/** Max concurrent checks against one host in a wave (research: 2-3).
 * Direct candidates on the same CDN share its rate limit / connection
 * pool; racing 6 of them slows the winner and can trip host throttling. */
export const PER_HOST_CONCURRENCY = 2;

/** Hostname of a candidate URI, or null for stubs/unparseable URIs. */
export function hostKeyOfUri(uri: string | null | undefined): string | null {
  if (!uri) return null;
  try {
    return new URL(uri).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

export function interleaveExtractorWaves<
  T extends { extractor?: string; id?: string; uri?: string },
>(
  candidates: readonly T[],
  perExtractorCap = 2,
  waveSize = CANDIDATE_CONCURRENCY,
  keepFirstId?: string | null,
  options: { perHostCap?: number } = {},
): T[] {
  const perHostCap = options.perHostCap ?? PER_HOST_CONCURRENCY;
  const head: T[] = [];
  let rest = [...candidates];
  if (keepFirstId) {
    const idx = rest.findIndex((c) => c.id === keepFirstId);
    if (idx >= 0) head.push(...rest.splice(idx, 1));
  }
  // Batch 13C: fallback-only candidates (catalog, Videasy) never fill
  // spare slots in an early wave. Ranking already sorts them last, but
  // with fewer than `waveSize` normal candidates they still raced in
  // wave 1, competing for bandwidth/sockets with proven sources and
  // burning extraction hops before the normal candidates had failed.
  // They now form their own trailing waves (interleaved among
  // themselves); with no normal candidates they lead, and an explicit
  // pick (`keepFirstId`) is exempt via the head above.
  const normal = rest.filter((c) => !isFallbackOnlyExtractor(c.extractor));
  const fallback = rest.filter((c) => isFallbackOnlyExtractor(c.extractor));
  const interleavePool = (pool: T[]): T[] => {
  const out: T[] = [];
  let rest = pool;
  while (rest.length) {
    const counts = new Map<string, number>();
    const hostCounts = new Map<string, number>();
    const wave: T[] = [];
    const deferred: T[] = [];
    for (const candidate of rest) {
      const key = candidate.extractor ?? '';
      const count = counts.get(key) ?? 0;
      // Stubs have no host yet; the extractor cap covers them. Direct
      // candidates additionally obey the per-host cap in the same wave.
      const host = hostKeyOfUri(candidate.uri);
      const hostCount = host ? (hostCounts.get(host) ?? 0) : 0;
      if (
        wave.length < waveSize &&
        count < perExtractorCap &&
        (!host || hostCount < perHostCap)
      ) {
        wave.push(candidate);
        counts.set(key, count + 1);
        if (host) hostCounts.set(host, hostCount + 1);
      } else {
        deferred.push(candidate);
      }
    }
    // A wave of only capped candidates cannot happen (counts reset each
    // wave), but never loop forever on a degenerate cap.
    if (!wave.length) {
      out.push(...deferred);
      break;
    }
    out.push(...wave);
    rest = deferred;
  }
  return out;
  };
  return [...head, ...interleavePool(normal), ...interleavePool(fallback)];
}

/** Max concurrent candidate checks per batch so dead hosts fail together. */
/** Wave size: top candidates race together (research target 6-10 first wave). */
export const CANDIDATE_CONCURRENCY = 8;

export type BatchCandidateOutcome<R> =
  | { status: 'ok'; value: R }
  | { status: 'miss' }
  | { status: 'retry' }
  | { status: 'error'; error: Error };

export interface BatchRaceResult<T, R> {
  winner?: { item: T; value: R };
  /**
   * Additional proven candidates collected after the winner was
   * determined (rank order, at most `backupCount`). Empty unless the
   * caller opted into backup collection.
   */
  backups: { item: T; value: R }[];
  retries: T[];
  misses: T[];
  error?: Error;
}

/** Proven backups kept per race (winner + 2 = failover without re-resolving). */
export const RACE_BACKUP_COUNT = 2;
/** How long losers may keep resolving after the winner mounts, hunting backups. */
export const RACE_BACKUP_GRACE_MS = 1_200;

/**
 * Run a ranked slice of candidates concurrently and pick the best-ranked winner
 * quickly. Index `0` wins immediately when it succeeds; a lower-ranked hit waits
 * at most `preferenceGraceMs` for any still-pending higher-ranked item, then
 * aborts the rest of the batch.
 *
 * With `backupCount > 0` the losers are NOT aborted the moment the
 * winner is known: `onWinner` fires immediately (mount now — TTFF is
 * not taxed), and the race keeps collecting up to `backupCount` more
 * proven candidates for at most `backupGraceMs`, then aborts whoever
 * is left. Cancel-after-playing-plus-backups, bounded: a stalled
 * winner can switch to a known-alive backup instead of re-resolving,
 * and the radio cost is capped at the grace window. Default
 * `backupCount: 0` is the exact old abort-on-winner behaviour.
 */
export function raceCandidateBatch<T, R>(
  items: readonly T[],
  run: (item: T, signal: AbortSignal) => Promise<BatchCandidateOutcome<R>>,
  options: {
    preferenceGraceMs?: number;
    parentSignal?: AbortSignal;
    backupCount?: number;
    backupGraceMs?: number;
    onWinner?: (winner: { item: T; value: R }) => void;
  } = {},
): Promise<BatchRaceResult<T, R>> {
  const {
    preferenceGraceMs = 300,
    parentSignal,
    backupCount = 0,
    backupGraceMs = RACE_BACKUP_GRACE_MS,
    onWinner,
  } = options;
  if (items.length === 0) {
    return Promise.resolve({ backups: [], retries: [], misses: [] });
  }
  if (parentSignal?.aborted) {
    return Promise.resolve({
      backups: [],
      retries: [],
      misses: [],
      error: new RequestAbortedError(),
    });
  }

  const batchController = new AbortController();
  return new Promise<BatchRaceResult<T, R>>((resolve) => {
    const outcomes: (BatchCandidateOutcome<R> | undefined)[] = new Array(
      items.length,
    );
    let remaining = items.length;
    let settled = false;
    let winnerIndex: number | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let backupTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (graceTimer !== undefined) {
        clearTimeout(graceTimer);
        graceTimer = undefined;
      }
      if (backupTimer !== undefined) {
        clearTimeout(backupTimer);
        backupTimer = undefined;
      }
      parentSignal?.removeEventListener('abort', onParentAbort);
    };

    const collectResult = (winIndex?: number): BatchRaceResult<T, R> => {
      const retries: T[] = [];
      const misses: T[] = [];
      const backups: { item: T; value: R }[] = [];
      let firstError: Error | undefined;
      for (let i = 0; i < items.length; i += 1) {
        const o = outcomes[i];
        if (!o) continue;
        if (o.status === 'retry') retries.push(items[i]);
        else if (o.status === 'miss') misses.push(items[i]);
        else if (o.status === 'error' && !firstError) firstError = o.error;
        else if (o.status === 'ok' && i !== winIndex && backups.length < backupCount) {
          backups.push({ item: items[i], value: o.value });
        }
      }
      return {
        ...(winIndex != null && outcomes[winIndex]?.status === 'ok'
          ? {
              winner: {
                item: items[winIndex],
                value: (outcomes[winIndex] as { status: 'ok'; value: R }).value,
              },
            }
          : {}),
        backups,
        retries,
        misses,
        ...(winIndex == null && firstError ? { error: firstError } : {}),
      };
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      batchController.abort();
      resolve(collectResult(winnerIndex));
    };

    const backupTargetMet = (): boolean => {
      if (backupCount <= 0) return true;
      let found = 0;
      for (let i = 0; i < items.length; i += 1) {
        if (i !== winnerIndex && outcomes[i]?.status === 'ok') found += 1;
      }
      return found >= backupCount;
    };

    const finishWithWinner = (winIndex: number) => {
      if (settled || winnerIndex != null) return;
      winnerIndex = winIndex;
      // Mount immediately; backup collection must never tax TTFF.
      const winOutcome = outcomes[winIndex];
      if (winOutcome?.status === 'ok') {
        try {
          onWinner?.({ item: items[winIndex], value: winOutcome.value });
        } catch {
          // A mounting callback must not wedge the race bookkeeping.
        }
      }
      if (backupCount <= 0 || remaining === 0 || backupTargetMet()) {
        finish();
        return;
      }
      backupTimer = setTimeout(finish, Math.max(0, backupGraceMs));
    };

    const firstOkIndex = (): number | undefined => {
      for (let i = 0; i < items.length; i += 1) {
        if (outcomes[i]?.status === 'ok') return i;
      }
      return undefined;
    };

    const allEarlierSettledWithoutOk = (index: number): boolean => {
      for (let i = 0; i < index; i += 1) {
        if (!outcomes[i]) return false;
      }
      return true;
    };

    const onParentAbort = () => {
      if (settled) return;
      // A winner already mounted via onWinner stays mounted; the
      // caller just loses the backups it was still collecting.
      if (winnerIndex != null) {
        finish();
        return;
      }
      settled = true;
      cleanup();
      batchController.abort();
      resolve({
        backups: [],
        retries: [],
        misses: [],
        error: new RequestAbortedError(),
      });
    };
    parentSignal?.addEventListener('abort', onParentAbort, { once: true });

    const evaluate = () => {
      if (settled) return;
      if (winnerIndex != null) {
        // Collecting backups behind a mounted winner.
        if (remaining === 0 || backupTargetMet()) finish();
        return;
      }
      const bestOk = firstOkIndex();
      if (bestOk != null) {
        if (allEarlierSettledWithoutOk(bestOk) || preferenceGraceMs <= 0) {
          finishWithWinner(bestOk);
          return;
        }
        if (graceTimer === undefined) {
          graceTimer = setTimeout(() => {
            const currentBest = firstOkIndex();
            if (currentBest != null) finishWithWinner(currentBest);
          }, preferenceGraceMs);
        }
        return;
      }
      if (remaining === 0) {
        finish();
      }
    };

    items.forEach((item, index) => {
      let pending: Promise<BatchCandidateOutcome<R>>;
      try {
        pending = run(item, batchController.signal);
      } catch (error) {
        outcomes[index] = {
          status: 'error',
          error: error instanceof Error ? error : new Error(String(error)),
        };
        remaining -= 1;
        evaluate();
        return;
      }
      pending.then(
        (outcome) => {
          if (settled) return;
          outcomes[index] = outcome;
          remaining -= 1;
          evaluate();
        },
        (error: unknown) => {
          if (settled) return;
          outcomes[index] = {
            status: 'error',
            error: error instanceof Error ? error : new Error(String(error)),
          };
          remaining -= 1;
          evaluate();
        },
      );
    });
  });
}


/**
 * Overall wall-clock deadline for one server's listing+selection attempt.
 * Per-candidate budgets alone compound: IMDb wait (2.5s) + listing
 * (5s+12s) + 30 candidates in batches of 4 at 5s (40s) + patient retry
 * (12s) could hold "choosing the best match" for ~70s before failover.
 * At the deadline the resolver stops probing new candidates, plays the
 * best unverified direct fallback if one exists, else fails over to the
 * next server. 15s (research target 12-15s to first proven source; catalog
 * fallback runs inside it, after the fast wave) keeps a slow-but-alive path viable
 * while guaranteeing the user sees playback or a failover, not a spinner.
 */
export const SELECTION_DEADLINE_MS = 15_000;

export function remainingSelectionBudgetMs(
  startedAtMs: number,
  nowMs: number,
  deadlineMs: number = SELECTION_DEADLINE_MS,
): number {
  return Math.max(0, deadlineMs - (nowMs - startedAtMs));
}

export function selectionDeadlineExceeded(
  startedAtMs: number,
  nowMs: number,
  deadlineMs: number = SELECTION_DEADLINE_MS,
): boolean {
  return remainingSelectionBudgetMs(startedAtMs, nowMs, deadlineMs) <= 0;
}

/**
 * Pick the unverified fallback to mount when no candidate probed `ok`.
 * Preference is by probe verdict first (uncertain > timeout > dead — a
 * "dead" verdict can be a Range/fingerprint rejection the player would not
 * hit, so the best-ranked dead candidate still gets mounted before server
 * failover rather than being discarded), and by rank order within a verdict
 * — never by probe completion order, which is network noise.
 */
export function selectProbeFallback<T>(
  ranked: readonly T[],
  statusOf: (item: T) => 'ok' | 'uncertain' | 'dead' | 'timeout' | undefined,
): T | null {
  for (const wanted of ['uncertain', 'timeout', 'dead'] as const) {
    const hit = ranked.find((item) => statusOf(item) === wanted);
    if (hit) return hit;
  }
  return null;
}

/**
 * How long a freshly mounted source gets to prove it started (first load
 * event) before it is written off as timed out and failed over.
 *
 * Was 6s, and the timer also reset whenever the failover callback's identity
 * churned, so the effective window was neither 6s nor predictable: QA111
 * showed a probe-ok candidate mounted at +8.2s and declared timed out at
 * +16.8s, and a WebView-extracted mount given a similarly accidental window.
 * PlayerScreen receives no buffering-progress signal from PlayerCore (only
 * load confirmation, in-place-retry notices and long-rebuffer reports), so
 * there is nothing honest to extend patience *with* — 12s flat, armed once
 * per mount/retry, is the predictable version of the same patience.
 */
export const PLAYBACK_STARTUP_BUDGET_MS = 12_000;

/**
 * Window for an in-place recovery (alternate-type retry / pinned-quality
 * remount) to prove itself. Unchanged from the old flat watchdog budget:
 * recovery starts from a stream that already played, so it does not earn
 * the cold-start patience above.
 */
export const PLAYBACK_RECOVERY_BUDGET_MS = 6_000;

/**
 * Window for a SEEK recovery rebuild. QA115: PlayerCore gives its
 * setSource rebuild 12s (`SEEK_RECOVERY_WATCHDOG_MS`) but this screen
 * watchdog fired at 6s, declared `seek_recovery_timeout`, and failed
 * over — interrupting rebuilds that were still legitimately fetching a
 * far seek target (526s) from cold. The screen window now matches the
 * rebuild window it is timing; escalation after it is same-source
 * remount / same-server re-extract before any server failover
 * (`decideSeekTimeoutRecovery`).
 */
export const SEEK_RECOVERY_BUDGET_MS = 12_000;

/** Which wait the watchdog is timing; named in diagnostics as `<kind>_timeout`. */
export type WatchdogKind = 'startup' | 'seek_recovery' | 'mid_playback';

export function watchdogBudgetMs(kind: WatchdogKind): number {
  if (kind === 'startup') return PLAYBACK_STARTUP_BUDGET_MS;
  if (kind === 'seek_recovery') return SEEK_RECOVERY_BUDGET_MS;
  return PLAYBACK_RECOVERY_BUDGET_MS;
}

export function watchdogTimeoutDetail(kind: WatchdogKind): string {
  return `${kind}_timeout`;
}

/**
 * Classify a watchdog arming. A fresh mount is `startup` even when it is a
 * failover replacement; an in-place retry is `seek_recovery` when PlayerCore
 * says the rebuild was seek-shaped, else `mid_playback` when playback had
 * already been confirmed for this source, else still `startup` (the stream
 * never proved itself, whatever the retry was for).
 */
export function classifyWatchdogKind(input: {
  retryDetail?: string | null;
  hadConfirmedPlayback: boolean;
}): WatchdogKind {
  if (input.retryDetail && /seek-recovery/i.test(input.retryDetail)) {
    return 'seek_recovery';
  }
  if (input.retryDetail && input.hadConfirmedPlayback) return 'mid_playback';
  return 'startup';
}

/**
 * Overall wall-clock cap for one automatic failover chain, from its first
 * resolution attempt. Per-server selection deadlines (25s), WebView scrape
 * timeouts (16s) and startup watchdogs compound across servers: QA111 ran
 * +48.2s before "no servers left", re-racing servers that had already
 * failed. Past this cap the chain stops failing over and settles on the
 * no-source screen (diagnostics detail `total_deadline`); a manual retry,
 * episode/server/source pick, or a confirmed playback resets the chain.
 * 45s still leaves room for a full REST selection + one WebView race, or
 * two WebView races + a startup window, before giving up.
 */
export const TOTAL_RESOLUTION_DEADLINE_MS = 45_000;

export function remainingTotalBudgetMs(
  chainStartedAtMs: number | null,
  nowMs: number,
  deadlineMs: number = TOTAL_RESOLUTION_DEADLINE_MS,
): number {
  if (chainStartedAtMs == null) return deadlineMs;
  return Math.max(0, deadlineMs - (nowMs - chainStartedAtMs));
}

export function totalDeadlineExceeded(
  chainStartedAtMs: number | null,
  nowMs: number,
  deadlineMs: number = TOTAL_RESOLUTION_DEADLINE_MS,
): boolean {
  return (
    chainStartedAtMs != null &&
    remainingTotalBudgetMs(chainStartedAtMs, nowMs, deadlineMs) <= 0
  );
}

/**
 * WebView servers that already raced in this chain are never re-raced:
 * they scraped concurrently with the winner, so a later batch containing
 * them again (QA111: VidFast raced, lost, then raced again after the
 * winner timed out) only re-spends the scrape timeout on a known answer.
 */
export function excludeAlreadyRaced<T extends { id: string }>(
  servers: readonly T[],
  racedIds: ReadonlySet<string>,
): T[] {
  return servers.filter((s) => !racedIds.has(s.id));
}
