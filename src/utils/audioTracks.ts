import type { AudioTrack } from 'react-native-video';
import type { HlsAudioRendition } from '@/src/utils/hlsVariants';

export interface AudioTrackOption {
  /** The player's own index, what `selectedAudioTrack: {type:'index'}` expects. */
  index: number;
  label: string;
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
  { code: 'pt', label: 'Portuguese' },
  { code: 'it', label: 'Italian' },
  { code: 'ar', label: 'Arabic' },
  { code: 'ru', label: 'Russian' },
  { code: 'tr', label: 'Turkish' },
  { code: 'id', label: 'Indonesian' },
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
  tracks.map((track, position) => {
    const named = track.title?.trim() || track.language?.trim();
    return {
      index: track.index ?? position,
      label: named || `Track ${position + 1}`,
    };
  });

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
 */
export const enrichAudioTrackOptions = (
  tracks: AudioTrack[],
  renditions: HlsAudioRendition[] = [],
): AudioTrackOption[] => {
  const base = toAudioTrackOptions(tracks);
  if (!renditions.length) return base;

  return base.map((option, position) => {
    const track = tracks[position];
    const trackCode =
      normalizeAudioLanguageCode(track?.language) ||
      normalizeAudioLanguageCode(track?.title);
    const matched =
      (trackCode
        ? renditions.find(
            (r) =>
              normalizeAudioLanguageCode(r.language) === trackCode ||
              normalizeAudioLanguageCode(r.name) === trackCode,
          )
        : undefined) ??
      (isGenericAudioLabel(option.label) &&
      renditions.length === tracks.length
        ? renditions[position]
        : undefined);
    if (!matched) return option;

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
    if (!richLabel) return option;
    if (
      isGenericAudioLabel(option.label) ||
      ISO2_TO_ISO1[option.label.trim().toLowerCase()] != null
    ) {
      return { index: option.index, label: richLabel };
    }
    return option;
  });
};

/** Preferred audio list for `rankSources`, falling back cleanly when unset. */
export const buildPreferredAudioOrder = (preferredCode: string): string[] => {
  const norm = normalizeAudioLanguageCode(preferredCode);
  if (!norm) return ['en', 'hi'];
  if (norm === 'en') return ['en'];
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
