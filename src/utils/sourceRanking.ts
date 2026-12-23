/**
 * Deterministic ranking of the candidate playback sources a REST resolver lists
 * for one title.
 *
 * Why this exists: "first response wins" made the order of the provider's own
 * array decide what the user watched, which meant an undeclared-language host
 * that happened to be listed first beat a source that had told us it carries the
 * audio and subtitles the user is likely to want. A scorer replaces that with an
 * order that is reproducible from the data alone — same input, same output,
 * every time — and, just as important, keeps the *reasoning* attached to each
 * candidate so the developer surface can say why something was picked.
 *
 * What it is allowed to look at, and nothing else: the four REST extractors hand
 * back `id`, `extractor`, `uri`, `extractUrl`, `language` (only where a provider
 * claims one), `subtitles` (only where a provider lists them at list time), and
 * `name`/`quality` labels. `kind` is read only as the weakest format claim,
 * below the pathname extension: it is the `'hls' | 'file'` union the downloader
 * and the party protocol consume, and two of these providers fold DASH into
 * `'hls'`. Codec text in `name`/`quality` is likewise a provider claim, scored
 * with a bounded signal. There is no verified codec probe and no resolved
 * track list at this point, so no such signal is invented here; the one
 * measured input is the caller-supplied last-successful extractor/host for
 * this series. A provider's `language` string is the provider's claim, never
 * a fact the app has checked, and the breakdown says so.
 */
import {
  codecSignalForSource,
  containerFromExtension,
  hostOfSourceUri,
  onDemandSourceType,
  pathnameOf,
  sourceContainerOf,
  type CodecSignal,
  type OnDemandSourceType,
} from '@/src/utils/sourceFormat';
import {
  CATALOG_EXTRACTOR_IDS,
  CATALOG_PRIORS,
  isCatalogExtractor,
} from '@/src/services/catalog/providers';

export { onDemandSourceType, type OnDemandSourceType };

/**
 * The audio languages the app prefers when the user has not said otherwise.
 * English and Hindi are the two the app's catalogue and provider claims actually
 * distinguish (Vidrock labels per-source language, Vidzee labels its five
 * regional servers); everything else is treated as "declared, but not preferred".
 */
export const DEFAULT_PREFERRED_AUDIO_LANGUAGES: readonly string[] = ['en', 'hi'];

/**
 * Extractors `StreamflixService.resolveSource` can turn into a URL, i.e. the ones
 * for which an empty `uri` means "one hop away" rather than "broken". The list is
 * duplicated knowledge from that function on purpose: the scorer must stay pure,
 * so it cannot call the resolver to find out. If `resolveSource` gains a case,
 * add it here.
 */
export const DEFAULT_EXTRACTABLE_EXTRACTORS: readonly string[] = [
  // meowtv/videasy/vidzee delisted (cf5b20f): their JSON APIs are census-dead.
  // Only legacy persisted stubs can still carry these ids, and ranking them
  // as "one hop away" (extractable, +130 readiness) let corpses outrank the
  // live catalog sources in wave one. Extractable = tooniboy + catalog only.
  'tooniboy',
  ...CATALOG_EXTRACTOR_IDS,
];

// ---------------------------------------------------------------------------
// Weights.
//
// They are integers so a sum is exactly reproducible. The spread of each signal
// is what makes the ordering contract hold:
//
//   readiness 200 | subtitles 120 | format 60 | prior 50  =>  430
//
// Codec claims (name/quality text) add a bounded -25..+12 and the
// last-successful history boost adds at most 60; both are deliberately too
// small to change the language contract below (worst case they move the
// first-language floor from 810 to 785, still above 780; the history boost
// only ever applies to the extractor/host that already played this series,
// and an explicit user pick is ordered ahead of ranking entirely).
//
// Rules:
//   - a candidate claiming the caller's first preferred language and the worst
//     playable shape: audio 400 + 250 + readiness 130 + subtitles 0 + format 20
//     + prior 10  =>  810;
//   - a candidate claiming only the second preferred language and the best
//     playable shape: audio 350 + readiness 200 + subtitles 120 + format 60
//     + prior 50  =>  780.
//
// So among candidates the app can actually play, the *first* preferred language
// can never be outvoted by a second language, an undeclared one, or a provider
// whose URL is already in hand. (A candidate with no URL and no extraction path
// is the one thing allowed to score lower than its language would suggest, and
// ranking it last is correct: it cannot play.) This matters for a user who
// chose Hindi: a verified Hindi extractor (Tooniboy) must be tried before an
// English direct stream, even though the latter skips a network hop.
// ---------------------------------------------------------------------------

/** Media URL in hand: this candidate can be handed to the player immediately. */
const READINESS_URL_NOW = 200;
/**
 * No URL yet, but the app has an extraction path for it. Worth a lot, because
 * an empty `uri` is what Videasy and Vidzee list for *every* one of their servers
 * (6 + 13 for a movie, 5 + 13 for an episode) — reading that as "broken" would
 * throw away all of them and leave Vidrock as the only thing worth trying.
 */
const READINESS_EXTRACTABLE = 130;

/** First preferred language (default English). */
const AUDIO_PREFERRED_BASE = 400;
/** Per position further down the preferred list, so `en` beats `hi` by 50. */
const AUDIO_PREFERRED_STEP = 50;
/** Floor of a preferred match. */
const AUDIO_PREFERRED_MIN = 300;
/**
 * Extra weight for the first preferred language only. The step above ranks the
 * second preferred language (350) and this bonus keeps it below the worst
 * playable first-language source: 350 + 430 = 780 < 400 + 250 + 160 = 810.
 */
export const AUDIO_PRIMARY_PREFERENCE_BONUS = 250;
/** English is declared but not in the caller's preferred list. */
const AUDIO_ANY_ENGLISH = 250;
/** Hindi is declared but not in the caller's preferred list. */
const AUDIO_ANY_HINDI = 200;
/**
 * A language is declared and it is neither preferred nor English/Hindi (Tamil,
 * Bengali, …). Above "nothing is declared", because a claim the user can see and
 * reject is worth more than no information at all — but the gap is small, since
 * it is a *mismatch* with the stated preference.
 */
const AUDIO_DECLARED_OTHER = 100;
/**
 * Nothing declared. Zero, and the only tier that stays at zero: an undeclared
 * source is not assumed to be anything. `StreamflixService` deliberately leaves
 * Videasy's language unset because that endpoint does not say what audio a server
 * serves, so inventing "English" here would advertise a track we cannot observe.
 */
const AUDIO_UNDECLARED = 0;

/** Subtitles listed, at least one in a preferred language. */
const SUBS_PREFERRED = 120;
/** Subtitles listed, none in a preferred language. */
const SUBS_NON_PREFERRED = 60;
/** Subtitles listed, but no recognisable language on any of them. */
const SUBS_LANGUAGE_UNSTATED = 40;
/** No subtitle track listed at all. */
const SUBS_NONE = 0;

/** HLS playlist: read natively by ExoPlayer and by AVPlayer. */
const FORMAT_HLS = 60;
/** Progressive container (`.mp4`/`.webm`/`.mov`): also played natively. */
const FORMAT_PROGRESSIVE = 55;
/**
 * Matroska: ExoPlayer reads the container, but what is INSIDE varies wildly
 * (HEVC 10-bit + DTS is the common pairing) and seeking support is uneven,
 * so an `.mkv` earns extra caution versus a known-good `.mp4`.
 */
const FORMAT_MKV = 35;
/**
 * URL in hand but its pathname names no container and the extractor claim
 * does not settle it either. Below every known shape — an extensionless
 * unknown must never outrank a known HLS playlist on format — because the
 * player will be handed the progressive default for what might be either.
 */
const FORMAT_URL_UNKNOWN = 30;
/**
 * DASH on Android: ExoPlayer has a DASH reader, but nothing in this app has ever
 * confirmed an `.mpd` end to end, so it is credited and not preferred.
 */
const FORMAT_DASH_ANDROID = 30;
/**
 * DASH on Apple platforms: AVPlayer has no DASH reader, and this app has no
 * second player behind it, so an `.mpd` here is a source we expect to fail.
 */
const FORMAT_DASH_APPLE = 0;
/**
 * Container not knowable yet (no URL until extraction). Non-zero and below the
 * proven shapes: the extractor's list-time `kind` is a guess its own comments
 * say not to trust, so the scorer must not pretend to know the container.
 */
const FORMAT_CONTAINER_UNKNOWN = 20;

/**
 * Structural priors, keyed by extractor. Seeded from one observable fact — which
 * of these list a usable URL and a subtitle track without a second request — and
 * from what the extraction hop costs. These are *not* measured success rates:
 * the app has never recorded a per-extractor outcome, so none is claimed here.
 */
const EXTRACTOR_PRIORS: Record<string, { points: number; reason: string }> = {
  vidrock: {
    points: 50,
    reason: 'every listed entry already carries a decrypted media URL and a language claim',
  },
  hexa: {
    points: 48,
    reason: 'returns direct TMDB-matched HLS playlists across multiple CDN mirrors',
  },
  flixquest: {
    points: 45,
    reason: 'lists both the media URL and its subtitle tracks, so nothing has to be extracted',
  },
  vidlink: {
    points: 44,
    reason: 'returns direct stream URLs and subtitle tracks from the TMDB API without a WebView',
  },
  // meowtv prior removed: the extractor is delisted (census-dead JSON API).
  // A legacy persisted stub must not outrank live sources on a shipped prior.
  videasy: {
    points: 10,
    reason: 'zero probe-ok in sweep-b12 (extract timeout every time); fallback-only tier, two extra requests before it can play',
  },
  vidzee: {
    points: 20,
    reason: 'lists no URL and no subtitles; extraction adds a key fetch plus a per-server decrypt',
  },
  tooniboy: {
    points: 22,
    reason: 'lists no URL; extraction searches the Hindi catalogue, resolves a Ruby embed and verifies a default Hindi HLS audio track',
  },
  // Catalog providers (HDHub4u, 4KHDHub, MoviesDrive, …). They
  // list stubs immediately and resolve through a shared multi-hop chain to
  // signed R2 / PixelDrain files; priors order the most reliable/fastest
  // providers first while staying inside the 0..50 prior band.
  ...CATALOG_PRIORS,
};
/** Anything we have never seen: no structural information, so no credit either way. */
const PRIOR_UNKNOWN = 10;

// ---------------------------------------------------------------------------
// Language normalisation
// ---------------------------------------------------------------------------

/**
 * Language names the four extractors can claim, plus the ones Wyzie-style
 * subtitle labels use, mapped to ISO 639-1. Deliberately a closed list: a string
 * that is not in here stays unknown instead of becoming a guess.
 */
const LANGUAGE_NAMES: Record<string, string> = {
  english: 'en',
  hindi: 'hi',
  tamil: 'ta',
  telugu: 'te',
  bengali: 'bn',
  malayalam: 'ml',
  marathi: 'mr',
  gujarati: 'gu',
  kannada: 'kn',
  punjabi: 'pa',
  urdu: 'ur',
  spanish: 'es',
  french: 'fr',
  german: 'de',
  italian: 'it',
  portuguese: 'pt',
  japanese: 'ja',
  korean: 'ko',
  chinese: 'zh',
  arabic: 'ar',
  turkish: 'tr',
  russian: 'ru',
  indonesian: 'id',
  malay: 'ms',
  vietnamese: 'vi',
  thai: 'th',
  dutch: 'nl',
  polish: 'pl',
  swedish: 'sv',
  norwegian: 'no',
  danish: 'da',
  finnish: 'fi',
  greek: 'el',
  czech: 'cs',
  hungarian: 'hu',
  hebrew: 'he',
  romanian: 'ro',
  ukrainian: 'uk',
};

/** ISO 639-2/T (and the familiar 639-2/B) forms, for providers that send three letters. */
const LANGUAGE_ALIASES: Record<string, string> = {
  eng: 'en',
  hin: 'hi',
  tam: 'ta',
  tel: 'te',
  ben: 'bn',
  mal: 'ml',
  mar: 'mr',
  guj: 'gu',
  kan: 'kn',
  pan: 'pa',
  urd: 'ur',
  spa: 'es',
  fre: 'fr',
  fra: 'fr',
  ger: 'de',
  deu: 'de',
  ita: 'it',
  por: 'pt',
  jpn: 'ja',
  kor: 'ko',
  chi: 'zh',
  zho: 'zh',
  ara: 'ar',
  tur: 'tr',
  rus: 'ru',
  ind: 'id',
  vie: 'vi',
  tha: 'th',
  dut: 'nl',
  nld: 'nl',
  pol: 'pl',
  swe: 'sv',
  nor: 'no',
  dan: 'da',
  fin: 'fi',
  ell: 'el',
  gre: 'el',
  ces: 'cs',
  cze: 'cs',
  hun: 'hu',
  heb: 'he',
  ron: 'ro',
  ukr: 'uk',
};

/** Codes the two tables above can produce — what this app is willing to name. */
const KNOWN_CODES: ReadonlySet<string> = new Set([
  ...Object.values(LANGUAGE_NAMES),
  ...Object.values(LANGUAGE_ALIASES),
]);

/** Longest-first, so "Malayalam" can never be claimed by the "Malay" entry. */
const LANGUAGE_NAME_ENTRIES: ReadonlyArray<[string, string]> = Object.entries(
  LANGUAGE_NAMES,
).sort((a, b) => b[0].length - a[0].length);

/** Display label for a normalised code; `undefined` for anything we do not know. */
export const languageLabelFor = (code?: string): string | undefined => {
  if (!code) return undefined;
  const entry = LANGUAGE_NAME_ENTRIES.find(([, c]) => c === code);
  return entry ? entry[0][0].toUpperCase() + entry[0].slice(1) : undefined;
};

/**
 * Best-effort ISO 639-1 from whatever a provider claims: a code (`en`, `en-IN`,
 * `eng`), a language name (`Hindi`), or a name inside a phrase
 * (`English (CC)`, `Hindi Dubbed`). Anything unrecognisable returns `undefined`,
 * which the scorer treats as "nothing is claimed" — never as English.
 */
export const normalizeLanguageTag = (raw?: string | null): string | undefined => {
  const text = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (!text) return undefined;

  const first = text.match(/^[a-z]{2,3}(?=$|[-_\s(])/)?.[0];
  if (first) {
    if (LANGUAGE_ALIASES[first]) return LANGUAGE_ALIASES[first];
    if (/^[a-z]{2}$/.test(first) && KNOWN_CODES.has(first)) return first;
  }
  if (LANGUAGE_NAMES[text]) return LANGUAGE_NAMES[text];

  for (const [name, code] of LANGUAGE_NAME_ENTRIES) {
    if (text.includes(name)) return code;
  }
  return undefined;
};

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

export interface RankableSubtitle {
  readonly label: string;
  readonly file: string;
}

/**
 * One language the stream itself declared, from an HLS
 * `#EXT-X-MEDIA:TYPE=AUDIO` rendition. This is evidence, unlike the
 * provider's `language` claim: a master carrying Hindi + English renditions
 * yields two of these, never one collapsed tag. `renditionUri`/`groupId`/
 * `isDefault` bind the option to the rendition it came from where the
 * manifest stated them.
 */
export interface DubRenditionOption {
  readonly languageCode: string;
  readonly label: string;
  readonly isDefault?: boolean;
  readonly renditionName?: string;
  readonly renditionUri?: string;
  readonly groupId?: string;
}

/**
 * Exactly the fields the scorer may read. `StreamflixSource` satisfies it, and
 * keeping this structural means the scorer never reaches for a field that only
 * exists after extraction.
 */
export interface RankableSource {
  readonly id: string;
  readonly kind: 'hls' | 'file';
  readonly uri: string;
  readonly extractor: string;
  readonly language?: string;
  readonly subtitles?: readonly RankableSubtitle[];
  readonly extractUrl?: string;
  /** Provider content tag (FlixQuest `content`, e.g. "anime"), when known. */
  readonly content?: string;
  /** Provider display name; read only for codec claims (x265/DTS/…). */
  readonly name?: string;
  /** Provider quality badge (e.g. "1080p x265"); codec claims only. */
  readonly quality?: string;
  /**
   * Probe/playback evidence the stream responds. Alive is NOT language
   * proof: a muxed untagged Hindi track probes fine while the provider
   * claims English. Kept separate from `languageProven` everywhere.
   */
  readonly alive?: boolean;
  /** The claimed language was confirmed in the stream's own track list. */
  readonly languageProven?: boolean;
  /** Every language the stream itself declared (HLS renditions). */
  readonly provenLanguageCodes?: readonly string[];
  /** Per-rendition language options the stream declared, if inspected. */
  readonly dubOptions?: readonly DubRenditionOption[];
  /** Renditions were inspected and the claimed language is not among them. */
  readonly languageContradicted?: boolean;
}

export interface ScoreSignal {
  readonly points: number;
  readonly reason: string;
}

export interface AudioSignal extends ScoreSignal {
  /** Normalised claim, or `undefined` when the provider claimed nothing. */
  readonly languageCode?: string;
  /** True only when a language string came back from the provider. */
  readonly declared: boolean;
  /**
   * True only when the scored language is stream-declared evidence
   * (renditions / proven set), not a provider claim. The primary-preference
   * bonus is gated on this; claim-only sources get the patient selection
   * budget in the screen, never the bonus.
   */
  readonly languageProven: boolean;
  /**
   * What the developer surface may say out loud. For an undeclared source this
   * is a statement about the absence of a claim, never a language name.
   */
  readonly languageLabel: string;
}

export interface SubtitleSignal extends ScoreSignal {
  readonly count: number;
  readonly preferredLanguages: readonly string[];
}

export interface ReadinessSignal extends ScoreSignal {
  readonly state: 'url_now' | 'extractable' | 'unreachable';
}

export interface FormatSignal extends ScoreSignal {
  readonly container: 'hls' | 'progressive' | 'dash' | 'unknown';
}

export interface ScoreBreakdown {
  readonly total: number;
  /** Anime-context boost (zero outside anime); see RankingContext.isAnime. */
  readonly anime: ScoreSignal;
  readonly readiness: ReadinessSignal;
  readonly audio: AudioSignal;
  readonly subtitles: SubtitleSignal;
  readonly format: FormatSignal;
  /** Bounded codec-claim signal from name/quality text (see sourceFormat). */
  readonly codec: CodecSignal;
  /** Last-successful extractor/host boost for this series; zero otherwise. */
  readonly history: ScoreSignal;
  /** Per-device EWMA health / circuit-breaker points; zero when unknown. */
  readonly health: ScoreSignal;
  /** Measured probe segment throughput points; zero when unmeasured. */
  readonly throughput: ScoreSignal;
  readonly prior: ScoreSignal;
}

export interface RankedSource<T extends RankableSource> {
  readonly source: T;
  readonly score: ScoreBreakdown;
}

export interface RankingContext {
  /** Preferred audio languages, best first. Defaults to `['en', 'hi']`. */
  readonly preferredAudioLanguages?: readonly string[];
  /**
   * Preferred subtitle languages. Defaults to the audio preferences, because the
   * app has no separate playback-language setting and inventing one here would
   * rank on a preference nobody expressed.
   */
  readonly preferredSubtitleLanguages?: readonly string[];
  /** `Platform.OS`. Anything that is not an Apple platform gets the neutral reading. */
  readonly platform?: string;
  /** Extractors the app can run an extraction hop for. */
  readonly extractableExtractors?: readonly string[];
  /**
   * Source IDs whose LANGUAGE is proven (stream-declared renditions/tracks),
   * not merely alive and not merely currently playing. Only these receive
   * the primary language preference bonus; a claim-only source (alive or
   * not) is ranked as if the language were not preferred, so a Nova/Vidrock
   * "English" claim over a muxed Hindi track cannot outrank a proven dub.
   * Callers must not inject the active source id here.
   */
  readonly verifiedSourceIds?: readonly string[];
  /** Source IDs known alive (probe ok/uncertain). Never earns language points. */
  readonly aliveSourceIds?: readonly string[];
  /**
   * Anime title: Hindi extractor stubs (Tooniboy/MeowTV/Vidzee) and
   * anime-tagged providers are boosted so extraction starts in the first
   * batches instead of after every direct batch has burned the selection
   * deadline. Without this the Tooniboy stub scored lowest (~372) and the
   * 25s deadline could expire before its turn.
   */
  readonly isAnime?: boolean;
  /**
   * The {extractor, host} that last actually played THIS series (see
   * `sourceMemory`). Matching candidates get a bounded boost so the next
   * episode starts from what worked. It never overrides an explicit user
   * pick (the screen orders picks ahead of ranking) and is sized below the
   * language tiers, so a preferred-language candidate still leads.
   */
  readonly lastSuccessful?: {
    readonly extractor?: string | null;
    readonly host?: string | null;
  } | null;
  /**
   * Per-device health points by source id (see `sourceHealth`:
   * EWMA success/latency/stall, circuit-open = -250). Precomputed by
   * the caller so this scorer stays pure and clock-free. Sized below
   * the language tiers; an explicit user pick still leads outright.
   */
  readonly healthPointsBySourceId?: Readonly<Record<string, number>>;
  /**
   * Measured probe segment throughput (kbps) by source id, from
   * `probeStreamUrl`'s segment/file hop. Bounded ±30 like the codec
   * signal: reorders near-ties toward hosts that can actually sustain
   * the ladder (sweep-b12 measured 2.65–11.7 Mbps; a 1080p variant at
   * 5000 kbps on a 2600 kbps host is a rebuffer loop, not a winner).
   * Unknown/absent = 0, never a penalty for not having been probed.
   */
  readonly throughputKbpsBySourceId?: Readonly<Record<string, number>>;
}

/**
 * Throughput points for a measured kbps value. Log-scaled around the
 * 1500 kbps 480p ladder rung: each doubling above it earns +15 (cap
 * +30 at ≥6000 kbps, enough headroom for the 5000 kbps 1080p rung),
 * each halving below costs 15 (floor -30 at ≤375 kbps).
 */
export const throughputPoints = (kbps: number | null | undefined): number => {
  if (kbps == null || !Number.isFinite(kbps) || kbps <= 0) return 0;
  const points = Math.log2(kbps / 1500) * 15;
  return Math.round(Math.min(30, Math.max(-30, points)));
};

/**
 * Fallback tier for ordering: 0 normal, 1 catalog (observed yield, but
 * multi-hop), 2 Videasy (zero probe-ok in sweep-b12). Tier dominates
 * score, so no Hindi claim or prior can pull a fallback candidate into
 * the normal order; within a tier, score decides.
 */
export const fallbackTierOf = (extractor: string | undefined): number => {
  if (extractor === 'videasy') return 2;
  if (isCatalogExtractor(extractor ?? '')) return 1;
  return 0;
};

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

const isHttpUrl = (value: string): boolean => /^https?:\/\//i.test(value);

const scoreReadiness = (source: RankableSource, extractable: readonly string[]): ReadinessSignal => {
  if (isHttpUrl(source.uri)) {
    return { points: READINESS_URL_NOW, state: 'url_now', reason: 'media URL already in hand' };
  }
  const needsExtraction = !source.uri.trim();
  const canExtract = extractable.includes(source.extractor);
  if (needsExtraction && canExtract && Boolean(source.extractUrl)) {
    return {
      points: READINESS_EXTRACTABLE,
      state: 'extractable',
      reason: 'one extraction hop away — no URL at list time, but this app can extract one',
    };
  }
  return {
    points: 0,
    state: 'unreachable',
    reason: 'no playback URL and no extraction path the app knows',
  };
};

/**
 * Language codes the stream itself declared for this source: explicit
 * proven codes, per-rendition options, and — only when `languageProven`
 * or the caller's proven-id set says so — the claimed code. A bare claim
 * contributes nothing here.
 */
export const provenLanguageCodesOf = (
  source: RankableSource,
  provenSourceIds: readonly string[] = [],
): string[] => {
  const codes = new Set<string>();
  for (const raw of source.provenLanguageCodes ?? []) {
    const code = normalizeLanguageTag(raw);
    if (code) codes.add(code);
  }
  for (const option of source.dubOptions ?? []) {
    const code = normalizeLanguageTag(option.languageCode);
    if (code) codes.add(code);
  }
  const claimed = normalizeLanguageTag(source.language);
  if (claimed && (source.languageProven || provenSourceIds.includes(source.id))) {
    codes.add(claimed);
  }
  return [...codes];
};

/** True when `code` is stream-declared evidence on this source. */
export const isLanguageProvenFor = (
  source: RankableSource,
  code: string,
  provenSourceIds: readonly string[] = [],
): boolean => {
  const wanted = normalizeLanguageTag(code);
  return Boolean(
    wanted && provenLanguageCodesOf(source, provenSourceIds).includes(wanted),
  );
};

const scoreAudio = (
  source: RankableSource,
  preferred: readonly string[],
  verifiedSourceIds: readonly string[],
): AudioSignal => {
  const claimCode = normalizeLanguageTag(source.language);
  const claim = String(source.language ?? '')
    .trim()
    .slice(0, 40);
  const provenCodes = provenLanguageCodesOf(source, verifiedSourceIds);

  if (!claimCode && !provenCodes.length) {
    return {
      points: AUDIO_UNDECLARED,
      declared: false,
      languageProven: false,
      languageCode: undefined,
      languageLabel: 'language not stated',
      reason: source.language
        ? `provider said "${claim}", which this app cannot map to a language`
        : 'provider stated no audio language',
    };
  }

  // Best proven language in preference order wins the preferred tiers —
  // including the primary bonus, which is proven-only. A multi-audio
  // master proven Hindi+English scores on whichever the user wants.
  const provenIndex = preferred.findIndex((code) => provenCodes.includes(code));
  if (provenIndex >= 0) {
    const code = preferred[provenIndex];
    const label = languageLabelFor(code) ?? code;
    const points =
      Math.max(
        AUDIO_PREFERRED_MIN,
        AUDIO_PREFERRED_BASE - provenIndex * AUDIO_PREFERRED_STEP,
      ) + (provenIndex === 0 ? AUDIO_PRIMARY_PREFERENCE_BONUS : 0);
    return {
      points,
      declared: Boolean(claimCode),
      languageProven: true,
      languageCode: code,
      languageLabel: label,
      reason:
        provenIndex === 0
          ? `${label} declared by the stream: preferred #1`
          : `${label} declared by the stream: preferred #${provenIndex + 1}`,
    };
  }

  // Claim-only (or proven-but-not-preferred): the non-preferred declared
  // tiers. Alive-but-unproven claims land here too — being reachable is
  // not evidence the claimed language is in the stream.
  const code = claimCode ?? provenCodes[0];
  const proven = provenCodes.includes(code);
  const label = languageLabelFor(code) ?? code;
  const languageLabel = proven ? label : `${label} (claimed)`;
  const suffix = proven ? '' : ' — language not confirmed';
  if (code === 'en') {
    return {
      points: AUDIO_ANY_ENGLISH,
      declared: Boolean(claimCode),
      languageProven: proven,
      languageCode: code,
      languageLabel,
      reason: `claimed English, outside the proven preferred list${suffix}`,
    };
  }
  if (code === 'hi') {
    return {
      points: AUDIO_ANY_HINDI,
      declared: Boolean(claimCode),
      languageProven: proven,
      languageCode: code,
      languageLabel,
      reason: `claimed Hindi, outside the proven preferred list${suffix}`,
    };
  }
  return {
    points: AUDIO_DECLARED_OTHER,
    declared: Boolean(claimCode),
    languageProven: proven,
    languageCode: code,
    languageLabel,
    reason: `claimed ${label}: not a preferred language${suffix}`,
  };
};

const scoreSubtitles = (
  source: RankableSource,
  preferred: readonly string[],
): SubtitleSignal => {
  const tracks = source.subtitles ?? [];
  if (!tracks.length) {
    return {
      points: SUBS_NONE,
      count: 0,
      preferredLanguages: [],
      reason: 'no subtitle track listed',
    };
  }
  const codes = tracks
    .map((track) => normalizeLanguageTag(track.label))
    .filter((code): code is string => Boolean(code));
  const preferredHits = Array.from(new Set(codes.filter((code) => preferred.includes(code))));

  if (preferredHits.length) {
    return {
      points: SUBS_PREFERRED,
      count: tracks.length,
      preferredLanguages: preferredHits,
      reason: `${tracks.length} subtitle track(s), ${preferredHits
        .map((code) => languageLabelFor(code) ?? code)
        .join(', ')} among them`,
    };
  }
  if (codes.length) {
    return {
      points: SUBS_NON_PREFERRED,
      count: tracks.length,
      preferredLanguages: [],
      reason: `${tracks.length} subtitle track(s), none in a preferred language`,
    };
  }
  return {
    points: SUBS_LANGUAGE_UNSTATED,
    count: tracks.length,
    preferredLanguages: [],
    reason: `${tracks.length} subtitle track(s) listed without a language this app can read`,
  };
};

/**
 * Format compatibility, derived from the URL pathname rather than from
 * `kind` alone. `kind` is a `'hls' | 'file'` union that `DownloadService`
 * and the party protocol consume, and both Vidrock and FlixQuest fold DASH
 * into `'hls'` — which is exactly the mis-typing that hands a `.mpd` to the
 * HLS parser. This uses the VOD container rule (`sourceFormat`:
 * extension > kind > unknown), NOT the live rule: an extensionless VOD URL
 * is an unknown, scored below a known HLS playlist, instead of being
 * assumed HLS the way live catalogues allow.
 */
const scoreFormat = (
  source: RankableSource,
  readiness: ReadinessSignal,
  applePlayer: boolean,
): FormatSignal => {
  if (readiness.state !== 'url_now') {
    return {
      points: FORMAT_CONTAINER_UNKNOWN,
      container: 'unknown',
      reason: 'container is only knowable after extraction; the list-time guess is not evidence',
    };
  }
  const container = sourceContainerOf(source.uri, { kind: source.kind });
  if (container === 'dash') {
    return applePlayer
      ? {
          points: FORMAT_DASH_APPLE,
          container: 'dash',
          reason: 'DASH manifest, and AVPlayer has no DASH reader behind this player',
        }
      : {
          points: FORMAT_DASH_ANDROID,
          container: 'dash',
          reason: 'DASH manifest: the platform player can read it, but this app has never proven one',
        };
  }
  if (container === 'hls') {
    // A pathname that names the playlist is proof; a bare `kind: 'hls'`
    // claim on an extensionless URL is the extractor's guess, scored as
    // the unknown it is so known HLS always ranks above it on format.
    return containerFromExtension(source.uri) === 'hls'
      ? {
          points: FORMAT_HLS,
          container: 'hls',
          reason: 'HLS playlist, which both players read natively',
        }
      : {
          points: FORMAT_URL_UNKNOWN,
          container: 'unknown',
          reason: 'extensionless URL claimed as HLS; container unproven until probed',
        };
  }
  if (container === 'progressive') {
    if (pathnameOf(source.uri).endsWith('.mkv')) {
      return {
        points: FORMAT_MKV,
        container: 'progressive',
        reason: 'Matroska container: readable, but codec/seek support varies — extra caution',
      };
    }
    return containerFromExtension(source.uri) === 'progressive'
      ? {
          points: FORMAT_PROGRESSIVE,
          container: 'progressive',
          reason: 'progressive container, handed to the platform player directly',
        }
      : {
          points: FORMAT_URL_UNKNOWN,
          container: 'unknown',
          reason: 'extensionless URL claimed as a file; container unproven until probed',
        };
  }
  return {
    points: FORMAT_URL_UNKNOWN,
    container: 'unknown',
    reason: 'extensionless URL with no container claim; unknown until probed',
  };
};

/** Boost for the extractor/host that last played this series. */
const HISTORY_BOOST = 60;

const scoreHistory = (
  source: RankableSource,
  lastSuccessful: RankingContext['lastSuccessful'],
): ScoreSignal => {
  const extractor = lastSuccessful?.extractor?.trim();
  if (!extractor || source.extractor !== extractor) {
    return { points: 0, reason: 'not the last-successful extractor for this series' };
  }
  const rememberedHost = lastSuccessful?.host?.trim().toLowerCase();
  const sourceHost = hostOfSourceUri(source.uri);
  // A direct candidate on a DIFFERENT host is not the thing that worked,
  // even from the same extractor. An extractor stub (no URL yet) matches
  // on extractor alone — its host is only knowable after extraction.
  if (rememberedHost && sourceHost && sourceHost !== rememberedHost) {
    return {
      points: 0,
      reason: 'same extractor as last success, but a different host',
    };
  }
  return {
    points: HISTORY_BOOST,
    reason: 'extractor/host that last played this series',
  };
};

const scorePrior = (source: RankableSource): ScoreSignal => {
  const prior = EXTRACTOR_PRIORS[source.extractor];
  if (!prior) {
    return { points: PRIOR_UNKNOWN, reason: `unknown extractor "${source.extractor}" — no structural information` };
  }
  return { points: prior.points, reason: prior.reason };
};

/** Code-unit comparison: stable everywhere, unlike `localeCompare`. */
const compareStable = (a: string, b: string): number => {
  if (a === b) return 0;
  return a < b ? -1 : 1;
};

const ANIME_TOONIBOY_BOOST = 240;
const ANIME_HINDI_EXTRACTOR_BOOST = 200;
const ANIME_CONTENT_BOOST = 160;

const scoreAnime = (source: RankableSource, isAnime: boolean): ScoreSignal => {
  if (!isAnime) return { points: 0, reason: 'not an anime title' };
  if (source.extractor === 'tooniboy') {
    return {
      points: ANIME_TOONIBOY_BOOST,
      reason: 'anime: Hindi catalogue extractor must start early, not after direct batches',
    };
  }
  if (
    !source.uri.trim() &&
    normalizeLanguageTag(source.language) === 'hi'
  ) {
    return {
      points: ANIME_HINDI_EXTRACTOR_BOOST,
      reason: 'anime: Hindi extractor stub boosted so extraction starts early',
    };
  }
  if (source.content && /anime/i.test(source.content)) {
    return {
      points: ANIME_CONTENT_BOOST,
      reason: 'anime: provider tags this content as anime',
    };
  }
  return { points: 0, reason: 'anime: no anime-specific signal' };
};

/**
 * Score every candidate and return them best-first in a **new** array; the input
 * array and the candidate objects are never touched.
 *
 * Ordering contract (documented so it is testable, and so a future weight change
 * has to be a deliberate one):
 *  1. higher total score first;
 *  2. then extractor name, ascending in code-unit order;
 *  3. then source id, ascending in code-unit order.
 *
 * Rules 2 and 3 are the complete tie-break: two candidates with identical signals
 * are ordered the same way regardless of the order the host returned them in, and
 * there is no clock, random number, or network state anywhere in this function.
 */
export const rankSources = <T extends RankableSource>(
  candidates: readonly T[],
  context: RankingContext = {},
): RankedSource<T>[] => {
  const preferredAudio = context.preferredAudioLanguages ?? DEFAULT_PREFERRED_AUDIO_LANGUAGES;
  const preferredSubs = context.preferredSubtitleLanguages ?? preferredAudio;
  const extractable = context.extractableExtractors ?? DEFAULT_EXTRACTABLE_EXTRACTORS;
  const applePlayer = context.platform === 'ios' || context.platform === 'macos';
  const verified = context.verifiedSourceIds ?? [];

  return candidates
    .map((source) => {
      const readiness = scoreReadiness(source, extractable);
      const audio = scoreAudio(source, preferredAudio, verified);
      const subtitles = scoreSubtitles(source, preferredSubs);
      const format = scoreFormat(source, readiness, applePlayer);
      const codec = codecSignalForSource(source);
      const history = scoreHistory(source, context.lastSuccessful);
      const healthPointsRaw = context.healthPointsBySourceId?.[source.id];
      const health: ScoreSignal =
        typeof healthPointsRaw === 'number' && Number.isFinite(healthPointsRaw)
          ? {
              points: Math.round(healthPointsRaw),
              reason:
                healthPointsRaw <= -250
                  ? 'circuit breaker open on this device'
                  : 'per-device EWMA health history',
            }
          : { points: 0, reason: 'no per-device health history' };
      const prior = scorePrior(source);
      const anime = scoreAnime(source, context.isAnime === true);
      const throughputKbps = context.throughputKbpsBySourceId?.[source.id];
      const throughput: ScoreSignal =
        typeof throughputKbps === 'number' &&
        Number.isFinite(throughputKbps) &&
        throughputKbps > 0
          ? {
              points: throughputPoints(throughputKbps),
              reason: `probe segment throughput ${Math.round(throughputKbps)} kbps`,
            }
          : { points: 0, reason: 'no measured probe throughput' };
      const score: ScoreBreakdown = {
        total:
          readiness.points +
          audio.points +
          subtitles.points +
          format.points +
          codec.points +
          history.points +
          health.points +
          throughput.points +
          prior.points +
          anime.points,
        anime,
        readiness,
        audio,
        subtitles,
        format,
        codec,
        history,
        health,
        throughput,
        prior,
      };
      return { source, score };
    })
    .sort(
      (a, b) =>
        // Fallback tiers dominate score: normal candidates first, then
        // catalog (observed yield, multi-hop), then Videasy (zero
        // probe-ok in sweep-b12). Catalog top-band priors + Hindi claims
        // otherwise fill the first racing batches and starve proven fast
        // sources (qa-2 device regression). Within a tier, score orders.
        fallbackTierOf(a.source.extractor) -
          fallbackTierOf(b.source.extractor) ||
        b.score.total - a.score.total ||
        compareStable(a.source.extractor, b.source.extractor) ||
        compareStable(a.source.id, b.source.id),
    );
};

/** One-line, developer-surface-only summary of why a candidate scored what it did. */
export const formatScoreBreakdown = (score: ScoreBreakdown): string =>
  [
    `${score.total}`,
    `url:${score.readiness.state}`,
    `audio:${score.audio.languageLabel}`,
    `subs:${score.subtitles.count}`,
    `fmt:${score.format.container}`,
    ...(score.codec.tags.length
      ? [`codec:${score.codec.tags.join('+')}`]
      : []),
    ...(score.history.points ? [`history:+${score.history.points}`] : []),
    ...(score.health.points
      ? [`health:${score.health.points > 0 ? '+' : ''}${score.health.points}`]
      : []),
    ...(score.throughput.points
      ? [
          `tput:${score.throughput.points > 0 ? '+' : ''}${score.throughput.points}`,
        ]
      : []),
    `prior:+${score.prior.points}`,
    ...(score.anime.points ? [`anime:+${score.anime.points}`] : []),
  ].join(' · ');

/**
 * The player-facing `type` hint for an on-demand source lives in
 * `sourceFormat` (`onDemandSourceType`, re-exported above): probe >
 * pathname extension > extractor `kind` > unknown-as-progressive. It
 * deliberately does NOT reuse the live path's rule — live catalogues earn
 * an HLS default for extensionless URLs, on-demand extractors do not, and
 * borrowing it force-typed extensionless VOD files as `m3u8`. This does
 * not touch the `'hls' | 'file'` union that `DownloadService` and
 * `src/party/protocol.ts` consume.
 */
