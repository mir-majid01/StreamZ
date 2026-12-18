import { languageFromLabel } from '@/src/constants/languages';
import {
  SUBTITLE_FETCH_HEADERS,
  type WyzieSubtitle,
} from '@/src/services/WyzieService';

const BASE_URL = 'https://sub.vdrk.site/v1';
const TIMEOUT_MS = 10000;

interface VdrkTrack {
  label?: string;
  file?: string;
}

interface SearchParams {
  tmdbId: number;
  season?: number;
  episode?: number;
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
  }: SearchParams): Promise<VdrkSearchResult> {
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
      return { tracks: [], error: null };
    }
    const isTv = season != null && episode != null;
    const path = isTv
      ? `tv/${tmdbId}/${season}/${episode}`
      : `movie/${tmdbId}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(`${BASE_URL}/${path}`, {
        headers: { ...SUBTITLE_FETCH_HEADERS, Accept: 'application/json' },
        signal: controller.signal,
      });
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
      if (err instanceof Error && err.name === 'AbortError') {
        return { tracks: [], error: 'timed out' };
      }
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
