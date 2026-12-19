import { WYZIE_SUBS_CONFIG } from '@/src/config/env';
import { decodeSubtitleBytes } from '@/src/utils/subtitles';

export interface WyzieSubtitle {
  id: string;
  url: string;
  /**
   * Alternate URLs for the same visible row (same language/display/CC).
   * Cue loading tries these in order if the primary file fails or parses to
   * no cues, so one dead provider copy does not hide a working subtitle.
   */
  fallbackUrls?: string[];
  flagUrl?: string;
  format: string;
  encoding?: string;
  display: string;
  language: string;
  media?: string;
  isHearingImpaired?: boolean;
  source?: string;
  fileName?: string;
}

export class WyzieError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WyzieError';
  }
}

/**
 * `fetch` rejects with a DOMException named AbortError when a signal fires, and
 * with a plain TypeError for everything else the platform could not do. Naming
 * the timeout as a timeout is what makes "the CDN was slow" distinguishable from
 * "the request was blocked" on a screen that shows one line.
 */
const failureFor = (err: unknown, url: string, timeoutMessage: string): WyzieError => {
  if (err instanceof Error && err.name === 'AbortError') return new WyzieError(timeoutMessage);
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return 'the subtitle server';
    }
  })();
  return new WyzieError(`Could not reach ${host}. ${err instanceof Error ? err.message : ''}`.trim());
};

/** Browser-like UA so Cloudflare (vdrk) does not 403 RN/okhttp fetches. */
export const SUBTITLE_FETCH_HEADERS: Record<string, string> = {
  Accept: 'text/vtt, text/plain, application/x-subrip, application/json, */*',
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36',
};

export type SubtitleErrorBodyKind = 'html' | 'challenge' | 'json';

/**
 * Classify an HTTP 2xx body that is not subtitle cues (HTML error/login page,
 * Cloudflare/JS challenge, or a JSON error document) so callers can report it
 * as a failed download rather than silently parsing zero cues.
 */
export const classifySubtitleErrorBody = (
  raw: string,
): SubtitleErrorBodyKind | null => {
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return null;
  const head = trimmed.slice(0, 4096);
  if (
    /^(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i.test(head) ||
    (/^</.test(head) && /<!doctype\s+html|<html[\s>]|<body[\s>]/i.test(head))
  ) {
    return 'html';
  }
  if (
    /(?:cf-browser-verification|cf_chl_|challenge-platform|Just a moment\.\.\.|Enable JavaScript and cookies to continue|Attention Required!\s*\|\s*Cloudflare)/i.test(
      head,
    )
  ) {
    return 'challenge';
  }
  // JSON error documents (meta/error shapes) are never valid SRT/VTT/ASS.
  if (
    trimmed.startsWith('{') &&
    trimmed.endsWith('}') &&
    /"(?:error|message|status|detail)"\s*:/.test(head) &&
    !trimmed.includes('-->') &&
    !/(?:^|\n)\s*Dialogue:/i.test(trimmed)
  ) {
    return 'json';
  }
  return null;
};

interface SearchParams {
  tmdbId: number;
  season?: number;
  episode?: number;
  language?: string;
  format?: string;
}

/**
 * Wyzie Subs client using native fetch.
 * Docs: https://docs.wyzie.io/subs/usage/direct
 */
class WyzieServiceImpl {
  private readonly baseUrl = WYZIE_SUBS_CONFIG.BASE_URL;
  private readonly apiKey = WYZIE_SUBS_CONFIG.API_KEY;

  async searchSubtitles({
    tmdbId,
    season,
    episode,
    language,
    format = 'srt',
  }: SearchParams): Promise<WyzieSubtitle[]> {
    if (!this.apiKey) {
      throw new WyzieError(
        'No Wyzie API key is configured. Set EXPO_PUBLIC_WYZIE_API_KEY and rebuild — ' +
          'EXPO_PUBLIC_* values are inlined into the bundle at build time.',
      );
    }

    // `required()` yields '' for an unset env var, and `new URL('/search')`
    // would then throw a bare `TypeError: Invalid URL` — which reads like a
    // parsing bug rather than a missing environment variable. Name the
    // variable instead, the same way the TMDB client does.
    let url: URL;
    try {
      url = new URL(`${this.baseUrl}/search`);
    } catch {
      throw new WyzieError(
        'EXPO_PUBLIC_WYZIE_BASE_URL is not a valid URL. Set it and rebuild — ' +
          'EXPO_PUBLIC_* values are inlined into the bundle at build time.',
      );
    }
    url.searchParams.set('id', String(tmdbId));
    url.searchParams.set('key', this.apiKey);
    // Omit `language` to receive tracks across all languages.
    if (language) {
      url.searchParams.set('language', language);
    }
    url.searchParams.set('format', format);
    if (season != null && episode != null) {
      url.searchParams.set('season', String(season));
      url.searchParams.set('episode', String(episode));
    }

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      WYZIE_SUBS_CONFIG.TIMEOUT,
    );

    const requestUrl = url.toString();
    try {
      const response = await fetch(requestUrl, {
        headers: { ...SUBTITLE_FETCH_HEADERS, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new WyzieError(`Wyzie request failed (${response.status})`);
      }
      const data = (await response.json()) as unknown;
      if (Array.isArray(data)) {
        return data.filter(
          (item): item is WyzieSubtitle =>
            Boolean(
              item &&
                typeof item === 'object' &&
                typeof (item as { url?: unknown }).url === 'string',
            ),
        );
      }
      if (
        data &&
        typeof data === 'object' &&
        typeof (data as { url?: unknown }).url === 'string'
      ) {
        return [data as WyzieSubtitle];
      }
      const detail =
        data &&
        typeof data === 'object' &&
        typeof (data as { error?: unknown }).error === 'string'
          ? `: ${(data as { error: string }).error}`
          : '';
      throw new WyzieError(`Wyzie returned an unexpected response${detail}.`);
    } catch (err) {
      if (err instanceof WyzieError) throw err;
      throw failureFor(err, requestUrl, 'Wyzie search timed out.');
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Downloads the cue file itself. This needs the same timeout the search has:
   * without one, a subtitle host that accepts the connection and never answers
   * leaves the picker spinning, and the player looks like it has no subtitles
   * at all rather than like one download hung.
   */
  async fetchSubtitleText(url: string): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WYZIE_SUBS_CONFIG.TIMEOUT);
    try {
      const response = await fetch(url, {
        headers: SUBTITLE_FETCH_HEADERS,
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new WyzieError(`Failed to download subtitle (${response.status})`);
      }
      let text: string;
      if (typeof response.arrayBuffer === 'function') {
        const bytes = new Uint8Array(await response.arrayBuffer());
        text = decodeSubtitleBytes(bytes);
      } else {
        text = await response.text();
      }
      const trimmed = text.replace(/^\uFEFF/, '').trim();
      if (!trimmed) {
        throw new WyzieError('Subtitle download returned an empty file.');
      }
      const errorKind = classifySubtitleErrorBody(text);
      if (errorKind === 'html' || errorKind === 'challenge') {
        throw new WyzieError('Subtitle download returned HTML instead of cues.');
      }
      if (errorKind === 'json') {
        throw new WyzieError(
          'Subtitle download returned an error response instead of cues.',
        );
      }
      return text;
    } catch (err) {
      if (err instanceof WyzieError) throw err;
      throw failureFor(err, url, 'Subtitle download timed out.');
    } finally {
      clearTimeout(timer);
    }
  }
}

export const WyzieService = new WyzieServiceImpl();
