import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { MediaItem } from '@/src/types';
import {
  mergeSeedWatchHistory,
  recordWatchHistoryEntry,
  removeWatchHistoryEntry,
  WATCH_HISTORY_STORAGE_KEY,
  watchHistoryKey,
  type WatchHistoryEntry,
} from '@/src/utils/watchHistory';

export type { WatchHistoryEntry };

interface WatchHistoryContextValue {
  entries: WatchHistoryEntry[];
  loaded: boolean;
  recordWatch: (entry: {
    item: MediaItem;
    position: number;
    duration: number;
    season?: number;
    episode?: number;
    watchedAt?: number;
  }) => void;
  remove: (item: Pick<MediaItem, 'id' | 'media_type'>) => void;
  clearAll: () => void;
  getEntry: (item: Pick<MediaItem, 'id' | 'media_type'>) => WatchHistoryEntry | undefined;
}

const WatchHistoryContext = createContext<WatchHistoryContextValue>({
  entries: [],
  loaded: false,
  recordWatch: () => {},
  remove: () => {},
  clearAll: () => {},
  getEntry: () => undefined,
});

export const WatchHistoryProvider = ({ children }: { children: ReactNode }) => {
  const [entries, setEntries] = useState<WatchHistoryEntry[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const raw = await AsyncStorage.getItem(WATCH_HISTORY_STORAGE_KEY);
        if (!active) return;
        if (raw !== null) {
          const parsed = JSON.parse(raw) as WatchHistoryEntry[];
          if (Array.isArray(parsed)) {
            setEntries(parsed);
            return;
          }
        }
        // Seed initial watch history from existing Continue Watching & Finished lists.
        const [cwRaw, finRaw] = await Promise.all([
          AsyncStorage.getItem('flick.continueWatching'),
          AsyncStorage.getItem('flick.finishedMovies'),
        ]);
        if (!active) return;
        const cw = cwRaw ? (JSON.parse(cwRaw) as Parameters<typeof mergeSeedWatchHistory>[0]) : [];
        const fin = finRaw ? (JSON.parse(finRaw) as Parameters<typeof mergeSeedWatchHistory>[1]) : [];
        const seeded = mergeSeedWatchHistory(
          Array.isArray(cw) ? cw : [],
          Array.isArray(fin) ? fin : [],
        );
        setEntries(seeded);
        if (seeded.length > 0) {
          await AsyncStorage.setItem(WATCH_HISTORY_STORAGE_KEY, JSON.stringify(seeded));
        }
      } catch {
        /* ignore corrupt storage */
      } finally {
        if (active) setLoaded(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const persist = useCallback((next: WatchHistoryEntry[]) => {
    AsyncStorage.setItem(WATCH_HISTORY_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const recordWatch = useCallback(
    (incoming: {
      item: MediaItem;
      position: number;
      duration: number;
      season?: number;
      episode?: number;
      watchedAt?: number;
    }) => {
      setEntries((prev) => {
        const next = recordWatchHistoryEntry(prev, incoming);
        if (next !== prev) persist(next);
        return next;
      });
    },
    [persist],
  );

  const remove = useCallback(
    (item: Pick<MediaItem, 'id' | 'media_type'>) => {
      setEntries((prev) => {
        const next = removeWatchHistoryEntry(prev, item);
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const clearAll = useCallback(() => {
    setEntries([]);
    persist([]);
  }, [persist]);

  const getEntry = useCallback(
    (item: Pick<MediaItem, 'id' | 'media_type'>) => {
      const k = watchHistoryKey(item);
      return entries.find((e) => watchHistoryKey(e.item) === k);
    },
    [entries],
  );

  const value = useMemo(
    () => ({ entries, loaded, recordWatch, remove, clearAll, getEntry }),
    [entries, loaded, recordWatch, remove, clearAll, getEntry],
  );

  return (
    <WatchHistoryContext.Provider value={value}>
      {children}
    </WatchHistoryContext.Provider>
  );
};

export const useWatchHistory = () => useContext(WatchHistoryContext);
