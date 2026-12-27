import { useEffect, useState } from 'react';
import { pickTrailerKey, TMDBService } from '@/src/services/TMDBService';
import { buildTitleProviderLinks } from '@/src/services/providerDiscovery';
import {
  isMovie,
  type CastMember,
  type ContentProviderLink,
  type CrewMember,
  type Episode,
  type MediaItem,
  type MovieDetails,
  type Season,
  type TVShowDetails,
  type VideoResult,
} from '@/src/types';

interface DetailState {
  /** Identity of the title this snapshot belongs to, so a reused screen never
   * shows the previous item's details while the new requests are in flight. */
  key: string;
  loading: boolean;
  error: string | null;
  details: MovieDetails | TVShowDetails | null;
  trailerKey: string | null;
  videos: VideoResult[];
  similar: MediaItem[];
  seasons: Season[];
  cast: CastMember[];
  crew: CrewMember[];
  certification: string | null;
  logoPath: string | null;
  watchProviders: ContentProviderLink[];
}

const INITIAL_STATE: DetailState = {
  key: '',
  loading: true,
  error: null,
  details: null,
  trailerKey: null,
  videos: [],
  similar: [],
  seasons: [],
  cast: [],
  crew: [],
  certification: null,
  logoPath: null,
  watchProviders: [],
};

const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : 'Failed to load.';

const seasonsFrom = (details: TVShowDetails): Season[] =>
  [...(details.seasons ?? [])]
    .filter((s) => s.season_number > 0)
    .sort((a, b) => a.season_number - b.season_number);

/**
 * Loads a title's detail payload progressively.
 *
 * The primary `details` call (which carries the season list for a TV show) is
 * committed on its own, so the screen can render its header, season picker and
 * episode list as soon as one response lands. Videos / similar / credits /
 * certification / images / watch providers are secondary: each fills in when its
 * own promise resolves, and a failure or a stalled retry there can no longer hold
 * back the seasons or blank the whole screen.
 */
export const useDetailData = (item: MediaItem, preferredRegion = 'US') => {
  const movie = isMovie(item);
  const itemKey = `${movie ? 'movie' : 'tv'}:${item.id}`;
  const [rawState, setState] = useState<DetailState>(() => ({
    ...INITIAL_STATE,
    key: itemKey,
  }));
  const state =
    rawState.key === itemKey
      ? rawState
      : { ...INITIAL_STATE, key: itemKey };

  useEffect(() => {
    let cancelled = false;
    setState((prev) =>
      prev.key === itemKey && prev.loading && prev.details === null
        ? prev
        : { ...INITIAL_STATE, key: itemKey },
    );

    const patch = (next: Partial<DetailState>) => {
      if (cancelled) return;
      setState((prev) => ({ ...prev, ...next, key: itemKey }));
    };

    const mediaPrefix = movie ? 'movie' : 'tv';

    if (movie) {
      TMDBService.getMovieDetails(item.id)
        .then((details) =>
          patch({ details, loading: false, error: null, seasons: [] }),
        )
        .catch((err) => patch({ loading: false, error: errorMessage(err) }));

      TMDBService.getMovieVideos(item.id)
        .then((videos) =>
          patch({
            trailerKey: pickTrailerKey(videos),
            videos: videos.results ?? [],
          }),
        )
        .catch(() => {});

      TMDBService.getSimilarMovies(item.id)
        .then((similar) =>
          patch({
            similar: similar.results.map((m) => ({
              ...m,
              media_type: 'movie',
            })),
          }),
        )
        .catch(() => {});

      TMDBService.getMovieCredits(item.id)
        .then((credits) =>
          patch({ cast: credits.cast ?? [], crew: credits.crew ?? [] }),
        )
        .catch(() => {});
    } else {
      TMDBService.getTVShowDetails(item.id)
        .then((details) =>
          patch({
            details,
            loading: false,
            error: null,
            seasons: seasonsFrom(details),
          }),
        )
        .catch((err) => patch({ loading: false, error: errorMessage(err) }));

      TMDBService.getTVShowVideos(item.id)
        .then((videos) =>
          patch({
            trailerKey: pickTrailerKey(videos),
            videos: videos.results ?? [],
          }),
        )
        .catch(() => {});

      TMDBService.getSimilarTVShows(item.id)
        .then((similar) =>
          patch({
            similar: similar.results.map((t) => ({
              ...t,
              media_type: 'tv',
            })),
          }),
        )
        .catch(() => {});

      TMDBService.getTVShowCredits(item.id)
        .then((credits) =>
          patch({ cast: credits.cast ?? [], crew: credits.crew ?? [] }),
        )
        .catch(() => {});
    }

    TMDBService.getCertification(item.id, mediaPrefix)
      .then((certification) => patch({ certification: certification ?? null }))
      .catch(() => {});

    const imagesRequest = movie
      ? TMDBService.getMovieImages(item.id)
      : TMDBService.getTVImages(item.id);
    imagesRequest
      .then((images) => patch({ logoPath: TMDBService.pickLogoPath(images.logos) }))
      .catch(() => {});

    TMDBService.getTitleWatchProviders(item.id, mediaPrefix)
      .then((wp) =>
        patch({ watchProviders: buildTitleProviderLinks(wp, preferredRegion) }),
      )
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [item.id, itemKey, movie, preferredRegion]);

  return state;
};

interface SeasonEpisodesState {
  tvId: number | null;
  season: number | null;
  episodes: Episode[];
  loading: boolean;
  /** True when the fetch failed — distinct from a season with no episodes. */
  error: boolean;
}

/**
 * Loads episodes for a given TV season on demand.
 *
 * Stale responses from a previous season are ignored (effect cleanup flips a
 * `cancelled` flag), and an already-cached season is read synchronously so
 * switching back never tears the episode list down to a spinner first.
 */
export const useSeasonEpisodes = (tvId: number, seasonNumber: number | null) => {
  const [state, setState] = useState<SeasonEpisodesState>(() => {
    const cached =
      seasonNumber != null
        ? TMDBService.getCachedSeasonDetails(tvId, seasonNumber)
        : undefined;
    if (seasonNumber != null && cached) {
      return {
        tvId,
        season: seasonNumber,
        episodes: cached.episodes ?? [],
        loading: false,
        error: false,
      };
    }
    return { tvId: null, season: null, episodes: [], loading: false, error: false };
  });

  useEffect(() => {
    if (seasonNumber == null) {
      setState((prev) =>
        prev.season === null && prev.tvId === null && !prev.loading
          ? prev
          : { tvId: null, season: null, episodes: [], loading: false, error: false },
      );
      return;
    }

    const cached = TMDBService.getCachedSeasonDetails(tvId, seasonNumber);
    if (cached) {
      setState((prev) =>
        prev.tvId === tvId &&
        prev.season === seasonNumber &&
        !prev.loading &&
        prev.episodes === (cached.episodes ?? [])
          ? prev
          : {
              tvId,
              season: seasonNumber,
              episodes: cached.episodes ?? [],
              loading: false,
              error: false,
            },
      );
      return;
    }

    let cancelled = false;
    setState((prev) =>
      prev.tvId === tvId && prev.season === seasonNumber
        ? prev
        : { tvId, season: seasonNumber, episodes: [], loading: true, error: false },
    );

    TMDBService.getSeasonDetails(tvId, seasonNumber)
      .then((data) => {
        if (cancelled) return;
        setState({
          tvId,
          season: seasonNumber,
          episodes: data.episodes ?? [],
          loading: false,
          error: false,
        });
      })
      .catch(() => {
        if (cancelled) return;
        setState({
          tvId,
          season: seasonNumber,
          episodes: [],
          loading: false,
          error: true,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [tvId, seasonNumber]);

  if (seasonNumber == null) {
    return { episodes: [], loading: false, error: false };
  }

  // A cached season is served during the very render that switches to it, so
  // going back to an already-loaded season never flashes the spinner and tears
  // down the episode list.
  const cached = TMDBService.getCachedSeasonDetails(tvId, seasonNumber);
  if (cached) {
    return { episodes: cached.episodes ?? [], loading: false, error: false };
  }

  const matches = state.tvId === tvId && state.season === seasonNumber;
  return {
    episodes: matches ? state.episodes : [],
    loading: !matches || state.loading,
    error: matches ? state.error : false,
  };
};
