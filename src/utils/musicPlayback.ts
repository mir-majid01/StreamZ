/**
 * In-app music playback routing.
 *
 * Every music provider (Spotify, YouTube Music, Apple Music) plays inside
 * StreamZ — selecting an item never kicks the user out to a browser:
 *
 * - **YouTube Music** tracks already carry a real YouTube video id, so they
 *   are a full track immediately.
 * - **Apple Music / Spotify** tracks carry at most a 30-second `previewUrl`.
 *   We first look up the matching full song on YouTube Music (through the
 *   existing worker catalog search) and play that video in the in-app embed.
 *   The preview is only used as a fallback when no full match is found.
 * - **Collections** (albums, playlists, artists) are not a single item. They
 *   resolve to a list of full songs from the same search and are browsed and
 *   played in the in-app overlay rather than handed off externally.
 *
 * The synchronous decision is pure so it can be tested without mounting a
 * player; the async resolver takes the catalog search as a dependency so the
 * full-song matching can be tested without a network.
 */

import type {
  MusicCatalogProvider,
  MusicEntity,
} from '@/src/services/MusicCatalogService';

export type MusicPlayback =
  | { kind: 'youtube'; videoId: string }
  | { kind: 'preview'; url: string }
  | { kind: 'unavailable' };

export interface MusicPlaybackOptions {
  /** YouTube video id resolved for this entity (full-song match). */
  fullVideoId?: string | null;
}

/** Pull `v=` out of a YouTube watch URL. Returns null when there is none. */
export const youtubeVideoIdFromUrl = (url: string): string | null => {
  const match = /[?&]v=([^&]+)/.exec(url);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]) || null;
  } catch {
    return null;
  }
};

/**
 * Decide how to play `entity` from `providerId` without any network.
 *
 * Only `track` items have a playable item; collections return `unavailable`
 * and are expanded by `resolveMusicPlaybackForEntity` into a full-song list.
 */
export const resolveMusicPlayback = (
  entity: MusicEntity,
  providerId: string,
  options: MusicPlaybackOptions = {},
): MusicPlayback => {
  if (entity.kind !== 'track') {
    return { kind: 'unavailable' };
  }

  if (providerId === 'youtube_music') {
    const fromUrl = youtubeVideoIdFromUrl(entity.externalUrl);
    const videoId = fromUrl ?? (entity.id ? String(entity.id) : null);
    if (videoId) return { kind: 'youtube', videoId };
  }

  const fullVideoId = (options.fullVideoId ?? '').trim();
  if (fullVideoId) {
    return { kind: 'youtube', videoId: fullVideoId };
  }

  if (entity.previewUrl) {
    return { kind: 'preview', url: entity.previewUrl };
  }

  return { kind: 'unavailable' };
};

const MUSIC_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'audio',
  'by',
  'clean',
  'coded',
  'color',
  'explicit',
  'for',
  'from',
  'full',
  'hd',
  'hq',
  'in',
  'lyric',
  'lyrics',
  'lyrical',
  'm',
  'music',
  'mv',
  'of',
  'official',
  'on',
  'remaster',
  'remastered',
  'song',
  'the',
  'to',
  'v',
  'version',
  'video',
  'visualizer',
  'with',
]);

const normalizeMusicText = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(?:feat|ft|featuring)\.?\s+.+$/i, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const musicTokens = (value: string): string[] =>
  normalizeMusicText(value)
    .split(' ')
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && !MUSIC_STOP_WORDS.has(token));

/**
 * Search query used to find a full YouTube Music match for a catalog entity.
 */
export const buildMusicSearchQuery = (entity: MusicEntity): string => {
  const title = entity.title.replace(/\s+/g, ' ').trim();
  if (!title) return '';
  if (entity.kind === 'artist') return title.slice(0, 80);

  const subtitle = entity.subtitle.replace(/\s+/g, ' ').trim();
  const subtitleIsMetric = /^\d+(?:\.\d+)?\s*[kmb]?\s+(subscribers|views|listeners|plays)$/i.test(
    subtitle,
  );
  const second = subtitle && !subtitleIsMetric ? subtitle : '';
  return `${title} ${second}`.replace(/\s+/g, ' ').trim().slice(0, 80);
};

/**
 * Pick the best full-track YouTube Music result for a song title + artist.
 * Returns null when nothing matches confidently enough to avoid playing the
 * wrong song.
 */
export const pickBestYouTubeMatch = (
  title: string,
  artist: string,
  candidates: readonly MusicEntity[],
): MusicEntity | null => {
  const titleTokens = musicTokens(title);
  if (titleTokens.length === 0) return null;

  const artistIsDescriptor =
    !artist.trim() ||
    /\b(views|subscribers|listeners|plays)\b/i.test(artist) ||
    /^(apple music|youtube music|editorial)$/i.test(artist.trim());
  const artistTokens = artistIsDescriptor ? [] : musicTokens(artist);

  let best: MusicEntity | null = null;
  let bestScore = 0;

  for (const candidate of candidates) {
    if (candidate.kind !== 'track' || !candidate.id) continue;
    const candidateTitleTokens = new Set(musicTokens(candidate.title));
    const candidateAllTokens = new Set(
      musicTokens(`${candidate.title} ${candidate.subtitle}`),
    );

    const titleHits = titleTokens.filter((token) =>
      candidateTitleTokens.has(token),
    ).length;
    const titleOverlap = titleHits / titleTokens.length;
    if (titleOverlap < 0.5) continue;

    let artistOverlap = 1;
    if (artistTokens.length > 0) {
      const artistHits = artistTokens.filter((token) =>
        candidateAllTokens.has(token),
      ).length;
      artistOverlap = artistHits / artistTokens.length;
    }

    const score = titleOverlap * 0.72 + artistOverlap * 0.28;
    const threshold = artistTokens.length > 0 ? 0.78 : 0.6;
    if (score < threshold) continue;

    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
};

export interface MusicCatalogSearchResultLike {
  configured?: boolean;
  tracks: readonly MusicEntity[];
}

export type MusicCatalogSearchFn = (
  provider: MusicCatalogProvider,
  options: { region: string; query: string; forceRefresh?: boolean },
) => Promise<MusicCatalogSearchResultLike>;

export interface MusicPlaybackResolution {
  playback: MusicPlayback;
  /** Full songs to browse when the selected entity is a collection. */
  tracks: MusicEntity[];
  /** True when the YouTube Music lookup itself failed (network/config). */
  searchFailed: boolean;
}

/**
 * Resolve an entity to in-app playback, looking up a full song on YouTube
 * Music for Apple Music / Spotify tracks and expanding collections into a
 * list of full tracks. Never returns an external URL — the caller keeps
 * every item inside the in-app player.
 */
export const resolveMusicPlaybackForEntity = async (
  entity: MusicEntity,
  providerId: string,
  region: string,
  searchCatalog: MusicCatalogSearchFn,
): Promise<MusicPlaybackResolution> => {
  const direct = resolveMusicPlayback(entity, providerId);
  if (direct.kind === 'youtube') {
    return { playback: direct, tracks: [], searchFailed: false };
  }

  const query = buildMusicSearchQuery(entity);
  if (!query) {
    return {
      playback: entity.kind === 'track' ? direct : { kind: 'unavailable' },
      tracks: [],
      searchFailed: false,
    };
  }

  let tracks: MusicEntity[] = [];
  let searchFailed = false;
  try {
    const result = await searchCatalog('youtube_music', { region, query });
    if (result.configured === false) {
      searchFailed = true;
    }
    tracks = (result.tracks ?? []).filter(
      (candidate) => candidate.kind === 'track' && Boolean(candidate.id),
    );
  } catch {
    searchFailed = true;
  }

  if (entity.kind !== 'track') {
    return {
      playback: { kind: 'unavailable' },
      tracks,
      searchFailed,
    };
  }

  const match = pickBestYouTubeMatch(entity.title, entity.subtitle, tracks);
  if (match) {
    return {
      playback: resolveMusicPlayback(entity, providerId, {
        fullVideoId: match.id,
      }),
      tracks: [],
      searchFailed: false,
    };
  }

  return {
    playback: direct,
    tracks: [],
    searchFailed,
  };
};
