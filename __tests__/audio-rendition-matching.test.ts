/**
 * Audio rendition matching (audit finding A2).
 *
 * The picker used to fall back to "same position in the manifest's rendition
 * list as in ExoPlayer's track list" whenever the two lists happened to have
 * the same length. Two independent orderings do not agree in general, so a
 * track could be labelled with a language the stream never carried — and,
 * because the label looked like manifest evidence, the picker offered it as a
 * verified dub.
 *
 * Only a declared-language match may rename a track. Everything else keeps the
 * player's honest generic label.
 */

import { enrichAudioTrackOptions } from '@/src/utils/audioTracks';
import type { AudioTrack } from 'react-native-video';
import type { HlsAudioRendition } from '@/src/utils/hlsVariants';

const track = (over: Partial<AudioTrack> & { index: number }): AudioTrack => ({
  title: undefined,
  language: undefined,
  bitrate: undefined,
  type: undefined,
  selected: undefined,
  ...over,
});

const rendition = (
  over: Partial<HlsAudioRendition> & {
    name: string;
    language: string;
  },
): HlsAudioRendition => ({
  groupId: 'aud',
  uri: 'https://x/a.m3u8',
  isDefault: false,
  autoselect: false,
  ...over,
});

describe('enrichAudioTrackOptions never guesses by position', () => {
  it('does not map an unnamed track onto a rendition at the same position', () => {
    // Same length on both sides — the old positional fallback fired here.
    const native = [
      track({ index: 0, title: 'Track 1', language: 'und' }),
      track({ index: 1, title: 'Track 2', language: 'und' }),
    ];
    const renditions = [
      rendition({ name: 'Hindi Dub', language: 'hi' }),
      rendition({ name: 'English', language: 'en' }),
    ];
    const enriched = enrichAudioTrackOptions(native, renditions);
    expect(enriched).toEqual([
      { index: 0, label: 'Track 1' },
      { index: 1, label: 'Track 2' },
    ]);
    // In particular: no fabricated language, and no fabricated channel count.
    expect(enriched[0].label).not.toBe('Hindi');
    expect(enriched[0].quality).toBeUndefined();
  });

  it('still matches a declared language, whatever the order', () => {
    const native = [
      track({ index: 0, language: 'jpn' }),
      track({ index: 1, language: 'eng' }),
    ];
    const renditions = [
      // Manifest order deliberately reversed.
      rendition({ name: 'English', language: 'en', channels: '2' }),
      rendition({ name: 'Japanese', language: 'ja', channels: '2' }),
    ];
    const enriched = enrichAudioTrackOptions(native, renditions);
    expect(enriched.map((e) => e.label)).toEqual(['Japanese', 'English']);
  });

  it('matches on the rendition name when the track reports the name as its language', () => {
    const native = [track({ index: 0, language: 'Hindi Dub' })];
    const renditions = [rendition({ name: 'Hindi Dub', language: 'hi', channels: '2' })];
    const enriched = enrichAudioTrackOptions(native, renditions);
    // Matched by declared name: the manifest's own label is kept, and the
    // channel count from that same rendition is now available.
    expect(enriched[0].label).toBe('Hindi Dub');
    expect(enriched[0].quality).toBe('Stereo');
  });

  it('leaves a single unnamed track unnamed even with one rendition', () => {
    const native = [track({ index: 0, title: 'Audio 1', language: 'und' })];
    const renditions = [rendition({ name: 'Hindi', language: 'hi' })];
    expect(enrichAudioTrackOptions(native, renditions)).toEqual([
      { index: 0, label: 'Audio 1' },
    ]);
  });
});
