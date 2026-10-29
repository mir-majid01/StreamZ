import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  budgetForAttempt,
  BudgetExceededError,
  deriveStage,
  FIRST_CONTACT_BUDGET_MS,
  isBudgetFailure,
  PATIENT_RETRY_CANDIDATES,
  withinBudget,
  type StageSignals,
} from '@/src/utils/sourceResolution';

const ROOT = resolve(__dirname, '..');

const signals = (over: Partial<StageSignals> = {}): StageSignals => ({
  failed: false,
  hasSource: false,
  confirmed: false,
  resolving: false,
  candidatesPending: false,
  ...over,
});

describe('deriveStage', () => {
  it('is checking before any host has answered', () => {
    expect(deriveStage(signals())).toBe('checking');
    expect(deriveStage(signals({ candidatesPending: true }))).toBe('available');
    expect(deriveStage(signals({ resolving: true }))).toBe('resolving');
  });

  it('never calls a candidate playing just because it returned a URL', () => {
    expect(deriveStage(signals({ hasSource: true }))).toBe('starting');
    expect(deriveStage(signals({ hasSource: true, confirmed: false }))).toBe('starting');
  });

  it('calls it playing only once the player confirmed that source', () => {
    expect(deriveStage(signals({ hasSource: true, confirmed: true }))).toBe('playing');
  });

  it('reports failure over a stale confirmed source', () => {
    expect(
      deriveStage(signals({ failed: true, hasSource: true, confirmed: true })),
    ).toBe('failed');
  });
});

describe('withinBudget', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('passes a task that finishes in time through untouched', async () => {
    const pending = withinBudget(() => Promise.resolve('uri'), 5000);
    await expect(pending).resolves.toBe('uri');
  });

  it('rejects with a budget failure when the task overruns', async () => {
    const pending = withinBudget(() => new Promise<string>(() => {}), 5000);
    jest.advanceTimersByTime(5001);
    await expect(pending).rejects.toBeInstanceOf(BudgetExceededError);
    await expect(pending).rejects.toThrow(/5000ms budget/);
    expect(isBudgetFailure(new BudgetExceededError(1))).toBe(true);
    expect(isBudgetFailure(new Error('boom'))).toBe(false);
  });

  it('drops a result that arrives after the budget instead of applying it late', async () => {
    let settle: (value: string) => void = () => {};
    const pending = withinBudget(() => new Promise<string>((res) => { settle = res; }), 5000);
    jest.advanceTimersByTime(5001);
    await expect(pending).rejects.toBeInstanceOf(BudgetExceededError);
    settle('too late');
    // The promise already rejected; the late value must not resurrect it.
    await expect(pending).rejects.toBeInstanceOf(BudgetExceededError);
  });

  it('clears the timer on success so it cannot reject afterwards', async () => {
    const pending = withinBudget(() => Promise.resolve('ok'), 5000);
    await expect(pending).resolves.toBe('ok');
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(60_000);
    await expect(pending).resolves.toBe('ok');
  });

  it('re-raises the underlying task error rather than a budget failure', async () => {
    const boom = new Error('host refused');
    const pending = withinBudget(() => Promise.reject(boom), 5000);
    await expect(pending).rejects.toBe(boom);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('first-contact deadline', () => {
  it('is shorter than every patient budget it front-runs', () => {
    // A deadline nobody would set on purpose: it has to sit inside the slowest
    // patient budget in the app, or the fast pass never happens.
    expect(FIRST_CONTACT_BUDGET_MS).toBeGreaterThan(0);
    expect(FIRST_CONTACT_BUDGET_MS).toBeLessThan(30_000);
  });

  it('gives the first attempt the short deadline and every later one the patient budget', () => {
    expect(budgetForAttempt(0, 30_000)).toBe(FIRST_CONTACT_BUDGET_MS);
    expect(budgetForAttempt(1, 30_000)).toBe(30_000);
    expect(budgetForAttempt(2, 60_000)).toBe(60_000);
    // Never longer than the stage's own budget, and a negative attempt index is
    // treated as the first attempt rather than as a magic patient one.
    expect(budgetForAttempt(0, 2_000)).toBe(2_000);
    expect(budgetForAttempt(-1, 30_000)).toBe(FIRST_CONTACT_BUDGET_MS);
  });

  it('gives its patient turn to one candidate, not to every host that stalled', () => {
    // Being patient with all of them would rebuild the 60s wall this shortens.
    expect(PATIENT_RETRY_CANDIDATES).toBe(1);
  });

  it('is wired into the resolver ahead of both patient budgets', () => {
    const source = readFileSync(resolve(ROOT, 'src/screens/PlayerScreen.tsx'), 'utf8');
    expect(source).toContain('listed = await listOnce(budgetForAttempt(0, LIST_SOURCES_BUDGET_MS));');
    expect(source).toContain('listed = await listOnce(budgetForAttempt(1, LIST_SOURCES_BUDGET_MS));');
    expect(source).toContain('budgetForAttempt(0, RESOLVE_CANDIDATE_BUDGET_MS)');
    expect(source).toContain('budgetForAttempt(1, RESOLVE_CANDIDATE_BUDGET_MS)');
    // The listing is replayed only when our own deadline is what failed, so an
    // error a host actually answered with still fails over at the server level.
    const listing = source.slice(
      source.indexOf('let listed: Awaited<ReturnType<typeof listOnce>>'),
      source.indexOf('const ranked = rankSources'),
    );
    expect(listing).toContain('if (!isBudgetFailure(error)) throw error;');
    // The stale-work guards and the resolution idempotency survived the rewrite.
    expect(source).toContain('if (cancelled || resolvedRef.current) return;');
    expect(source).toContain("if (outcome === 'stop') return;");
    expect(source).toContain('if (resolvedRef.current || source || noSource || waitingForHost) return;');
  });
});

/**
 * "Preparing playback" on a working 5G link was not bandwidth. The resolver refused to
 * list at all until the TMDB IMDb lookup *settled*, and that client spends 15s plus two
 * retries on a request that never connects — so the player waited ~27s before asking any
 * provider for a source. The lookup is enrichment; it gets a budget now.
 */
describe('the IMDb lookup cannot hold the player', () => {
  const player = () => readFileSync(resolve(ROOT, 'src/screens/PlayerScreen.tsx'), 'utf8');

  it('gives the lookup a bounded budget', () => {
    expect(player()).toContain('const IMDB_LOOKUP_BUDGET_MS = 2_500;');
    expect(player()).toContain('}, IMDB_LOOKUP_BUDGET_MS);');
  });

  it('lists from a ref, so a late answer cannot cancel the attempt in flight', () => {
    const source = player();
    expect(source).toContain('imdbId: imdbIdForListingRef.current');
    // The shorthand `imdbId,` in the request would mean the state is still a dependency.
    expect(source).not.toMatch(/^\s+imdbId: imdbId,\s*$/m);
    expect(source).toContain('imdbIdForListingRef.current = res.imdb_id ?? null;');
  });
});
