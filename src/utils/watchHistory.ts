import type { MediaItem } from '@/src/types';

export const WATCH_HISTORY_STORAGE_KEY = 'streamz.watchHistory.v1';
export const MAX_WATCH_HISTORY = 100;
export const MIN_WATCH_HISTORY_SECONDS = 10;
export const WATCH_HISTORY_FINISHED_RATIO = 0.95;

export interface WatchHistoryEntry {
  item: MediaItem;
  position: number;
  duration: number;
  season?: number;
  episode?: number;
  completed: boolean;
  watchedAt: number;
}

export const watchHistoryKey = (item: Pick<MediaItem, 'id' | 'media_type'>): string =>
  `${item.media_type ?? 'movie'}-${item.id}`;

export const isCompletedWatch = (position: number, duration: number): boolean =>
  duration > 0 && position / duration >= WATCH_HISTORY_FINISHED_RATIO;

export const recordWatchHistoryEntry = (
  existing: WatchHistoryEntry[],
  incoming: {
    item: MediaItem;
    position: number;
    duration: number;
    season?: number;
    episode?: number;
    watchedAt?: number;
  },
): WatchHistoryEntry[] => {
  if (!incoming.item || !Number.isFinite(incoming.position)) return existing;
  if (incoming.position < MIN_WATCH_HISTORY_SECONDS) return existing;

  const key = watchHistoryKey(incoming.item);
  const completed = isCompletedWatch(incoming.position, incoming.duration);
  const nextEntry: WatchHistoryEntry = {
    item: incoming.item,
    position: completed && incoming.duration > 0 ? incoming.duration : incoming.position,
    duration: Math.max(0, incoming.duration),
    season: incoming.season,
    episode: incoming.episode,
    completed,
    watchedAt: incoming.watchedAt ?? Date.now(),
  };

  const without = existing.filter((e) => watchHistoryKey(e.item) !== key);
  return [nextEntry, ...without]
    .sort((a, b) => b.watchedAt - a.watchedAt)
    .slice(0, MAX_WATCH_HISTORY);
};

export const removeWatchHistoryEntry = (
  existing: WatchHistoryEntry[],
  item: Pick<MediaItem, 'id' | 'media_type'>,
): WatchHistoryEntry[] => {
  const key = watchHistoryKey(item);
  return existing.filter((e) => watchHistoryKey(e.item) !== key);
};

export const mergeSeedWatchHistory = (
  continueEntries: {
    item: MediaItem;
    position: number;
    duration: number;
    season?: number;
    episode?: number;
    updatedAt: number;
  }[],
  finishedEntries: { item: MediaItem; finishedAt: number }[],
): WatchHistoryEntry[] => {
  const bucket = new Map<string, WatchHistoryEntry>();

  for (const fin of finishedEntries) {
    if (!fin?.item) continue;
    const key = watchHistoryKey(fin.item);
    bucket.set(key, {
      item: fin.item,
      position: 0,
      duration: 0,
      completed: true,
      watchedAt: fin.finishedAt || 0,
    });
  }

  for (const cw of continueEntries) {
    if (!cw?.item) continue;
    const key = watchHistoryKey(cw.item);
    const prev = bucket.get(key);
    const candidate: WatchHistoryEntry = {
      item: cw.item,
      position: cw.position,
      duration: cw.duration,
      season: cw.season,
      episode: cw.episode,
      completed: isCompletedWatch(cw.position, cw.duration),
      watchedAt: cw.updatedAt || 0,
    };
    if (!prev || candidate.watchedAt >= prev.watchedAt) {
      bucket.set(key, candidate);
    }
  }

  return Array.from(bucket.values())
    .sort((a, b) => b.watchedAt - a.watchedAt)
    .slice(0, MAX_WATCH_HISTORY);
};
