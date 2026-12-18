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

export const mergeSubtitleSearchResults = (
  outcome: SubtitleProviderOutcome,
  maxTracks = 80,
): SubtitleSearchMerge => {
  const errors: string[] = [];
  if (outcome.wyzieError) errors.push(`Wyzie: ${outcome.wyzieError}`);
  if (outcome.vdrkError) errors.push(`VDRK: ${outcome.vdrkError}`);

  const seen = new Set<string>();
  const unique: WyzieSubtitle[] = [];
  for (const track of [...outcome.vdrkTracks, ...outcome.wyzieTracks]) {
    if (!track || typeof track.url !== 'string' || !track.url) continue;
    const key = `${track.language}-${track.display}-${track.isHearingImpaired ? 'cc' : 'n'}`;
    if (seen.has(key)) continue;
    seen.add(key);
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
