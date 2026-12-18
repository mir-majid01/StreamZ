import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  SUBTITLE_SYNC_STORAGE_KEY,
  clampSubtitleSync,
  parseSubtitleSyncStore,
  serializeSubtitleSyncStore,
  subtitleSyncKey,
} from '@/src/utils/subtitleSync';

/**
 * Remember the subtitle sync correction for one (title, subtitle track) pair.
 *
 * The correction is written back to storage, debounced, so that tuning a
 * delay does not mean re-tuning it in the next episode or after a restart.
 * A stored value is only ever applied to the exact track it was measured on:
 * an offset is a property of one subtitle file, not of the app.
 */
export const useSubtitleSync = (
  mediaKey: string | null,
  trackId: string | null,
) => {
  const [store, setStore] = useState<Record<string, number>>({});
  const [loaded, setLoaded] = useState(false);
  const dirtyRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(SUBTITLE_SYNC_STORAGE_KEY)
      .then((raw) => {
        if (!cancelled) setStore(parseSubtitleSyncStore(raw));
      })
      .catch(() => {
        // A missing/unreadable preference file simply means "no corrections".
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist after the store settles. Debounced because the sync control is a
  // stepper: holding a button down would otherwise write on every step.
  useEffect(() => {
    if (!loaded || !dirtyRef.current) return;
    dirtyRef.current = false;
    const timer = setTimeout(() => {
      AsyncStorage.setItem(
        SUBTITLE_SYNC_STORAGE_KEY,
        serializeSubtitleSyncStore(store),
      ).catch(() => {});
    }, 250);
    return () => clearTimeout(timer);
  }, [store, loaded]);

  const key = mediaKey && trackId ? subtitleSyncKey(mediaKey, trackId) : null;
  const offset = key ? store[key] ?? 0 : 0;

  const setOffset = useCallback(
    (next: number) => {
      if (!key) return;
      const clamped = clampSubtitleSync(next);
      setStore((prev) => {
        if ((prev[key] ?? 0) === clamped) return prev;
        const updated = { ...prev };
        if (clamped === 0) {
          delete updated[key];
        } else {
          updated[key] = clamped;
        }
        dirtyRef.current = true;
        return updated;
      });
    },
    [key],
  );

  return { offset, setOffset, loaded };
};
