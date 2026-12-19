/**
 * Anime subtitle reliability:
 *  - English/default-language tracks stay first even when providers report
 *    region variants or provider-specific labels;
 *  - duplicate provider rows (same language/label) keep alternate file URLs so
 *    a dead or cue-less VDRK/Wyzie copy falls through to a working one;
 *  - provider labels such as "English Hi", "Brazilian3" and "Persian2" map
 *    to real ISO 639-1 codes instead of malformed slices.
 */
import { languageFromLabel } from '@/src/constants/languages';
import {
  findDefaultSubtitleTrack,
  loadFirstReadableSubtitle,
  mergeSubtitleSearchResults,
  sortSubtitleTracks,
  subtitleCandidateUrls,
} from '@/src/utils/subtitleSearch';
import { parseSubtitleText } from '@/src/utils/subtitles';
import type { WyzieSubtitle } from '@/src/services/WyzieService';

const track = (overrides: Partial<WyzieSubtitle>): WyzieSubtitle => ({
  id: 'track',
  url: 'https://cdn.example/track.srt',
  format: 'srt',
  display: 'English',
  language: 'en',
  ...overrides,
});

describe('anime subtitle provider merge', () => {
  it('keeps alternate provider copies behind one visible English row', () => {
    const vdrk = track({
      id: 'vdrk:en:English:0',
      url: 'https://cache.vdrk.site/v1/vtt/tv/95479/1/1/English.vtt',
      format: 'vtt',
      source: 'vdrk',
    });
    const wyzie = track({
      id: 'wyzie:en:English',
      url: 'https://sub.wyzie.io/c/english.srt',
      source: 'wyzie',
    });
    const wyzieAlt = track({
      id: 'wyzie:en:English:alt',
      url: 'https://sub.wyzie.io/c/english-alt.srt',
      source: 'wyzie',
    });

    const merged = mergeSubtitleSearchResults({
      wyzieTracks: [wyzie, wyzieAlt],
      wyzieError: null,
      vdrkTracks: [vdrk],
      vdrkError: null,
    });

    expect(merged.tracks).toHaveLength(1);
    expect(merged.tracks[0].id).toBe('vdrk:en:English:0');
    expect(merged.tracks[0].url).toBe(vdrk.url);
    expect(merged.tracks[0].fallbackUrls).toEqual([wyzie.url, wyzieAlt.url]);
    // Input tracks are never mutated while building the alternate-URL list.
    expect(vdrk.fallbackUrls).toBeUndefined();
    expect(subtitleCandidateUrls(merged.tracks[0])).toEqual([
      vdrk.url,
      wyzie.url,
      wyzieAlt.url,
    ]);
  });

  it('keeps CC English and other languages as separate selectable rows', () => {
    const merged = mergeSubtitleSearchResults({
      wyzieTracks: [
        track({ id: 'en', display: 'English', language: 'en' }),
        track({
          id: 'en-cc',
          display: 'English [CC]',
          language: 'en',
          isHearingImpaired: true,
        }),
        track({ id: 'ja', display: 'Japanese', language: 'ja' }),
        track({ id: 'ko', display: 'Korean', language: 'ko' }),
      ],
      wyzieError: null,
      vdrkTracks: [],
      vdrkError: null,
    });

    expect(sortSubtitleTracks(merged.tracks, 'en').map((t) => t.id)).toEqual([
      'en',
      'en-cc',
      'ja',
      'ko',
    ]);
  });

  it('floats region-tagged English tracks above other languages for default en', () => {
    const tracks = [
      track({ id: 'de', display: 'German', language: 'de' }),
      track({ id: 'en-us', display: 'English (US)', language: 'en-US' }),
      track({ id: 'ja', display: 'Japanese', language: 'ja' }),
    ];
    expect(sortSubtitleTracks(tracks, 'en').map((t) => t.id)).toEqual([
      'en-us',
      'de',
      'ja',
    ]);
  });

  it('deduplicates identical candidate URLs and trims blank entries', () => {
    expect(
      subtitleCandidateUrls({
        url: ' https://cdn.example/a.srt ',
        fallbackUrls: [
          'https://cdn.example/a.srt',
          '',
          'https://cdn.example/b.vtt',
          'https://cdn.example/b.vtt',
        ],
      }),
    ).toEqual(['https://cdn.example/a.srt', 'https://cdn.example/b.vtt']);
  });

  it('bounds alternates and preserves a working primary first', () => {
    const extras = Array.from({ length: 8 }, (_, i) => `https://cdn.example/e${i}.srt`);
    const merged = mergeSubtitleSearchResults({
      wyzieTracks: extras.map((url, i) =>
        track({ id: `en-${i}`, url, display: 'English', language: 'en' }),
      ),
      wyzieError: null,
      vdrkTracks: [],
      vdrkError: null,
    });
    expect(merged.tracks).toHaveLength(1);
    expect(merged.tracks[0].url).toBe(extras[0]);
    expect(merged.tracks[0].fallbackUrls).toHaveLength(5);
    expect(merged.tracks[0].fallbackUrls).toEqual(extras.slice(1, 6));
  });
});

describe('subtitle provider language labels', () => {
  it('maps anime provider labels to ISO 639-1, including English variants', () => {
    expect(languageFromLabel('English')).toBe('en');
    expect(languageFromLabel('English Hi')).toBe('en');
    expect(languageFromLabel('English2')).toBe('en');
    expect(languageFromLabel('English (US)')).toBe('en');
    expect(languageFromLabel('Japanese')).toBe('ja');
    expect(languageFromLabel('Korean')).toBe('ko');
    expect(languageFromLabel('Chinese (simplified)')).toBe('zh');
  });

  it('maps provider alias labels that omit the standard English language name', () => {
    expect(languageFromLabel('Brazilian3')).toBe('pt');
    expect(languageFromLabel('Castilian')).toBe('es');
    expect(languageFromLabel('Persian2')).toBe('fa');
    expect(languageFromLabel('Mandarin')).toBe('zh');
    expect(languageFromLabel('Bahasa Melayu')).toBe('ms');
    expect(languageFromLabel('')).toBe('');
  });
});


describe('default English auto-selection', () => {
  const providerEnglish = track({ id: 'provider-en', display: 'English', language: 'en' });
  const streamEnglish = track({
    id: 'stream-en',
    display: 'English (stream)',
    language: 'en',
  });
  const providerJapanese = track({
    id: 'provider-ja',
    display: 'Japanese',
    language: 'ja',
  });

  it('prefers a provider-merged track over an extra stream sidecar', () => {
    const picked = findDefaultSubtitleTrack(
      [providerJapanese, providerEnglish],
      [streamEnglish],
      'en',
    );
    expect(picked?.id).toBe('provider-en');
  });

  it('falls back to an extra stream sidecar when no provider track matches', () => {
    const picked = findDefaultSubtitleTrack(
      [providerJapanese],
      [streamEnglish],
      'en',
    );
    expect(picked?.id).toBe('stream-en');
  });

  it('returns null when there is no default language or match', () => {
    expect(findDefaultSubtitleTrack([providerEnglish], [streamEnglish], '')).toBeNull();
    expect(findDefaultSubtitleTrack([providerEnglish], [streamEnglish], 'None')).toBeNull();
    expect(findDefaultSubtitleTrack([providerJapanese], [streamEnglish], 'en')).toBe(
      streamEnglish,
    );
    expect(findDefaultSubtitleTrack([providerJapanese], [], 'en')).toBeNull();
  });
});

describe('subtitle beat fallback loading', () => {
  const VALID_SRT = [
    '1',
    '00:00:01,000 --> 00:00:02,000',
    'Hello from the working copy.',
    '',
    '2',
    '00:00:03,000 --> 00:00:04,000',
    'Second cue.',
    '',
  ].join('\n');

  it('falls through a dead URL and a cue-less file to a readable alternate', async () => {
    const urls = [
      'https://cache.vdrk.site/v1/vtt/dead.vtt',
      'https://cache.vdrk.site/v1/vtt/empty.vtt',
      'https://sub.wyzie.io/c/english.srt',
    ];
    const read = jest.fn(async (url: string) => {
      if (url.includes('dead')) throw new Error('Failed to download subtitle (502)');
      if (url.includes('empty')) return '0 cues';
      return VALID_SRT;
    });

    const loaded = await loadFirstReadableSubtitle(urls, read, parseSubtitleText);
    expect(loaded?.url).toBe(urls[2]);
    expect(loaded?.cues).toHaveLength(2);
    expect(loaded?.cues[0].text).toBe('Hello from the working copy.');
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('reports the final empty/cue-less failure when every alternate fails', async () => {
    const urls = ['https://one.example/a.srt', 'https://two.example/b.srt'];
    const read = jest.fn(async (url: string) => {
      if (url.includes('one')) throw new Error('timeout');
      return 'not subtitle timing data';
    });

    await expect(
      loadFirstReadableSubtitle(urls, read, parseSubtitleText),
    ).rejects.toThrow('contains no readable cues');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('stops trying alternates once the caller is cancelled', async () => {
    let cancelled = false;
    const read = jest.fn(async () => {
      cancelled = true;
      return VALID_SRT;
    });
    const loaded = await loadFirstReadableSubtitle(
      ['https://one.example/a.srt', 'https://two.example/b.srt'],
      read,
      parseSubtitleText,
      () => cancelled,
    );
    expect(loaded).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });
});
