import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ResolvedSourceCache,
  resolvedSourceCacheKey,
  RESOLVED_SOURCE_CACHE_MAX_ENTRIES,
  RESOLVED_SOURCE_CACHE_TTL_MS,
} from '@/src/utils/resolvedSourceCache';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('ResolvedSourceCache', () => {
  it('defaults to a 90s TTL and ~20 entries', () => {
    expect(RESOLVED_SOURCE_CACHE_TTL_MS).toBe(90_000);
    expect(RESOLVED_SOURCE_CACHE_MAX_ENTRIES).toBe(20);
  });

  it('returns a fresh entry and expires it at the TTL', () => {
    let now = 1_000;
    const cache = new ResolvedSourceCache<string[]>({ now: () => now });
    cache.set('k', ['a']);
    expect(cache.get('k')).toEqual(['a']);
    now += RESOLVED_SOURCE_CACHE_TTL_MS - 1;
    expect(cache.get('k')).toEqual(['a']);
    now += 1;
    expect(cache.get('k')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('reading does not extend the TTL', () => {
    let now = 0;
    const cache = new ResolvedSourceCache<string>({
      ttlMs: 100,
      now: () => now,
    });
    cache.set('k', 'v');
    now = 90;
    expect(cache.get('k')).toBe('v');
    now = 101;
    expect(cache.get('k')).toBeUndefined();
  });

  it('re-setting a key replaces the value and restarts its TTL', () => {
    let now = 0;
    const cache = new ResolvedSourceCache<string>({
      ttlMs: 100,
      now: () => now,
    });
    cache.set('k', 'old');
    now = 90;
    cache.set('k', 'new');
    now = 150;
    expect(cache.get('k')).toBe('new');
    expect(cache.size).toBe(1);
  });

  it('evicts least-recently-used entries beyond the cap', () => {
    const cache = new ResolvedSourceCache<number>({ maxEntries: 3 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    // Touching `a` makes `b` the least recently used.
    expect(cache.get('a')).toBe(1);
    cache.set('d', 4);
    expect(cache.size).toBe(3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    expect(cache.get('d')).toBe(4);
  });

  it('expired entries do not count against the cap', () => {
    let now = 0;
    const cache = new ResolvedSourceCache<number>({
      ttlMs: 100,
      maxEntries: 2,
      now: () => now,
    });
    cache.set('a', 1);
    cache.set('b', 2);
    now = 200;
    cache.set('c', 3);
    cache.set('d', 4);
    expect(cache.get('c')).toBe(3);
    expect(cache.get('d')).toBe(4);
    expect(cache.size).toBe(2);
  });

  it('invalidate drops one target and tolerates unknown keys; clear drops all', () => {
    const cache = new ResolvedSourceCache<string>();
    cache.set('a', '1');
    cache.set('b', '2');
    cache.invalidate('a');
    cache.invalidate('missing');
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBe('2');
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get('b')).toBeUndefined();
  });

  it('keys by server:item:type:season:episode plus anime identity', () => {
    const base = {
      serverId: 'srv',
      itemId: 42,
      type: 'tv',
      season: 1,
      episode: 2,
    };
    expect(resolvedSourceCacheKey(base)).toBe('srv:42:tv:1:2:std');
    expect(resolvedSourceCacheKey({ ...base, isAnime: true })).toBe(
      'srv:42:tv:1:2:anime',
    );
    // Movie target: no season/episode segments filled.
    expect(
      resolvedSourceCacheKey({ serverId: 'srv', itemId: 7, type: 'movie' }),
    ).toBe('srv:7:movie:::std');
    // Every dimension separates entries.
    const keys = new Set([
      resolvedSourceCacheKey(base),
      resolvedSourceCacheKey({ ...base, serverId: 'other' }),
      resolvedSourceCacheKey({ ...base, itemId: 43 }),
      resolvedSourceCacheKey({ ...base, season: 2 }),
      resolvedSourceCacheKey({ ...base, episode: 3 }),
      resolvedSourceCacheKey({ ...base, isAnime: true }),
    ]);
    expect(keys.size).toBe(6);
  });
});

describe('Batch 5 fast-start wiring (source guards)', () => {
  const player = read('src/screens/PlayerScreen.tsx');
  const detail = read('src/screens/DetailScreen.tsx');

  it('budgetForExtractor is actually called for extractor candidate budgets', () => {
    // Import line alone does not count: the batch race and the direct
    // tryCandidate path must both ask for the extractor-aware budget.
    const calls = player.match(/budgetForExtractor\(/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(player).toContain('candidate.extractor');
    expect(player).toContain('current.extractor');
    // The 25s selection deadline still caps candidate budgets.
    expect(player).toContain('selectionRemainingMs()');
  });

  it('Player consults, populates and invalidates the shared listing cache', () => {
    expect(player).toContain('sharedListingCache.get(sharedKey)');
    expect(player).toContain('sharedListingCache.set(sharedKey, listed.slice())');
    expect(player).toContain('sharedListingCache.invalidate(sharedKey)');
    // Playback failure invalidates that target; manual retry clears all.
    expect(player).toContain('sharedListingCache.clear()');
    // Only non-empty fresh listings are cached.
    expect(player).toContain('if (!cachedList && listed.length > 0)');
  });

  it('DetailScreen reuses the HLS manifest cache on every master fetch', () => {
    const fetches = detail.match(/await fetchHlsMasterInfo\(/g) ?? [];
    const reuse = detail.match(/reuseCached: true/g) ?? [];
    expect(fetches.length).toBe(3);
    expect(reuse.length).toBe(fetches.length);
  });

  it('DetailScreen Play passes a validated resumeFrom from watch history', () => {
    expect(detail).toContain('useWatchHistory');
    expect(detail).toContain('getWatchHistoryEntry(item)');
    expect(detail).toContain('!entry.completed');
    expect(detail).toContain('entry.position > 0');
    // Position only applies to the exact season/episode being played.
    expect(detail).toContain('entry.season === opts?.season');
    expect(detail).toContain('entry.episode === opts?.episode');
    expect(detail).toContain('resumeFrom,');
  });
});
