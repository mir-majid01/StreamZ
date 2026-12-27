import type { VideoTrack } from 'react-native-video';
import type { StreamflixSource } from '@/src/services/StreamflixService';
import {
  variantScore,
  formatResolutionLabel,
  type Variant,
} from '@/src/utils/hlsVariants';

export interface NativeVariant extends Variant {
  trackIndex?: number;
}

export interface StreamQualitySourceOption {
  sourceId: string;
  label: string;
  resolution: number;
  hint: string;
  active: boolean;
}

/**
 * Extracts explicit video resolution from a source's declared metadata, name,
 * or safe URL path segment (e.g. `1080p`, `720p`, `/480/index.m3u8`).
 */
export const inferSourceResolution = (
  source: Pick<StreamflixSource, 'name' | 'uri' | 'quality' | 'resolution'>,
): number => {
  if (typeof source.resolution === 'number' && source.resolution > 0) {
    return source.resolution;
  }
  const fields = [source.quality, source.name].filter(Boolean).join(' ');
  const labelMatch = /\b(2160|1440|1080|720|480|360)p?\b/i.exec(fields);
  if (labelMatch) return Number(labelMatch[1]);

  if (/4k|uhd/i.test(fields)) return 2160;
  if (/full\s*hd|fhd/i.test(fields)) return 1080;

  if (source.uri) {
    const uriMatch = /(?:\/|_|-|=)(2160|1440|1080|720|480|360)(?:p)?(?:\/|\.|\?|&|$)/i.exec(
      source.uri,
    );
    if (uriMatch) return Number(uriMatch[1]);
  }
  return 0;
};

/**
 * Combines parsed HLS master variants with ExoPlayer-reported `videoTracks`
 * so multi-resolution streams always surface selectable qualities even when the
 * initial manifest fetch timed out or used bitrate-only headers.
 */
export const mergeVideoVariants = (
  hlsVariants: Variant[],
  nativeTracks: readonly VideoTrack[] | undefined,
  masterUri: string | null,
): NativeVariant[] => {
  if (hlsVariants.length > 0) {
    if (!nativeTracks?.length) return hlsVariants;
    return hlsVariants.map((variant) => {
      // Height matches first. When several native tracks share the variant's
      // height (e.g. an AVC and a 10-bit HEVC 1080p rendition), prefer the
      // one with the better overall score (resolution, bitrate, HDR, profile)
      // rather than assuming AVC is always preferable to HEVC.
      const heightMatches =
        variant.height > 0
          ? nativeTracks
              .filter((t) => t.height === variant.height)
              .sort((a, b) => {
                const scoreA = variantScore({
                  ...variant,
                  height: a.height ?? 0,
                  width: a.width ?? 0,
                  bandwidth: a.bitrate ?? 0,
                  codecs: a.codecs,
                });
                const scoreB = variantScore({
                  ...variant,
                  height: b.height ?? 0,
                  width: b.width ?? 0,
                  bandwidth: b.bitrate ?? 0,
                  codecs: b.codecs,
                });
                return scoreB - scoreA;
              })
          : [];
      const matched =
        heightMatches[0] ??
        nativeTracks.find(
          (t) =>
            variant.bandwidth > 0 &&
            t.bitrate &&
            Math.abs(t.bitrate - variant.bandwidth) < 50_000,
        );
      return matched ? { ...variant, trackIndex: matched.index } : variant;
    });
  }

  if (!nativeTracks?.length || !masterUri) return [];
  const byKey = new Map<string, NativeVariant>();
  nativeTracks.forEach((track, idx) => {
    const width = typeof track.width === 'number' ? track.width : 0;
    const height = typeof track.height === 'number' ? track.height : 0;
    const bitrate = typeof track.bitrate === 'number' ? track.bitrate : 0;
    if (height <= 0 && bitrate <= 0) return;
    const label = formatResolutionLabel(width, height, bitrate);
    const key = height > 0 ? `h:${height}` : `i:${track.index ?? idx}`;
    const candidate: NativeVariant = {
      uri: `${masterUri}#track-${track.index ?? idx}-${height || bitrate}`,
      width,
      height,
      bandwidth: bitrate,
      label,
      codecs: track.codecs,
      trackIndex: typeof track.index === 'number' ? track.index : idx,
    };
    const existing = byKey.get(key);
    if (!existing || candidate.bandwidth > existing.bandwidth) {
      byKey.set(key, candidate);
    }
  });

  return Array.from(byKey.values()).sort(
    (a, b) => b.height - a.height || b.bandwidth - a.bandwidth,
  );
};

/**
 * Surfaces resolution choices available across multi-quality sibling stream
 * sources (such as MP4 quality links or resolution-specific CDN endpoints) so
 * single-bitrate streams still let users change quality from Player Settings.
 */
export const buildSiblingQualitySources = ({
  sources,
  activeSourceId,
  verifiedSourceIds,
}: {
  sources: readonly StreamflixSource[];
  activeSourceId?: string | null;
  /**
   * Source IDs whose playability has been confirmed (probe-verified or
   * currently playing). Only verified sources are advertised as quality
   * options: an advertised 1080p that fails extraction leaves the user on a
   * broken switch with no explanation. Unverified sources (no URI, not in the
   * verified set) are held back until they resolve.
   */
  verifiedSourceIds?: readonly string[];
}): StreamQualitySourceOption[] => {
  if (!sources.length) return [];
  const active = activeSourceId
    ? sources.find((s) => s.id === activeSourceId)
    : undefined;
  const activeLang = active?.language?.trim().toLowerCase() ?? '';
  const activeFamily = active?.id.replace(/-\d+p?$/i, '') ?? '';
  const verified = new Set(verifiedSourceIds ?? []);

  // A quality option is only advertised when the source is playable now: it
  // carries a URI (already extracted) or it is the active or probe-verified
  // source. Unverified extractable stubs are held back.
  const candidates = sources
    .map((s) => ({
      source: s,
      resolution: inferSourceResolution(s),
    }))
    .filter(
      ({ source, resolution }) =>
        resolution > 0 &&
        (Boolean(source.uri) ||
          source.id === activeSourceId ||
          verified.has(source.id)),
    );

  if (!candidates.length) return [];

  const filtered = activeLang
    ? candidates.filter(({ source }) => {
        const lang = source.language?.trim().toLowerCase() ?? '';
        return !lang || lang === activeLang;
      })
    : candidates;

  const pool = filtered.length > 0 ? filtered : candidates;
  const bestByRes = new Map<number, { source: StreamflixSource; resolution: number }>();

  const score = (entry: StreamflixSource): number => {
    let pts = 0;
    if (entry.id === activeSourceId) pts += 100;
    if (activeFamily && entry.id.startsWith(activeFamily)) pts += 40;
    if (entry.extractor === active?.extractor) pts += 20;
    if (entry.uri) pts += 10;
    return pts;
  };

  for (const item of pool) {
    const prev = bestByRes.get(item.resolution);
    if (!prev || score(item.source) > score(prev.source)) {
      bestByRes.set(item.resolution, item);
    }
  }

  return Array.from(bestByRes.values())
    .sort((a, b) => b.resolution - a.resolution)
    .map(({ source, resolution }) => {
      const label = `${resolution}p`;
      const baseName = source.name
        .replace(/\s*\([^)]*\)\s*$/, '')
        .replace(/\b(2160|1440|1080|720|480|360)p\b/gi, '')
        .replace(/\s+·\s+$/, '')
        .trim();
      return {
        sourceId: source.id,
        label,
        resolution,
        hint: source.id === activeSourceId ? 'Playing' : baseName || source.name,
        active: source.id === activeSourceId,
      };
    });
};

/**
 * Initial height cap from measured probe throughput (Batch 13C).
 * Sweep-b12 ladders run 800/1500/3000/5000 kbps (360/480/720/1080p)
 * while hosts sustained 2.65–11.7 Mbps: starting ABR at 1080p on a
 * 2.65 Mbps host guarantees a rebuffer before ABR downshifts. Cap the
 * starting rung to one the measured speed sustains with ~1.4x headroom;
 * `null` (unmeasured or fast enough) leaves Auto/ABR untouched. This
 * only ever lowers the START — the user/ABR can still climb.
 * Integration: feed `probeStreamUrl(...).throughputKbps` for the mounted
 * candidate into the mount cap alongside `effectiveTargetHeight`
 * (take the min of the two caps when both are set).
 */
export const initialHeightCapForThroughput = (
  throughputKbps: number | null | undefined,
): number | null => {
  if (
    throughputKbps == null ||
    !Number.isFinite(throughputKbps) ||
    throughputKbps <= 0
  ) {
    return null;
  }
  if (throughputKbps < 1_200) return 360;
  if (throughputKbps < 2_500) return 480;
  if (throughputKbps < 4_500) return 720;
  return null;
};

