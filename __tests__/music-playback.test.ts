/**
 * In-app music playback routing.
 *
 * The music catalog browses three licensed services, and only some items can
 * be played inside StreamZ. These tests pin the rule that decides which, so
 * the "this is a 30-second preview, not the full track" distinction cannot be
 * lost in UI code, and so a collection is never mistaken for a playable track.
 */

import {
  resolveMusicPlayback,
  youtubeVideoIdFromUrl,
} from '@/src/utils/musicPlayback';
import type { MusicEntity } from '@/src/services/MusicCatalogService';

const entity = (
  over: Partial<MusicEntity> = {},
): MusicEntity => ({
  id: 'x',
  kind: 'track',
  title: 'Song',
  subtitle: 'Artist',
  externalUrl: 'https://example.com/track',
  ...over,
});

describe('youtubeVideoIdFromUrl', () => {
  it('extracts the id from a YouTube watch URL', () => {
    expect(youtubeVideoIdFromUrl('https://music.youtube.com/watch?v=abc123')).toBe('abc123');
    expect(youtubeVideoIdFromUrl('https://www.youtube.com/watch?v=abc123&t=30')).toBe('abc123');
  });

  it('returns null when there is no video id', () => {
    expect(youtubeVideoIdFromUrl('https://music.youtube.com/')).toBeNull();
    expect(youtubeVideoIdFromUrl('https://example.com/track')).toBeNull();
  });
});

describe('resolveMusicPlayback', () => {
  it('plays a YouTube Music track in-app as a full track', () => {
    const e = entity({
      id: 'vid123',
      externalUrl: 'https://music.youtube.com/watch?v=vid123',
    });
    expect(resolveMusicPlayback(e, 'youtube_music')).toEqual({
      kind: 'youtube',
      videoId: 'vid123',
    });
  });

  it('falls back to the entity id when the URL carries no v= parameter', () => {
    const e = entity({ id: 'vid456', externalUrl: 'https://music.youtube.com/' });
    expect(resolveMusicPlayback(e, 'youtube_music')).toEqual({
      kind: 'youtube',
      videoId: 'vid456',
    });
  });

  it('plays an Apple Music track as a labelled preview, not the full track', () => {
    const e = entity({
      externalUrl: 'https://music.apple.com/track/1',
      previewUrl: 'https://audio.example.com/preview.m4a',
    });
    expect(resolveMusicPlayback(e, 'apple_music')).toEqual({
      kind: 'preview',
      url: 'https://audio.example.com/preview.m4a',
    });
  });

  it('plays a Spotify track with a preview in-app', () => {
    const e = entity({
      externalUrl: 'https://open.spotify.com/track/1',
      previewUrl: 'https://p.scdn.co/mp3-preview/x',
    });
    expect(resolveMusicPlayback(e, 'spotify')).toEqual({
      kind: 'preview',
      url: 'https://p.scdn.co/mp3-preview/x',
    });
  });

  it('hands off a Spotify track that has no preview URL', () => {
    // Spotify's previews are frequently absent; there is nothing to play, so
    // opening the service is the honest answer.
    const e = entity({
      externalUrl: 'https://open.spotify.com/track/1',
      previewUrl: undefined,
    });
    expect(resolveMusicPlayback(e, 'spotify')).toEqual({
      kind: 'external',
      url: 'https://open.spotify.com/track/1',
    });
  });

  it('never treats a collection as a playable track', () => {
    // An album/playlist/artist is not a single item; playing "the first track"
    // would need a round-trip the catalog does not make.
    for (const kind of ['artist', 'album', 'playlist'] as const) {
      const e = entity({
        kind,
        externalUrl: 'https://music.youtube.com/watch?v=should-not-play',
        previewUrl: 'https://audio.example.com/preview.m4a',
      });
      expect(resolveMusicPlayback(e, 'youtube_music')).toEqual({
        kind: 'external',
        url: 'https://music.youtube.com/watch?v=should-not-play',
      });
      expect(resolveMusicPlayback(e, 'apple_music')).toEqual({
        kind: 'external',
        url: 'https://music.youtube.com/watch?v=should-not-play',
      });
    }
  });

  it('hands off a YouTube Music track with no usable id', () => {
    const e = entity({ id: '', externalUrl: 'https://music.youtube.com/' });
    expect(resolveMusicPlayback(e, 'youtube_music')).toEqual({
      kind: 'external',
      url: 'https://music.youtube.com/',
    });
  });

  it('prefers the in-app option only when the catalog actually offers it', () => {
    // A YouTube Music track that somehow also carries a preview still plays as
    // a full track, because that is the better experience the catalog allows.
    const e = entity({
      id: 'vid789',
      externalUrl: 'https://music.youtube.com/watch?v=vid789',
      previewUrl: 'https://audio.example.com/preview.m4a',
    });
    expect(resolveMusicPlayback(e, 'youtube_music')).toEqual({
      kind: 'youtube',
      videoId: 'vid789',
    });
  });
});