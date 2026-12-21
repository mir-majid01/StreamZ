/**
 * Raw native playback/subtitle errors must never reach the screen: ExoPlayer
 * codes, Java exception names, hosts/IPs, env var names, and server-supplied
 * detail all collapse to fixed friendly sentences. The subtitle toast is one
 * generic line, deduped per media identity across player remounts.
 */
import {
  classifyPlaybackError,
  playbackErrorMessage,
  shouldRetryPinnedQuality,
} from '@/src/utils/playbackErrorMessage';
import {
  SUBTITLE_TOAST_MESSAGE,
  __resetSubtitleToastDedupeForTests,
  claimSubtitleToast,
  mergeSubtitleSearchResults,
  sanitizeSubtitleErrorMessage,
} from '@/src/utils/subtitleSearch';
import { WyzieService } from '@/src/services/WyzieService';

const LEAKY =
  'ERROR_CODE_IO_NETWORK_CONNECTION_FAILED: Unable to connect to ' +
  'https://cdn.example.test:8443/movie.m3u8 (203.0.113.7) ' +
  'java.net.UnknownHostException';

describe('playback error message mapping', () => {
  it('maps connection failure to a friendly message with no raw leak', () => {
    const err = { errorString: LEAKY, errorCode: 'ERROR_CODE_IO_NETWORK_CONNECTION_FAILED' };
    expect(classifyPlaybackError(err)).toBe('connection');
    const message = playbackErrorMessage(err);
    expect(message).toContain("Couldn't connect to the stream");
    expect(message).not.toMatch(/ERROR_CODE|java\.|203\.0\.113|example\.test|ExoPlayback/);
  });

  it('names timeouts as timeouts', () => {
    expect(
      classifyPlaybackError({ errorString: 'ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT' }),
    ).toBe('timeout');
    expect(playbackErrorMessage({ code: -1001, domain: 'NSURLErrorDomain' })).toContain(
      'too long to respond',
    );
  });

  it('maps HTTP status failures before the generic IO bucket', () => {
    const err = {
      errorString:
        'ERROR_CODE_IO_BAD_HTTP_STATUS: InvalidResponseCodeException: Response code: 404',
    };
    expect(classifyPlaybackError(err)).toBe('http');
    expect(playbackErrorMessage(err)).not.toContain('404');
  });

  it('maps decoder/format failures', () => {
    expect(
      classifyPlaybackError({ errorString: 'ERROR_CODE_DECODER_INIT_FAILED: MediaCodec' }),
    ).toBe('decoder');
    // Parsing is its own kind (Batch 7): the bytes were not what the
    // container hint claimed, so recovery is an alternate-type retry,
    // not a decoder verdict. User copy stays the format sentence.
    expect(
      classifyPlaybackError({ errorString: 'ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED' }),
    ).toBe('parsing');
    expect(
      classifyPlaybackError({ errorString: 'ERROR_CODE_PARSING_MANIFEST_MALFORMED' }),
    ).toBe('parsing');
    expect(
      playbackErrorMessage({ errorString: 'ERROR_CODE_PARSING_CONTAINER_MALFORMED' }),
    ).toContain("format isn't supported");
    expect(playbackErrorMessage({ localizedDescription: 'Cannot Open' })).toContain(
      "format isn't supported",
    );
  });

  it('falls back to generic for unknown or missing errors', () => {
    expect(classifyPlaybackError(null)).toBe('generic');
    expect(classifyPlaybackError({})).toBe('generic');
    expect(playbackErrorMessage(undefined)).toBe(
      'The source could not be loaded. Try another server.',
    );
    expect(
      playbackErrorMessage({ errorString: 'ExoPlaybackException: something odd at 10.0.0.1' }),
    ).not.toMatch(/ExoPlayback|10\.0\.0\.1/);
  });

  it('skips pinned-quality retry for connection/IO, keeps it for rendition errors', () => {
    expect(shouldRetryPinnedQuality({ errorString: LEAKY })).toBe(false);
    expect(
      shouldRetryPinnedQuality({ errorString: 'ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT' }),
    ).toBe(false);
    expect(
      shouldRetryPinnedQuality({ errorString: 'ERROR_CODE_IO_UNSPECIFIED: java.io.IOException' }),
    ).toBe(false);
    expect(
      shouldRetryPinnedQuality({
        errorString: 'ERROR_CODE_IO_BAD_HTTP_STATUS: Response code: 403',
      }),
    ).toBe(true);
    expect(
      shouldRetryPinnedQuality({ errorString: 'ERROR_CODE_DECODER_INIT_FAILED' }),
    ).toBe(true);
    // Parsing remounts at adaptive quality would re-parse the same bytes
    // with the same hint; the alternate-type retry owns it instead.
    expect(
      shouldRetryPinnedQuality({
        errorString: 'ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED',
      }),
    ).toBe(false);
  });
});

describe('subtitle error sanitization', () => {
  it('passes known-safe provider strings through', () => {
    expect(sanitizeSubtitleErrorMessage('search timed out')).toBe('search timed out');
    expect(sanitizeSubtitleErrorMessage('timed out')).toBe('timed out');
    expect(sanitizeSubtitleErrorMessage('request failed (404)')).toBe('request failed (404)');
    expect(
      sanitizeSubtitleErrorMessage(
        "Couldn't reach the subtitle service. Check your connection and try again.",
      ),
    ).toContain("Couldn't reach");
    expect(sanitizeSubtitleErrorMessage(null)).toBeNull();
    expect(sanitizeSubtitleErrorMessage('  ')).toBeNull();
  });

  it('replaces raw/host/env-bearing strings with a generic failure', () => {
    expect(
      sanitizeSubtitleErrorMessage('Could not reach cache.example.test. java.net.SocketException'),
    ).toBe('search failed');
    expect(sanitizeSubtitleErrorMessage('Set EXPO_PUBLIC_WYZIE_API_KEY and rebuild')).toBe(
      'search failed',
    );
    expect(sanitizeSubtitleErrorMessage('upstream 203.0.113.7 refused')).toBe('search failed');
  });

  it('sanitizes provider errors inside the merge (drawer/warning text)', () => {
    const merged = mergeSubtitleSearchResults({
      wyzieTracks: [],
      wyzieError: 'Could not reach secret-host.example. TypeError: Network request failed',
      vdrkTracks: [],
      vdrkError: 'timed out',
    });
    expect(merged.error).toBe('Wyzie: search failed · VDRK: timed out');
    expect(merged.error).not.toContain('secret-host');
  });
});

describe('subtitle toast dedupe', () => {
  beforeEach(() => __resetSubtitleToastDedupeForTests());

  it('claims exactly once per media identity, across remounts', () => {
    expect(claimSubtitleToast('movie:550::')).toBe(true);
    // A remounted player for the same title must not re-toast.
    expect(claimSubtitleToast('movie:550::')).toBe(false);
    expect(claimSubtitleToast('movie:550::')).toBe(false);
    // A different title/episode gets its own single toast.
    expect(claimSubtitleToast('tv:550:1:2')).toBe(true);
    expect(claimSubtitleToast('')).toBe(false);
  });

  it('uses the fixed generic toast text', () => {
    expect(SUBTITLE_TOAST_MESSAGE).toBe(
      "Couldn't load subtitles — playback continues without them.",
    );
  });
});

describe('Wyzie failure sanitization', () => {
  afterEach(() => {
    delete (globalThis as { fetch?: unknown }).fetch;
    jest.useRealTimers();
  });

  it('never leaks host, IP, or raw exception text on download failure', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError(
        'Network request failed: java.net.UnknownHostException: cache.example.test (203.0.113.7)',
      );
    }) as typeof fetch;
    const err = await WyzieService.fetchSubtitleText(
      'https://cache.example.test/movie/550/English.vtt',
    ).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(
      "Couldn't reach the subtitle service. Check your connection and try again.",
    );
    expect((err as Error).message).not.toMatch(/example\.test|203\.0\.113|java\./);
  });

  it('preserves the timeout variant', async () => {
    jest.useFakeTimers();
    globalThis.fetch = ((_input: string, init?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      })) as typeof fetch;
    const pending = WyzieService.fetchSubtitleText('https://cdn.example/a.vtt');
    jest.advanceTimersByTime(11_000);
    await expect(pending).rejects.toThrow('Subtitle download timed out.');
  });

  it('reports missing configuration generically, with no env var names', async () => {
    // Under Jest no Wyzie key is configured, which is the missing-config path.
    const err = await WyzieService.searchSubtitles({ tmdbId: 550 }).catch(
      (e: Error) => e,
    );
    expect((err as Error).message).toBe("Subtitles aren't available in this build.");
    expect((err as Error).message).not.toMatch(/EXPO_PUBLIC|rebuild/);
  });
});
