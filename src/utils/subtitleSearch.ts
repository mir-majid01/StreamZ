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
  if (outcome.wyzieError) errors.push(`Wyzie: ${outcome.wyzieError}`);
  if (outcome.vdrkError) errors.push(`VDRK: ${outcome.vdrkError}`);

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
