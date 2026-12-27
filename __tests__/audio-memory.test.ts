/**
 * Per-title audio memory: the language picked for one series sticks to that
 * series, keyed `${mediaType}-${id}`, capped LRU, and corrupt storage reads
 * as "no memory" instead of breaking playback.
 */
import {
  AUDIO_MEMORY_MAX_ENTRIES,
  AUDIO_MEMORY_STORAGE_KEY,
  audioMemoryKey,
  getTitleAudioLanguage,
  parseAudioMemoryStore,
  serializeAudioMemoryStore,
  setTitleAudioLanguage,
  type AudioMemoryStore,
} from '@/src/utils/audioMemory';

describe('audioMemoryKey', () => {
  it('keys by media type and id', () => {
    expect(AUDIO_MEMORY_STORAGE_KEY).toBe('streamz.audioByTitle.v1');
    expect(audioMemoryKey('tv', 1399)).toBe('tv-1399');
    expect(audioMemoryKey('movie', '550')).toBe('movie-550');
    expect(audioMemoryKey(' TV ', 1399)).toBe('tv-1399');
  });

  it('refuses to key an unnameable title', () => {
    expect(audioMemoryKey('', 1)).toBe('');
    expect(audioMemoryKey('tv', '')).toBe('');
    expect(audioMemoryKey(null, null)).toBe('');
    expect(audioMemoryKey(undefined, undefined)).toBe('');
  });
});

describe('get/setTitleAudioLanguage', () => {
  it('remembers a normalized pick per title without mutating the input', () => {
    const empty: AudioMemoryStore = {};
    const next = setTitleAudioLanguage(empty, 'tv', 1399, 'hin', 1000);
    expect(empty).toEqual({});
    expect(next).toEqual({ 'tv-1399': { code: 'hi', updatedAt: 1000 } });
    expect(getTitleAudioLanguage(next, 'tv', 1399)).toBe('hi');
    // Same id, different media type: a different title.
    expect(getTitleAudioLanguage(next, 'movie', 1399)).toBeNull();
    expect(getTitleAudioLanguage(next, 'tv', 42)).toBeNull();
  });

  it('overwrites the pick and refreshes its timestamp', () => {
    const store = setTitleAudioLanguage({}, 'tv', 1, 'hi', 1000);
    const next = setTitleAudioLanguage(store, 'tv', 1, 'bn-IN', 2000);
    expect(next).toEqual({ 'tv-1': { code: 'bn', updatedAt: 2000 } });
  });

  it('ignores un-normalizable codes and unnameable titles', () => {
    const store = setTitleAudioLanguage({}, 'tv', 1, 'hi', 1000);
    expect(setTitleAudioLanguage(store, 'tv', 1, 'und', 2000)).toBe(store);
    expect(setTitleAudioLanguage(store, 'tv', 1, '', 2000)).toBe(store);
    expect(setTitleAudioLanguage(store, '', 1, 'en', 2000)).toBe(store);
    expect(getTitleAudioLanguage(store, '', 1)).toBeNull();
  });
});

describe('cap / LRU eviction', () => {
  it(`keeps only the ${AUDIO_MEMORY_MAX_ENTRIES} most recently updated titles`, () => {
    let store: AudioMemoryStore = {};
    for (let i = 0; i < AUDIO_MEMORY_MAX_ENTRIES + 5; i += 1) {
      store = setTitleAudioLanguage(store, 'tv', i, 'hi', 1000 + i);
    }
    expect(Object.keys(store)).toHaveLength(AUDIO_MEMORY_MAX_ENTRIES);
    // The five oldest fell out; the newest stayed.
    expect(getTitleAudioLanguage(store, 'tv', 0)).toBeNull();
    expect(getTitleAudioLanguage(store, 'tv', 4)).toBeNull();
    expect(getTitleAudioLanguage(store, 'tv', 5)).toBe('hi');
    expect(
      getTitleAudioLanguage(store, 'tv', AUDIO_MEMORY_MAX_ENTRIES + 4),
    ).toBe('hi');
  });

  it('re-picking an old title protects it from eviction', () => {
    let store: AudioMemoryStore = {};
    for (let i = 0; i < AUDIO_MEMORY_MAX_ENTRIES; i += 1) {
      store = setTitleAudioLanguage(store, 'tv', i, 'hi', 1000 + i);
    }
    store = setTitleAudioLanguage(store, 'tv', 0, 'en', 9999);
    store = setTitleAudioLanguage(store, 'tv', 'new', 'bn', 10000);
    expect(getTitleAudioLanguage(store, 'tv', 0)).toBe('en');
    expect(getTitleAudioLanguage(store, 'tv', 1)).toBeNull();
    expect(getTitleAudioLanguage(store, 'tv', 'new')).toBe('bn');
  });
});

describe('parse/serialize', () => {
  it('round-trips a store', () => {
    const store = setTitleAudioLanguage({}, 'movie', 550, 'ml', 1234);
    expect(parseAudioMemoryStore(serializeAudioMemoryStore(store))).toEqual(
      store,
    );
  });

  it('treats corrupt storage as no memory', () => {
    expect(parseAudioMemoryStore(null)).toEqual({});
    expect(parseAudioMemoryStore(undefined)).toEqual({});
    expect(parseAudioMemoryStore('')).toEqual({});
    expect(parseAudioMemoryStore('{not json')).toEqual({});
    expect(parseAudioMemoryStore('[1,2]')).toEqual({});
    expect(parseAudioMemoryStore('"hi"')).toEqual({});
  });

  it('drops entries without a real language, keeps the rest normalized', () => {
    const parsed = parseAudioMemoryStore(
      JSON.stringify({
        'tv-1': { code: 'hin', updatedAt: 10 },
        'tv-2': { code: 'und', updatedAt: 20 },
        'tv-3': { code: 42, updatedAt: 30 },
        'tv-4': 'hi',
        'tv-5': { code: 'Bengali' },
      }),
    );
    expect(parsed).toEqual({
      'tv-1': { code: 'hi', updatedAt: 10 },
      // Missing timestamp counts as oldest, not as a reason to drop the pick.
      'tv-5': { code: 'bn', updatedAt: 0 },
    });
  });
});
