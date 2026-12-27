import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { normalizeAudioLanguageCode } from '@/src/utils/audioTracks';
import {
  AUDIO_MEMORY_STORAGE_KEY,
  getTitleAudioLanguage,
  parseAudioMemoryStore,
  serializeAudioMemoryStore,
  setTitleAudioLanguage,
  type AudioMemoryStore,
} from '@/src/utils/audioMemory';

const STORAGE_KEY = 'streamz.audioSettings.v1';

export interface AudioSettings {
  preferredLanguage: string;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  preferredLanguage: 'en',
};

interface AudioSettingsContextValue {
  settings: AudioSettings;
  /**
   * True once both the global settings and the per-title audio memory have
   * been read. Wait for this before choosing a track for a title, or the
   * remembered language will arrive after the choice was already made.
   */
  loaded: boolean;
  setPreferredLanguage: (code: string) => void;
  /**
   * The language the user last picked for this title (normalized ISO 639-1),
   * or `null` when they never picked one — fall back to
   * `settings.preferredLanguage` then.
   */
  getTitleLanguage: (
    mediaType: string | null | undefined,
    id: string | number | null | undefined,
  ) => string | null;
  /**
   * Remember a proven pick for this title (persisted, LRU-capped). Call
   * only with a language the stream actually declared — e.g. the picked
   * track's `languageCode` — never a source's claimed dub language.
   * Un-normalizable codes are ignored.
   */
  rememberTitleLanguage: (
    mediaType: string | null | undefined,
    id: string | number | null | undefined,
    code: string | null | undefined,
  ) => void;
  /** Resets the global preference only; per-title memory is kept. */
  reset: () => void;
}

const AudioSettingsContext = createContext<AudioSettingsContextValue>({
  settings: DEFAULT_AUDIO_SETTINGS,
  loaded: false,
  setPreferredLanguage: () => {},
  getTitleLanguage: () => null,
  rememberTitleLanguage: () => {},
  reset: () => {},
});

export const AudioSettingsProvider = ({ children }: { children: ReactNode }) => {
  const [settings, setSettings] = useState<AudioSettings>(DEFAULT_AUDIO_SETTINGS);
  const [audioMemory, setAudioMemory] = useState<AudioMemoryStore>({});
  const [loaded, setLoaded] = useState(false);
  // Mirror for rememberTitleLanguage: computing the next store from a ref
  // keeps persistence out of the state updater (which React may run twice).
  const audioMemoryRef = useRef<AudioMemoryStore>({});

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      AsyncStorage.getItem(STORAGE_KEY).catch(() => null),
      AsyncStorage.getItem(AUDIO_MEMORY_STORAGE_KEY).catch(() => null),
    ])
      .then(([rawSettings, rawMemory]) => {
        if (cancelled) return;
        if (rawSettings) {
          try {
            const parsed = JSON.parse(rawSettings) as Partial<AudioSettings>;
            const lang =
              parsed.preferredLanguage === ''
                ? ''
                : normalizeAudioLanguageCode(parsed.preferredLanguage) || 'en';
            setSettings({ preferredLanguage: lang });
          } catch {
            // Corrupt global settings keep the default, as before.
          }
        }
        // A pick remembered before the load landed wins over the stored copy.
        const memory = {
          ...parseAudioMemoryStore(rawMemory),
          ...audioMemoryRef.current,
        };
        audioMemoryRef.current = memory;
        setAudioMemory(memory);
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = useCallback((next: AudioSettings) => {
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const setPreferredLanguage = useCallback(
    (code: string) => {
      const normalized = code === '' ? '' : normalizeAudioLanguageCode(code) || code;
      setSettings(() => {
        const next: AudioSettings = { preferredLanguage: normalized };
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const getTitleLanguage = useCallback(
    (
      mediaType: string | null | undefined,
      id: string | number | null | undefined,
    ): string | null => getTitleAudioLanguage(audioMemory, mediaType, id),
    [audioMemory],
  );

  const rememberTitleLanguage = useCallback(
    (
      mediaType: string | null | undefined,
      id: string | number | null | undefined,
      code: string | null | undefined,
    ) => {
      const next = setTitleAudioLanguage(
        audioMemoryRef.current,
        mediaType,
        id,
        code,
      );
      if (next === audioMemoryRef.current) return;
      audioMemoryRef.current = next;
      setAudioMemory(next);
      AsyncStorage.setItem(
        AUDIO_MEMORY_STORAGE_KEY,
        serializeAudioMemoryStore(next),
      ).catch(() => {});
    },
    [],
  );

  const reset = useCallback(() => {
    setSettings(DEFAULT_AUDIO_SETTINGS);
    persist(DEFAULT_AUDIO_SETTINGS);
  }, [persist]);

  const value = useMemo(
    () => ({
      settings,
      loaded,
      setPreferredLanguage,
      getTitleLanguage,
      rememberTitleLanguage,
      reset,
    }),
    [
      settings,
      loaded,
      setPreferredLanguage,
      getTitleLanguage,
      rememberTitleLanguage,
      reset,
    ],
  );

  return (
    <AudioSettingsContext.Provider value={value}>
      {children}
    </AudioSettingsContext.Provider>
  );
};

export const useAudioSettings = () => useContext(AudioSettingsContext);
