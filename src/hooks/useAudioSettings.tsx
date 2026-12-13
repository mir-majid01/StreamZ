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
import { normalizeAudioLanguageCode } from '@/src/utils/audioTracks';

const STORAGE_KEY = 'streamz.audioSettings.v1';

export interface AudioSettings {
  preferredLanguage: string;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  preferredLanguage: 'en',
};

interface AudioSettingsContextValue {
  settings: AudioSettings;
  loaded: boolean;
  setPreferredLanguage: (code: string) => void;
  reset: () => void;
}

const AudioSettingsContext = createContext<AudioSettingsContextValue>({
  settings: DEFAULT_AUDIO_SETTINGS,
  loaded: false,
  setPreferredLanguage: () => {},
  reset: () => {},
});

export const AudioSettingsProvider = ({ children }: { children: ReactNode }) => {
  const [settings, setSettings] = useState<AudioSettings>(DEFAULT_AUDIO_SETTINGS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        if (!raw) return;
        const parsed = JSON.parse(raw) as Partial<AudioSettings>;
        const lang =
          parsed.preferredLanguage === ''
            ? ''
            : normalizeAudioLanguageCode(parsed.preferredLanguage) || 'en';
        setSettings({ preferredLanguage: lang });
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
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

  const reset = useCallback(() => {
    setSettings(DEFAULT_AUDIO_SETTINGS);
    persist(DEFAULT_AUDIO_SETTINGS);
  }, [persist]);

  const value = useMemo(
    () => ({ settings, loaded, setPreferredLanguage, reset }),
    [settings, loaded, setPreferredLanguage, reset],
  );

  return (
    <AudioSettingsContext.Provider value={value}>
      {children}
    </AudioSettingsContext.Provider>
  );
};

export const useAudioSettings = () => useContext(AudioSettingsContext);
