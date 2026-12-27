/**
 * Per-series last-successful source memory.
 *
 * Episode 1 finally played from server X via extractor Y on host Z; episode
 * 2 used to start from zero — configured server first, ranking blind to
 * what just worked — and could burn the selection window re-discovering
 * dead candidates. This remembers, per series (keyed by title, NOT episode,
 * so the next episode inherits it), the {serverId, extractor, host} that
 * last actually reached playback, so ranking can boost that extractor/host
 * and an in-session episode switch can start on that server.
 *
 * Mirrors the `audioMemory` pattern: a pure store module (parse / serialize
 * / get / set) with persistence left to the screen that owns AsyncStorage.
 * Only identity fields are stored — never a stream URI, path, query or
 * header, which can carry signed tokens. Host is hostname-only.
 */

export const SOURCE_MEMORY_STORAGE_KEY = 'streamz.sourceByTitle.v1';

/** Most titles remembered; beyond this the least-recently-updated drops out. */
export const SOURCE_MEMORY_MAX_ENTRIES = 200;

export interface SourceMemoryEntry {
  /** Playback server that delivered the successful stream. */
  serverId: string;
  /** Extractor that produced it (e.g. `vidrock`); '' when not applicable. */
  extractor: string;
  /** Hostname only of the successful stream; null when unknown. */
  host: string | null;
  /** Epoch ms of the success; drives LRU eviction. */
  updatedAt: number;
}

export type SourceMemoryStore = Record<string, SourceMemoryEntry>;

/**
 * Identity of one title/series: `${mediaType}-${id}` (same key shape as
 * `audioMemoryKey`). Returns '' when either part is missing.
 */
export const sourceMemoryKey = (
  mediaType: string | null | undefined,
  id: string | number | null | undefined,
): string => {
  const type = (mediaType ?? '').trim().toLowerCase();
  const titleId = id == null ? '' : String(id).trim();
  if (!type || !titleId) return '';
  return `${type}-${titleId}`;
};

const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

const cleanId = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  return ID_RE.test(text) ? text : '';
};

const cleanHost = (value: unknown): string | null => {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return text && text.includes('.') && HOST_RE.test(text) ? text : null;
};

/** Keep the `maxEntries` most recently updated entries (deterministic ties). */
export const pruneSourceMemoryStore = (
  store: SourceMemoryStore,
  maxEntries: number = SOURCE_MEMORY_MAX_ENTRIES,
): SourceMemoryStore => {
  const entries = Object.entries(store);
  if (entries.length <= maxEntries) return { ...store };
  entries.sort((a, b) => {
    if (b[1].updatedAt !== a[1].updatedAt) return b[1].updatedAt - a[1].updatedAt;
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  return Object.fromEntries(entries.slice(0, Math.max(0, maxEntries)));
};

/**
 * Read the stored memory. Anything unreadable is "no memory", never an
 * error. Entries without a usable serverId are dropped; a garbled host
 * degrades to null rather than poisoning ranking.
 */
export const parseSourceMemoryStore = (
  raw: string | null | undefined,
): SourceMemoryStore => {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const store: SourceMemoryStore = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (!key.trim() || !value || typeof value !== 'object') continue;
      const entry = value as Partial<SourceMemoryEntry>;
      const serverId = cleanId(entry.serverId);
      if (!serverId) continue;
      const updatedAt =
        typeof entry.updatedAt === 'number' &&
        Number.isFinite(entry.updatedAt) &&
        entry.updatedAt > 0
          ? entry.updatedAt
          : 0;
      store[key] = {
        serverId,
        extractor: cleanId(entry.extractor),
        host: cleanHost(entry.host),
        updatedAt,
      };
    }
    return pruneSourceMemoryStore(store);
  } catch {
    return {};
  }
};

export const serializeSourceMemoryStore = (store: SourceMemoryStore): string =>
  JSON.stringify(pruneSourceMemoryStore(store));

/** The last-successful source for a title, or null when none recorded. */
export const getTitleSourceMemory = (
  store: SourceMemoryStore,
  mediaType: string | null | undefined,
  id: string | number | null | undefined,
): SourceMemoryEntry | null => {
  const key = sourceMemoryKey(mediaType, id);
  if (!key) return null;
  return store[key] ?? null;
};

/**
 * A new store with this title's success recorded (input is not mutated).
 * An unnameable title or missing serverId returns the store unchanged:
 * forgetting to remember is safe, remembering a guess is not.
 */
export const setTitleSourceMemory = (
  store: SourceMemoryStore,
  mediaType: string | null | undefined,
  id: string | number | null | undefined,
  entry: { serverId?: string | null; extractor?: string | null; host?: string | null },
  now: number = Date.now(),
): SourceMemoryStore => {
  const key = sourceMemoryKey(mediaType, id);
  const serverId = cleanId(entry.serverId);
  if (!key || !serverId) return store;
  return pruneSourceMemoryStore({
    ...store,
    [key]: {
      serverId,
      extractor: cleanId(entry.extractor),
      host: cleanHost(entry.host),
      updatedAt: Number.isFinite(now) && now > 0 ? now : Date.now(),
    },
  });
};
