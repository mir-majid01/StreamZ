/**
 * Shareable, redacted playback attempt log.
 *
 * When playback fails ("sources found, none started") the only evidence was
 * a toast. This records one line per resolution attempt — sequence, offset,
 * server/extractor, host ONLY, probe verdict/stage/HTTP status, outcome and
 * timings — so the user can share it and the failure can be diagnosed
 * without a device session.
 *
 * Redaction contract: a full URI, path, query, header or token must never
 * reach the formatted text. Hosts are derived from URIs and validated;
 * every other free-text field passes through `redactDiagnosticText`, which
 * strips URLs, bearer tokens and labelled secrets.
 */
import { redactDiagnosticText } from '@/src/services/liveTv/playbackError';
import { hostOfUri } from '@/src/services/playbackHeaders';

export interface PlaybackAttemptInput {
  server?: string | null;
  extractor?: string | null;
  sourceName?: string | null;
  /** Full URI is accepted only to derive the host; it is never stored. */
  uri?: string | null;
  host?: string | null;
  probeStatus?: string | null;
  probeStage?: string | null;
  /** Container the probe/extension named: hls/dash/progressive/unknown. */
  format?: string | null;
  /** Codec claim tags joined with '+', e.g. `x265+10bit+dts`. */
  codec?: string | null;
  /** Player type hint actually used: m3u8/mpd/progressive. */
  sourceType?: string | null;
  httpStatus?: number | null;
  outcome: string;
  durationMs?: number | null;
  detail?: string | null;
}

export interface PlaybackAttempt extends Omit<PlaybackAttemptInput, 'uri'> {
  seq: number;
  /** Milliseconds since the log was created/reset. */
  atMs: number;
  host: string | null;
}

const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/i;

const safeHost = (input: PlaybackAttemptInput): string | null => {
  const candidate = input.host?.trim() || hostOfUri(input.uri) || null;
  if (!candidate) return null;
  const host = candidate.toLowerCase();
  return HOST_RE.test(host) && host.includes('.') ? host : null;
};

const safeText = (value: string | null | undefined, max = 80): string | null =>
  value ? redactDiagnosticText(value, max) : null;

export interface PlaybackAttemptLog {
  record: (input: PlaybackAttemptInput, nowMs?: number) => PlaybackAttempt;
  entries: () => readonly PlaybackAttempt[];
  reset: (nowMs?: number) => void;
  size: () => number;
}

const MAX_ATTEMPTS = 80;

export const createPlaybackAttemptLog = (
  startedAtMs: number = Date.now(),
): PlaybackAttemptLog => {
  let start = startedAtMs;
  let seq = 0;
  let attempts: PlaybackAttempt[] = [];
  return {
    record(input, nowMs = Date.now()) {
      seq += 1;
      const attempt: PlaybackAttempt = {
        seq,
        atMs: Math.max(0, Math.round(nowMs - start)),
        server: safeText(input.server, 48),
        extractor: safeText(input.extractor, 32),
        sourceName: safeText(input.sourceName, 64),
        host: safeHost(input),
        probeStatus: safeText(input.probeStatus, 16),
        probeStage: safeText(input.probeStage, 16),
        format: safeText(input.format, 16),
        codec: safeText(input.codec, 32),
        sourceType: safeText(input.sourceType, 16),
        httpStatus:
          typeof input.httpStatus === 'number' &&
          Number.isFinite(input.httpStatus)
            ? Math.round(input.httpStatus)
            : null,
        outcome: safeText(input.outcome, 48) ?? 'unknown',
        durationMs:
          typeof input.durationMs === 'number' &&
          Number.isFinite(input.durationMs)
            ? Math.max(0, Math.round(input.durationMs))
            : null,
        detail: safeText(input.detail, 120),
      };
      attempts = [...attempts.slice(-(MAX_ATTEMPTS - 1)), attempt];
      return attempt;
    },
    entries: () => attempts,
    reset(nowMs = Date.now()) {
      start = nowMs;
      seq = 0;
      attempts = [];
    },
    size: () => attempts.length,
  };
};

export interface PlaybackDiagnosticsHeader {
  title?: string | null;
  mediaType?: string | null;
  season?: number | null;
  episode?: number | null;
  isAnime?: boolean | null;
  appVersion?: string | null;
}

export const formatPlaybackDiagnostics = (
  header: PlaybackDiagnosticsHeader,
  attempts: readonly PlaybackAttempt[],
): string => {
  const lines: string[] = ['StreamZ playback diagnostics'];
  const title = safeText(header.title, 80);
  if (title) lines.push(`title: ${title}`);
  const target = [
    header.mediaType ? safeText(header.mediaType, 16) : null,
    header.season != null && header.episode != null
      ? `S${header.season}E${header.episode}`
      : null,
    header.isAnime ? 'anime' : null,
    header.appVersion ? `v${safeText(header.appVersion, 24)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  if (target) lines.push(target);
  lines.push(`attempts: ${attempts.length}`);
  for (const a of attempts) {
    const parts = [
      `#${a.seq} +${(a.atMs / 1000).toFixed(1)}s`,
      a.server ? `server=${a.server}` : null,
      a.extractor ? `extractor=${a.extractor}` : null,
      a.sourceName ? `source=${a.sourceName}` : null,
      a.host ? `host=${a.host}` : null,
      a.probeStatus
        ? `probe=${a.probeStatus}${a.probeStage ? `@${a.probeStage}` : ''}${
            a.httpStatus != null ? ` http=${a.httpStatus}` : ''
          }`
        : a.httpStatus != null
          ? `http=${a.httpStatus}`
          : null,
      a.format ? `format=${a.format}` : null,
      a.codec ? `codec=${a.codec}` : null,
      a.sourceType ? `type=${a.sourceType}` : null,
      `outcome=${a.outcome}`,
      a.durationMs != null ? `${a.durationMs}ms` : null,
      a.detail ? `(${a.detail})` : null,
    ].filter(Boolean);
    lines.push(parts.join(' '));
  }
  // Every field above was individually redacted/host-only at record time;
  // the report itself is plain lines (the redactor collapses newlines, so
  // it cannot be re-applied to the whole text).
  return lines.join('\n');
};
