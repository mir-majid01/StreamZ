/**
 * Curated list of subtitle languages exposed as the default-language options
 * in Settings. `code` is an ISO 639-1 value understood by the Wyzie API; an
 * empty code represents "None" (no auto-selection).
 */
export interface SubLanguage {
  code: string;
  label: string;
}

export const SUBTITLE_LANGUAGES: SubLanguage[] = [
  { code: '', label: 'None' },
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'it', label: 'Italian' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ar', label: 'Arabic' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ur', label: 'Urdu' },
];

/**
 * Languages written in a right-to-left script, so captions need RTL layout.
 *
 * This is a property of the script, not of the region. Deliberately excluded:
 * Devanagari/Tamil/Telugu/Bengali languages (`hi`, `ta`, `te`, `bn`), which are
 * South-Asian but left-to-right, and `ku`/`sd`, which are written RTL in the
 * Arabic script and LTR in Latin/Devanagari depending on variety — for those we
 * cannot tell from an ISO 639-1 code alone, so we leave them alone.
 */
const RTL_LANGUAGE_CODES = new Set(['ar', 'he', 'fa', 'ur', 'ps', 'yi']);

/** Whether a language tag (bare or region-qualified) needs RTL layout. */
export const isRtlLanguage = (code: string): boolean => {
  const base = String(code || '')
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0];
  return RTL_LANGUAGE_CODES.has(base);
};

export const getLanguageLabel = (code: string): string =>
  SUBTITLE_LANGUAGES.find((l) => l.code === code)?.label ?? 'None';

/**
 * Common provider label aliases that do not contain the language's English
 * name. Without these, labels such as "Brazilian3" or "Persian2" (seen in
 * VDRK's catalog) were mapped to bogus codes like `br` / `pe`.
 */
const SUBTITLE_LABEL_ALIASES: [RegExp, string][] = [
  [/\b(?:brazilian|portugues(?:e)?)/i, 'pt'],
  [/\b(?:castilian|espanol|español)/i, 'es'],
  [/\b(?:mandarin|cantonese)/i, 'zh'],
  [/\b(?:farsi|persian)/i, 'fa'],
  [/\b(?:greek|ellinika)/i, 'el'],
  [/\b(?:norwegian|norsk)/i, 'no'],
  [/\b(?:swedish|svenska)/i, 'sv'],
  [/\b(?:danish|dansk)/i, 'da'],
  [/\b(?:dutch|nederlands)/i, 'nl'],
  [/\b(?:polish|polski)/i, 'pl'],
  [/\b(?:russian|russkiy)/i, 'ru'],
  [/\b(?:turkish|turkce|türkçe)/i, 'tr'],
  [/\b(?:vietnamese|tieng viet|tiếng việt)/i, 'vi'],
  [/\b(?:sinhala|sinhalese)/i, 'si'],
  [/\b(?:ukrainian|ukrayinska)/i, 'uk'],
  [/\b(?:romanian|romana|română)/i, 'ro'],
  [/\b(?:hungarian|magyar)/i, 'hu'],
  [/\b(?:czech|cesky|čeština)/i, 'cs'],
  [/\b(?:croatian|hrvatski)/i, 'hr'],
  [/\b(?:serbian|srpski)/i, 'sr'],
  [/\b(?:bulgarian|bulgarski)/i, 'bg'],
  [/\b(?:finnish|suomi)/i, 'fi'],
  [/\b(?:icelandic|islenska)/i, 'is'],
  [/\b(?:estonian|eesti)/i, 'et'],
  [/\b(?:latvian|latviesu)/i, 'lv'],
  [/\b(?:lithuanian|lietuviu)/i, 'lt'],
  [/\b(?:slovenian|slovene|slovenscina)/i, 'sl'],
  [/\b(?:malay|bahasa melayu)/i, 'ms'],
  [/\b(?:indonesian)/i, 'id'],
  [/\b(?:thai|thai language)/i, 'th'],
  [/\b(?:hebrew|ivrit)/i, 'he'],
  [/\b(?:arabic|arabiya)/i, 'ar'],
  [/\b(?:hindi|hindustani)/i, 'hi'],
  [/\b(?:urdu)/i, 'ur'],
  [/\b(?:bengali|bangla)/i, 'bn'],
  [/\b(?:tamil)/i, 'ta'],
  [/\b(?:telugu)/i, 'te'],
  [/\b(?:albanian|shqip)/i, 'sq'],
];

/** Best-effort ISO 639-1 from a human subtitle label (e.g. "English Hi"). */
export const languageFromLabel = (label: string): string => {
  const lower = String(label || '').trim().toLowerCase();
  if (!lower) return '';
  const known = SUBTITLE_LANGUAGES.find(
    (l) => l.code && lower.includes(l.label.toLowerCase()),
  );
  if (known) return known.code;
  const alias = SUBTITLE_LABEL_ALIASES.find(([pattern]) => pattern.test(lower));
  if (alias) return alias[1];
  return lower.slice(0, 2);
};
