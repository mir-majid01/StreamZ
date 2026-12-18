import {
  classifySubtitleErrorBody,
  WyzieService,
} from '@/src/services/WyzieService';
import { VdrkSubtitleService } from '@/src/services/VdrkSubtitleService';
import {
  combineSubtitleErrors,
  mergeSubtitleSearchResults,
  resolveSubtitleSelection,
  sortSubtitleTracks,
  subtitleMediaKey,
} from '@/src/utils/subtitleSearch';
import {
  cuesToWebVtt,
  decodeSubtitleBytes,
  detectSubtitleFormat,
  detectSubtitleFormatFromUri,
  parseSubtitleText,
  toWebVtt,
} from '@/src/utils/subtitles';
import type { WyzieSubtitle } from '@/src/services/WyzieService';

const bytes = (text: string, encoding: 'utf-8' | 'utf-16le' | 'utf-16be') => {
  if (encoding === 'utf-8') {
    const out: number[] = [0xef, 0xbb, 0xbf];
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      out.push(cp & 0xff);
      if (cp > 0x7f) out.push((cp >> 8) & 0xff);
    }
    return new Uint8Array(out);
  }
  const out: number[] = encoding === 'utf-16le' ? [0xff, 0xfe] : [0xfe, 0xff];
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (encoding === 'utf-16le') out.push(unit & 0xff, unit >> 8);
    else out.push(unit >> 8, unit & 0xff);
  }
  return new Uint8Array(out);
};

const jsonResponse = (body: unknown, ok = true, status = 200, extra?: Record<string, unknown>) => ({
  ok,
  status,
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  ...extra,
});

const withFetch = (impl: (input: string, init?: unknown) => Promise<unknown>) => {
  globalThis.fetch = impl as typeof fetch;
};

afterEach(() => {
  delete (globalThis as { fetch?: unknown }).fetch;
});

describe('subtitle parsing formats', () => {
  it('parses ASS/SSA Dialogue cues with centisecond timestamps and strips override tags', () => {
    const ass = `[Script Info]
ScriptType: v4.00+

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.50,0:00:04.25,Default,,0,0,0,,{\\an8}Hello, world\\NSecond line
Dialogue: 0,0:00:05.00,0:00:06.00,Default,,0,0,0,,{\\i1}Italic{\\i0}
`;
    expect(parseSubtitleText(ass)).toEqual([
      { start: 1.5, end: 4.25, text: 'Hello, world\nSecond line' },
      { start: 5, end: 6, text: 'Italic' },
    ]);
    expect(detectSubtitleFormat(ass)).toBe('ass');
  });

  it('converts ASS to valid WebVTT instead of wrapping raw Dialogue lines', () => {
    const ass = `[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.50,0:00:02.00,Default,,0,0,0,,Hi
`;
    const vtt = toWebVtt(ass);
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(vtt).toContain('00:00:01.500 --> 00:00:02.000');
    expect(vtt).not.toContain('Dialogue:');
    expect(parseSubtitleText(vtt)).toEqual([{ start: 1.5, end: 2, text: 'Hi' }]);
  });

  it('decodes UTF-16 LE/BE files with BOM so non-UTF-8 subtitle files still parse', () => {
    const srt = '1\r\n00:00:01,000 --> 00:00:02,000\r\nनमस्ते\r\n';
    for (const enc of ['utf-16le', 'utf-16be'] as const) {
      const decoded = decodeSubtitleBytes(bytes(srt, enc));
      expect(parseSubtitleText(decoded)).toEqual([
        { start: 1, end: 2, text: 'नमस्ते' },
      ]);
    }
  });

  it('classifies formats from content and URI', () => {
    expect(detectSubtitleFormat('WEBVTT\n\n00:01.000 --> 00:02.000\nx')).toBe('vtt');
    expect(detectSubtitleFormat('1\n00:00:01,000 --> 00:00:02,000\nx')).toBe('srt');
    expect(detectSubtitleFormat('not subtitles')).toBe('unknown');
    expect(detectSubtitleFormatFromUri('https://cdn.example/a/b.VTT?x=1')).toBe('vtt');
    expect(detectSubtitleFormatFromUri('https://cdn.example/a/b.ass')).toBe('ass');
    expect(detectSubtitleFormatFromUri('https://cdn.example/a/b.ssa')).toBe('ass');
    expect(detectSubtitleFormatFromUri('https://cdn.example/a/b.srt')).toBe('srt');
  });

  it('serialises cues to VTT and round-trips them', () => {
    const vtt = cuesToWebVtt([{ start: 65.5, end: 68, text: 'Line' }]);
    expect(vtt).toContain('00:01:05.500 --> 00:01:08.000');
    expect(parseSubtitleText(vtt)).toEqual([{ start: 65.5, end: 68, text: 'Line' }]);
  });
});

describe('subtitle HTTP body validation', () => {
  it('recognises HTML, script challenges, and JSON error bodies', () => {
    expect(classifySubtitleErrorBody('<!DOCTYPE html><html></html>')).toBe('html');
    expect(
      classifySubtitleErrorBody('<!-- edge --><html><body>login</body></html>'),
    ).toBe('html');
    expect(
      classifySubtitleErrorBody('<div id="challenge-platform">Just a moment...</div>'),
    ).toBe('challenge');
    expect(
      classifySubtitleErrorBody('{"error":"rate limit","status":429}'),
    ).toBe('json');
    expect(
      classifySubtitleErrorBody('1\n00:00:01,000 --> 00:00:02,000\n{"not":"error"}'),
    ).toBeNull();
  });

  it('rejects challenge and JSON error pages with a named failure', async () => {
    withFetch(async () => jsonResponse('<div>Just a moment...</div>'));
    await expect(WyzieService.fetchSubtitleText('https://cdn.example/a.vtt')).rejects.toThrow(
      'Subtitle download returned HTML instead of cues.',
    );
    withFetch(async () => jsonResponse('{"error":"expired"}'));
    await expect(WyzieService.fetchSubtitleText('https://cdn.example/a.vtt')).rejects.toThrow(
      'Subtitle download returned an error response instead of cues.',
    );
  });

  it('rejects an empty or whitespace-only body', async () => {
    withFetch(async () => jsonResponse('  \n\t '));
    await expect(WyzieService.fetchSubtitleText('https://cdn.example/a.vtt')).rejects.toThrow(
      'Subtitle download returned an empty file.',
    );
  });

  it('decodes a UTF-16 body through arrayBuffer', async () => {
    const data = bytes('1\n00:00:01,000 --> 00:00:02,000\nHello', 'utf-16le');
    withFetch(async () =>
      jsonResponse('', true, 200, {
        arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
      }),
    );
    const text = await WyzieService.fetchSubtitleText('https://cdn.example/a.vtt');
    expect(parseSubtitleText(text)).toEqual([{ start: 1, end: 2, text: 'Hello' }]);
  });
});

describe('VDRK subtitle failures are reported, not swallowed', () => {
  it('reports the HTTP status as an error instead of an empty list', async () => {
    withFetch(async () => jsonResponse({ error: 'nope' }, false, 503));
    await expect(
      VdrkSubtitleService.searchSubtitlesDetailed({ tmdbId: 550 }),
    ).resolves.toEqual({ tracks: [], error: 'request failed (503)' });
  });

  it('reports an unreadable JSON body', async () => {
    withFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    }));
    await expect(
      VdrkSubtitleService.searchSubtitlesDetailed({ tmdbId: 550 }),
    ).resolves.toEqual({ tracks: [], error: 'returned an unreadable response' });
  });

  it('encodes paths with spaces and keeps empty arrays successful', async () => {
    let requested = '';
    withFetch(async (input) => {
      requested = input;
      return jsonResponse([
        { label: 'English Hi', file: 'https://sub.vdrk.site/vtt/movie/550/English Hi.vtt' },
      ]);
    });
    const result = await VdrkSubtitleService.searchSubtitlesDetailed({
      tmdbId: 550,
      season: 1,
      episode: 2,
    });
    expect(requested).toBe('https://sub.vdrk.site/v1/tv/550/1/2');
    expect(result.error).toBeNull();
    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0].url).toContain('English%20Hi.vtt');
    expect(result.tracks[0].language).toBe('en');
  });
});

describe('subtitle provider merge and media identity', () => {
  const track = (id: string, language = 'en'): WyzieSubtitle => ({
    id,
    url: `https://cdn.example/${id}.vtt`,
    format: 'vtt',
    display: id.toUpperCase(),
    language,
  });

  it('distinguishes no tracks with provider errors from genuinely empty results', () => {
    const failed = mergeSubtitleSearchResults({
      wyzieTracks: [],
      wyzieError: 'search timed out',
      vdrkTracks: [],
      vdrkError: null,
    });
    expect(failed).toEqual({ tracks: [], error: 'Wyzie: search timed out', warning: null });

    const empty = mergeSubtitleSearchResults({
      wyzieTracks: [],
      wyzieError: null,
      vdrkTracks: [],
      vdrkError: null,
    });
    expect(empty).toEqual({ tracks: [], error: null, warning: null });
  });

  it('keeps partial results and reports the failing provider as a warning', () => {
    const partial = mergeSubtitleSearchResults({
      wyzieTracks: [],
      wyzieError: 'search timed out',
      vdrkTracks: [track('a')],
      vdrkError: null,
    });
    expect(partial.tracks).toHaveLength(1);
    expect(partial.error).toBeNull();
    expect(partial.warning).toContain('Wyzie: search timed out');
  });

  it('dedupes same-language tracks and prioritises default language', () => {
    const merged = mergeSubtitleSearchResults({
      wyzieTracks: [{ ...track('dup', 'hi'), display: 'VDRK' }, track('en', 'en')],
      wyzieError: null,
      vdrkTracks: [track('vdrk', 'hi')],
      vdrkError: null,
    });
    expect(merged.tracks.map((t) => t.id)).toEqual(['vdrk', 'en']);
    const sorted = sortSubtitleTracks(merged.tracks, 'hi');
    expect(sorted.map((t) => t.id)).toEqual(['vdrk', 'en']);
  });

  it('tags identity with tmdb id, media type, season and episode', () => {
    expect(subtitleMediaKey(550, 'movie')).not.toBe(subtitleMediaKey(550, 'tv'));
    expect(subtitleMediaKey(550, 'tv', 1, 2)).not.toBe(subtitleMediaKey(550, 'tv', 1, 3));
    expect(combineSubtitleErrors(['a', null, 'a', 'b'])).toBe('a · b');
    expect(combineSubtitleErrors([null, '  '])).toBeNull();
  });
});


describe('stale subtitle selection and language sorting', () => {
  it('treats a selected id that is no longer in the list as inactive', () => {
    const list = [{ id: 'keep' }, { id: 'new' }];
    expect(resolveSubtitleSelection(list, 'keep')).toBe('keep');
    expect(resolveSubtitleSelection(list, 'gone')).toBeNull();
    expect(resolveSubtitleSelection([], 'gone')).toBeNull();
    expect(resolveSubtitleSelection(list, null)).toBeNull();
  });

  it('matches the default language by normalized code/name, not only exact language string', () => {
    const tr = (id: string, language: string, display: string): WyzieSubtitle => ({
      id,
      url: `https://cdn.example/${id}.vtt`,
      format: 'vtt',
      display,
      language,
    });
    const tracks = [
      tr('de', 'de', 'Deutsch'),
      tr('hi', 'hin', 'Hindi'),
      tr('en', 'English', 'English'),
    ];
    expect(sortSubtitleTracks(tracks, 'hi').map((t) => t.id)).toEqual([
      'hi',
      'de',
      'en',
    ]);
    expect(sortSubtitleTracks(tracks).map((t) => t.id)).toEqual([
      'de',
      'en',
      'hi',
    ]);
  });
});
