/**
 * A failed season/episode fetch must not look like a series finale.
 * useNextEpisode used to resolve {nextEpisode:null, loading:false} when
 * TMDB requests rejected, so PlayerCore showed "series ended" and backed
 * out on a plain network failure.
 */
import * as React from 'react';

const TestRenderer: any = require('react-test-renderer');
const act = TestRenderer.act ?? (React as any).act;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mockGetTVShowDetails = jest.fn();
const mockGetSeasonDetails = jest.fn();

jest.mock('@/src/services/TMDBService', () => ({
  TMDBService: {
    getTVShowDetails: (...a: any[]) => mockGetTVShowDetails(...a),
    getSeasonDetails: (...a: any[]) => mockGetSeasonDetails(...a),
    getCachedSeasonDetails: () => undefined,
  },
  pickTrailerKey: () => null,
}));

import { useNextEpisode } from '@/src/hooks/useNextEpisode';

const item: any = { id: 42, media_type: 'tv', name: 'Show' };

const renderHook = async () => {
  let result: any;
  const Probe = () => {
    result = useNextEpisode(item, 1, 1, true);
    return null;
  };
  await act(async () => {
    TestRenderer.create(React.createElement(Probe));
  });
  // Flush promise chains from the effects.
  await act(async () => {});
  await act(async () => {});
  return () => result;
};

describe('useNextEpisode fetch failure', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reports error (not finale) when season episodes fail to load', async () => {
    mockGetTVShowDetails.mockResolvedValue({
      seasons: [{ season_number: 1, episode_count: 2 }],
    });
    mockGetSeasonDetails.mockRejectedValue(new Error('offline'));
    const get = await renderHook();
    expect(get().nextEpisode).toBeNull();
    expect(get().error).toBe(true);
  });

  it('reports error when the season list fails to load', async () => {
    mockGetTVShowDetails.mockRejectedValue(new Error('offline'));
    mockGetSeasonDetails.mockResolvedValue({
      episodes: [{ episode_number: 1, air_date: '2020-01-01' }],
    });
    const get = await renderHook();
    expect(get().nextEpisode).toBeNull();
    expect(get().error).toBe(true);
  });

  it('still resolves a real next episode on success', async () => {
    mockGetTVShowDetails.mockResolvedValue({
      seasons: [{ season_number: 1, episode_count: 2 }],
    });
    mockGetSeasonDetails.mockResolvedValue({
      episodes: [
        { episode_number: 1, air_date: '2020-01-01' },
        { episode_number: 2, air_date: '2020-01-08' },
      ],
    });
    const get = await renderHook();
    expect(get().error).toBe(false);
    expect(get().nextEpisode?.episode.episode_number).toBe(2);
  });
});
