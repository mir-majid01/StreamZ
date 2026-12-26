/**
 * Honest availability classification for a failed resolution chain
 * (Batch 12B).
 *
 * "Unavailable" means every recorded extract miss was definitive — the
 * provider does not carry this title/episode (episode_not_found,
 * no_title_match), the episode page has no usable embed (no_embed /
 * unsupported_embed), or the listing was empty / HTTP 404/410. Retrying
 * immediately cannot help; the negative caches rely on the same set.
 *
 * Anything transient (network/timeout/429/5xx), credential-shaped, or
 * probe/player-shaped makes the verdict 'mixed'/'transient' instead, so
 * the UI never claims "not available" for what may be a blip.
 */
export interface AvailabilityOutcome {
  reason?: string | null;
  httpStatus?: number | null;
  /** Diagnostics outcome tag, e.g. 'extract-miss' | 'probe-dead'. */
  outcome?: string | null;
}

export type AvailabilityVerdict = 'unavailable' | 'transient' | 'mixed' | 'unknown';

const DEFINITIVE_REASONS: ReadonlySet<string> = new Set([
  'episode_not_found',
  'no_title_match',
  'no_embed',
  'unsupported_embed',
  'empty_sources',
  'empty_url_list',
]);

const TRANSIENT_REASONS: ReadonlySet<string> = new Set([
  'network',
  'timeout',
  'exception',
]);

export const isDefinitiveUnavailable = (
  outcome: AvailabilityOutcome,
): boolean => {
  // Transient status wins over a definitive-sounding reason (a 503
  // episode_not_found is an upstream blip, not proof of absence).
  if (
    outcome.httpStatus === 429 ||
    (outcome.httpStatus != null && outcome.httpStatus >= 500)
  ) {
    return false;
  }
  if (outcome.httpStatus === 404 || outcome.httpStatus === 410) return true;
  return Boolean(outcome.reason && DEFINITIVE_REASONS.has(outcome.reason));
};

const isTransient = (outcome: AvailabilityOutcome): boolean =>
  Boolean(outcome.reason && TRANSIENT_REASONS.has(outcome.reason)) ||
  outcome.httpStatus === 429 ||
  (outcome.httpStatus != null && outcome.httpStatus >= 500);

export const classifyAvailability = (
  outcomes: readonly AvailabilityOutcome[],
): AvailabilityVerdict => {
  const misses = outcomes.filter(
    (o) => !o.outcome || o.outcome === 'extract-miss',
  );
  const otherFailures = outcomes.filter(
    (o) => o.outcome && o.outcome !== 'extract-miss',
  );
  if (!misses.length && !otherFailures.length) return 'unknown';
  const definitive = misses.filter(isDefinitiveUnavailable).length;
  const transient = misses.filter(isTransient).length;
  const other = misses.length - definitive - transient;
  if (definitive > 0 && transient === 0 && other === 0 && !otherFailures.length) {
    return 'unavailable';
  }
  if (transient > 0 && definitive === 0 && other === 0 && !otherFailures.length) {
    return 'transient';
  }
  return 'mixed';
};
