import { languageFromLabel } from '@/src/constants/languages';
import {
  SUBTITLE_FETCH_HEADERS,
  type WyzieSubtitle,
} from '@/src/services/WyzieService';

const BASE_URL = 'https://sub.vdrk.site/v1';
/**
 * 4s, not 10s: Batch12/13 live probes (16/16 titles) show sub.vdrk.site and
 * cache.vdrk.site completing TLS then never answering. A healthy catalog
 * answers in well under 4s; the old 10s budget just delayed every subtitle
 * list (the merge waited for both providers) by the full timeout.
 */
export const VDRK_TIMEOUT_MS = 4000;
/**
 * After a hang/network failure, skip VDRK for this long instead of burning
 * the timeout on every episode. HTTP answers (even 404/503) do NOT trip it:
 * the host is alive then, and one missing title must not block the rest.
 */
export const VDRK_CIRCUIT_OPEN_MS = 10 * 60 * 1000;
/** Short self-healing circuit for transient (non-hang) network errors. */
export const VDRK_CIRCUIT_SHORT_OPEN_MS = 30 * 1000;
let circuitOpenUntil = 0;
export const __resetVdrkCircuitForTests = (): void => {
  circuitOpenUntil = 0;
};

interface VdrkTrack {
  label?: string;
  file?: string;
}

interface SearchParams {
  tmdbId: number;
  season?: number;
  episode?: number;
  /** TV vs movie — a TV id without S/E must never hit the movie catalog. */
  mediaType?: 'movie' | 'tv';
}

export interface VdrkSearchResult {
  tracks: WyzieSubtitle[];
  /** Human-readable failure; null when the request succeeded (even if empty). */
  error: string | null;
}

const isHearingImpaired = (label: string): boolean =>
  /(?:^|[\s(])hi(?:\d+)?(?:\s|$)/i.test(label) && !/hindi/i.test(label);

/** API returns paths like `English Hi.vtt` — encode so RN fetch / ExoPlayer can load them. */
const encodeSubtitleUrl = (raw: string): string => {
  try {
    const parsed = new URL(raw);
    parsed.pathname = parsed.pathname
      .split('/')
      .map((seg) => encodeURIComponent(decodeURIComponent(seg)))
      .join('/');
    return parsed.toString();
  } catch {
    return raw;
  }
};

/**
 * Vidrock subtitle catalog. No API key. Returns VTT files.
 * TV:  /v1/tv/{tmdbId}/{season}/{episode}
 * Movie: /v1/movie/{tmdbId}
 */
class VdrkSubtitleServiceImpl {
  async searchSubtitlesDetailed({
    tmdbId,
    season,
    episode,
    mediaType,
  }: SearchParams): Promise<VdrkSearchResult> {
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
      return { tracks: [], error: null };
    }
    if (Date.now() < circuitOpenUntil) {
      return { tracks: [], error: 'could not be reached' };
    }
    // A TV title whose season/episode is unknown must NOT fall back to
    // `movie/{tvId}`: that is a different catalog entry entirely, so the
    // tracks (if any) would be the wrong show's subtitles. Skip instead.
    if (mediaType === 'tv' && (season == null || episode == null)) {
      return { tracks: [], error: null };
    }
    const isTv = season != null && episode != null;
    const path = isTv
      ? `tv/${tmdbId}/${season}/${episode}`
      : `movie/${tmdbId}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), VDRK_TIMEOUT_MS);
    try {
      const response = await fetch(`${BASE_URL}/${path}`, {
        headers: { ...SUBTITLE_FETCH_HEADERS, Accept: 'application/json' },
        signal: controller.signal,
      });
      circuitOpenUntil = 0; // host answered; any earlier hang is over
      if (!response.ok) {
        return {
          tracks: [],
          error: `request failed (${response.status})`,
        };
      }
      let data: unknown;
      try {
        data = await response.json();
      } catch {
        return { tracks: [], error: 'returned an unreadable response' };
      }
      if (!Array.isArray(data)) {
        if (data && typeof data === 'object' && 'file' in data) {
          data = [data];
        } else if (data == null) {
          return { tracks: [], error: 'returned an empty response' };
        } else {
          return { tracks: [], error: 'returned an unexpected response' };
        }
      }
      const rawList = data as VdrkTrack[];
      const tracks = rawList.flatMap((raw, index) => {
        const file =
          typeof raw?.file === 'string' ? encodeSubtitleUrl(raw.file) : '';
        if (!/^https?:\/\//i.test(file)) return [];
        const label = String(raw.label || 'Unknown');
        const language = languageFromLabel(label);
        const cc = isHearingImpaired(label);
        return [
          {
            id: `vdrk:${language}:${label}:${index}`,
            url: file,
            format: 'vtt',
            display: label,
            language,
            isHearingImpaired: cc,
            source: 'vdrk',
          } satisfies WyzieSubtitle,
        ];
      });
      if (rawList.length > 0 && tracks.length === 0) {
        return {
          tracks: [],
          error: 'returned subtitle tracks with no usable URL',
        };
      }
      return { tracks, error: null };
    } catch (err) {
      // Hang or unreachable: open the circuit so the next titles do not each
      // pay the timeout for a host that is not answering anyone. A hang
      // (abort) earns the full 10-minute open; a plain network error (a
      // DNS blip, airplane mode) used to open it too — one offline moment
      // then silenced every subtitle search for ten minutes app-wide.
      // Those get a short circuit that self-heals almost immediately.
      if (err instanceof Error && err.name === 'AbortError') {
        circuitOpenUntil = Date.now() + VDRK_CIRCUIT_OPEN_MS;
        return { tracks: [], error: 'timed out' };
      }
      circuitOpenUntil = Date.now() + VDRK_CIRCUIT_SHORT_OPEN_MS;
      return { tracks: [], error: 'could not be reached' };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Backwards-compatible list-only form; failures surface as an empty list. */
  async searchSubtitles(params: SearchParams): Promise<WyzieSubtitle[]> {
    const { tracks } = await this.searchSubtitlesDetailed(params);
    return tracks;
  }
}

export const VdrkSubtitleService = new VdrkSubtitleServiceImpl();
