import { readFileSync } from 'node:fs';
import path from 'node:path';

const mockAsyncStore = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async (k: string) => mockAsyncStore.get(k) ?? null),
  setItem: jest.fn(async (k: string, v: string) => {
    mockAsyncStore.set(k, v);
  }),
  removeItem: jest.fn(async (k: string) => {
    mockAsyncStore.delete(k);
  }),
}));

import {
  clearReopenResume,
  consumeReopenResume,
  formatPlaybackTime,
  resetReopenSessionForTests,
  saveReopenResume,
  shouldOfferReopenResume,
} from '@/src/utils/reopenResume';
import {
  mergeSeedWatchHistory,
  recordWatchHistoryEntry,
  removeWatchHistoryEntry,
} from '@/src/utils/watchHistory';
import type { MediaItem } from '@/src/types';

const movie = (id: number, title = `Movie ${id}`): MediaItem => ({
  id,
  media_type: 'movie',
  title,
  overview: '',
  poster_path: '/p.jpg',
  backdrop_path: '/b.jpg',
  vote_average: 7.5,
  genre_ids: [],
});

const series = (id: number, name = `Show ${id}`): MediaItem => ({
  id,
  media_type: 'tv',
  name,
  overview: '',
  poster_path: '/s.jpg',
  backdrop_path: '/sb.jpg',
  vote_average: 8.1,
  genre_ids: [],
});

beforeEach(() => {
  mockAsyncStore.clear();
  resetReopenSessionForTests();
  jest.clearAllMocks();
});

describe('reopenResume checkpoint', () => {
  it('formats timestamps for minutes and hours', () => {
    expect(formatPlaybackTime(65)).toBe('1:05');
    expect(formatPlaybackTime(3661)).toBe('1:01:01');
  });

  it('offers resume when closed mid-playback and consumes once on reopen', async () => {
    const now = 1_700_000_000_000;
    await saveReopenResume({
      item: movie(42),
      position: 540,
      duration: 3600,
      updatedAt: now,
    });

    const first = await consumeReopenResume(now + 10_000);
    expect(first?.item.id).toBe(42);
    expect(first?.position).toBe(540);

    // Second call in same session returns null and storage was cleared.
    expect(await consumeReopenResume(now + 20_000)).toBeNull();
  });

  it('ignores accidental <10s watches, completed watches (>95%), and stale entries', () => {
    const now = 1_700_000_000_000;
    expect(
      shouldOfferReopenResume(
        { item: movie(1), position: 6, duration: 1000, updatedAt: now },
        now,
      ),
    ).toBe(false);
    expect(
      shouldOfferReopenResume(
        { item: movie(1), position: 980, duration: 1000, updatedAt: now },
        now,
      ),
    ).toBe(false);
    expect(
      shouldOfferReopenResume(
        { item: movie(1), position: 300, duration: 1000, updatedAt: now - 8 * 86_400_000 },
        now,
      ),
    ).toBe(false);
  });

  it('clears cleanly when exiting player normally', async () => {
    const now = 1_700_000_000_000;
    await saveReopenResume({
      item: movie(7),
      position: 120,
      duration: 2400,
      updatedAt: now,
    });
    await clearReopenResume();
    expect(await consumeReopenResume(now + 1000)).toBeNull();
  });
});

describe('watchHistory', () => {
  it('records both in-progress and finished content without dropping completed movies', () => {
    let entries = recordWatchHistoryEntry([], {
      item: movie(10),
      position: 420,
      duration: 1800,
      watchedAt: 1000,
    });
    expect(entries).toHaveLength(1);
    expect(entries[0].completed).toBe(false);

    entries = recordWatchHistoryEntry(entries, {
      item: movie(10),
      position: 1750,
      duration: 1800,
      watchedAt: 2000,
    });
    expect(entries).toHaveLength(1);
    expect(entries[0].completed).toBe(true);

    entries = recordWatchHistoryEntry(entries, {
      item: series(20),
      position: 300,
      duration: 2400,
      season: 2,
      episode: 5,
      watchedAt: 3000,
    });
    expect(entries).toHaveLength(2);
    expect(entries[0].season).toBe(2);
    expect(entries[0].episode).toBe(5);

    entries = removeWatchHistoryEntry(entries, movie(10));
    expect(entries).toHaveLength(1);
    expect(entries[0].item.id).toBe(20);
  });

  it('seeds initial history from existing continue-watching and finished lists cleanly', () => {
    const seeded = mergeSeedWatchHistory(
      [{ item: movie(1), position: 150, duration: 1000, updatedAt: 500 }],
      [{ item: movie(2), finishedAt: 800 }],
    );
    expect(seeded.map((e) => e.item.id)).toEqual([2, 1]);
    expect(seeded[0].completed).toBe(true);
    expect(seeded[1].completed).toBe(false);
  });

  it('keeps Audio and Subtitles in strictly separate sections in PlayerSettingsDrawer', () => {
    const drawer = readFileSync(
      path.resolve(__dirname, '../src/components/player/PlayerSettingsDrawer.tsx'),
      'utf8',
    );
    expect(drawer).toContain('<SettingsSection title="Audio">');
    expect(drawer).toContain('<SettingsSection title="Subtitles">');
    expect(drawer).not.toContain('title="Audio & subtitles"');
  });
});
