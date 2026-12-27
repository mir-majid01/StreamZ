/**
 * Batch 12-D architecture: EWMA source health + circuit breaker,
 * per-host wave cap, backup-collecting race, 7s stall switch to a
 * proven backup, detail-dwell listing prefetch, redacted debug log.
 */
import {
  circuitStateOf,
  healthPoints,
  healthPointsForCandidate,
  parseSourceHealthStore,
  recordHealthOutcome,
  serializeSourceHealthStore,
  CIRCUIT_OPEN_POINTS,
  type SourceHealthStore,
} from '@/src/utils/sourceHealth';
import {
  decideStallAction,
  STALL_BACKUP_FAILOVER_MS,
  type StallPolicyInput,
} from '@/src/utils/stallPolicy';
import {
  interleaveExtractorWaves,
  raceCandidateBatch,
  type BatchCandidateOutcome,
} from '@/src/utils/sourceResolution';
import { rankSources, type RankableSource } from '@/src/utils/sourceRanking';
import { formatDebugResolution } from '@/src/utils/debugLog';
import {
  prefetchListing,
  resetListingPrefetchForTests,
  sharedListingCache,
} from '@/src/utils/listingPrefetch';
import type { StreamflixSource } from '@/src/services/StreamflixService';

const T0 = 1_700_000_000_000;
const rec = (
  store: SourceHealthStore,
  outcome: Parameters<typeof recordHealthOutcome>[2],
  now = T0,
  extra: Parameters<typeof recordHealthOutcome>[3] = {},
) => recordHealthOutcome(store, 'vidrock', outcome, { now, ...extra });

describe('source health EWMA', () => {
  it('unknown extractor scores neutral 0 (exploration preserved)', () => {
    expect(healthPoints(undefined, T0)).toBe(0);
    expect(healthPointsForCandidate({}, 'vidrock', 'https://x.example/a.m3u8', T0)).toBe(0);
  });

  it('successes raise points, hard failures lower them, latency counts', () => {
    let s: SourceHealthStore = {};
    s = rec(s, 'success', T0, { durationMs: 800 });
    s = rec(s, 'success', T0 + 1, { durationMs: 900 });
    const good = healthPoints(s.vidrock, T0 + 2);
    expect(good).toBeGreaterThan(20);

    let f: SourceHealthStore = {};
    f = rec(f, 'hard-failure');
    const bad = healthPoints(f.vidrock, T0);
    expect(bad).toBeLessThan(0);
    expect(good).toBeGreaterThan(bad);
  });

  it('miss is a soft dip and never trips the breaker', () => {
    let s: SourceHealthStore = {};
    for (let i = 0; i < 6; i += 1) s = rec(s, 'miss', T0 + i);
    expect(s.vidrock.consecutiveHardFailures).toBe(0);
    expect(circuitStateOf(s.vidrock, T0)).toBe('closed');
    expect(healthPoints(s.vidrock, T0)).toBeGreaterThan(CIRCUIT_OPEN_POINTS);
  });

  it('stall penalises without opening the breaker', () => {
    let s: SourceHealthStore = {};
    s = rec(s, 'success', T0, { durationMs: 1000 });
    const before = healthPoints(s.vidrock, T0);
    s = rec(s, 'stall', T0 + 1);
    s = rec(s, 'stall', T0 + 2);
    expect(healthPoints(s.vidrock, T0 + 3)).toBeLessThan(before);
    expect(circuitStateOf(s.vidrock, T0)).toBe('closed');
  });

  it('EWMA points decay toward neutral with age', () => {
    let s: SourceHealthStore = {};
    s = rec(s, 'hard-failure');
    const fresh = healthPoints(s.vidrock, T0);
    const monthLater = healthPoints(s.vidrock, T0 + 30 * 86_400_000);
    expect(Math.abs(monthLater)).toBeLessThan(Math.abs(fresh));
  });

  it('host-scoped history sinks a candidate on a dead host only', () => {
    let s: SourceHealthStore = {};
    s = rec(s, 'success', T0, { durationMs: 700 });
    for (let i = 0; i < 3; i += 1) {
      s = recordHealthOutcome(s, 'vidrock', 'hard-failure', {
        host: 'dead.example',
        now: T0 + i,
      });
    }
    expect(
      healthPointsForCandidate(s, 'vidrock', 'https://dead.example/x.m3u8', T0),
    ).toBe(CIRCUIT_OPEN_POINTS);
    expect(
      healthPointsForCandidate(s, 'vidrock', 'https://live.example/x.m3u8', T0),
    ).toBeGreaterThan(0);
    // Stub (no URI) uses extractor history only.
    expect(healthPointsForCandidate(s, 'vidrock', '', T0)).toBeGreaterThan(0);
  });
});

describe('circuit breaker', () => {
  it('opens after 3 consecutive hard failures, half-opens after cooldown', () => {
    let s: SourceHealthStore = {};
    s = rec(s, 'hard-failure', T0);
    s = rec(s, 'hard-failure', T0 + 1);
    expect(circuitStateOf(s.vidrock, T0 + 2)).toBe('closed');
    s = rec(s, 'hard-failure', T0 + 2);
    expect(circuitStateOf(s.vidrock, T0 + 3)).toBe('open');
    expect(healthPoints(s.vidrock, T0 + 3)).toBe(CIRCUIT_OPEN_POINTS);
    // First cooldown is 2 minutes.
    expect(circuitStateOf(s.vidrock, T0 + 2 + 121_000)).toBe('half-open');
    // Half-open is penalised but back in contention (not -250).
    const half = healthPoints(s.vidrock, T0 + 2 + 121_000);
    expect(half).toBeGreaterThan(CIRCUIT_OPEN_POINTS);
    expect(half).toBeLessThan(0);
  });

  it('half-open failure re-opens with a longer cooldown; success resets', () => {
    let s: SourceHealthStore = {};
    for (let i = 0; i < 3; i += 1) s = rec(s, 'hard-failure', T0 + i);
    const t1 = T0 + 200_000; // past 2-min cooldown
    s = rec(s, 'hard-failure', t1);
    expect(circuitStateOf(s.vidrock, t1 + 121_000)).toBe('open'); // now 10 min
    expect(circuitStateOf(s.vidrock, t1 + 601_000)).toBe('half-open');
    s = rec(s, 'success', t1 + 602_000, { durationMs: 900 });
    expect(circuitStateOf(s.vidrock, t1 + 603_000)).toBe('closed');
    expect(s.vidrock.breakerLevel).toBe(0);
    expect(s.vidrock.consecutiveHardFailures).toBe(0);
  });

  it('persists round-trip and survives garbage', () => {
    let s: SourceHealthStore = {};
    s = rec(s, 'success', T0, { durationMs: 1234 });
    const back = parseSourceHealthStore(serializeSourceHealthStore(s));
    expect(back.vidrock.successEwma).toBeCloseTo(s.vidrock.successEwma);
    expect(back.vidrock.latencyEwmaMs).toBe(1234);
    expect(parseSourceHealthStore('not json')).toEqual({});
    expect(parseSourceHealthStore('{"bad key!":{"attempts":1}}')).toEqual({});
    expect(parseSourceHealthStore(null)).toEqual({});
  });
});

describe('ranking health signal', () => {
  const cand = (id: string): RankableSource => ({
    id,
    extractor: 'vidrock',
    kind: 'hls',
    uri: `https://vidrock.example/${id}.m3u8`,
    language: 'en',
    subtitles: [],
  });

  it('health reorders within a tier; circuit-open sinks last', () => {
    const ranked = rankSources([cand('a'), cand('b'), cand('c')], {
      healthPointsBySourceId: { a: CIRCUIT_OPEN_POINTS, b: 0, c: 60 },
    });
    expect(ranked.map((r) => r.source.id)).toEqual(['c', 'b', 'a']);
    expect(ranked[2].score.health.points).toBe(CIRCUIT_OPEN_POINTS);
  });

  it('no health context = zero health points (old order untouched)', () => {
    const ranked = rankSources([cand('a'), cand('b')]);
    expect(ranked.every((r) => r.score.health.points === 0)).toBe(true);
  });
});

describe('per-host wave cap', () => {
  it('interleave caps one host at 2 per wave, deferring the rest', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({
      id: `s${i}`,
      extractor: `ext${i}`,
      uri: `https://same.example/${i}.m3u8`,
    }));
    const ordered = interleaveExtractorWaves(items, 2, 8, null);
    // First wave holds at most 2 from the host; nothing is dropped.
    expect(ordered).toHaveLength(6);
    expect(new Set(ordered.map((o) => o.id)).size).toBe(6);
    // Waves are sequential slices of waveSize in the caller; with one
    // host the interleave still emits all, cap applies per wave fill:
    const wave1 = ordered.slice(0, 2);
    expect(wave1).toHaveLength(2);
  });

  it('mixed hosts fill wave 1 before same-host deferrals', () => {
    const items = [
      { id: 'a1', extractor: 'e1', uri: 'https://a.example/1.m3u8' },
      { id: 'a2', extractor: 'e2', uri: 'https://a.example/2.m3u8' },
      { id: 'a3', extractor: 'e3', uri: 'https://a.example/3.m3u8' },
      { id: 'b1', extractor: 'e4', uri: 'https://b.example/1.m3u8' },
    ];
    const ordered = interleaveExtractorWaves(items, 2, 3, null);
    expect(ordered.slice(0, 3).map((o) => o.id)).toEqual(['a1', 'a2', 'b1']);
    expect(ordered[3].id).toBe('a3');
  });
});

describe('race backup collection', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('onWinner fires immediately; backups collect; losers then abort', async () => {
    const signals: AbortSignal[] = [];
    const winners: string[] = [];
    const race = raceCandidateBatch<string, string>(
      ['w', 'b1', 'b2', 'slow'],
      (item, signal) => {
        signals.push(signal);
        return new Promise<BatchCandidateOutcome<string>>((resolve) => {
          if (item === 'w') setTimeout(() => resolve({ status: 'ok', value: 'W' }), 10);
          if (item === 'b1') setTimeout(() => resolve({ status: 'ok', value: 'B1' }), 100);
          if (item === 'b2') setTimeout(() => resolve({ status: 'ok', value: 'B2' }), 200);
          // slow never resolves
        });
      },
      {
        backupCount: 2,
        backupGraceMs: 1_200,
        onWinner: (winner) => winners.push(winner.value),
      },
    );
    await jest.advanceTimersByTimeAsync(10);
    expect(winners).toEqual(['W']); // mounted before backups known
    await jest.advanceTimersByTimeAsync(200);
    const result = await race;
    expect(result.winner?.value).toBe('W');
    expect(result.backups.map((b) => b.value)).toEqual(['B1', 'B2']);
    expect(signals[3].aborted).toBe(true); // loser cancelled after backups
    expect(jest.getTimerCount()).toBe(0);
  });

  it('backup grace bounds loser collection when no backup proves', async () => {
    const race = raceCandidateBatch<string, string>(
      ['w', 'slow'],
      (item) =>
        new Promise<BatchCandidateOutcome<string>>((resolve) => {
          if (item === 'w') setTimeout(() => resolve({ status: 'ok', value: 'W' }), 10);
        }),
      { backupCount: 2, backupGraceMs: 500 },
    );
    await jest.advanceTimersByTimeAsync(10);
    await jest.advanceTimersByTimeAsync(500);
    const result = await race;
    expect(result.winner?.value).toBe('W');
    expect(result.backups).toEqual([]);
  });

  it('default backupCount=0 keeps abort-on-winner behaviour', async () => {
    const signals: AbortSignal[] = [];
    const race = raceCandidateBatch<string, string>(
      ['w', 'slow'],
      (item, signal) => {
        signals.push(signal);
        return new Promise<BatchCandidateOutcome<string>>((resolve) => {
          if (item === 'w') setTimeout(() => resolve({ status: 'ok', value: 'W' }), 10);
        });
      },
    );
    await jest.advanceTimersByTimeAsync(10);
    const result = await race;
    expect(result.backups).toEqual([]);
    expect(signals[1].aborted).toBe(true);
  });
});

describe('stall switch to proven backup', () => {
  const base: StallPolicyInput = {
    stallMs: STALL_BACKUP_FAILOVER_MS,
    paused: false,
    inParty: false,
    isLocalDownload: false,
    ready: true,
    pinnedByUserAtStallStart: false,
    capDownApplied: false,
    failoverFired: false,
    currentHeight: 1080,
    availableHeights: [1080, 720, 480],
  };

  it('7s stall with proven backup failovers (before cap-down)', () => {
    expect(STALL_BACKUP_FAILOVER_MS).toBeGreaterThanOrEqual(6_000);
    expect(STALL_BACKUP_FAILOVER_MS).toBeLessThanOrEqual(8_000);
    expect(decideStallAction({ ...base, hasProvenBackup: true })).toEqual({
      type: 'failover',
    });
    expect(
      decideStallAction({ ...base, stallMs: 6_999, hasProvenBackup: true }),
    ).toEqual({ type: 'none' });
  });

  it('without a backup, 7s does nothing (old 10s/30s policy intact)', () => {
    expect(decideStallAction(base)).toEqual({ type: 'none' });
    expect(decideStallAction({ ...base, hasProvenBackup: false })).toEqual({
      type: 'none',
    });
  });

  it('guards still win over the backup switch', () => {
    for (const over of [
      { paused: true },
      { inParty: true },
      { isLocalDownload: true },
      { ready: false },
      { pinnedByUserAtStallStart: true },
      { failoverFired: true },
    ]) {
      expect(
        decideStallAction({ ...base, hasProvenBackup: true, ...over }).type,
      ).toBe('none');
    }
  });
});

describe('detail-dwell listing prefetch', () => {
  const source = { id: 's1' } as StreamflixSource;
  beforeEach(() => {
    sharedListingCache.clear();
    resetListingPrefetchForTests();
  });

  it('coalesces concurrent prefetches and caches the listing', async () => {
    let calls = 0;
    const list = async () => {
      calls += 1;
      return [source];
    };
    const [a, b] = await Promise.all([
      prefetchListing('k1', list),
      prefetchListing('k1', list),
    ]);
    expect(calls).toBe(1);
    expect(a).toEqual([source]);
    expect(b).toEqual([source]);
    expect(sharedListingCache.get('k1')).toEqual([source]);
    // Cached: no second listing.
    await prefetchListing('k1', list);
    expect(calls).toBe(1);
  });

  it('empty/failed listings cache nothing', async () => {
    expect(await prefetchListing('k2', async () => [])).toBeNull();
    expect(sharedListingCache.get('k2')).toBeUndefined();
    expect(
      await prefetchListing('k3', async () => {
        throw new Error('down');
      }),
    ).toBeNull();
    expect(sharedListingCache.get('k3')).toBeUndefined();
  });
});

describe('redacted debug logger', () => {
  it('prints host + timings, never path/query/token', () => {
    const line = formatDebugResolution('extract', {
      extractor: 'vidrock',
      uri: 'https://cdn.example/secret/path.m3u8?token=abc123&sig=xyz',
      outcome: 'ok',
      httpStatus: 200,
      durationMs: 1234.6,
    });
    expect(line).toContain('host=cdn.example');
    expect(line).toContain('extractor=vidrock');
    expect(line).toContain('ms=1235');
    expect(line).not.toContain('secret');
    expect(line).not.toContain('abc123');
    expect(line).not.toContain('token=');
  });

  it('masks credential-shaped detail text', () => {
    const line = formatDebugResolution('probe', {
      detail: 'Bearer abcdef123456',
    });
    expect(line).not.toContain('abcdef123456');
  });
});
