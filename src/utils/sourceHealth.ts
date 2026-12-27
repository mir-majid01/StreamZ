/**
 * Per-device source health: EWMA success/latency/stall history plus a
 * circuit breaker, keyed by extractor (and optionally extractor@host).
 *
 * Why: ranking priors are shipped constants — they cannot know that an
 * extractor died yesterday on THIS network, so every title re-pays its
 * timeout in wave 1. This store learns from real attempts only (passive
 * health, no polling): probe-ok / confirmed playback is a success,
 * probe-dead / budget timeout / 5xx extract is a hard failure, a plain
 * extract-miss ("not found for this title") is a soft dip that never
 * trips the breaker, and a long rebuffer is a stall mark.
 *
 * Circuit breaker: 3 consecutive hard failures open it for 2 min, then
 * 10 / 30 / 60 min on repeated trips (level resets on success). Open
 * does not hard-exclude a candidate — if every source is open the user
 * still gets attempts — it demotes it out of the early waves via
 * `healthPoints` (-250). After the cooldown the source is half-open:
 * a small penalty, back in contention for one proving attempt; success
 * closes, another hard failure re-opens at the next level.
 *
 * Pure store module like `sourceMemory`: parse / serialize / record /
 * score here, AsyncStorage in the screen. Keys are extractor ids and
 * hostnames only — never a URI, path, query or header.
 */

export const SOURCE_HEALTH_STORAGE_KEY = 'streamz.sourceHealth.v1';

/** Most extractor(/host) entries remembered; LRU by last outcome. */
export const SOURCE_HEALTH_MAX_ENTRIES = 128;

/** EWMA weight of the newest outcome (research range 0.2–0.3). */
export const HEALTH_EWMA_ALPHA = 0.25;

/** Consecutive hard failures that open the breaker. */
export const BREAKER_FAILURE_THRESHOLD = 3;

/**
 * Cooldown per breaker level: 2 → 10 → 30 → 60 min → 6 h → 24 h → 3 d → 7 d.
 *
 * The long tail is a long-term-stability measure, not impatience: free
 * sources die for weeks (DNS pulled, domain rotated, API retired — the
 * 2026-12-22 census found five main extractors dead). A source that keeps
 * hard-failing through an hour of cooldowns is almost certainly one of
 * those, and re-probing it every hour re-pays its timeout on every play
 * for every user. Escalating to days means a dead host costs a title one
 * early-wave slot a week instead of hourly; a single success at any point
 * still resets the ladder to closed, so a revived provider is adopted the
 * first time it answers.
 */
export const BREAKER_COOLDOWNS_MS: readonly number[] = [
  2 * 60_000,
  10 * 60_000,
  30 * 60_000,
  60 * 60_000,
  6 * 60 * 60_000,
  24 * 60 * 60_000,
  3 * 24 * 60 * 60_000,
  7 * 24 * 60 * 60_000,
];

/** Ranking points for a circuit-open source (demote, never exclude). */
export const CIRCUIT_OPEN_POINTS = -250;

export type HealthOutcome = 'success' | 'hard-failure' | 'miss' | 'stall';

export interface SourceHealthEntry {
  /** EWMA of success (1) vs failure/miss (0); starts at the 0.5 prior. */
  successEwma: number;
  /** EWMA ms to proven (probe-ok / mount); null until first success. */
  latencyEwmaMs: number | null;
  /**
   * EWMA probe segment throughput (kbps); null until a success carried a
   * measurement. Optional so pre-Batch-13C stored entries parse as-is.
   */
  throughputEwmaKbps?: number | null;
  /** EWMA of stall marks (1) vs clean successes (0). */
  stallEwma: number;
  attempts: number;
  consecutiveHardFailures: number;
  /** How many times the breaker has tripped since the last success. */
  breakerLevel: number;
  /** Epoch ms until which the breaker is open; 0 when closed. */
  openUntil: number;
  lastOutcomeAt: number;
  lastSuccessAt: number;
}

export type SourceHealthStore = Record<string, SourceHealthEntry>;

export type CircuitState = 'closed' | 'open' | 'half-open';

const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}(?:@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)?$/i;

/** Normalised store key for an extractor, optionally scoped to a host. */
export const healthKey = (
  extractor: string | null | undefined,
  host?: string | null,
): string => {
  const ext = (extractor ?? '').trim().toLowerCase();
  if (!ext) return '';
  const h = (host ?? '').trim().toLowerCase();
  const key = h ? `${ext}@${h}` : ext;
  return KEY_RE.test(key) ? key : '';
};

const hostOfUri = (uri: string | null | undefined): string | null => {
  if (!uri) return null;
  try {
    return new URL(uri).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
};

const freshEntry = (now: number): SourceHealthEntry => ({
  successEwma: 0.5,
  latencyEwmaMs: null,
  throughputEwmaKbps: null,
  stallEwma: 0,
  attempts: 0,
  consecutiveHardFailures: 0,
  breakerLevel: 0,
  openUntil: 0,
  lastOutcomeAt: now,
  lastSuccessAt: 0,
});

const clamp01 = (v: number): number =>
  Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5;

export const pruneSourceHealthStore = (
  store: SourceHealthStore,
  maxEntries: number = SOURCE_HEALTH_MAX_ENTRIES,
): SourceHealthStore => {
  const entries = Object.entries(store);
  if (entries.length <= maxEntries) return { ...store };
  entries.sort((a, b) => {
    if (b[1].lastOutcomeAt !== a[1].lastOutcomeAt) {
      return b[1].lastOutcomeAt - a[1].lastOutcomeAt;
    }
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  return Object.fromEntries(entries.slice(0, Math.max(0, maxEntries)));
};

const cleanEntry = (value: unknown): SourceHealthEntry | null => {
  if (!value || typeof value !== 'object') return null;
  const e = value as Partial<SourceHealthEntry>;
  const num = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return {
    successEwma: clamp01(num(e.successEwma, 0.5)),
    latencyEwmaMs:
      typeof e.latencyEwmaMs === 'number' &&
      Number.isFinite(e.latencyEwmaMs) &&
      e.latencyEwmaMs > 0
        ? e.latencyEwmaMs
        : null,
    throughputEwmaKbps:
      typeof e.throughputEwmaKbps === 'number' &&
      Number.isFinite(e.throughputEwmaKbps) &&
      e.throughputEwmaKbps > 0
        ? e.throughputEwmaKbps
        : null,
    stallEwma: clamp01(num(e.stallEwma, 0)),
    attempts: Math.max(0, Math.floor(num(e.attempts, 0))),
    consecutiveHardFailures: Math.max(
      0,
      Math.floor(num(e.consecutiveHardFailures, 0)),
    ),
    breakerLevel: Math.max(0, Math.floor(num(e.breakerLevel, 0))),
    openUntil: Math.max(0, num(e.openUntil, 0)),
    lastOutcomeAt: Math.max(0, num(e.lastOutcomeAt, 0)),
    lastSuccessAt: Math.max(0, num(e.lastSuccessAt, 0)),
  };
};

/** Anything unreadable is "no history", never an error. */
export const parseSourceHealthStore = (
  raw: string | null | undefined,
): SourceHealthStore => {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const store: SourceHealthStore = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (!KEY_RE.test(key)) continue;
      const entry = cleanEntry(value);
      if (entry) store[key.toLowerCase()] = entry;
    }
    return pruneSourceHealthStore(store);
  } catch {
    return {};
  }
};

export const serializeSourceHealthStore = (store: SourceHealthStore): string =>
  JSON.stringify(pruneSourceHealthStore(store));

export const circuitStateOf = (
  entry: SourceHealthEntry | undefined,
  now: number = Date.now(),
): CircuitState => {
  if (!entry || entry.consecutiveHardFailures < BREAKER_FAILURE_THRESHOLD) {
    return 'closed';
  }
  return entry.openUntil > now ? 'open' : 'half-open';
};

/**
 * A new store with one outcome recorded (input not mutated). An
 * unnameable extractor returns the store unchanged.
 */
export const recordHealthOutcome = (
  store: SourceHealthStore,
  extractor: string | null | undefined,
  outcome: HealthOutcome,
  options: {
    host?: string | null;
    durationMs?: number | null;
    /** Measured probe segment throughput (kbps); success outcomes only. */
    throughputKbps?: number | null;
    now?: number;
  } = {},
): SourceHealthStore => {
  const key = healthKey(extractor, options.host);
  if (!key) return store;
  const now =
    options.now != null && Number.isFinite(options.now) && options.now > 0
      ? options.now
      : Date.now();
  const prev = store[key] ?? freshEntry(now);
  const a = HEALTH_EWMA_ALPHA;
  const next: SourceHealthEntry = {
    ...prev,
    attempts: prev.attempts + 1,
    lastOutcomeAt: now,
  };
  if (outcome === 'success') {
    next.successEwma = clamp01(prev.successEwma + a * (1 - prev.successEwma));
    next.stallEwma = clamp01(prev.stallEwma + a * (0 - prev.stallEwma));
    if (
      options.durationMs != null &&
      Number.isFinite(options.durationMs) &&
      options.durationMs > 0
    ) {
      next.latencyEwmaMs =
        prev.latencyEwmaMs == null
          ? options.durationMs
          : prev.latencyEwmaMs + a * (options.durationMs - prev.latencyEwmaMs);
    }
    if (
      options.throughputKbps != null &&
      Number.isFinite(options.throughputKbps) &&
      options.throughputKbps > 0
    ) {
      next.throughputEwmaKbps =
        prev.throughputEwmaKbps == null
          ? options.throughputKbps
          : prev.throughputEwmaKbps +
            a * (options.throughputKbps - prev.throughputEwmaKbps);
    }
    next.consecutiveHardFailures = 0;
    next.breakerLevel = 0;
    next.openUntil = 0;
    next.lastSuccessAt = now;
  } else if (outcome === 'hard-failure') {
    next.successEwma = clamp01(prev.successEwma + a * (0 - prev.successEwma));
    next.consecutiveHardFailures = prev.consecutiveHardFailures + 1;
    if (next.consecutiveHardFailures >= BREAKER_FAILURE_THRESHOLD) {
      const level = Math.min(
        prev.breakerLevel,
        BREAKER_COOLDOWNS_MS.length - 1,
      );
      next.openUntil = now + BREAKER_COOLDOWNS_MS[level];
      next.breakerLevel = prev.breakerLevel + 1;
    }
  } else if (outcome === 'miss') {
    // Title-scoped "not found": half-weight dip, breaker untouched —
    // one title missing must not blacklist a working extractor.
    const half = a / 2;
    next.successEwma = clamp01(prev.successEwma + half * (0 - prev.successEwma));
  } else {
    // Stall: the source played but could not sustain; penalise via the
    // stall term, not the breaker (it is not dead, just slow here).
    next.stallEwma = clamp01(prev.stallEwma + a * (1 - prev.stallEwma));
    next.successEwma = clamp01(
      prev.successEwma + (a / 2) * (0 - prev.successEwma),
    );
  }
  return pruneSourceHealthStore({ ...store, [key]: next });
};

/**
 * Ranking points for one entry. Bounded [-140, +110] when closed — sized
 * below the language tiers (200–650) so health reorders within a tier
 * and breaks prior ties, but never promotes a wrong-language source
 * over a proven dub. Unknown extractors score 0 (optimistic neutral:
 * exploration is preserved, known-bad sinks below unknown). EWMA terms
 * decay toward 0 with a ~14-day half-life-ish curve so a fixed source
 * recovers without a success; an open breaker does not decay early.
 */
export const healthPoints = (
  entry: SourceHealthEntry | undefined,
  now: number = Date.now(),
): number => {
  if (!entry || entry.attempts === 0) return 0;
  const state = circuitStateOf(entry, now);
  if (state === 'open') return CIRCUIT_OPEN_POINTS;
  const ageDays = Math.max(0, now - entry.lastOutcomeAt) / 86_400_000;
  const decay = Math.exp(-ageDays / 14);
  const successTerm = (entry.successEwma - 0.5) * 120; // -60..+60
  const latencyTerm =
    entry.latencyEwmaMs == null
      ? 0
      : Math.min(1, Math.max(-1, (3_000 - entry.latencyEwmaMs) / 3_000)) * 20;
  const stallTerm = -entry.stallEwma * 40;
  // Measured segment throughput (Batch 13C): log-scaled around the
  // 1500 kbps ladder rung, ±30 — a host that probes ok but sustains
  // 400 kbps will rebuffer on every rung above 360p, and ranking should
  // know that before the next title, not after the stall. Unmeasured
  // entries earn 0 here (no penalty for never having been measured).
  const throughputTerm =
    entry.throughputEwmaKbps == null || entry.throughputEwmaKbps <= 0
      ? 0
      : Math.min(
          30,
          Math.max(-30, Math.log2(entry.throughputEwmaKbps / 1500) * 15),
        );
  const halfOpenPenalty = state === 'half-open' ? -30 : 0;
  const points =
    (successTerm + latencyTerm + stallTerm + throughputTerm) * decay +
    halfOpenPenalty;
  return Math.round(Math.min(110, Math.max(-140, points)));
};

/**
 * Points for a candidate: extractor history, worsened by extractor@host
 * history when the candidate already carries a URI on a known-bad host
 * (a dead CDN should sink even if the extractor is fine elsewhere).
 */
export const healthPointsForCandidate = (
  store: SourceHealthStore,
  extractor: string | null | undefined,
  uri?: string | null,
  now: number = Date.now(),
): number => {
  const extKey = healthKey(extractor);
  if (!extKey) return 0;
  let points = healthPoints(store[extKey], now);
  const host = hostOfUri(uri);
  if (host) {
    const hostKey = healthKey(extractor, host);
    if (hostKey && store[hostKey]) {
      points = Math.min(points, healthPoints(store[hostKey], now));
    }
  }
  return points;
};
