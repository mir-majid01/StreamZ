export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

export type SubtitleFormat = 'srt' | 'vtt' | 'ass' | 'unknown';

const stripBom = (text: string): string => text.replace(/^\uFEFF/, '');

const normalizeNewlines = (text: string): string =>
  stripBom(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');

const parseTimestamp = (raw: string): number => {
  // Supports SRT (00:00:01,000) and VTT (00:00:01.000 / 01:05.500)
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  // WebVTT also permits the shorter mm:ss.ttt form. Treating it as malformed
  // would not fail loudly: both ends land on 0, `end > start` rejects every
  // cue, and the track renders nothing at all.
  if (parts.length === 2) parts.unshift('0');
  if (parts.length < 3) return 0;
  const hours = Number(parts[0]) || 0;
  const minutes = Number(parts[1]) || 0;
  const seconds = Number(parts[2]) || 0;
  return hours * 3600 + minutes * 60 + seconds;
};

const parseAssTimestamp = (raw: string): number => {
  // ASS/SSA: H:MM:SS.cc (centiseconds)
  const parts = raw.trim().split(':');
  if (parts.length !== 3) return 0;
  const hours = Number(parts[0]) || 0;
  const minutes = Number(parts[1]) || 0;
  const seconds = Number(parts[2]) || 0;
  return hours * 3600 + minutes * 60 + seconds;
};

/**
 * Decode the HTML entities subtitle sites leave in cue text — without this
 * the viewer reads literal `&amp;#39;`-style fragments instead of dialogue.
 */
const decodeHtmlEntities = (text: string): string =>
  text
    .replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g, (m, hex, dec, name) => {
      if (hex) return String.fromCodePoint(parseInt(hex, 16));
      if (dec) return String.fromCodePoint(parseInt(dec, 10));
      const entity = HTML_ENTITIES[name.toLowerCase()];
      return entity ?? m;
    });

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  eacute: '\u00E9',
  egrave: '\u00E8',
  agrave: '\u00E0',
  ccedil: '\u00E7',
  uuml: '\u00FC',
  ouml: '\u00F6',
  auml: '\u00E4',
  szlig: '\u00DF',
  ntilde: '\u00F1',
};

export const stripTags = (text: string): string =>
  decodeHtmlEntities(
    text
      .replace(/<[^>]+>/g, '')
      .replace(/\{[^}]*\}/g, ''),
  ).trim();

const hasAssMarkers = (text: string): boolean =>
  /(?:^|\n)\s*\[(?:Script Info|V4\+? Styles|Events)\]/i.test(text) ||
  /(?:^|\n)\s*Dialogue:\s/i.test(text);

/** Best-effort format classification for downloaded cue text. */
export const detectSubtitleFormat = (raw: string): SubtitleFormat => {
  const text = stripBom(raw).trimStart();
  if (!text) return 'unknown';
  if (/^WEBVTT(?:[\s\t]|$)/i.test(text)) return 'vtt';
  if (hasAssMarkers(text)) return 'ass';
  if (text.includes('-->')) return 'srt';
  return 'unknown';
};

/** Best-effort format from a subtitle URL path (defaults to SRT). */
export const detectSubtitleFormatFromUri = (uri: string): 'srt' | 'vtt' | 'ass' => {
  let pathname = uri;
  try {
    const parsed = new URL(uri, 'https://placeholder.invalid');
    pathname = parsed.pathname;
  } catch {
    pathname = uri.split(/[?#]/)[0] ?? uri;
  }
  const lower = pathname.toLowerCase();
  if (/\.vtt$/.test(lower)) return 'vtt';
  if (/\.(?:ass|ssa)$/.test(lower)) return 'ass';
  return 'srt';
};

const splitAssFields = (line: string, fieldCount: number): string[] => {
  const fields: string[] = [];
  let start = 0;
  for (let i = 0; i < fieldCount - 1; i += 1) {
    const comma = line.indexOf(',', start);
    if (comma < 0) break;
    fields.push(line.slice(start, comma));
    start = comma + 1;
  }
  fields.push(line.slice(start));
  return fields;
};

/**
 * Plain caption text from an ASS Dialogue `Text` field.
 *
 * Override blocks (`{...}`) are dropped, and so is everything between a
 * drawing-mode tag (`\p1`, `\p2`, …) and the `\p0` that ends it: that
 * payload is vector drawing commands (`m 0 0 l 100 0 …`) for signs and
 * shapes, not words. Stripping only the braces — the old behaviour — left
 * the commands on screen as caption text. `\pbo` (baseline offset) is not
 * drawing mode, hence the required digit.
 */
const assTextToPlain = (rawText: string): string => {
  let drawing = false;
  let out = '';
  let i = 0;
  while (i < rawText.length) {
    if (rawText[i] === '{') {
      const close = rawText.indexOf('}', i);
      if (close < 0) break; // unterminated override block: drop the rest
      const block = rawText.slice(i + 1, close);
      for (const match of block.matchAll(/\\p(\d+)/g)) {
        drawing = Number(match[1]) > 0;
      }
      i = close + 1;
      continue;
    }
    const nextBrace = rawText.indexOf('{', i);
    const end = nextBrace < 0 ? rawText.length : nextBrace;
    if (!drawing) out += rawText.slice(i, end);
    i = end;
  }
  return stripTags(
    out
      .replace(/\\N/gi, '\n')
      .replace(/\\h/gi, ' ')
      .replace(/[^\S\n]+/g, ' '),
  );
};

const parseAssText = (normalized: string): SubtitleCue[] => {
  const cues: SubtitleCue[] = [];
  // Default ASS event layout, used when the file has no usable Format line.
  let fieldIndex: Record<string, number> = {
    start: 1,
    end: 2,
    text: 9,
  };
  let fieldCount = 10;

  for (const rawLine of normalized.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\[.+\]$/.test(line)) continue;
    if (/^Format:/i.test(line)) {
      const names = line
        .slice(line.indexOf(':') + 1)
        .split(',')
        .map((name) => name.trim().toLowerCase());
      // Only an events Format names Start/End/Text. The styles section has
      // its own `Format: Name, Fontname, …` line; honouring that one would
      // clobber the event layout. Field names are matched case-insensitively
      // because real-world files write `start`, `START`, etc.
      if (
        names.includes('start') &&
        names.includes('end') &&
        names.includes('text')
      ) {
        fieldIndex = {};
        names.forEach((name, index) => {
          fieldIndex[name] = index;
        });
        fieldCount = names.length;
      }
      continue;
    }
    // Accept Dialogue lines even without an `[Events]` header — some
    // exporters omit it, and a `Dialogue:` line means an event wherever it
    // appears. Gating on the section silently dropped every cue in such
    // files.
    if (!/^Dialogue:/i.test(line)) continue;
    const fields = splitAssFields(
      line.slice(line.indexOf(':') + 1).trimStart(),
      fieldCount,
    );
    const start = parseAssTimestamp(fields[fieldIndex.start] ?? '');
    const end = parseAssTimestamp(fields[fieldIndex.end] ?? '');
    if (!(end > start)) continue;
    const text = assTextToPlain(fields[fieldIndex.text] ?? '');
    if (!text) continue;
    cues.push({ start, end, text });
  }

  return cues;
};

const parseSrtOrVttText = (normalized: string): SubtitleCue[] => {
  const blocks = normalized.split(/\n\s*\n+/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) continue;
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)(?:[\s\t]|$)/i.test(lines[0])) continue;

    const timeLineIndex = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIndex < 0) continue;

    const timeLine = lines[timeLineIndex];
    const [startRaw, endRaw] = timeLine.split('-->').map((s) => s.trim());
    if (!startRaw || !endRaw) continue;

    const start = parseTimestamp(startRaw.split(/\s+/)[0]);
    const end = parseTimestamp(endRaw.split(/\s+/)[0]);
    const text = lines
      .slice(timeLineIndex + 1)
      .map(stripTags)
      .filter(Boolean)
      .join('\n');

    if (text && end > start) {
      cues.push({ start, end, text });
    }
  }

  return cues;
};

/** Parse SRT, WebVTT, or ASS/SSA into cue objects (times in seconds). */
export const parseSubtitleText = (raw: string): SubtitleCue[] => {
  const normalized = normalizeNewlines(raw);
  if (!normalized.trim()) return [];
  const cues = hasAssMarkers(normalized)
    ? parseAssText(normalized)
    : parseSrtOrVttText(normalized);
  return cues.sort((a, b) => a.start - b.start);
};

const decodeUtf8Bytes = (bytes: Uint8Array, start: number): string => {
  let out = '';
  let i = start;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++] & 0x3f;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | b1);
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++] & 0x3f;
      const b2 = bytes[i++] & 0x3f;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | (b1 << 6) | b2);
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const cp =
        ((b0 & 0x07) << 18) |
        ((bytes[i++] & 0x3f) << 12) |
        ((bytes[i++] & 0x3f) << 6) |
        (bytes[i++] & 0x3f);
      out += String.fromCodePoint(cp);
    } else {
      out += '\uFFFD';
    }
  }
  return out;
};

/**
 * Decode downloaded subtitle bytes. Handles UTF-8 (with/without BOM),
 * UTF-16 LE/BE with BOM, and falls back to UTF-8 replacement characters.
 */
export const decodeSubtitleBytes = (bytes: Uint8Array): string => {
  if (!bytes || bytes.length === 0) return '';
  if (
    bytes.length >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) ||
      (bytes[0] === 0xfe && bytes[1] === 0xff))
  ) {
    const littleEndian = bytes[0] === 0xff;
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      const codeUnit = littleEndian
        ? bytes[i] | (bytes[i + 1] << 8)
        : (bytes[i] << 8) | bytes[i + 1];
      out += String.fromCharCode(codeUnit);
    }
    return out;
  }
  const start =
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
      ? 3
      : 0;
  const utf8 = decodeUtf8Bytes(bytes, start);
  // Legacy SRT files are often Latin-1/CP1252. A mis-decoded byte shows up
  // as U+FFFD; re-reading those bytes as Latin-1 recovers the accented
  // characters instead of rendering "�" in every second line of dialogue.
  if (utf8.includes('\uFFFD')) {
    let latin = '';
    for (let i = start; i < bytes.length; i += 1) latin += String.fromCharCode(bytes[i]);
    // Keep the UTF-8 reading when it has no replacement chars outside the
    // few the Latin-1 reading would corrupt — prefer whichever decodes
    // cleaner. (If both are dirty, UTF-8 wins: it is the more common form.)
    const latinDirty = (latin.match(/\uFFFD/g) ?? []).length;
    const utf8Dirty = (utf8.match(/\uFFFD/g) ?? []).length;
    if (latinDirty < utf8Dirty) return latin;
  }
  return utf8;
};

/** Convert SRT/VTT/ASS text into a WebVTT document for native sidecars. */
export const toWebVtt = (raw: string): string => {
  const normalized = normalizeNewlines(raw).trim();
  if (/^WEBVTT(?:[\s\t]|$)/i.test(normalized)) return normalized;
  const cues = parseSubtitleText(normalized);
  if (cues.length > 0) return cuesToWebVtt(cues);
  // An ASS/SSA file that parsed to nothing is malformed (a `Format:` line
  // whose field order we could not honour, timings
  // that never increase). Wrapping its raw body in a WEBVTT header — the old
  // fallback — hands ExoPlayer `Dialogue: 0,0:00:01.00,...` lines as caption
  // text, so the viewer sees control data instead of subtitles. Emit an empty
  // (valid) document instead: no text is more honest than garbage, and the
  // caller's "no readable cues" path can report it (audit finding C1).
  if (hasAssMarkers(normalized)) return 'WEBVTT\n\n';
  // Unrecognized text: keep the legacy timestamp normalisation fallback so
  // callers still get a syntactically wrapped document.
  const body = normalized.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2',
  );
  return `WEBVTT\n\n${body}\n`;
};

/** Shift cue times by `offsetSeconds` (positive = captions appear later). */
export const shiftSubtitleCues = (
  cues: SubtitleCue[],
  offsetSeconds: number,
): SubtitleCue[] => {
  if (offsetSeconds === 0) return cues;
  return cues
    .map((c) => ({
      ...c,
      start: c.start + offsetSeconds,
      end: c.end + offsetSeconds,
    }))
    .filter((c) => c.end > 0)
    .map((c) => ({
      ...c,
      start: Math.max(0, c.start),
    }));
};

const formatVttTimestamp = (seconds: number): string => {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  const whole = Math.floor(s);
  const ms = Math.round((s - whole) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
};

/** Serialize cues to a minimal WebVTT document. */
export const cuesToWebVtt = (cues: SubtitleCue[]): string => {
  const body = cues
    .map(
      (c, i) =>
        `${i + 1}\n${formatVttTimestamp(c.start)} --> ${formatVttTimestamp(c.end)}\n${c.text}`,
    )
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
};

/**
 * Running maximum of `end` over the cue list.
 *
 * A cue file can legally contain overlapping cues (a long descriptive cue
 * under a two-line dialogue cue, or a badly-made file with duplicated
 * timings). A plain "binary search and stop" lookup then walks past the cue
 * that is actually on screen and reports *no* subtitle, which reads as
 * "subtitles disappeared" rather than "the lookup was wrong".
 *
 * The prefix maximum lets the lookup answer "could any earlier cue still
 * cover this moment?" in O(1), so the backward walk only visits the cues
 * that can genuinely be active.
 */
const cueEndPrefixCache = new WeakMap<
  SubtitleCue[],
  { maxEnd: number[] }
>();

const cueEndPrefix = (cues: SubtitleCue[]): number[] => {
  const cached = cueEndPrefixCache.get(cues);
  if (cached) return cached.maxEnd;
  const maxEnd: number[] = new Array(cues.length);
  let running = -Infinity;
  for (let i = 0; i < cues.length; i += 1) {
    const end = cues[i].end;
    if (end > running) running = end;
    maxEnd[i] = running;
  }
  cueEndPrefixCache.set(cues, { maxEnd });
  return maxEnd;
};

export const findCueAt = (
  cues: SubtitleCue[],
  time: number,
): SubtitleCue | null => {
  if (!cues.length) return null;

  // Binary search for the last cue that starts at or before `time`.
  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= time) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (candidate < 0) return null;

  const maxEnd = cueEndPrefix(cues);
  // No cue at all can still be on screen.
  if (maxEnd[candidate] < time) return null;

  // Walk back over the cues that could still cover `time`. The prefix
  // maximum tells us when to stop: once the best end before this cue is
  // already behind `time`, nothing earlier can be active either.
  for (let i = candidate; i >= 0; i -= 1) {
    const cue = cues[i];
    if (cue.start <= time && time <= cue.end) return cue;
    if (i > 0 && maxEnd[i - 1] < time) break;
  }
  return null;
};
