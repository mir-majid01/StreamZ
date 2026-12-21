/**
 * Anime identity derivation.
 *
 * Anime = TMDB Animation genre (16) AND Japanese/Korean original language
 * — the same definition the anime catalog discover query uses. Genre 16
 * alone matches Pixar/Disney; language alone matches live-action J/K-drama.
 *
 * Tri-state result:
 * - true/false when metadata definitively decides (metadata beats any
 *   route hint, so a non-anime remote match inside the anime catalog, or
 *   an anime title opened from Search/Home, is classified correctly);
 * - the route hint when metadata is missing (persisted items, catalog
 *   authority for the VIP/anime surfaces);
 * - undefined when neither knows (callers treat as permissive, e.g.
 *   Tooniboy stub gating only blocks on explicit false).
 */
export interface AnimeIdentitySource {
  genre_ids?: number[];
  genres?: Array<{ id: number }>;
  original_language?: string;
}

const ANIMATION_GENRE_ID = 16;

export const resolveAnimeIdentity = (
  item: AnimeIdentitySource | null | undefined,
  routeHint?: boolean,
  details?: AnimeIdentitySource | null,
): boolean | undefined => {
  const genreIds =
    item?.genre_ids ??
    item?.genres?.map((g) => g.id) ??
    details?.genre_ids ??
    details?.genres?.map((g) => g.id);
  const language = (
    item?.original_language ?? details?.original_language
  )?.toLowerCase();

  const hasGenreInfo = Array.isArray(genreIds) && genreIds.length > 0;
  const isAnimation = hasGenreInfo
    ? genreIds.includes(ANIMATION_GENRE_ID)
    : undefined;
  const isJaKo = language ? language === 'ja' || language === 'ko' : undefined;

  if (isAnimation === true && isJaKo === true) return true;
  if (isAnimation === false || isJaKo === false) return false;
  return routeHint;
};
