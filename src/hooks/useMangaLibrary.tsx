import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSession } from '@/src/firebase/auth/SessionProvider';
import type { MangaItem } from '@/src/services/MangaService';

const KEY_PREFIX = 'streamz.mangaLibrary.';

export type MangaReadingMode = 'vertical' | 'paged';

export interface MangaReadProgress {
  mangaId: string;
  title: string;
  coverUrl?: string;
  chapterId: string;
  chapterLabel: string;
  pageIndex: number;
  totalPages: number;
  updatedAt: number;
}

export interface MangaLibraryState {
  bookmarks: MangaItem[];
  history: MangaReadProgress[];
  readingMode: MangaReadingMode;
  dataSaver: boolean;
}

const DEFAULT_STATE: MangaLibraryState = {
  bookmarks: [],
  history: [],
  readingMode: 'vertical',
  dataSaver: true,
};

export const mangaLibraryKeyFor = (uid: string | null | undefined): string =>
  `${KEY_PREFIX}${uid?.trim() || 'guest'}`;

export const useMangaLibrary = () => {
  const { user } = useSession();
  const storageKey = mangaLibraryKeyFor(user?.uid);
  const [state, setState] = useState<MangaLibraryState>(DEFAULT_STATE);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(storageKey)
      .then((raw) => {
        if (!active) return;
        if (!raw) {
          setState(DEFAULT_STATE);
          return;
        }
        try {
          const parsed = JSON.parse(raw) as Partial<MangaLibraryState>;
          setState({
            bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
            history: Array.isArray(parsed.history) ? parsed.history : [],
            readingMode: parsed.readingMode === 'paged' ? 'paged' : 'vertical',
            dataSaver: parsed.dataSaver !== false,
          });
        } catch {
          setState(DEFAULT_STATE);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [storageKey]);

  const persist = useCallback(
    (updater: (prev: MangaLibraryState) => MangaLibraryState) => {
      setState((prev) => {
        const next = updater(prev);
        AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [storageKey],
  );

  const toggleBookmark = useCallback(
    (manga: MangaItem) => {
      persist((prev) => {
        const exists = prev.bookmarks.some((b) => b.id === manga.id);
        const bookmarks = exists
          ? prev.bookmarks.filter((b) => b.id !== manga.id)
          : [manga, ...prev.bookmarks].slice(0, 100);
        return { ...prev, bookmarks };
      });
    },
    [persist],
  );

  const isBookmarked = useCallback(
    (mangaId: string) => state.bookmarks.some((b) => b.id === mangaId),
    [state.bookmarks],
  );

  const recordProgress = useCallback(
    (progress: Omit<MangaReadProgress, 'updatedAt'>) => {
      persist((prev) => {
        const entry: MangaReadProgress = {
          ...progress,
          updatedAt: Date.now(),
        };
        const history = [
          entry,
          ...prev.history.filter((h) => h.mangaId !== progress.mangaId),
        ].slice(0, 60);
        return { ...prev, history };
      });
    },
    [persist],
  );

  const progressFor = useCallback(
    (mangaId: string): MangaReadProgress | undefined =>
      state.history.find((h) => h.mangaId === mangaId),
    [state.history],
  );

  const setReadingMode = useCallback(
    (readingMode: MangaReadingMode) => {
      persist((prev) => ({ ...prev, readingMode }));
    },
    [persist],
  );

  const setDataSaver = useCallback(
    (dataSaver: boolean) => {
      persist((prev) => ({ ...prev, dataSaver }));
    },
    [persist],
  );

  return {
    loaded,
    bookmarks: state.bookmarks,
    history: state.history,
    readingMode: state.readingMode,
    dataSaver: state.dataSaver,
    toggleBookmark,
    isBookmarked,
    recordProgress,
    progressFor,
    setReadingMode,
    setDataSaver,
  };
};
