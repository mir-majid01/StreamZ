import type { AudioTrack } from 'react-native-video';
import type { HlsAudioRendition } from '@/src/utils/hlsVariants';

export interface AudioTrackOption {
  /** The player's own index, what `selectedAudioTrack: {type:'index'}` expects. */
  index: number;
  label: string;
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
    const quality = buildAudioQualityLabel({
      bitrate: track.bitrate,
      type: track.type,
    });
    return {
      index: track.index ?? position,
      label: named || `Track ${position + 1}`,
      ...(quality ? { quality } : {}),
    };
  });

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

  return base.map((option, position) => {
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
    const withQuality = (
      label: string,
      baseIndex: number,
    ): AudioTrackOption => ({
      index: baseIndex,
      label,
      ...(quality ? { quality } : {}),
    });

    if (!matched) {
      return quality ? { ...option, quality } : option;
    }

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
    if (!richLabel) return quality ? { ...option, quality } : option;
    if (
      isGenericAudioLabel(option.label) ||
      ISO2_TO_ISO1[option.label.trim().toLowerCase()] != null
    ) {
      return withQuality(richLabel, option.index);
    }
    return quality ? { ...option, quality } : option;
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
