/**
 * PHASE 15 — audio track selection.
 *
 * The list must come only from what the player reported, name a track only the
 * way the stream named it, and never assert which track is playing unless
 * somebody actually said so. react-native-video's `AudioTrack` carries a
 * `selected` flag, so the player does tell us when it knows — guessing "the
 * first one" is what turns an unknown into a lie on screen.
 */
import type { AudioTrack } from 'react-native-video';
import {
  audioTracksNotice,
  buildAudioQualityLabel,
  buildPreferredAudioOrder,
  enrichAudioTrackOptions,
  findPreferredAudioTrackIndex,
  formatAudioBitrate,
  formatAudioChannels,
  formatAudioCodec,
  formatAudioTrackLabel,
  normalizeAudioLanguageCode,
  resolveActiveAudioIndex,
  toAudioTrackOptions,
} from '@/src/utils/audioTracks';

const track = (over: Partial<AudioTrack> & { index: number }): AudioTrack => ({
  title: undefined,
  language: undefined,
  bitrate: undefined,
  type: undefined,
  selected: undefined,
  ...over,
});

describe('toAudioTrackOptions', () => {
  it('uses the name the stream gave the track', () => {
    const options = toAudioTrackOptions([
      track({ index: 0, title: 'Director commentary' }),
      track({ index: 1, language: 'hi' }),
    ]);
    expect(options).toEqual([
      { index: 0, label: 'Director commentary' },
      { index: 1, label: 'hi' },
    ]);
  });

  it('falls back to a neutral position label instead of inventing a language', () => {
    // Most scraped streams carry audio with no name at all. Guessing "English"
    // would promise a language the app never learned (see the Videasy fix).
    const options = toAudioTrackOptions([
      track({ index: 0 }),
      track({ index: 1 }),
      track({ index: 4 }),
    ]);
    expect(options.map((o) => o.label)).toEqual([
      'Track 1',
      'Track 2',
      'Track 3',
    ]);
    // Selection still happens by the player's own index, not the display number.
    expect(options[2].index).toBe(4);
  });

  it('ignores blank titles rather than rendering an empty row', () => {
    const options = toAudioTrackOptions([
      track({ index: 0, title: '   ', language: 'en' }),
    ]);
    expect(options[0].label).toBe('en');
  });

  it('handles a stream that reports no audio tracks', () => {
    expect(toAudioTrackOptions([])).toEqual([]);
  });
});

describe('resolveActiveAudioIndex', () => {
  const TRACKS = [
    track({ index: 0, language: 'en' }),
    track({ index: 1, language: 'hi', selected: true }),
    track({ index: 2, language: 'ta' }),
  ];

  it('honours the user pick over the player report', () => {
    expect(resolveActiveAudioIndex(TRACKS, 2)).toBe(2);
  });

  it('asks the player which track is playing when the user has not picked', () => {
    expect(resolveActiveAudioIndex(TRACKS, null)).toBe(1);
  });

  it('reports no active track when nothing was picked and the player never said', () => {
    const silent = [track({ index: 0 }), track({ index: 1 })];
    expect(resolveActiveAudioIndex(silent, null)).toBeNull();
  });

  it('does not treat index 0 as the default answer', () => {
    // The regression this guards: with no `selected` flag anywhere, the drawer
    // used to light up the first row and name it as what you were hearing.
    const silent = [
      track({ index: 0, title: 'One' }),
      track({ index: 1, title: 'Two' }),
    ];
    expect(resolveActiveAudioIndex(silent, null)).not.toBe(0);
  });

  it('takes the first reported selection if the player marks several', () => {
    const odd = [
      track({ index: 0, selected: true }),
      track({ index: 1, selected: true }),
    ];
    expect(resolveActiveAudioIndex(odd, null)).toBe(0);
  });

  it('still reports a pick the player has since marked selected', () => {
    expect(resolveActiveAudioIndex(TRACKS, 1)).toBe(1);
  });
});

describe('audioTracksNotice', () => {
  it('says nothing when there is something to pick', () => {
    expect(audioTracksNotice(2, true)).toBeNull();
  });

  it('separates a stream with no separable audio from one not yet reported', () => {
    // Both render as an empty list, and only one of them is a fact about the stream.
    expect(audioTracksNotice(0, true)).toContain('no separate audio tracks');
    expect(audioTracksNotice(0, false)).toContain('once the stream has reported');
  });

  it('does not claim a track count it was not given', () => {
    // A report of zero tracks is not evidence of "one muxed track" — saying that
    // would describe the stream, not what the player said.
    expect(audioTracksNotice(0, true)).not.toMatch(/muxed|one track/i);
  });
});

describe('preferred audio language matching', () => {
  it('normalizes ISO 639-1, ISO 639-2, and language words', () => {
    expect(normalizeAudioLanguageCode('eng')).toBe('en');
    expect(normalizeAudioLanguageCode('en-US')).toBe('en');
    expect(normalizeAudioLanguageCode('Hindi [5.1]')).toBe('hi');
    expect(normalizeAudioLanguageCode('hin')).toBe('hi');
    expect(normalizeAudioLanguageCode('und')).toBe('');
  });

  it('formats bare codes into readable names while keeping full titles intact', () => {
    expect(formatAudioTrackLabel('eng')).toBe('English');
    expect(formatAudioTrackLabel('hi')).toBe('Hindi');
    expect(formatAudioTrackLabel('Director commentary')).toBe('Director commentary');
  });

  it('selects the preferred embedded track index even when another language sits at index 0', () => {
    const dualAudio = [
      track({ index: 0, language: 'hin', selected: true }),
      track({ index: 1, language: 'eng' }),
    ];
    expect(findPreferredAudioTrackIndex(dualAudio, 'en')).toBe(1);
    expect(findPreferredAudioTrackIndex(dualAudio, 'hi')).toBe(0);
    expect(findPreferredAudioTrackIndex(dualAudio, 'ja')).toBeNull();
    expect(findPreferredAudioTrackIndex(dualAudio, '')).toBeNull();
  });

  it('prioritizes English first when preferred is en and avoids keeping Hindi ahead of English', () => {
    expect(buildPreferredAudioOrder('en')).toEqual(['en']);
    expect(buildPreferredAudioOrder('hi')).toEqual(['hi', 'en']);
    expect(buildPreferredAudioOrder('')).toEqual(['en', 'hi']);
  });

  it('enriches a declared-language track from the HLS renditions and never guesses by position', () => {
    const native = [
      // Generic label: the positional fallback used to rename this one after
      // the first rendition in the manifest, which is a guess, not evidence.
      track({ index: 2, title: 'Track 1', language: 'und' }),
      // Declared language: matched for real.
      track({ index: 5, title: 'Track 2', language: 'hin' }),
    ];
    const enriched = enrichAudioTrackOptions(native, [
      { groupId: 'aud', name: 'eng', language: 'en', uri: 'https://x/en.m3u8', isDefault: true, autoselect: true },
      { groupId: 'aud', name: 'Hindi Dub', language: 'hi', uri: 'https://x/hi.m3u8', isDefault: false, autoselect: false },
    ]);
    expect(enriched).toEqual([
      { index: 2, label: 'Track 1' },
      { index: 5, label: 'Hindi · Hindi Dub' },
    ]);
  });
});

describe('audio quality labelling', () => {
  it('formatAudioCodec returns a readable name for known MIME types', () => {
    expect(formatAudioCodec('audio/mp4a-latm')).toBe('AAC');
    expect(formatAudioCodec('audio/ac3')).toBe('AC-3');
    expect(formatAudioCodec('audio/eac3')).toBe('E-AC-3');
    expect(formatAudioCodec('audio/opus')).toBe('Opus');
    expect(formatAudioCodec('audio/flac')).toBe('FLAC');
    expect(formatAudioCodec('audio/mpeg')).toBe('MP3');
    expect(formatAudioCodec('audio/vnd.dts')).toBe('DTS');
    // Parameters are stripped
    expect(formatAudioCodec('audio/mp4a-latm; codecs="mp4a.40.2"')).toBe('AAC');
    // Unknown MIME returns empty
    expect(formatAudioCodec('audio/x-unknown')).toBe('');
    expect(formatAudioCodec('')).toBe('');
    expect(formatAudioCodec(null)).toBe('');
  });

  it('formatAudioBitrate returns a human-readable string', () => {
    expect(formatAudioBitrate(128_000)).toBe('128 kbps');
    expect(formatAudioBitrate(384_000)).toBe('384 kbps');
    expect(formatAudioBitrate(640_000)).toBe('640 kbps');
    expect(formatAudioBitrate(1_500_000)).toBe('1.5 Mbps');
    expect(formatAudioBitrate(0)).toBe('');
    expect(formatAudioBitrate(null)).toBe('');
    expect(formatAudioBitrate(-1)).toBe('');
    expect(formatAudioBitrate(NaN)).toBe('');
  });

  it('formatAudioChannels returns a layout name for HLS CHANNELS values', () => {
    expect(formatAudioChannels('1')).toBe('Mono');
    expect(formatAudioChannels('2')).toBe('Stereo');
    expect(formatAudioChannels('6')).toBe('5.1');
    expect(formatAudioChannels('8')).toBe('7.1');
    expect(formatAudioChannels('6/JOC')).toBe('5.1'); // Apple 5.1 variant
    expect(formatAudioChannels('4')).toBe('4 channels');
    expect(formatAudioChannels('')).toBe('');
    expect(formatAudioChannels(null)).toBe('');
  });

  it('buildAudioQualityLabel composes only the parts that are known', () => {
    expect(buildAudioQualityLabel({ bitrate: 128_000, type: 'audio/mp4a-latm', channels: '2' }))
      .toBe('AAC · 128 kbps · Stereo');
    expect(buildAudioQualityLabel({ bitrate: 640_000, type: 'audio/eac3', channels: '6' }))
      .toBe('E-AC-3 · 640 kbps · 5.1');
    // Missing parts are omitted, not replaced with placeholders
    expect(buildAudioQualityLabel({ bitrate: 128_000 })).toBe('128 kbps');
    expect(buildAudioQualityLabel({ type: 'audio/ac3' })).toBe('AC-3');
    expect(buildAudioQualityLabel({ channels: '6' })).toBe('5.1');
    expect(buildAudioQualityLabel({})).toBeUndefined();
    expect(buildAudioQualityLabel({ bitrate: 0 })).toBeUndefined();
  });
});

describe('toAudioTrackOptions includes quality when the player reported it', () => {
  const track = (over: Partial<AudioTrack> & { index: number }): AudioTrack => ({
    title: undefined,
    language: undefined,
    bitrate: undefined,
    type: undefined,
    selected: undefined,
    ...over,
  });

  it('adds quality from bitrate, type, and channels when present', () => {
    const options = toAudioTrackOptions([
      track({ index: 0, bitrate: 128_000, type: 'audio/mp4a-latm' }),
      track({ index: 1, bitrate: 640_000, type: 'audio/eac3' }),
    ]);
    expect(options[0].quality).toBe('AAC · 128 kbps');
    expect(options[1].quality).toBe('E-AC-3 · 640 kbps');
  });

  it('omits quality entirely when nothing was reported', () => {
    const options = toAudioTrackOptions([track({ index: 0 })]);
    expect(options[0].quality).toBeUndefined();
  });
});

describe('enrichAudioTrackOptions adds HLS channels to the quality readout', () => {
  const track = (over: Partial<AudioTrack> & { index: number }): AudioTrack => ({
    title: undefined,
    language: undefined,
    bitrate: undefined,
    type: undefined,
    selected: undefined,
    ...over,
  });

  it('appends the manifest channel count to the quality', () => {
    const native = [
      track({ index: 0, language: 'eng', bitrate: 128_000, type: 'audio/mp4a-latm' }),
      track({ index: 1, language: 'hin', bitrate: 640_000, type: 'audio/eac3' }),
    ];
    const enriched = enrichAudioTrackOptions(native, [
      { groupId: 'aud', name: 'eng', language: 'en', uri: 'https://x/en.m3u8', isDefault: true, autoselect: true, channels: '2' },
      { groupId: 'aud', name: 'Hindi Dub', language: 'hi', uri: 'https://x/hi.m3u8', isDefault: false, autoselect: false, channels: '6' },
    ]);
    expect(enriched[0].quality).toBe('AAC · 128 kbps · Stereo');
    expect(enriched[1].quality).toBe('E-AC-3 · 640 kbps · 5.1');
  });

  it('keeps player-reported bitrate/type even when manifest has no channels', () => {
    const native = [track({ index: 0, language: 'eng', bitrate: 128_000, type: 'audio/mp4a-latm' })];
    const enriched = enrichAudioTrackOptions(native, [
      { groupId: 'aud', name: 'eng', language: 'en', uri: 'https://x/en.m3u8', isDefault: true, autoselect: true },
    ]);
    expect(enriched[0].quality).toBe('AAC · 128 kbps');
  });
});

