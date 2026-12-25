/**
 * Region change must refetch Home for the NEW region, and a slow stale
 * wave-1 must never overwrite it. Previously refresh() ran synchronously
 * after setRegion() with the old region still in refs, and wave-1 had no
 * generation guard at all.
 */
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
  },
}));
import * as React from 'react';

const TestRenderer: any = require('react-test-renderer');
const act = TestRenderer.act ?? (React as any).act;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mockRegion = { current: 'US' };
const mockWave1Calls: string[] = [];
const mockWave1Resolvers = new Map<string, (v: any) => void>();

jest.mock('@/src/hooks/useCatalogRegion', () => ({
  useCatalogRegion: () => ({ region: mockRegion.current }),
  getRegionName: (code: string) => code,
}));

jest.mock('@/src/services/homeFeedFetch', () => ({
  fetchHomeWave1: (region: string) => {
    mockWave1Calls.push(region);
    return new Promise((resolve) => mockWave1Resolvers.set(region, resolve));
  },
  wave1IsBlocked: () => false,
  describeWave1Failures: () => null,
  wave1Retryable: () => true,
  posterFailureNotice: () => null,
}));

jest.mock('@/src/services/categories', () => ({
  fetchCategoryPage: jest.fn(async () => []),
}));
jest.mock('@/src/utils/imageHealth', () => ({
  POSTER_FAILURE_THRESHOLD: 5,
  subscribeImageHealth: () => () => {},
}));
jest.mock('@/src/services/tmdbCache', () => ({
  tmdbMetadataCache: { clear: jest.fn() },
}));

import { HomeDataProvider, useHomeData } from '@/src/hooks/useHomeData';

const wave = (title: string) => ({
  movies: [{ id: 1, title, media_type: 'movie' }],
  tv: [],
  failures: [],
});

const setup = async () => {
  let api: any;
  const Probe = () => {
    api = useHomeData();
    return null;
  };
  let renderer: any;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(HomeDataProvider, null, React.createElement(Probe)),
    );
  });
  const rerender = async () => {
    await act(async () => {
      renderer.update(
        React.createElement(HomeDataProvider, null, React.createElement(Probe)),
      );
    });
  };
  return { get: () => api, renderer, rerender };
};

describe('home region refresh', () => {
  beforeEach(() => {
    mockRegion.current = 'US';
    mockWave1Calls.length = 0;
    mockWave1Resolvers.clear();
  });

  it('region flip after prefetch refetches new region; stale wave-1 dropped', async () => {
    const { get, rerender } = await setup();
    let prefetchDone: Promise<void>;
    await act(async () => {
      prefetchDone = get().prefetch();
    });
    expect(mockWave1Calls).toEqual(['US']);

    // Flip region while US wave-1 is still in flight.
    mockRegion.current = 'IN';
    await rerender();
    expect(mockWave1Calls).toContain('IN');

    // New region resolves first, stale US resolves after — hero stays IN.
    await act(async () => {
      mockWave1Resolvers.get('IN')?.(wave('India Movie'));
    });
    await act(async () => {
      mockWave1Resolvers.get('US')?.(wave('US Movie'));
      await prefetchDone!;
    });
    expect(get().hero[0]?.title).toBe('India Movie');
  });

  it('region flip before first prefetch fetches nothing', async () => {
    const { rerender } = await setup();
    mockRegion.current = 'IN';
    await rerender();
    expect(mockWave1Calls).toEqual([]);
  });
});
