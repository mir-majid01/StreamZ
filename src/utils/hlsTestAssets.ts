/**
 * Controlled HLS verification assets (Phase 1).
 *
 * Every playback-integrity claim this branch makes — "startup works", "audio
 * languages are what the stream declares", "subtitles render", "quality
 * switching lists real renditions" — was previously confirmed only against
 * whatever a live provider happened to hand back that day. That is not a
 * verification: the provider drifts, its manifest changes under the test, and
 * a passing run cannot be repeated. Worse, a provider that returns a muxed,
 * untagged stream cannot prove *anything* about rendition handling, which is
 * exactly how "verified Hindi" entries came to exist for streams that had no
 * Hindi track.
 *
 * These are the well-known public test streams instead: stable, published,
 * explicitly built to exercise multi-audio, multi-resolution and subtitle
 * renditions. They are wired behind this module so the same manifest can be
 * parsed, played and observed on device without touching a scraper.
 *
 * Nothing here ships as a user feature: the entry point is the developer
 * diagnostics screen, not the normal playback path.
 */

import {
  parseMasterPlaylistFull,
  type HlsAudioRendition,
} from '@/src/utils/hlsVariants';

export interface HlsTestAsset {
  id: string;
  /** Short name for the diagnostics row. */
  title: string;
  /** Master playlist URL (all three are public, stable and HTTPS). */
  url: string;
  /** What this asset can prove that a live provider cannot. */
  proves: string;
}

/**
 * Apple's reference advanced example: six video tiers, three separate audio
 * renditions (one stereo, two 5.1), and a subtitle group. The only asset here
 * that can prove *demuxed* audio rendition handling.
 */
const APPLE_MULTI_AUDIO_URL =
  'https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8';

/**
 * Mux's reference stream: five video tiers with audio and video in the same
 * segments and no `#EXT-X-MEDIA` at all. This is the shape most anime hosts
 * return, so it is the counter-example for "the app must not invent audio
 * renditions that the manifest never declared".
 */
const MUX_MULTI_RESOLUTION_URL =
  'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';

/**
 * Shaka-packager output: fMP4, one video tier, a demuxed audio group with an
 * explicit `CHANNELS`, and two subtitle renditions (one of which declares no
 * language, which is the honest-generic-label case).
 */
const TOS_FMP4_SUBTITLES_URL =
  'https://test-streams.mux.dev/tos_ismc/main.m3u8';

export const HLS_TEST_ASSETS: readonly HlsTestAsset[] = [
  {
    id: 'hls-apple-multi-audio',
    title: 'Apple — multi-audio + subtitles',
    url: APPLE_MULTI_AUDIO_URL,
    proves: 'demuxed audio renditions, channel counts, subtitle group',
  },
  {
    id: 'hls-mux-multi-resolution',
    title: 'Mux — multi-resolution, muxed audio',
    url: MUX_MULTI_RESOLUTION_URL,
    proves: 'quality tiers without any declared audio rendition',
  },
  {
    id: 'hls-tos-fmp4-subs',
    title: 'Tears of Steel — fMP4 + TTML',
    url: TOS_FMP4_SUBTITLES_URL,
    proves: 'fMP4 playback, CHANNELS, an unlabelled subtitle rendition',
  },
];

export interface HlsAssetFacts {
  isMaster: boolean;
  /** Distinct video tiers, ascending by height. */
  resolutions: string[];
  /** One entry per declared audio rendition, e.g. `en · English · 6ch`. */
  audioTracks: string[];
  /** Declared subtitle renditions, with the language when the manifest states one. */
  subtitleTracks: string[];
}

/** `CHANNELS` is a HLS attribute, not a promise of a decoder path. */
const channelSuffix = (channels?: string): string =>
  channels ? `${channels}ch` : 'ch?';

const describeAudio = (rendition: HlsAudioRendition): string => {
  const language = rendition.language?.trim() || 'unlabelled';
  const name =
    rendition.name && rendition.name !== rendition.language
      ? ` · ${rendition.name}`
      : '';
  return `${language}${name} · ${channelSuffix(rendition.channels)}`;
};

/**
 * Parse a master playlist into the facts a verification row should state.
 *
 * Deliberately reuses the shipping parser (`parseMasterPlaylistFull`), because
 * the thing under test is what *this app* reads out of a manifest — a second,
 * "correct" parser here would verify itself rather than the product.
 */
export const summariseHlsMaster = (
  text: string,
  masterUri: string,
): HlsAssetFacts => {
  const parsed = parseMasterPlaylistFull(text, masterUri);
  const heights = [...new Set(parsed.variants.map((v) => v.height))]
    .filter((h) => h > 0)
    .sort((a, b) => a - b);
  const resolutions =
    heights.length > 0
      ? heights.map((h) => `${h}p`)
      : parsed.variants.map((v) => v.label);

  // `#EXT-X-MEDIA:TYPE=SUBTITLES` is not parsed by the shipping code path (the
  // native player reads subtitle groups itself), so it is read here directly —
  // and only ever reported, never used to claim the app can render it.
  const subtitleTracks: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    const attrs = line.slice('#EXT-X-MEDIA:'.length);
    if (!/TYPE\s*=\s*"?SUBTITLES"?/i.test(attrs)) continue;
    const name = /(?:^|,)\s*NAME\s*=\s*"([^"]*)"/.exec(attrs)?.[1] ?? 'unnamed';
    const language = /(?:^|,)\s*LANGUAGE\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
    subtitleTracks.push(language ? `${language} · ${name}` : `${name} (no language)`);
  }

  return {
    isMaster: parsed.isMaster,
    resolutions,
    audioTracks: parsed.audioRenditions.map(describeAudio),
    subtitleTracks,
  };
};

export interface HlsAssetRow {
  label: string;
  value: string;
}

/** Rows for the diagnostics screen; keeps the screen free of formatting logic. */
export const hlsFactsRows = (facts: HlsAssetFacts): HlsAssetRow[] => [
  {
    label: 'Video tiers',
    value: facts.resolutions.length ? facts.resolutions.join(', ') : 'none declared',
  },
  {
    label: 'Audio',
    value: facts.audioTracks.length
      ? facts.audioTracks.join(' | ')
      : 'no separate audio rendition (muxed)',
  },
  {
    label: 'Subtitles',
    value: facts.subtitleTracks.length
      ? facts.subtitleTracks.join(' | ')
      : 'none declared',
  },
];
