/**
 * How a music catalog item should be played.
 *
 * The catalog is a browse layer over three licensed services, and only some of
 * its items can be played inside StreamZ:
 *
 * - **YouTube Music** tracks carry a real YouTube video id, so they can be
 *   played in-app with the same embed the trailers tab already uses — a full
 *   track, not a preview.
 * - **Apple Music** and **Spotify** expose only a `previewUrl` (a 30-second
 *   clip; Spotify's is frequently absent). Those can be played in-app too, but
 *   only as a preview — full playback needs a licence StreamZ does not have.
 * - Everything else (albums, playlists, artists, and any track with neither a
 *   video id nor a preview) has no single playable item, so it keeps handing
 *   off to the service rather than pretending to play.
 *
 * The decision is pure so it can be tested without mounting a player, and so
 * the "preview, not the full track" distinction cannot be lost in UI code.
 */

import type { MusicEntity } from '@/src/services/MusicCatalogService';

export type MusicPlayback =
  | { kind: 'youtube'; videoId: string }
  | { kind: 'preview'; url: string }
  | { kind: 'external'; url: string };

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
 * Decide how to play `entity` from `providerId`.
 *
 * Only `track` items are ever played in-app: an album, playlist or artist is a
 * collection, not a single playable thing, and guessing "the first track"
 * would need a second network round-trip the catalog does not make.
 */
export const resolveMusicPlayback = (
  entity: MusicEntity,
  providerId: string,
): MusicPlayback => {
  if (entity.kind !== 'track') {
    return { kind: 'external', url: entity.externalUrl };
  }

  if (providerId === 'youtube_music') {
    const fromUrl = youtubeVideoIdFromUrl(entity.externalUrl);
    const videoId = fromUrl ?? (entity.id ? String(entity.id) : null);
    if (videoId) return { kind: 'youtube', videoId };
  }

  if (entity.previewUrl) {
    return { kind: 'preview', url: entity.previewUrl };
  }

  return { kind: 'external', url: entity.externalUrl };
};