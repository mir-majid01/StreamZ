/**
 * In-app music playback routing.
 *
 * Every provider plays inside StreamZ: YouTube Music tracks carry a real
 * video id, and Apple Music / Spotify tracks are matched to a full YouTube
 * Music song before falling back to their 30-second preview. Collections are
 * expanded into a list of full songs instead of being handed to a browser.
 */

import {
  buildMusicSearchQuery,
  pickBestYouTubeMatch,
  resolveMusicPlayback,
  resolveMusicPlaybackForEntity,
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

const youtubeTrack = (id: string, title: string, subtitle = 'Artist'): MusicEntity =>
  entity({
    id,
    kind: 'track',
    title,
    subtitle,
    externalUrl: `https://music.youtube.com/watch?v=${id}`,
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

  it('uses a resolved full-song video id for Apple Music and Spotify tracks', () => {
    const apple = entity({
      externalUrl: 'https://music.apple.com/track/1',
      previewUrl: 'https://audio.example.com/preview.m4a',
    });
    expect(resolveMusicPlayback(apple, 'apple_music', { fullVideoId: 'full1' })).toEqual({
      kind: 'youtube',
      videoId: 'full1',
    });

    const spotify = entity({
      externalUrl: 'https://open.spotify.com/track/1',
    });
    expect(resolveMusicPlayback(spotify, 'spotify', { fullVideoId: 'full2' })).toEqual({
      kind: 'youtube',
      videoId: 'full2',
    });
  });

  it('falls back to a 30-second preview when no full match exists', () => {
    const e = entity({
      externalUrl: 'https://music.apple.com/track/1',
      previewUrl: 'https://audio.example.com/preview.m4a',
    });
    expect(resolveMusicPlayback(e, 'apple_music')).toEqual({
      kind: 'preview',
      url: 'https://audio.example.com/preview.m4a',
    });
  });

  it('returns unavailable (never external) when a track has nothing playable', () => {
    const e = entity({
      externalUrl: 'https://open.spotify.com/track/1',
      previewUrl: undefined,
    });
    expect(resolveMusicPlayback(e, 'spotify')).toEqual({ kind: 'unavailable' });
  });

  it('returns unavailable for collections instead of playing them as tracks', () => {
    for (const kind of ['artist', 'album', 'playlist'] as const) {
      const e = entity({
        kind,
        externalUrl: 'https://music.youtube.com/watch?v=should-not-play',
        previewUrl: 'https://audio.example.com/preview.m4a',
      });
      expect(resolveMusicPlayback(e, 'youtube_music')).toEqual({ kind: 'unavailable' });
      expect(resolveMusicPlayback(e, 'apple_music')).toEqual({ kind: 'unavailable' });
    }
  });
});

describe('buildMusicSearchQuery', () => {
  it('combines title and artist for tracks', () => {
    expect(
      buildMusicSearchQuery(
        entity({ title: 'Shape of You', subtitle: 'Ed Sheeran' }),
      ),
    ).toBe('Shape of You Ed Sheeran');
  });

  it('drops descriptor subtitles such as listener counts', () => {
    expect(
      buildMusicSearchQuery(
        entity({ title: 'Shape of You', subtitle: '3.5B plays' }),
      ),
    ).toBe('Shape of You');
  });

  it('searches collections by their name', () => {
    expect(
      buildMusicSearchQuery(
        entity({ kind: 'album', title: 'Divide', subtitle: 'Ed Sheeran' }),
      ),
    ).toBe('Divide Ed Sheeran');
    expect(
      buildMusicSearchQuery(entity({ kind: 'artist', title: 'Ed Sheeran', subtitle: '1B plays' })),
    ).toBe('Ed Sheeran');
  });
});

describe('pickBestYouTubeMatch', () => {
  const candidates = [
    youtubeTrack('wrong', 'Shape of You (Cover)', 'Random Singer'),
    youtubeTrack('right', 'Shape of You', 'Ed Sheeran'),
    youtubeTrack('other', 'Perfect', 'Ed Sheeran'),
  ];

  it('picks the full song whose title and artist match', () => {
    expect(
      pickBestYouTubeMatch('Shape of You', 'Ed Sheeran', candidates)?.id,
    ).toBe('right');
  });

  it('ignores collections and unrelated songs', () => {
    const mixed = [
      entity({ id: 'album', kind: 'album', title: 'Shape of You', subtitle: 'Ed Sheeran' }),
      youtubeTrack('random', 'Despacito', 'Luis Fonsi'),
    ];
    expect(pickBestYouTubeMatch('Shape of You', 'Ed Sheeran', mixed)).toBeNull();
  });

  it('accepts a strong title match when the artist is an editorial descriptor', () => {
    const list = [youtubeTrack('right', 'Kesariya', 'Arijit Singh')];
    expect(pickBestYouTubeMatch('Kesariya', 'Apple Music', list)?.id).toBe('right');
  });
});

describe('resolveMusicPlaybackForEntity', () => {
  const searchCatalog = jest.fn(async () => ({
    configured: true,
    tracks: [
      youtubeTrack('yt1', 'Shape of You', 'Ed Sheeran'),
      youtubeTrack('yt2', 'Perfect', 'Ed Sheeran'),
    ],
  }));

  beforeEach(() => {
    searchCatalog.mockClear();
  });

  it('plays YouTube Music tracks directly without a lookup', async () => {
    const e = youtubeTrack('vid123', 'Shape of You', 'Ed Sheeran');
    const result = await resolveMusicPlaybackForEntity(
      e,
      'youtube_music',
      'IN',
      searchCatalog,
    );
    expect(result.playback).toEqual({ kind: 'youtube', videoId: 'vid123' });
    expect(searchCatalog).not.toHaveBeenCalled();
  });

  it('resolves an Apple Music track to its full YouTube song', async () => {
    const e = entity({
      title: 'Shape of You',
      subtitle: 'Ed Sheeran',
      externalUrl: 'https://music.apple.com/track/1',
      previewUrl: 'https://audio.example.com/preview.m4a',
    });
    const result = await resolveMusicPlaybackForEntity(
      e,
      'apple_music',
      'IN',
      searchCatalog,
    );
    expect(searchCatalog).toHaveBeenCalledWith('youtube_music', {
      region: 'IN',
      query: 'Shape of You Ed Sheeran',
    });
    expect(result.playback).toEqual({ kind: 'youtube', videoId: 'yt1' });
    expect(result.searchFailed).toBe(false);
  });

  it('resolves a Spotify track with no preview to its full YouTube song', async () => {
    const e = entity({
      title: 'Perfect',
      subtitle: 'Ed Sheeran',
      externalUrl: 'https://open.spotify.com/track/1',
      previewUrl: undefined,
    });
    const result = await resolveMusicPlaybackForEntity(
      e,
      'spotify',
      'IN',
      searchCatalog,
    );
    expect(result.playback).toEqual({ kind: 'youtube', videoId: 'yt2' });
  });

  it('falls back to the preview when no full-song match is found', async () => {
    const e = entity({
      title: 'Unknown Song',
      subtitle: 'Unknown Artist',
      externalUrl: 'https://open.spotify.com/track/1',
      previewUrl: 'https://audio.example.com/preview.m4a',
    });
    const result = await resolveMusicPlaybackForEntity(
      e,
      'spotify',
      'IN',
      searchCatalog,
    );
    expect(result.playback).toEqual({
      kind: 'preview',
      url: 'https://audio.example.com/preview.m4a',
    });
  });

  it('reports the failed lookup and falls back to preview on network errors', async () => {
    const failing = jest.fn(async () => {
      throw new Error('offline');
    });
    const e = entity({
      title: 'Shape of You',
      subtitle: 'Ed Sheeran',
      externalUrl: 'https://music.apple.com/track/1',
      previewUrl: 'https://audio.example.com/preview.m4a',
    });
    const result = await resolveMusicPlaybackForEntity(
      e,
      'apple_music',
      'IN',
      failing,
    );
    expect(result.searchFailed).toBe(true);
    expect(result.playback).toEqual({
      kind: 'preview',
      url: 'https://audio.example.com/preview.m4a',
    });
  });

  it('expands an album into a list of full songs', async () => {
    const e = entity({
      kind: 'album',
      id: 'album1',
      title: 'Divide',
      subtitle: 'Ed Sheeran',
      externalUrl: 'https://open.spotify.com/album/1',
    });
    const result = await resolveMusicPlaybackForEntity(
      e,
      'spotify',
      'IN',
      searchCatalog,
    );
    expect(result.playback).toEqual({ kind: 'unavailable' });
    expect(result.tracks.map((t) => t.id)).toEqual(['yt1', 'yt2']);
  });
});
