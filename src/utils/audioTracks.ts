import type { AudioTrack } from 'react-native-video';
import type { HlsAudioRendition } from '@/src/utils/hlsVariants';

export interface AudioTrackOption {
  /** The player's own index, what `selectedAudioTrack: {type:'index'}` expects. */
  index: number;
  label: string;
  /**
   * Normalized ISO 639-1 code the stream itself declared for this track —
   * from the native track's `language` (or a title that is/starts as a
   * language name, e.g. "Hindi Dub"), or from a language-matched HLS
   * rendition. Absent when nothing declared one: never inferred from the
   * track's position in the list.
   */
  languageCode?: string;
  /**
   * The HLS rendition's `DEFAULT=YES`, when this track was matched to a
   * rendition by declared language. Absent when unmatched — the native
   * track report has no default flag, and `selected` is not one.
   */
  isDefault?: boolean;
  /**
   * What the track actually sounds like, when the stream said so.
   *
   * Two dubs of the same film are routinely not the same quality — one is a
   * 128 kbps stereo copy, the other a 640 kbps 5.1 master. Naming the track
   * without saying so leaves the user guessing which one they are hearing.
   *
   * Every part of this string comes from the stream (the player's track
   * report or the HLS manifest). Nothing here is inferred from the label.
   */
  quality?: string;
}

export interface AudioLanguageOption {
  code: string;
  label: string;
}

export const AUDIO_LANGUAGES: AudioLanguageOption[] = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' },
  { code: '', label: 'Original / Default' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'bn', label: 'Bengali' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'mr', label: 'Marathi' },
  { code: 'kn', label: 'Kannada' },
  { code: 'pa', label: 'Punjabi' },
  { code: 'ur', label: 'Urdu' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'it', label: 'Italian' },
  { code: 'ar', label: 'Arabic' },
  { code: 'ru', label: 'Russian' },
  { code: 'tr', label: 'Turkish' },
  { code: 'id', label: 'Indonesian' },
  { code: 'ms', label: 'Malay' },
  { code: 'vi', label: 'Vietnamese' },
  { code: 'th', label: 'Thai' },
];

const ISO2_TO_ISO1: Record<string, string> = {
  en: 'en',
  eng: 'en',
  english: 'en',
  hi: 'hi',
  hin: 'hi',
  hindi: 'hi',
  es: 'es',
  spa: 'es',
  spanish: 'es',
  espanol: 'es',
  fr: 'fr',
  fra: 'fr',
  fre: 'fr',
  french: 'fr',
  de: 'de',
  deu: 'de',
  ger: 'de',
  german: 'de',
  ja: 'ja',
  jpn: 'ja',
  japanese: 'ja',
  ko: 'ko',
  kor: 'ko',
  korean: 'ko',
  zh: 'zh',
  zho: 'zh',
  chi: 'zh',
  cmn: 'zh',
  chinese: 'zh',
  mandarin: 'zh',
  ta: 'ta',
  tam: 'ta',
  tamil: 'ta',
  te: 'te',
  tel: 'te',
  telugu: 'te',
  pt: 'pt',
  por: 'pt',
  portuguese: 'pt',
  it: 'it',
  ita: 'it',
  italian: 'it',
  ar: 'ar',
  ara: 'ar',
  arabic: 'ar',
  ru: 'ru',
  rus: 'ru',
  russian: 'ru',
  tr: 'tr',
  tur: 'tr',
  turkish: 'tr',
  id: 'id',
  ind: 'id',
  indonesian: 'id',
  bn: 'bn',
  ben: 'bn',
  bengali: 'bn',
  ml: 'ml',
  mal: 'ml',
  malayalam: 'ml',
  mr: 'mr',
  mar: 'mr',
  marathi: 'mr',
  kn: 'kn',
  kan: 'kn',
  kannada: 'kn',
  pa: 'pa',
  pan: 'pa',
  punjabi: 'pa',
  panjabi: 'pa',
  ur: 'ur',
  urd: 'ur',
  urdu: 'ur',
  ms: 'ms',
  msa: 'ms',
  may: 'ms',
  malay: 'ms',
  vi: 'vi',
  vie: 'vi',
  vietnamese: 'vi',
  th: 'th',
  tha: 'th',
  thai: 'th',
};

const CODE_TO_LABEL: Record<string, string> = Object.fromEntries(
  AUDIO_LANGUAGES.filter((l) => l.code).map((l) => [l.code, l.label]),
);

/**
 * Turn the player's track list into picker options.
 *
 * A track is named exactly as far as the stream named it: title, then language,
 * then a neutral position. Labeling an unnamed track "English" would advertise
 * audio the app has no evidence for.
 */
export const toAudioTrackOptions = (tracks: AudioTrack[]): AudioTrackOption[] =>
  dedupeAudioTrackLabels(
    tracks.map((track, position) => {
      const named = track.title?.trim() || track.language?.trim();
      const quality = buildAudioQualityLabel({
        bitrate: track.bitrate,
        type: track.type,
      });
      // Declared language only: a title is a name the stream chose, not a
      // language declaration, and position says nothing at all.
      const languageCode = normalizeAudioLanguageCode(track.language);
      return {
        index: track.index ?? position,
        label: named || `Track ${position + 1}`,
        ...(languageCode ? { languageCode } : {}),
        ...(quality ? { quality } : {}),
      };
    }),
  );

/**
 * Make identical picker labels distinguishable.
 *
 * Two Hindi dubs both reading "Hindi" leave the user tapping blind. When the
 * stream stated a quality, that is the honest distinguisher ("Hindi ·
 * 128 kbps"); otherwise a plain "(2)" counter. Grouping is by the label as
 * displayed, so `hi` and `hin` — both shown as "Hindi" — dedupe together,
 * and a deduped label is written in display form so the suffix survives
 * `formatAudioTrackLabel`. Unique labels are returned untouched.
 */
export const dedupeAudioTrackLabels = (
  options: AudioTrackOption[],
): AudioTrackOption[] => {
  const displayOf = (option: AudioTrackOption) =>
    formatAudioTrackLabel(option.label);
  const counts = new Map<string, number>();
  for (const option of options) {
    const key = displayOf(option).toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (![...counts.values()].some((count) => count > 1)) return options;

  const seen = new Map<string, number>();
  return options.map((option) => {
    const display = displayOf(option);
    if ((counts.get(display.toLowerCase()) ?? 0) < 2) return option;
    const candidate = option.quality
      ? `${display} · ${option.quality}`
      : display;
    const occurrence = (seen.get(candidate.toLowerCase()) ?? 0) + 1;
    seen.set(candidate.toLowerCase(), occurrence);
    return {
      ...option,
      label: occurrence > 1 ? `${candidate} (${occurrence})` : candidate,
    };
  });
};

/**
 * Codec names, keyed by the MIME type the player reports.
 *
 * `react-native-video` hands us the track's MIME type (`audio/mp4a-latm`,
 * `audio/ac3`, …), which is the only codec evidence the native layer gives
 * us on Android.
 */
const AUDIO_CODEC_BY_MIME: Record<string, string> = {
  'audio/mp4a-latm': 'AAC',
  'audio/mp4a': 'AAC',
  'audio/aac': 'AAC',
  'audio/3gpp': 'AAC',
  'audio/ac3': 'AC-3',
  'audio/vnd.dolby.dd': 'AC-3',
  'audio/eac3': 'E-AC-3',
  'audio/ec-3': 'E-AC-3',
  'audio/vnd.dolby.dd+': 'E-AC-3',
  'audio/opus': 'Opus',
  'audio/flac': 'FLAC',
  'audio/x-flac': 'FLAC',
  'audio/vorbis': 'Vorbis',
  'audio/mpeg': 'MP3',
  'audio/mpeg3': 'MP3',
  'audio/mp3': 'MP3',
  'audio/vnd.dts': 'DTS',
  'audio/dts': 'DTS',
  'audio/amr-wb': 'AMR-WB',
  'audio/3gpp2': 'AMR',
};

/** A readable codec name for a MIME type, or '' when it is not one we know. */
export const formatAudioCodec = (mime?: string | null): string => {
  const raw = (mime ?? '').trim().toLowerCase();
  if (!raw) return '';
  // Some players append parameters (`audio/mp4a-latm; codecs="mp4a.40.2"`).
  const clean = raw.split(';')[0].trim();
  return AUDIO_CODEC_BY_MIME[clean] ?? '';
};

/** A readable bitrate, or '' when the stream never reported one. */
export const formatAudioBitrate = (bps?: number | null): string => {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return '';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
};

/**
 * A readable channel layout for an HLS `CHANNELS` value.
 *
 * The manifest states a channel count (`"2"`, `"6"`, `"6/JOC"`); the layout
 * names are what the user recognises.
 */
export const formatAudioChannels = (channels?: string | null): string => {
  const raw = (channels ?? '').trim();
  if (!raw) return '';
  // "6/JOC" is Apple's 5.1 variant — the leading count is what matters here.
  const count = raw.split('/')[0].trim();
  switch (count) {
    case '1':
      return 'Mono';
    case '2':
      return 'Stereo';
    case '6':
      return '5.1';
    case '8':
      return '7.1';
    default:
      break;
  }
  if (/^\d+$/.test(count)) return `${count} channels`;
  return '';
};

/**
 * Build the quality readout for one track from what the stream stated.
 *
 * Returns `undefined` — not a placeholder — when nothing was known, so the
 * UI can stay silent instead of claiming a quality it cannot prove.
 */
export const buildAudioQualityLabel = (parts: {
  bitrate?: number | null;
  type?: string | null;
  channels?: string | null;
}): string | undefined => {
  const pieces = [
    formatAudioCodec(parts.type),
    formatAudioBitrate(parts.bitrate),
    formatAudioChannels(parts.channels),
  ].filter(Boolean);
  if (!pieces.length) return undefined;
  return pieces.join(' · ');
};

/**
 * Which track the user is hearing.
 *
 * Their pick wins; otherwise the player's own `selected` flag; otherwise
 * `null`, meaning nobody told us and the UI should say "Default" rather than
 * highlight a row it has no way to confirm.
 */
export const hasAudioTrackIndex = (
  tracks: AudioTrack[],
  index: number | null | undefined,
): boolean =>
  index != null &&
  tracks.some((track, position) => (track.index ?? position) === index);

export const resolveActiveAudioIndex = (
  tracks: AudioTrack[],
  pickedIndex: number | null,
): number | null =>
  (hasAudioTrackIndex(tracks, pickedIndex) ? pickedIndex : null) ??
  tracks.find((track) => track.selected)?.index ??
  null;

/**
 * What to say in the audio menu when there is nothing to pick.
 */
export const audioTracksNotice = (trackCount: number, reported: boolean): string | null => {
  if (trackCount > 0) return null;
  return reported
    ? 'This stream has no separate audio tracks to choose from.'
    : 'Audio tracks appear once the stream has reported them.';
};

/** Normalize ISO 639-1, ISO 639-2/B/T, BCP-47 tags, or language words to ISO 639-1. */
export const normalizeAudioLanguageCode = (raw?: string | null): string => {
  if (!raw) return '';
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned === 'und' || cleaned === 'unknown') return '';
  const direct = ISO2_TO_ISO1[cleaned];
  if (direct) return direct;
  const primary = cleaned.split(/[-_\s/()[\],]+/).filter(Boolean);
  for (const token of primary) {
    if (ISO2_TO_ISO1[token]) return ISO2_TO_ISO1[token];
  }
  return '';
};

export const getAudioLanguageLabel = (code: string): string => {
  const norm = normalizeAudioLanguageCode(code);
  if (!code) return 'Original / Default';
  return CODE_TO_LABEL[norm] ?? code;
};

/** Turn bare player language tags (`eng`, `hi`) into readable names in UI labels. */
export const formatAudioTrackLabel = (rawLabel: string): string => {
  const trimmed = rawLabel.trim();
  if (!trimmed) return rawLabel;
  const normalized = ISO2_TO_ISO1[trimmed.toLowerCase()];
  if (normalized && CODE_TO_LABEL[normalized]) {
    return CODE_TO_LABEL[normalized];
  }
  // BCP-47-style tags (`en-US`, `hi_IN`, `zh-Hans`, `pt-BR`) are still just a
  // language declaration, so they read as the language name. Anything with
  // extra words ("Hindi Dub", "Hindi (2)", "Director commentary") is a title
  // the stream chose and is kept verbatim — collapsing it to the bare
  // language would throw away the part that distinguishes the track.
  if (/^[a-z]{2,3}(?:[-_][a-z0-9]+)+$/i.test(trimmed)) {
    const primary = normalizeAudioLanguageCode(trimmed);
    if (primary && CODE_TO_LABEL[primary]) return CODE_TO_LABEL[primary];
  }
  return trimmed;
};

/** Find the first track index whose language or title matches `preferredCode`. */
export const findPreferredAudioTrackIndex = (
  tracks: AudioTrack[],
  preferredCode: string,
): number | null => {
  const target = normalizeAudioLanguageCode(preferredCode);
  if (!target || !tracks.length) return null;

  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i];
    const langMatch = normalizeAudioLanguageCode(track.language) === target;
    const titleMatch = normalizeAudioLanguageCode(track.title) === target;
    if (langMatch || titleMatch) {
      return track.index ?? i;
    }
  }
  return null;
};

export const isGenericAudioLabel = (raw?: string | null): boolean => {
  const cleaned = (raw ?? '').trim().toLowerCase();
  if (!cleaned) return true;
  if (
    cleaned === 'und' ||
    cleaned === 'unknown' ||
    cleaned === 'default' ||
    cleaned === 'audio' ||
    cleaned === 'aac'
  ) {
    return true;
  }
  return /^(?:track|audio)\s*\d+$/i.test(cleaned);
};

/**
 * Enrich native `<Video onAudioTracks>` entries with HLS `#EXT-X-MEDIA:TYPE=AUDIO`
 * rendition metadata when the native player only exposed a generic label
 * ("Track 1", "und") or raw language code. Always preserves native `index`.
 *
 * Matching is by declared language only. The previous version fell back to
 * "same position in the rendition list as in the native track list" whenever
 * both lists had the same length, which assumed two independent orderings
 * agreed. They do not: ExoPlayer orders tracks by its own selection rules and
 * the manifest orders renditions by declaration, so a positional guess could
 * label a Japanese track "Hindi" and — because the label then looks verified —
 * the audio picker would offer a language the stream never carried (audit
 * finding A2). A track we cannot match by language keeps its honest generic
 * label.
 */
export const enrichAudioTrackOptions = (
  tracks: AudioTrack[],
  renditions: HlsAudioRendition[] = [],
): AudioTrackOption[] => {
  const base = toAudioTrackOptions(tracks);
  if (!renditions.length) return base;

  return dedupeAudioTrackLabels(
    base.map((option, position) => {
      const track = tracks[position];
      const trackCode =
        normalizeAudioLanguageCode(track?.language) ||
        normalizeAudioLanguageCode(track?.title);
      if (!trackCode) return option;
      const matched = renditions.find(
        (r) =>
          normalizeAudioLanguageCode(r.language) === trackCode ||
          normalizeAudioLanguageCode(r.name) === trackCode,
      );

      // The channel count only exists in the manifest, so the quality readout
      // is rebuilt once the rendition is known.
      const quality = buildAudioQualityLabel({
        bitrate: track?.bitrate,
        type: track?.type,
        channels: matched?.channels,
      });
      // A language-matched rendition is declared evidence: its language (or
      // language-named label) may fill `languageCode` when the native track
      // declared none, and its DEFAULT flag is the only real `isDefault`.
      const renditionCode = matched
        ? normalizeAudioLanguageCode(matched.language) ||
          normalizeAudioLanguageCode(matched.name)
        : '';
      const languageCode = option.languageCode || renditionCode;
      const enriched = (label: string): AudioTrackOption => ({
        index: option.index,
        label,
        ...(languageCode ? { languageCode } : {}),
        ...(matched ? { isDefault: matched.isDefault } : {}),
        ...(quality ? { quality } : {}),
      });

      if (!matched) return enriched(option.label);

      const langLabel = matched.language
        ? getAudioLanguageLabel(matched.language)
        : '';
      const rawName = matched.name.trim();
      const formattedName = rawName ? formatAudioTrackLabel(rawName) : '';
      const richLabel =
        langLabel &&
        formattedName &&
        formattedName.toLowerCase() !== langLabel.toLowerCase()
          ? `${langLabel} · ${formattedName}`
          : formattedName || langLabel;
      if (!richLabel) return enriched(option.label);
      if (
        isGenericAudioLabel(option.label) ||
        ISO2_TO_ISO1[option.label.trim().toLowerCase()] != null
      ) {
        return enriched(richLabel);
      }
      return enriched(option.label);
    }),
  );
};

export interface AudioTrackDisplay {
  /** Row/header label. A language name here is bare only when confirmed. */
  label: string;
  /** Language the track tag/title declares, confirmed or not. */
  languageCode?: string;
  /**
   * True only when the language may be asserted as fact: corroborated by
   * the active source's proven codes (stream-inspected renditions), or one
   * of several tracks whose tags are the labels the user chooses between
   * and no inspected evidence contradicts them.
   */
  languageConfirmed: boolean;
  /** `'language not confirmed'` when the label must not be read as fact. */
  note?: string;
}

/**
 * How one reported track may be named in the drawer (Batch 11, QA115).
 *
 * The bug: a ScreenScape stream playing Hindi showed a selected
 * "English · AAC · 128 kbps" row. No code invents that label — there is
 * no English fallback in the drawer. It came from the track itself: the
 * native report's title/language tag (or a language-matched HLS
 * rendition name) said English, and the drawer asserted any non-generic
 * track label as fact, bypassing the Batch 7 evidence split entirely.
 * ScreenScape is a WebView server, so there was not even an active
 * Streamflix source whose claim could be labelled "(claimed)" — the
 * muxer's own tag was the whole assertion, and it was wrong.
 *
 * A single muxed track's language tag is therefore a claim, not proof:
 * it earns the bare name only when the source's proven codes (renditions
 * inspected before playback) corroborate it. Otherwise the row reads
 * "English (claimed)" with a "language not confirmed" note — and an
 * untagged single track gets the note with its neutral label. The guess
 * is never replaced with a different guess (a Hindi-leaning server does
 * not make the track "Hindi"); honesty only.
 *
 * Several tracks are different: their tags are how the user tells the
 * choices apart and switching verifies them by ear, so they keep bare
 * labels — unless inspected proven codes exist and a track's language
 * is not among them, in which case that label is contradicted evidence
 * and is downgraded to claimed too.
 */
export const describeAudioTrackOption = (
  track: AudioTrackOption,
  context: {
    trackCount: number;
    provenLanguageCodes?: readonly string[];
  },
): AudioTrackDisplay => {
  const proven = new Set(
    (context.provenLanguageCodes ?? [])
      .map((code) => normalizeAudioLanguageCode(code))
      .filter(Boolean),
  );
  const languageCode =
    normalizeAudioLanguageCode(track.languageCode) ||
    normalizeAudioLanguageCode(track.label);
  const baseLabel =
    languageCode && isGenericAudioLabel(track.label)
      ? getAudioLanguageLabel(languageCode)
      : formatAudioTrackLabel(track.label);
  const languageConfirmed = Boolean(
    languageCode &&
      (proven.has(languageCode) ||
        (context.trackCount > 1 && proven.size === 0)),
  );
  if (languageCode && !languageConfirmed) {
    return {
      label: /\(claimed\)$/i.test(baseLabel)
        ? baseLabel
        : `${baseLabel} (claimed)`,
      languageCode,
      languageConfirmed: false,
      note: 'language not confirmed',
    };
  }
  if (!languageCode && context.trackCount <= 1) {
    return {
      label: baseLabel,
      languageConfirmed: false,
      note: 'language not confirmed',
    };
  }
  return {
    label: baseLabel,
    ...(languageCode ? { languageCode } : {}),
    languageConfirmed,
  };
};

/**
 * The drawer's "Preferred audio" line.
 *
 * Bare "Preferred audio: English" sitting under a selected track row
 * reads as "your preference is playing". That implication is only
 * earned when the playing track's language is confirmed and matches;
 * an unconfirmed (claimed) match, or no known playing track, says so,
 * and a confirmed different language says it is not playing.
 */
export const preferredAudioNotice = (
  preferredAudioLanguage: string | undefined | null,
  active: AudioTrackDisplay | undefined | null,
): string | null => {
  if (!preferredAudioLanguage?.trim()) return null;
  const label = getAudioLanguageLabel(preferredAudioLanguage);
  const preferredCode = normalizeAudioLanguageCode(preferredAudioLanguage);
  if (!preferredCode) return `Preferred audio: ${label}`;
  if (active?.languageConfirmed && active.languageCode === preferredCode) {
    return `Preferred audio: ${label}`;
  }
  if (active?.languageConfirmed && active.languageCode) {
    return `Preferred audio: ${label} — not playing`;
  }
  return `Preferred audio: ${label} — language not confirmed on this stream`;
};

/** Preferred audio list for `rankSources`, falling back cleanly when unset. */
export const buildPreferredAudioOrder = (preferredCode: string): string[] => {
  const norm = normalizeAudioLanguageCode(preferredCode);
  if (!norm) return ['en', 'hi'];
  // English preference still lists Hindi second: a proven Hindi dub is a
  // better fallback than an undeclared stream, and the order is also what
  // dub discovery / subtitle fallback read as "the other language we want".
  if (norm === 'en') return ['en', 'hi'];
  return [norm, 'en'];
};


/**
 * Whether the native track report carries enough language metadata to say a
 * claimed dub language is genuinely absent. Untagged single-track streams
 * ("Track 1", language `und`) are not evidence either way.
 */
export const tracksExposeAudioLanguage = (tracks: AudioTrack[]): boolean =>
  tracks.some(
    (track) =>
      Boolean(normalizeAudioLanguageCode(track.language)) ||
      Boolean(normalizeAudioLanguageCode(track.title)),
  );

export type AudioSwitchVerdict = 'confirmed' | 'pending' | 'unconfirmed' | 'failed';

/**
 * Decide what a fresh native audio-track report says about a pending switch.
 * `confirmed` requires the target track to be reported selected; a report with
 * no boolean `selected` flags cannot confirm or refute it (`unconfirmed`).
 */
export const evaluateAudioSwitch = (
  tracks: AudioTrack[],
  targetIndex: number,
): AudioSwitchVerdict => {
  const target = tracks.find(
    (track, position) => (track.index ?? position) === targetIndex,
  );
  if (!target) return 'failed';
  if (target.selected === true) return 'confirmed';
  const reportsSelection = tracks.some(
    (track) => typeof track.selected === 'boolean',
  );
  if (!reportsSelection) return 'unconfirmed';
  return 'pending';
};

/** Time a manual native audio switch waits for confirmation before reverting. */
export const AUDIO_SWITCH_CONFIRM_TIMEOUT_MS = 3000;

/**
 * How many times a switch deadline may be extended on observed progress.
 *
 * Audit finding A4 said 3 s is too short for slow decoders. That may well be
 * true on some hardware, but a duration nobody measured must not be replaced by
 * a different duration nobody measured — so the 3 s default is untouched and
 * the *mechanism* is fixed instead. The old timer measured one thing: how long
 * since the user tapped. A player that is actively reporting the switch in
 * flight therefore ran out of time exactly like a player that had gone silent,
 * and both were reported as "couldn't confirm".
 *
 * A report showing the switch still `pending` is evidence the player is working
 * on it, so the deadline restarts from that report. Silence still fails at 3 s,
 * unsolicited reports stop buying time after this many extensions, and the
 * worst case is bounded rather than open-ended.
 */
export const AUDIO_SWITCH_MAX_PROGRESS_EXTENSIONS = 3;

/**
 * Whether a fresh "still pending" report should restart the confirmation
 * deadline, or whether this switch has already had all the extra time it is
 * entitled to.
 */
export const shouldExtendAudioSwitchDeadline = (
  progressReports: number,
): boolean =>
  Number.isFinite(progressReports) &&
  progressReports >= 0 &&
  progressReports < AUDIO_SWITCH_MAX_PROGRESS_EXTENSIONS;


/**
 * The exact point at which a claimed source language can be called missing.
 *
 * Inputs are facts, not closures: `hlsSettled` keeps a mismatch from firing on
 * the first native report before the HLS master rendition list has arrived
 * (EN and HI are separate renditions, so an early report looks English-only).
 * A claimed language present in either the native track list or the rendition
 * list is not a mismatch; an unlabelled single track on a non-HLS stream is no
 * evidence either way. Returns the claimed language when a failover is due.
 */
export const evaluateAudioLanguageMismatch = ({
  claimedLanguage,
  tracks,
  hlsRenditions,
  hlsSettled,
}: {
  claimedLanguage?: string | null;
  tracks: AudioTrack[];
  hlsRenditions: HlsAudioRendition[];
  hlsSettled: boolean;
}): string | null => {
  const claimed = claimedLanguage?.trim();
  if (!claimed) return null;
  const claimedNorm = normalizeAudioLanguageCode(claimed);
  if (!claimedNorm) return null;
  if (!hlsSettled) return null;
  if (tracks.length === 0) return null;
  if (findPreferredAudioTrackIndex(tracks, claimed) !== null) return null;
  const hasClaimedInHls = hlsRenditions.some(
    (r) =>
      normalizeAudioLanguageCode(r.language ?? '') === claimedNorm ||
      normalizeAudioLanguageCode(r.name ?? '') === claimedNorm,
  );
  if (hasClaimedInHls) return null;
  // Untagged tracks on a non-HLS/master-less stream do not prove the dub is
  // absent — only fail over when the report or manifest carries language facts.
  if (!tracksExposeAudioLanguage(tracks) && hlsRenditions.length === 0) {
    return null;
  }
  return claimed;
};
