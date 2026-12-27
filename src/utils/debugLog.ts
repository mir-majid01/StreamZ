/**
 * Redacted, __DEV__-only timing logger for source resolution.
 *
 * Release builds pay one boolean check and log nothing: the QA APKs
 * Mir installs are release, so resolution diagnostics there come from
 * the in-app attempt log, never from console. In dev (Metro/debug
 * variant) this prints one line per resolution event — listing, wave,
 * extractor, probe, backup, stall — with timings, so a slow title can
 * be read off logcat without the diagnostics screen.
 *
 * Redaction is structural, not best-effort: callers pass named fields,
 * URLs are reduced to hostname before printing, unknown/object fields
 * are dropped, and the final line still passes `sanitizeLogText`
 * (Bearer/JWT/api-key/token= masking from `logBuffer`).
 */
import { sanitizeLogText } from '@/src/utils/logBuffer';

export interface DebugResolutionFields {
  extractor?: string | null;
  /** Full URI is accepted but only its hostname is ever printed. */
  uri?: string | null;
  host?: string | null;
  durationMs?: number | null;
  outcome?: string | null;
  httpStatus?: number | null;
  count?: number | null;
  wave?: number | null;
  detail?: string | null;
}

const hostOf = (uri: string | null | undefined): string | null => {
  if (!uri) return null;
  try {
    return new URL(uri).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
};

const cleanToken = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const token = value.trim().replace(/\s+/g, '_').slice(0, 64);
  return token || null;
};

/** Pure formatter (tested); `debugResolution` is the gated printer. */
export const formatDebugResolution = (
  event: string,
  fields: DebugResolutionFields = {},
): string => {
  const parts = [`[streamz:resolution] ${cleanToken(event) ?? 'event'}`];
  const extractor = cleanToken(fields.extractor);
  if (extractor) parts.push(`extractor=${extractor}`);
  const host = cleanToken(fields.host) ?? hostOf(fields.uri);
  if (host) parts.push(`host=${host}`);
  if (fields.wave != null && Number.isFinite(fields.wave)) {
    parts.push(`wave=${Math.floor(fields.wave)}`);
  }
  if (fields.count != null && Number.isFinite(fields.count)) {
    parts.push(`count=${Math.floor(fields.count)}`);
  }
  const outcome = cleanToken(fields.outcome);
  if (outcome) parts.push(`outcome=${outcome}`);
  if (fields.httpStatus != null && Number.isFinite(fields.httpStatus)) {
    parts.push(`http=${Math.floor(fields.httpStatus)}`);
  }
  if (fields.durationMs != null && Number.isFinite(fields.durationMs)) {
    parts.push(`ms=${Math.max(0, Math.round(fields.durationMs))}`);
  }
  // Sanitize BEFORE tokenizing: cleanToken underscores spaces, which
  // would break the `Bearer <token>` masking pattern.
  const detail = cleanToken(
    fields.detail ? sanitizeLogText(fields.detail) : fields.detail,
  );
  if (detail) parts.push(`detail=${detail}`);
  return sanitizeLogText(parts.join(' '));
};

/** Log one resolution/network/extractor timing event; dev builds only. */
export const debugResolution = (
  event: string,
  fields: DebugResolutionFields = {},
): void => {
  if (!__DEV__) return;
  // eslint-disable-next-line no-console
  console.log(formatDebugResolution(event, fields));
};
