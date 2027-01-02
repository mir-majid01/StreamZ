/**
 * Behavioral regression tests for Commit C: VIP smart shuffling & page rotation.
 *
 * Covers deterministic seeded shuffling, cross-seed variety (buried items rising
 * to the top), unseen-item promotion, metadata honesty, deduplication, non-
 * finite seed safety, page rotation capping, and fetchAdultVideos integration
 * across Mixed and non-Mixed categories while keeping unseeded calls unchanged.
 */
jest.mock('@/src/firebase/vip/api', () => ({
  fetchVipCatalogConfig: jest.fn(async () => ({ enabled: false, title: 'VIP', playlistUrl: null })),
}));

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  fetchAdultVideos,
  pickNextRotatedPage,
  shuffleSmartAdultVideos,
  type AdultVideoItem,
} from '@/src/services/AdultCatalogService';

const makeItem = (id: string, overrides: Partial<AdultVideoItem> = {}): AdultVideoItem => ({
  id,
  title: `Video ${id}`,
  thumbUrl: `https://cdn.example.com/${id}.jpg`,
  durationSec: 600,
  durationLabel: '10:00',
  views: 10_000,
  rating: '4.2',
  tags: [],
  embedUrl: `https://www.eporner.com/embed/${id}/`,
  source: 'eporner',
  ...overrides,
});

const epornerPayload = (ids: string[], totalPages = 5) => ({
  total_pages: totalPages,
  videos: ids.map((id, idx) => ({
    id,
    title: `Title ${id}`,
    keywords: 'taga, tagb',
    views: 50_000 - idx * 2_000,
    rate: '4.20',
    length_sec: 600,
    length_min: '10:00',
    embed: `https://www.eporner.com/embed/${id}/`,
    default_thumb: { src: `https://static.eporner.com/${id}.jpg` },
  })),
});

describe('shuffleSmartAdultVideos', () => {
  it('is deterministic for the same seed and independent of input permutation', () => {
    const items = Array.from({ length: 12 }, (_, i) => makeItem(`v${i}`));
    const snapshot = items.map((x) => ({ ...x }));

    const run1 = shuffleSmartAdultVideos(items, { seed: 42_001 });
    const run2 = shuffleSmartAdultVideos(items, { seed: 42_001 });

    expect(run1.map((x) => x.id)).toEqual(run2.map((x) => x.id));
    expect(run1).toHaveLength(12);
    expect(items).toEqual(snapshot);
  });

  it('produces varied orderings across seeds and can promote buried items', () => {
    const items = Array.from({ length: 18 }, (_, i) => makeItem(`v${String(i).padStart(2, '0')}`));
    const orders = new Set<string>();
    const topIds = new Set<string>();

    for (let seed = 100; seed < 140; seed += 1) {
      const shuffled = shuffleSmartAdultVideos(items, { seed });
      orders.add(shuffled.map((x) => x.id).join(','));
      topIds.add(shuffled[0].id);
    }

    expect(orders.size).toBeGreaterThan(10);
    // Across 40 seeds, multiple distinct items (not always v00) reach #1
    expect(topIds.size).toBeGreaterThan(3);
  });

  it('promotes unseen items above previously seen top-ranked items', () => {
    const items = [
      makeItem('top-seen-1'),
      makeItem('top-seen-2'),
      makeItem('buried-unseen-1'),
      makeItem('buried-unseen-2'),
    ];
    const seenIds = new Set(['top-seen-1', 'top-seen-2']);

    for (let seed = 1; seed <= 20; seed += 1) {
      const shuffled = shuffleSmartAdultVideos(items, { seed, seenIds });
      // Every unseen item strictly outranks every seen item regardless of seed jitter
      // (unseen >= 0.50, seen <= 0.50 with jitter < 1).
      expect(seenIds.has(shuffled[0].id)).toBe(false);
      expect(seenIds.has(shuffled[1].id)).toBe(false);
    }

    const withMissingMeta = [
      makeItem('m1', { rating: '', views: 0 }),
      makeItem('m2', { rating: '', views: 0 }),
    ];
    const res = shuffleSmartAdultVideos(withMissingMeta, { seed: 7 });
    for (const item of res) {
      expect(item.rating).toBe('');
      expect(item.publishedAt).toBeUndefined();
      expect(item.ratingCount).toBeUndefined();
    }
  });

  it('deduplicates by id and passes through unchanged on non-finite seeds', () => {
    const dupes = [makeItem('a'), makeItem('b'), makeItem('a'), makeItem('c')];
    expect(shuffleSmartAdultVideos(dupes, { seed: Number.NaN }).map((x) => x.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(shuffleSmartAdultVideos(dupes, { seed: 99 }).map((x) => x.id).sort()).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(shuffleSmartAdultVideos([], { seed: 1 })).toEqual([]);
  });
});

describe('pickNextRotatedPage', () => {
  it('cycles inside capped window and stays at 1 for single-page feeds', () => {
    expect(pickNextRotatedPage(1, 1, 6)).toBe(1);
    expect(pickNextRotatedPage(1, 3, 6)).toBe(2);
    expect(pickNextRotatedPage(2, 3, 6)).toBe(3);
    expect(pickNextRotatedPage(3, 3, 6)).toBe(1);
    expect(pickNextRotatedPage(6, 50, 6)).toBe(1);
    expect(pickNextRotatedPage(2, 50, 6)).toBe(3);
  });
});

describe('fetchAdultVideos shuffle integration', () => {
  const origFetch = global.fetch;

  afterEach(() => {
    global.fetch = origFetch;
  });

  it('leaves Mixed and non-Mixed order untouched when shuffleSeed is omitted', async () => {
    const ids = ['c01', 'c02', 'c03', 'c04', 'c05', 'c06'];
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => epornerPayload(ids),
    })) as unknown as typeof fetch;

    const r1 = await fetchAdultVideos({ categoryQuery: 'japanese', page: 1 });
    const r2 = await fetchAdultVideos({ categoryQuery: 'japanese', page: 1 });
    expect(r1.items.map((x) => x.id)).toEqual(ids);
    expect(r2.items.map((x) => x.id)).toEqual(ids);
  });

  it('shuffles both Mixed and non-Mixed category feeds deterministically when shuffleSeed is provided', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `k${String(i).padStart(2, '0')}`);
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => epornerPayload(ids, 8),
    })) as unknown as typeof fetch;

    // Non-Mixed category
    const catUnseeded = await fetchAdultVideos({ categoryQuery: 'japanese', page: 1 });
    const catSeedA1 = await fetchAdultVideos({ categoryQuery: 'japanese', page: 1, shuffleSeed: 1234 });
    const catSeedA2 = await fetchAdultVideos({ categoryQuery: 'japanese', page: 1, shuffleSeed: 1234 });
    const catSeedB = await fetchAdultVideos({ categoryQuery: 'japanese', page: 1, shuffleSeed: 99999 });

    expect(catSeedA1.items.map((x) => x.id)).toEqual(catSeedA2.items.map((x) => x.id));
    expect(catSeedA1.items.map((x) => x.id)).not.toEqual(catUnseeded.items.map((x) => x.id));
    expect(catSeedA1.items.map((x) => x.id)).not.toEqual(catSeedB.items.map((x) => x.id));
    expect(catSeedA1.totalPages).toBe(8);

    // Mixed feed with seenIds promoting unseen tail items
    const mixedSeen = new Set(['k00', 'k01', 'k02', 'k03']);
    const mixedShuffled = await fetchAdultVideos({
      categoryQuery: '__mixed__',
      page: 1,
      shuffleSeed: 54321,
      seenIds: mixedSeen,
    });
    expect(mixedShuffled.items.map((x) => x.id).sort()).toEqual(ids.slice().sort());
    expect(mixedSeen.has(mixedShuffled.items[0].id)).toBe(false);
  });

  it('AdultVaultScreen persists only capped opaque seen IDs and keeps shuffle disabled for keyword searches', () => {
    const src = readFileSync(
      resolve(__dirname, '../src/screens/AdultVaultScreen.tsx'),
      'utf8',
    );
    expect(src).toContain('VIP_SEEN_IDS_KEY');
    expect(src).toContain('VIP_SEEN_IDS_CAP = 240');
    expect(src).toContain('pickNextRotatedPage');
    expect(src).toContain('shuffleSeed: seed');
    expect(src).toContain('const canShuffle = !query.trim()');
  });
});
