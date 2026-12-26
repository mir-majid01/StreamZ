/**
 * Per-title audio language memory.
 *
 * The global preferred language says what the user usually wants; this says
 * what they actually picked for one series/movie, so episode 2 of a show
 * they switched to Hindi does not silently fall back to the global default.
 * Mirrors the `subtitleSync` pattern: a pure store module (parse / serialize
 * / get / set) with persistence left to the hook that owns AsyncStorage.
 *
 * Only normalized, non-empty language codes are stored — a remembered
 * "und"/unknown would be a guess wearing a preference's clothes.
 */

import { normalizeAudioLanguageCode } from '@/src/utils/audioTracks';

export const AUDIO_MEMORY_STORAGE_KEY = 'streamz.audioByTitle.v1';

/** Most titles remembered; beyond this the least-recently-updated drops out. */
export const AUDIO_MEMORY_MAX_ENTRIES = 200;

export interface AudioMemoryEntry {
  /** Normalized ISO 639-1 code, e.g. `hi`. */
  code: string;
  /** Epoch ms of the last pick for this title; drives LRU eviction. */
  updatedAt: number;
}

export type AudioMemoryStore = Record<string, AudioMemoryEntry>;

/**
 * Identity of one title: `${mediaType}-${id}` (e.g. `tv-1399`, `movie-550`).
 * Returns '' when either part is missing, so callers can no-op instead of
 * remembering a language for a title they cannot name.
 */
export const audioMemoryKey = (
  mediaType: string | null | undefined,
  id: string | number | null | undefined,
): string => {
  const type = (mediaType ?? '').trim().toLowerCase();
  const titleId = id == null ? '' : String(id).trim();
  if (!type || !titleId) return '';
  return `${type}-${titleId}`;
};

/**
 * Keep the `maxEntries` most recently updated entries.
 *
 * Ties break on the key so pruning is deterministic (same store in, same
 * store out) rather than dependent on object iteration order.
 */
export const pruneAudioMemoryStore = (
  store: AudioMemoryStore,
  maxEntries: number = AUDIO_MEMORY_MAX_ENTRIES,
): AudioMemoryStore => {
  const entries = Object.entries(store);
  if (entries.length <= maxEntries) return { ...store };
  entries.sort((a, b) => {
    if (b[1].updatedAt !== a[1].updatedAt) return b[1].updatedAt - a[1].updatedAt;
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  return Object.fromEntries(entries.slice(0, Math.max(0, maxEntries)));
};

/**
 * Read the stored memory.
 *
 * Anything unreadable is "no memory", never an error: a corrupt preference
 * file must not stop the player from starting. Entries whose code does not
 * normalize to a real language are dropped; a missing/garbled timestamp
 * counts as oldest, so it is the first thing LRU eviction removes.
 */
export const parseAudioMemoryStore = (
  raw: string | null | undefined,
): AudioMemoryStore => {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const store: AudioMemoryStore = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (!key.trim() || !value || typeof value !== 'object') continue;
      const entry = value as Partial<AudioMemoryEntry>;
      const code = normalizeAudioLanguageCode(
        typeof entry.code === 'string' ? entry.code : null,
      );
      if (!code) continue;
      const updatedAt =
        typeof entry.updatedAt === 'number' &&
        Number.isFinite(entry.updatedAt) &&
        entry.updatedAt > 0
          ? entry.updatedAt
          : 0;
      store[key] = { code, updatedAt };
    }
    return pruneAudioMemoryStore(store);
  } catch {
    return {};
  }
};

export const serializeAudioMemoryStore = (store: AudioMemoryStore): string =>
  JSON.stringify(pruneAudioMemoryStore(store));

/** The remembered language for a title, or `null` when none was picked. */
export const getTitleAudioLanguage = (
  store: AudioMemoryStore,
  mediaType: string | null | undefined,
  id: string | number | null | undefined,
): string | null => {
  const key = audioMemoryKey(mediaType, id);
  if (!key) return null;
  const code = normalizeAudioLanguageCode(store[key]?.code);
  return code || null;
};

/**
 * A new store with this title's pick recorded (input is not mutated).
 *
 * An un-normalizable code or an unnameable title returns the store
 * unchanged: forgetting to remember is safe, remembering a guess is not.
 */
export const setTitleAudioLanguage = (
  store: AudioMemoryStore,
  mediaType: string | null | undefined,
  id: string | number | null | undefined,
  code: string | null | undefined,
  now: number = Date.now(),
): AudioMemoryStore => {
  const key = audioMemoryKey(mediaType, id);
  const normalized = normalizeAudioLanguageCode(code);
  if (!key || !normalized) return store;
  return pruneAudioMemoryStore({
    ...store,
    [key]: {
      code: normalized,
      updatedAt: Number.isFinite(now) && now > 0 ? now : Date.now(),
    },
  });
};
