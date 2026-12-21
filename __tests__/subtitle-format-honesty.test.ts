/**
 * Subtitle format honesty (audit finding C1).
 *
 * `toWebVtt` used to wrap any text it could not parse in a `WEBVTT` header. For
 * an ASS/SSA file that produced no cues — no `[Events]` section, an unusual
 * `Format:` order, non-increasing timings — that meant handing ExoPlayer the
 * raw `Dialogue: 0,0:00:01.00,...` lines as caption text, so the viewer saw
 * control data on screen instead of subtitles.
 *
 * A file that is recognisably ASS but yields no cues now converts to an empty
 * (valid) document: no text is honest, and the caller's "no readable cues"
 * path can report it.
 */

import {
  detectSubtitleFormat,
  parseSubtitleText,
  toWebVtt,
} from '@/src/utils/subtitles';

describe('malformed ASS conversion', () => {
  it('never emits raw Dialogue lines as WebVTT caption text', () => {
    // No [Events] section: the parser cannot produce cues.
    const broken = `[Script Info]
Title: Broken

Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,This is a caption
Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,Second line
`;
    expect(detectSubtitleFormat(broken)).toBe('ass');
    expect(parseSubtitleText(broken)).toEqual([]);
    const vtt = toWebVtt(broken);
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(vtt).not.toContain('Dialogue:');
    expect(vtt).not.toContain('This is a caption');
    // Nothing to show, and nothing that parses as a bogus cue.
    expect(parseSubtitleText(vtt)).toEqual([]);
  });

  it('still converts a well-formed ASS file into real cues', () => {
    const ass = `[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.50,0:00:02.00,Default,,0,0,0,,Hi
`;
    const vtt = toWebVtt(ass);
    expect(vtt).not.toContain('Dialogue:');
    expect(parseSubtitleText(vtt)).toEqual([{ start: 1.5, end: 2, text: 'Hi' }]);
  });

  it('keeps the timestamp fallback for text that is not recognisably ASS', () => {
    // Legacy loose SRT without blank-line separation still gets normalised.
    const loose = '00:00:01,000 --> 00:00:02,000\nHello';
    const vtt = toWebVtt(loose);
    expect(vtt).toContain('00:00:01.000 --> 00:00:02.000');
  });

  it('is idempotent for an already-valid WebVTT document', () => {
    const vtt = 'WEBVTT\n\n00:01.000 --> 00:02.000\nx';
    expect(toWebVtt(vtt)).toBe(vtt);
  });
});
