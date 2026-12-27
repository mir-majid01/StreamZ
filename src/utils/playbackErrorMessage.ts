/**
 * User-facing playback error messages.
 *
 * The native player reports failures as ExoPlayer/AVFoundation internals —
 * `ERROR_CODE_IO_NETWORK_CONNECTION_FAILED`, a Java exception class, a host
 * or IP inside a localized description. None of that belongs on screen: it
 * tells the user nothing they can act on and leaks stream infrastructure.
 * This module is the single mapping from those raw fields to a fixed,
 * friendly sentence per failure kind. Raw text is only ever *matched*
 * against, never interpolated into the result.
 */

/** The raw fields react-native-video hands back on `onError` (all optional). */
export interface PlaybackErrorLike {
  errorString?: string | null;
  errorException?: string | null;
  errorCode?: string | null;
  error?: string | null;
  code?: number | null;
  localizedDescription?: string | null;
  localizedFailureReason?: string | null;
  domain?: string | null;
}

export type PlaybackErrorKind =
  | 'connection'
  | 'timeout'
  | 'http'
  | 'parsing'
  | 'decoder'
  | 'io'
  | 'generic';

const MESSAGES: Record<PlaybackErrorKind, string> = {
  connection:
    "Couldn't connect to the stream. Check your internet connection and try another server.",
  timeout:
    'The stream took too long to respond. Check your connection and try another server.',
  http: 'This stream is unavailable right now. Try another server.',
  // Same user copy as `decoder`: the distinction matters to recovery
  // policy (a parsing failure may just be the wrong container hint and
  // earns an alternate-type retry), not to the person reading the card.
  parsing:
    "This stream's format isn't supported on this device. Try another server.",
  decoder:
    "This stream's format isn't supported on this device. Try another server.",
  io: "Couldn't load this stream. Check your connection and try another server.",
  generic: 'The source could not be loaded. Try another server.',
};

/**
 * Flatten every raw field into one lowercase haystack for pattern matching.
 * The numeric iOS code is kept as its own token so `-1009` etc. can match
 * without colliding with digits inside other text.
 */
const haystackFor = (err: PlaybackErrorLike | null | undefined): string => {
  if (!err) return '';
  const parts = [
    err.errorString,
    err.errorException,
    err.errorCode,
    err.error,
    err.localizedDescription,
    err.localizedFailureReason,
    err.domain,
  ].filter((part): part is string => typeof part === 'string' && part.length > 0);
  if (typeof err.code === 'number' && Number.isFinite(err.code)) {
    parts.push(`code:${err.code}`);
  }
  return parts.join(' ').toLowerCase();
};

/**
 * Classify a native playback error. Order matters: an HTTP status failure is
 * an `ERROR_CODE_IO_*` too, but it is rendition-shaped (one quality's
 * segments can 404 while the rest play), so it is checked before the generic
 * IO bucket. Likewise a connection timeout is checked before plain
 * connection failure so the message can name the timeout.
 */
export const classifyPlaybackError = (
  err: PlaybackErrorLike | null | undefined,
): PlaybackErrorKind => {
  const haystack = haystackFor(err);
  if (!haystack) return 'generic';

  if (
    /connection_timeout|network_connection_timeout|timed?\s?out|sockettimeout|code:-1001\b/.test(
      haystack,
    )
  ) {
    return 'timeout';
  }
  if (
    /bad_http_status|invalidresponsecode|response code[:\s]*[45]\d\d|http\s?[45]\d\d|code:-1011\b|code:-1013\b/.test(
      haystack,
    )
  ) {
    return 'http';
  }
  if (
    /network_connection_failed|unknownhost|connectexception|socketexception|sslhandshake|ssl_exception|unable to connect|connection (failed|refused|reset|aborted)|network is unreachable|network request failed|err_network|err_connection|err_name_not_resolved|err_internet_disconnected|code:-1009\b|code:-1005\b|code:-1004\b|code:-1003\b|code:-1020\b/.test(
      haystack,
    )
  ) {
    return 'connection';
  }
  // Parsing before decoder: the bytes were not what the container hint
  // claimed (a file handed to the HLS parser, a playlist handed to the
  // progressive reader). `ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED` also
  // contains "unsupported", so this order is what keeps it out of the
  // decoder bucket — the recovery for parsing is an alternate-type retry,
  // which cannot help a stream the device genuinely cannot decode.
  if (
    /parsing_|parserexception|unrecognizedinputformat|malformed|not a playlist|invalid playlist/.test(
      haystack,
    )
  ) {
    return 'parsing';
  }
  if (
    /decoder|decoding_|mediacodec|unsupported|format_not_supported|cannot open|code:-11828\b|code:-11800\b|code:-1010\b/.test(
      haystack,
    )
  ) {
    return 'decoder';
  }
  if (/error_code_io_|java\.io\.|ioexception|source_error/.test(haystack)) {
    return 'io';
  }
  return 'generic';
};

/** Fixed friendly message for the error card — never raw native text. */
export const playbackErrorMessage = (
  err: PlaybackErrorLike | null | undefined,
): string => MESSAGES[classifyPlaybackError(err)];

/**
 * Whether remounting the *same* stream on adaptive quality could plausibly
 * help. Only rendition-shaped failures qualify: an HTTP status on the pinned
 * quality's segments, a decoder that chokes on that rendition, or an unknown
 * error (one bounded retry, as before). Connection/IO failures mean the
 * stream itself could not be reached or read — replaying it at another
 * quality just repeats the failure and delays failing over to a new server,
 * so those skip straight to source failover.
 */
export const shouldRetryPinnedQuality = (
  err: PlaybackErrorLike | null | undefined,
): boolean => {
  const kind = classifyPlaybackError(err);
  // `parsing` is excluded too: remounting the same container hint at
  // adaptive quality re-parses the same bytes the same way. The
  // alternate-type retry owns that failure instead.
  return (
    kind !== 'connection' &&
    kind !== 'timeout' &&
    kind !== 'io' &&
    kind !== 'parsing'
  );
};
