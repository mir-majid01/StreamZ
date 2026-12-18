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

const stripTags = (text: string): string =>
  text
    .replace(/<[^>]+>/g, '')
    .replace(/\{[^}]*\}/g, '')
    .trim();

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

const parseAssText = (normalized: string): SubtitleCue[] => {
  const cues: SubtitleCue[] = [];
  let inEvents = false;
  let fieldIndex: Record<string, number> = {
    Start: 1,
    End: 2,
    Text: 9,
  };
  let fieldCount = 10;

  for (const rawLine of normalized.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const section = line.match(/^\[(.+)\]$/);
    if (section) {
      inEvents = section[1].trim().toLowerCase() === 'events';
      continue;
    }
    if (!inEvents) continue;
    if (/^Format:/i.test(line)) {
      const names = line
        .slice(line.indexOf(':') + 1)
        .split(',')
        .map((name) => name.trim());
      fieldIndex = {};
      names.forEach((name, index) => {
        fieldIndex[name] = index;
      });
      fieldCount = names.length;
      continue;
    }
    if (!/^Dialogue:/i.test(line)) continue;
    const fields = splitAssFields(
      line.slice(line.indexOf(':') + 1).trimStart(),
      fieldCount,
    );
    const start = parseAssTimestamp(fields[fieldIndex.Start] ?? '');
    const end = parseAssTimestamp(fields[fieldIndex.End] ?? '');
    if (!(end > start)) continue;
    const rawText = fields[fieldIndex.Text] ?? '';
    const text = stripTags(
      rawText
        .replace(/\\N/gi, '\n')
        .replace(/\\h/gi, ' ')
        .replace(/\{[\s\S]*?\}/g, ''),
    );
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
  return decodeUtf8Bytes(bytes, start);
};

/** Convert SRT/VTT/ASS text into a WebVTT document for native sidecars. */
export const toWebVtt = (raw: string): string => {
  const normalized = normalizeNewlines(raw).trim();
  if (/^WEBVTT(?:[\s\t]|$)/i.test(normalized)) return normalized;
  const cues = parseSubtitleText(normalized);
  if (cues.length > 0) return cuesToWebVtt(cues);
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

export const findCueAt = (
  cues: SubtitleCue[],
  time: number,
): SubtitleCue | null => {
  // Linear scan is fine for typical subtitle sizes; binary search for large.
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid];
    if (time < cue.start) hi = mid - 1;
    else if (time > cue.end) lo = mid + 1;
    else return cue;
  }
  return null;
};
