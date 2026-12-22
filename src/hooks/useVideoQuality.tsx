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
import type { Variant } from '@/src/utils/hlsVariants';

export { initialHeightCapForThroughput } from '@/src/utils/streamQuality';

const STORAGE_KEY = 'flick.videoQuality';
const DATA_SAVER_KEY = 'flick.dataSaver';
/** Data-saver caps new streams at 480p to limit mobile-data use. */
export const DATA_SAVER_MAX_HEIGHT = 480;

/**
 * Fixed quality tiers exposed in Settings. Actual playback variants come from
 * the HLS master playlist and vary per stream; `pickInitial` maps a tier to
 * the closest available variant.
 */
export type QualityPreference =
  | 'auto'
  | '1080p'
  | '720p'
  | '480p'
  | '360p';

export const QUALITY_PREFERENCES: {
  value: QualityPreference;
  label: string;
  targetHeight: number | null;
}[] = [
  { value: 'auto', label: 'Auto', targetHeight: null },
  { value: '1080p', label: '1080p', targetHeight: 1080 },
  { value: '720p', label: '720p', targetHeight: 720 },
  { value: '480p', label: '480p', targetHeight: 480 },
  { value: '360p', label: '360p', targetHeight: 360 },
];

const DEFAULT_PREFERENCE: QualityPreference = 'auto';

interface VideoQualityContextValue {
  preference: QualityPreference;
  setPreference: (next: QualityPreference) => void;
  dataSaver: boolean;
  setDataSaver: (next: boolean) => void;
  /**
   * False until the persisted preference/data-saver reads have settled.
   * Consumers that make one-shot decisions from the preference (the
   * player's initial-quality pin) must wait for this, or they latch the
   * `auto`/off defaults and never apply the stored choice.
   */
  hydrated: boolean;
  /** Effective height cap (`preference` + data-saver), `null` for Auto. */
  effectiveTargetHeight: number | null;
  /**
   * Pick the closest variant to the current preference. Returns `null` for
   * `auto` (or when the list is empty) so the caller keeps the original
   * master playlist URI (ABR).
   */
  pickInitial: (variants: Variant[]) => Variant | null;
}

const VideoQualityContext = createContext<VideoQualityContextValue>({
  preference: DEFAULT_PREFERENCE,
  setPreference: () => {},
  dataSaver: false,
  setDataSaver: () => {},
  // No provider: the defaults are final, so nothing is left to hydrate.
  hydrated: true,
  effectiveTargetHeight: null,
  pickInitial: () => null,
});

const targetHeightFor = (pref: QualityPreference): number | null =>
  QUALITY_PREFERENCES.find((p) => p.value === pref)?.targetHeight ?? null;

/** Effective cap: data-saver wins over Auto and higher tiers. */
export const effectiveTargetHeight = (
  pref: QualityPreference,
  dataSaver: boolean,
): number | null => {
  const target = targetHeightFor(pref);
  if (!dataSaver) return target;
  return target == null
    ? DATA_SAVER_MAX_HEIGHT
    : Math.min(target, DATA_SAVER_MAX_HEIGHT);
};

/**
 * Closest variant whose height is `<= target`. Falls back to the lowest
 * available variant when nothing fits (e.g. target = 1080 but the highest
 * variant is 720).
 */
const closestVariant = (
  variants: Variant[],
  targetHeight: number,
): Variant | null => {
  if (!variants.length) return null;
  const sorted = [...variants].sort((a, b) => b.height - a.height); // tallest -> shortest
  const capped = sorted.find((v) => v.height <= targetHeight);
  return capped ?? sorted[sorted.length - 1] ?? null;
};

/**
 * Whether the player may make its one-shot initial-quality decision yet.
 * Pure so the latch rules are unit-testable: never before hydration (the
 * stored preference is still unknown), never twice, and not before any
 * variants exist to pick from.
 */
export const shouldApplyInitialQuality = (params: {
  hydrated: boolean;
  variantCount: number;
  alreadyApplied: boolean;
}): boolean =>
  params.hydrated && params.variantCount > 0 && !params.alreadyApplied;

/**
 * Height cap to apply at mount, before the variant list lands, so the
 * first segments are not fetched at full ABR height only to be pinned
 * down a moment later. `null` means no cap: Auto, still hydrating, a
 * rendition is already pinned, the mount cap has been retired (initial
 * pin applied / user picked a quality / stall dropped the pin), or this
 * mount is the pinned-quality retry that must start on adaptive quality.
 */
export const mountQualityCapHeight = (params: {
  hydrated: boolean;
  effectiveTargetHeight: number | null;
  skipInitialQualityPin: boolean;
  hasSelectedVariant: boolean;
  mountCapRetired: boolean;
}): number | null => {
  if (
    !params.hydrated ||
    params.skipInitialQualityPin ||
    params.hasSelectedVariant ||
    params.mountCapRetired
  ) {
    return null;
  }
  const target = params.effectiveTargetHeight;
  return target != null && Number.isFinite(target) && target > 0
    ? target
    : null;
};

export const VideoQualityProvider = ({ children }: { children: ReactNode }) => {
  const [preference, setPref] = useState<QualityPreference>(DEFAULT_PREFERENCE);
  const [dataSaver, setDataSaverState] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const readPreference = AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        if (cancelled || !raw) return;
        const isKnown = QUALITY_PREFERENCES.some((p) => p.value === raw);
        if (isKnown) setPref(raw as QualityPreference);
      })
      .catch(() => {});
    const readDataSaver = AsyncStorage.getItem(DATA_SAVER_KEY)
      .then((raw) => {
        if (!cancelled && raw === '1') setDataSaverState(true);
      })
      .catch(() => {});
    // Hydrated once BOTH reads settle — a failed read counts as settled
    // (defaults stand) so one-shot consumers never wait forever.
    void Promise.all([readPreference, readDataSaver]).then(() => {
      if (!cancelled) setHydrated(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const setPreference = useCallback((next: QualityPreference) => {
    setPref(next);
    AsyncStorage.setItem(STORAGE_KEY, next).catch(() => {});
  }, []);

  const setDataSaver = useCallback((next: boolean) => {
    setDataSaverState(next);
    AsyncStorage.setItem(DATA_SAVER_KEY, next ? '1' : '0').catch(() => {});
  }, []);

  const effectiveTarget = effectiveTargetHeight(preference, dataSaver);

  const pickInitial = useCallback(
    (variants: Variant[]): Variant | null => {
      if (!variants.length) return null;
      if (effectiveTarget == null) return null; // 'auto' -> keep master ABR
      return closestVariant(variants, effectiveTarget);
    },
    [effectiveTarget],
  );

  const value = useMemo(
    () => ({
      preference,
      setPreference,
      dataSaver,
      setDataSaver,
      hydrated,
      effectiveTargetHeight: effectiveTarget,
      pickInitial,
    }),
    [
      preference,
      setPreference,
      dataSaver,
      setDataSaver,
      hydrated,
      effectiveTarget,
      pickInitial,
    ],
  );

  return (
    <VideoQualityContext.Provider value={value}>
      {children}
    </VideoQualityContext.Provider>
  );
};

export const useVideoQuality = () => useContext(VideoQualityContext);

export const getQualityLabel = (pref: QualityPreference): string =>
  QUALITY_PREFERENCES.find((p) => p.value === pref)?.label ?? 'Auto';
