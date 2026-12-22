/**
 * Redacted VIP pipeline debug logging (Batch 12-C).
 *
 * `__DEV__`-only: production builds log nothing. Even in dev, only stage
 * names plus host/status/count/timing fields may be logged — never titles,
 * video ids, full URLs, query strings (signed HLS URLs carry `hash`/`ip`),
 * hashes, or headers. String field values are sanitized defensively so a
 * careless call site cannot leak a URL or token into the console.
 */

export type VipDebugFields = Record<
  string,
  string | number | boolean | null | undefined
>;

/** Hostname only — never path/query (signed stream URLs live there). */
export const vipDebugHost = (url: string | null | undefined): string => {
  if (!url) return '-';
  try {
    return new URL(url).host || '-';
  } catch {
    return '-';
  }
};

const sanitizeVipDebugValue = (
  value: string | number | boolean | null | undefined,
): string | number | boolean | null => {
  if (value == null || typeof value !== 'string') return value ?? null;
  return value
    .replace(/https?:\/\/\S+/gi, '<url>')
    .replace(/\b[a-f0-9]{24,}\b/gi, '<hex>')
    .replace(/([?&][^=\s]+)=[^\s&]+/g, '$1=<redacted>')
    .slice(0, 120);
};

export function vipDebugLog(stage: string, fields: VipDebugFields = {}): void {
  if (!__DEV__) return;
  const safe: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(fields)) {
    safe[key] = sanitizeVipDebugValue(value);
  }
  // eslint-disable-next-line no-console -- dev-only pipeline diagnostics
  console.log(`[vip] ${stage}`, safe);
}
