/**
 * Pure text/HTML helpers for the catalog providers: entity decoding, anchor
 * extraction, quality/language/size parsing, and title matching. No network,
 * no DOM parser dependency — the sites are regular HTML and the patterns are
 * covered by tests.
 */

export interface ParsedAnchor {
  href: string;
  text: string;
  title: string;
  /** Plain text immediately before the anchor (heading/quality context). */
  context: string;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
};

export const decodeEntities = (value: string): string =>
  String(value ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-z]+);/gi, (match, name) => {
      const hit = NAMED_ENTITIES[String(name).toLowerCase()];
      return hit ?? match;
    });

export const stripTags = (html: string): string =>
  decodeEntities(String(html ?? '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

export const collapse = (value: string): string =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();

export const base64Decode = (input: string): string | null => {
  try {
    const normalized = String(input ?? '')
      .trim()
      .replace(/-/g, '+')
      .replace(/_/g, '/');
    if (!normalized) return null;
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const binary = globalThis.atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return null;
  }
};

export const rot13 = (value: string): string =>
  String(value ?? '').replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 90 : 122;
    const code = c.charCodeAt(0) + 13;
    return String.fromCharCode(code <= base ? code : code - 26);
  });

/**
 * Pull every anchor with its href, visible text and the plain text right
 * before it. `context` is what tells a "Download HubCloud" button what quality
 * and language it belongs to on pages that put that in the preceding heading.
 */
export const extractAnchors = (html: string, contextChars = 420): ParsedAnchor[] => {
  const out: ParsedAnchor[] = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const attrs = match[1] ?? '';
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const href = decodeEntities(
      (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '').trim(),
    );
    if (!href || href === '#' || href.startsWith('javascript:')) continue;
    const text = stripTags(match[2] ?? '');
    const titleMatch = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const title = decodeEntities((titleMatch?.[1] ?? titleMatch?.[2] ?? '').trim());
    const before = html.slice(Math.max(0, match.index - contextChars), match.index);
    const context = stripTags(before).slice(-220);
    out.push({ href, text, title, context });
  }
  return out;
};

/** Loose href scan for pages with malformed/unclosed anchors (modpro etc.). */
export const extractLooseHrefs = (html: string): string[] => {
  const out = new Set<string>();
  const re = /href\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const href = decodeEntities((match[1] ?? match[2] ?? '').trim());
    if (href && href !== '#' && !href.startsWith('javascript:')) out.add(href);
  }
  return [...out];
};

// ---------------------------------------------------------------------------
// Quality / language / size parsing
// ---------------------------------------------------------------------------

export const parseResolution = (text: string): number | undefined => {
  const value = String(text ?? '');
  const pMatch = /\b(2160|1440|1080|720|576|480|360|240)p\b/i.exec(value);
  if (pMatch) return Number(pMatch[1]);
  if (/\b4k\b|\buhd\b/i.test(value)) return 2160;
  if (/\b2k\b/i.test(value)) return 1440;
  return undefined;
};

export const qualityLabelFor = (resolution?: number, text = ''): string | undefined => {
  if (resolution != null) {
    if (resolution >= 2160) return '4K';
    if (resolution >= 1440) return '1440p';
    if (resolution >= 1080) return '1080p';
    if (resolution >= 720) return '720p';
    if (resolution >= 576) return '576p';
    if (resolution >= 480) return '480p';
    return `${resolution}p`;
  }
  const lower = String(text ?? '').toLowerCase();
  if (/\b4k\b|2160p|\buhd\b/.test(lower)) return '4K';
  if (/1080p/.test(lower)) return '1080p';
  if (/720p/.test(lower)) return '720p';
  if (/480p/.test(lower)) return '480p';
  return undefined;
};

const LANGUAGE_WORDS: ReadonlyArray<[RegExp, string]> = [
  [/\bmalayalam\b/i, 'Malayalam'],
  [/\bkannada\b/i, 'Kannada'],
  [/\bgujarati\b/i, 'Gujarati'],
  [/\bmarathi\b/i, 'Marathi'],
  [/\bbengali\b/i, 'Bengali'],
  [/\bpunjabi\b/i, 'Punjabi'],
  [/\btelugu\b/i, 'Telugu'],
  [/\btamil\b/i, 'Tamil'],
  [/\bhindi\b/i, 'Hindi'],
  [/\benglish\b/i, 'English'],
  [/\burdu\b/i, 'Urdu'],
  [/\bkorean\b/i, 'Korean'],
  [/\bjapanese\b/i, 'Japanese'],
  [/\bchinese\b/i, 'Chinese'],
  [/\bspanish\b/i, 'Spanish'],
  [/\bfrench\b/i, 'French'],
  [/\bgerman\b/i, 'German'],
];

/** Explicit language names found in a title/label, in stable order. */
export const parseLanguages = (text: string): string | undefined => {
  const value = String(text ?? '');
  const found: string[] = [];
  for (const [re, name] of LANGUAGE_WORDS) {
    if (re.test(value) && !found.includes(name)) found.push(name);
  }
  return found.length ? found.join(', ') : undefined;
};

export const parseSize = (text: string): string | undefined => {
  const m = /\b(\d+(?:\.\d+)?)\s*(GB|MB|KB)\b/i.exec(String(text ?? ''));
  return m ? `${m[1]}${m[2].toUpperCase()}` : undefined;
};

// ---------------------------------------------------------------------------
// Title matching
// ---------------------------------------------------------------------------

const YEAR_TOKEN_RE = /\b(19\d{2}|20\d{2})\b/;

export const extractYear = (text: string): number | undefined => {
  const m = YEAR_TOKEN_RE.exec(String(text ?? ''));
  return m ? Number(m[1]) : undefined;
};

/** Normalise a title for token comparison (drops download/promo noise). */
export const normalizeTitle = (text: string): string =>
  decodeEntities(String(text ?? ''))
    .toLowerCase()
    .replace(/^\s*(?:download|watch)\s+/i, '')
    .replace(/\b(?:full movie|full episodes?|web[- ]?dl|webrip|bluray|hdtc|hq|cam|hdrip|dual audio|multi audio|esubs?|x264|x265|hevc|480p|720p|1080p|2160p|4k)\b/gi, ' ')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Title before the release year / first quality tag. */
export const primaryTitle = (text: string): string => {
  const decoded = decodeEntities(String(text ?? ''))
    .replace(/^\s*(?:download|watch)\s+/i, '')
    .trim();
  const yearIdx = decoded.search(YEAR_TOKEN_RE);
  const cut = yearIdx > 2 ? decoded.slice(0, yearIdx) : decoded;
  return normalizeTitle(cut || decoded);
};

const tokensOf = (value: string): string[] =>
  normalizeTitle(value)
    .split(' ')
    .filter((t) => t.length > 0);

/**
 * Score how well a search-result title matches the wanted title+year.
 * 100 exact base title + matching/unknown year; 85 exact base title with
 * ambiguous year; 80 containment; 55-75 token overlap; 0 otherwise.
 */
export const titleMatchScore = (
  wantedTitle: string,
  wantedYear: number | undefined,
  candidateTitle: string,
): number => {
  const wantedPrimary = primaryTitle(wantedTitle);
  const candidatePrimary = primaryTitle(candidateTitle);
  if (!wantedPrimary || !candidatePrimary) return 0;
  const candidateYear = extractYear(candidateTitle);
  if (wantedYear != null && candidateYear != null && wantedYear !== candidateYear) {
    return 0;
  }
  const yearBonus =
    wantedYear != null && candidateYear != null
      ? 100
      : wantedYear != null || candidateYear != null
        ? 85
        : 100;

  if (wantedPrimary === candidatePrimary) return yearBonus;

  const wantedTokens = wantedPrimary.split(' ').filter(Boolean);
  const candidateTokens = candidatePrimary.split(' ').filter(Boolean);
  const candidateSet = new Set(candidateTokens);
  const hitCount = wantedTokens.filter((t) => candidateSet.has(t)).length;
  if (!hitCount) return 0;
  const coverage = hitCount / wantedTokens.length;
  // A single-token wanted title must match exactly, never partially: with no year to
  // cross-check (the TV path carries none), fuzzy scoring would rank "Up" against
  // "Up in the Air" as a strong hit and extract the wrong title. Two-token and longer
  // titles keep the fuzzy rules — both wanted tokens must appear, which is specific
  // enough ("Avengers: Doomsday" also matches a "Doomsday Avengers" slug, in either
  // token order), and a stray double-token collision is implausible.
  if (wantedTokens.length <= 1 && candidatePrimary !== wantedPrimary) return 0;
  if (
    coverage === 1 &&
    candidateTokens.length >= wantedTokens.length &&
    candidatePrimary.includes(wantedPrimary)
  ) {
    return Math.round(80 * (yearBonus / 100));
  }
  if (coverage >= 0.6) {
    return Math.round((45 + coverage * 25) * (yearBonus / 100));
  }
  return 0;
};

/** True when a slug contains all meaningful tokens of the query. */
export const slugMatchesQuery = (slug: string, query: string): boolean => {
  const slugNorm = normalizeTitle(
    decodeURIComponent(String(slug ?? '')).replace(/[-_]+/g, ' '),
  );
  const wanted = tokensOf(query).filter((t) => t.length > 2);
  if (!wanted.length) return false;
  const slugTokens = new Set(slugNorm.split(' '));
  return wanted.every((t) => slugTokens.has(t));
};

// ---------------------------------------------------------------------------
// Episode matching
// ---------------------------------------------------------------------------

/**
 * Does the anchor/context around a download button belong to this SxE?
 * Returns true only on a positive episode token match (so a series page never
 * silently serves the wrong episode).
 */
export const matchesEpisode = (
  text: string,
  season: number,
  episode: number,
): boolean => {
  const value = String(text ?? '');
  const s = String(season);
  const e = String(episode);
  const patterns = [
    new RegExp(`\\bS0?${s}\\s*[.\\-_ ]?E0?${e}\\b`, 'i'),
    new RegExp(`\\b(?:E|EP|Episode|Ep)\\s*[.\\-_ ]?0?${e}\\b`, 'i'),
    new RegExp(`\\bSeason\\s*0?${s}\\b[\\s\\S]{0,80}\\b(?:Episode|Ep|E)\\s*0?${e}\\b`, 'i'),
  ];
  return patterns.some((re) => re.test(value));
};
