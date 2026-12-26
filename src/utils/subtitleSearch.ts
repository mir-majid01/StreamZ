import type { WyzieSubtitle } from '@/src/services/WyzieService';
import { normalizeAudioLanguageCode } from '@/src/utils/audioTracks';

/** Stable media identity for subtitle state: TMDB id + media type + season/episode. */
export const subtitleMediaKey = (
  tmdbId: number,
  mediaType?: 'movie' | 'tv',
  season?: number,
  episode?: number,
): string => `${mediaType ?? 'movie'}:${tmdbId}:${season ?? ''}:${episode ?? ''}`;

export interface SubtitleProviderOutcome {
  wyzieTracks: WyzieSubtitle[];
  wyzieError: string | null;
  vdrkTracks: WyzieSubtitle[];
  vdrkError: string | null;
}

/**
 * Provider error strings that are known-safe to show in the subtitle drawer:
 * fixed sentences our own services produce (status codes only, no hosts, IPs,
 * env var names, or raw exception text). Anything else — a future provider
 * leaking a raw `err.message`, a server-supplied detail string — is replaced
 * with a generic failure rather than passed through to the UI.
 */
const SAFE_SUBTITLE_ERROR_PATTERNS: RegExp[] = [
  /^search timed out\.?$/i,
  /^timed out\.?$/i,
  /^could not be reached\.?$/i,
  /^search failed\.?$/i,
  /^request failed \(\d{3}\)\.?$/i,
  /^returned (?:an? )?(?:unreadable|empty|unexpected) response\.?$/i,
  /^returned subtitle tracks with no usable URL\.?$/i,
  /^Wyzie search timed out\.$/,
  /^Wyzie request failed \(\d{3}\)$/,
  /^Wyzie returned an unexpected response\.$/,
  /^Subtitle download timed out\.$/,
  /^Couldn't reach the subtitle service\. Check your connection and try again\.$/,
  /^Subtitles aren't available in this build\.$/,
];

/** Map a provider error to drawer-safe text; null stays null. */
export const sanitizeSubtitleErrorMessage = (
  message: string | null | undefined,
): string | null => {
  const trimmed = message?.trim();
  if (!trimmed) return null;
  return SAFE_SUBTITLE_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed))
    ? trimmed
    : 'search failed';
};

/** The one generic subtitle-failure toast text — never a raw error message. */
export const SUBTITLE_TOAST_MESSAGE =
  "Couldn't load subtitles — playback continues without them.";

/**
 * Media identities already toasted this app session. Module-level on purpose:
 * `PlayerCore` remounts on every server failover, and a per-mount ref let the
 * same title re-toast its subtitle failure on each remount. Keyed by
 * `subtitleMediaKey`, so a different title/episode still gets its one toast.
 */
const toastedSubtitleMediaKeys = new Set<string>();
const MAX_TOASTED_SUBTITLE_MEDIA = 100;

/**
 * Claim the one subtitle-failure toast for a media identity. Returns true
 * exactly once per key per app session; later calls (including from remounted
 * players) return false.
 */
export const claimSubtitleToast = (mediaKey: string): boolean => {
  if (!mediaKey || toastedSubtitleMediaKeys.has(mediaKey)) return false;
  if (toastedSubtitleMediaKeys.size >= MAX_TOASTED_SUBTITLE_MEDIA) {
    // Bound the cache: forgetting the oldest identities only risks one repeat
    // toast for a title revisited much later in the session.
    const oldest = toastedSubtitleMediaKeys.values().next().value;
    if (oldest != null) toastedSubtitleMediaKeys.delete(oldest);
  }
  toastedSubtitleMediaKeys.add(mediaKey);
  return true;
};

export const __resetSubtitleToastDedupeForTests = (): void => {
  toastedSubtitleMediaKeys.clear();
};

export interface SubtitleSearchMerge {
  tracks: WyzieSubtitle[];
  /** Set only when no tracks were found and at least one provider failed. */
  error: string | null;
  /** Set when tracks were found but one provider still failed. */
  warning: string | null;
}

/** How many alternate files to remember for one visible subtitle row. */
const MAX_FALLBACK_URLS = 5;

/**
 * All downloadable URLs for a track, primary first, with no duplicates.
 * Providers often list the same language/label more than once (different
 * releases, or the same English track from both VDRK and Wyzie). Keeping
 * those alternates behind one picker row means a dead or cue-less file can
 * fall through to the next copy instead of surfacing "Subtitles unavailable".
 */
export const subtitleCandidateUrls = (
  track: Pick<WyzieSubtitle, 'url' | 'fallbackUrls'>,
): string[] => {
  const out: string[] = [];
  for (const raw of [track.url, ...(track.fallbackUrls ?? [])]) {
    const url = typeof raw === 'string' ? raw.trim() : '';
    if (!url || out.includes(url)) continue;
    out.push(url);
  }
  return out;
};

export const mergeSubtitleSearchResults = (
  outcome: SubtitleProviderOutcome,
  maxTracks = 80,
): SubtitleSearchMerge => {
  const errors: string[] = [];
  const wyzieError = sanitizeSubtitleErrorMessage(outcome.wyzieError);
  const vdrkError = sanitizeSubtitleErrorMessage(outcome.vdrkError);
  if (wyzieError) errors.push(`Wyzie: ${wyzieError}`);
  if (vdrkError) errors.push(`VDRK: ${vdrkError}`);

  const seen = new Map<string, number>();
  const unique: WyzieSubtitle[] = [];
  for (const track of [...outcome.vdrkTracks, ...outcome.wyzieTracks]) {
    if (!track || typeof track.url !== 'string' || !track.url.trim()) continue;
    const key = `${track.language}-${track.display}-${track.isHearingImpaired ? 'cc' : 'n'}`;
    const existingIndex = seen.get(key);
    if (existingIndex != null) {
      const existing = unique[existingIndex];
      const fallbackUrls = subtitleCandidateUrls(existing);
      const additions = subtitleCandidateUrls(track).filter(
        (url) => !fallbackUrls.includes(url),
      );
      if (additions.length === 0) continue;
      const nextFallback = [...(existing.fallbackUrls ?? [])];
      for (const url of additions) {
        if (nextFallback.length >= MAX_FALLBACK_URLS) break;
        if (url === existing.url || nextFallback.includes(url)) continue;
        nextFallback.push(url);
      }
      if (nextFallback.length > 0) {
        unique[existingIndex] = { ...existing, fallbackUrls: nextFallback };
      }
      continue;
    }
    const nextIndex = unique.length;
    seen.set(key, nextIndex);
    unique.push(track);
    if (unique.length >= maxTracks) break;
  }

  if (unique.length === 0 && errors.length > 0) {
    return { tracks: [], error: errors.join(' · '), warning: null };
  }
  return {
    tracks: unique,
    error: null,
    warning:
      errors.length > 0
        ? `Some subtitle providers failed — ${errors.join(' · ')}`
        : null,
  };
};

export interface LoadedSubtitleFile<Cue> {
  url: string;
  text: string;
  cues: Cue[];
}

/**
 * Fetch candidate files for one visible subtitle row in order and return the
 * first one that actually yields cues. A provider can list the same
 * language/label more than once (or both VDRK and Wyzie can carry an English
 * copy); when the first dies or parses to zero cues, the next copy is tried
 * instead of reporting the track as unavailable. Returns null when `isCancelled`
 * flips during an attempt so callers can ignore superseded work.
 */
export const loadFirstReadableSubtitle = async <Cue>(
  urls: string[],
  read: (url: string) => Promise<string>,
  parse: (text: string) => Cue[],
  isCancelled: () => boolean = () => false,
): Promise<LoadedSubtitleFile<Cue> | null> => {
  let lastFailure: unknown = null;
  for (const url of urls) {
    if (isCancelled()) return null;
    try {
      const text = await read(url);
      if (isCancelled()) return null;
      const cues = parse(text);
      if (cues.length > 0) return { url, text, cues };
      lastFailure = new Error(
        text.trim().length > 0
          ? 'That subtitle file downloaded but contains no readable cues.'
          : 'That subtitle file is empty.',
      );
    } catch (err) {
      if (isCancelled()) return null;
      lastFailure = err;
    }
  }
  throw lastFailure ?? new Error('Subtitle download failed.');
};

/**
 * Pick the default-language track. Provider-merged tracks are preferred over
 * extra sidecars so auto-selection lands on the row that carries alternate
 * URLs when one provider copy is dead; stream sidecars remain the fallback
 * when no provider track matches the language.
 */
export const findDefaultSubtitleTrack = <T extends { language: string }>(
  preferred: T[],
  fallback: T[],
  defaultLanguage?: string,
): T | null => {
  const defaultCode = normalizeAudioLanguageCode(defaultLanguage);
  if (!defaultCode) return null;
  return (
    preferred.find(
      (track) => normalizeAudioLanguageCode(track.language) === defaultCode,
    ) ??
    fallback.find(
      (track) => normalizeAudioLanguageCode(track.language) === defaultCode,
    ) ??
    null
  );
};

/**
 * Default-language tracks lead; everything else sorts by display name. Language
 * matching normalizes ISO 639-1/2 and names so `en`, `eng`, and `English`
 * behave as one default language.
 */
export const sortSubtitleTracks = (
  tracks: WyzieSubtitle[],
  defaultLanguage?: string,
): WyzieSubtitle[] => {
  const defaultCode = normalizeAudioLanguageCode(defaultLanguage);
  return [...tracks].sort((a, b) => {
    if (defaultCode) {
      const aDefault =
        normalizeAudioLanguageCode(a.language) === defaultCode ? 0 : 1;
      const bDefault =
        normalizeAudioLanguageCode(b.language) === defaultCode ? 0 : 1;
      if (aDefault !== bDefault) return aDefault - bDefault;
    }
    return a.display.localeCompare(b.display);
  });
};

/** A selected subtitle id is only active while the current list still has it. */
export const resolveSubtitleSelection = (
  tracks: Array<{ id: string }>,
  selectedId: string | null,
): string | null =>
  selectedId != null && tracks.some((t) => t.id === selectedId)
    ? selectedId
    : null;

/** Join distinct subtitle error messages; null when none are present. */
export const combineSubtitleErrors = (
  messages: Array<string | null | undefined>,
): string | null => {
  const unique: string[] = [];
  for (const message of messages) {
    const trimmed = message?.trim();
    if (!trimmed || unique.includes(trimmed)) continue;
    unique.push(trimmed);
  }
  return unique.length > 0 ? unique.join(' · ') : null;
};

/**
 * Hindi subtitle fallback order.
 *
 * When the wanted audio is Hindi but no Hindi dub is language-proven, the
 * user is likely hearing English (or an unconfirmed claim) — Hindi
 * subtitles first, English second. Returns null when the fallback does
 * not apply (wanted is not Hindi, or a proven Hindi dub exists), so the
 * caller's normal default-language behaviour stands.
 */
export const hindiSubtitleFallbackOrder = ({
  wantedAudioLanguage,
  hasProvenHindiDub,
}: {
  wantedAudioLanguage?: string | null;
  hasProvenHindiDub: boolean;
}): string[] | null =>
  normalizeAudioLanguageCode(wantedAudioLanguage) === 'hi' &&
  !hasProvenHindiDub
    ? ['hi', 'en']
    : null;

/** Tracks sorted by an explicit language order, stable within a language. */
export const sortSubtitleTracksByLanguages = <T extends { language: string; display: string }>(
  tracks: readonly T[],
  order: readonly string[],
): T[] => {
  const rank = (track: T) => {
    const index = order.indexOf(normalizeAudioLanguageCode(track.language));
    return index === -1 ? order.length : index;
  };
  return [...tracks].sort(
    (a, b) => rank(a) - rank(b) || a.display.localeCompare(b.display),
  );
};

/** First track matching the language order (Hindi before English). */
export const findSubtitleTrackByLanguages = <T extends { language: string }>(
  preferred: readonly T[],
  fallback: readonly T[],
  order: readonly string[],
): T | null => {
  for (const code of order) {
    const hit =
      preferred.find(
        (track) => normalizeAudioLanguageCode(track.language) === code,
      ) ??
      fallback.find(
        (track) => normalizeAudioLanguageCode(track.language) === code,
      );
    if (hit) return hit;
  }
  return null;
};
