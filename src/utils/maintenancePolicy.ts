/**
 * The service-wide availability notice as published in Firestore `maintenancePolicy/latest`.
 *
 * Why this is its own document rather than a field on `config/app`: the notice has to reach a
 * device that has not signed in yet, and `config/app` is readable only to a signed-in caller.
 * `releasePolicy/latest` is the precedent — one public document, nothing else in the collection
 * reachable — so the two sit side by side and an unsigned-in build can still be told to wait.
 *
 * The document carries no secrets: a message the operator wrote for the whole audience plus the
 * two instants that say whether it applies right now.
 */
export interface MaintenancePolicy {
  /** The switch itself. `false` is a published all-clear, not an empty document. */
  enabled: boolean;
  /** What the app says while the notice is in force. Already the operator's own words. */
  message: string;
  /** When the notice starts. Absent/null means it is in force as soon as it is published. */
  startsAt: number | null;
  /** When the notice lifts by itself. Absent/null means open-ended until somebody clears it. */
  endsAt: number | null;
  /** When the operator last wrote this document, for the console's own display. */
  updatedAt: number | null;
}

export type MaintenanceOutcome =
  /** The document was read and parsed. */
  | 'ok'
  /** The document does not exist — nothing has ever been published. */
  | 'missing'
  /** Rules refused the read. Distinct from `missing`: a rule change is not an all-clear. */
  | 'forbidden'
  /** No usable response (offline, timeout, server error). */
  | 'unreachable'
  /** Read succeeded but the fields were absent or malformed. */
  | 'malformed';

export type MaintenanceRead = {
  outcome: MaintenanceOutcome;
  policy: MaintenancePolicy | null;
};

/**
 * What the app is allowed to do about the notice. `active` is the only value that blocks; the
 * other three are different reasons for not blocking, and the screen that reports them must not
 * collapse them into "the service is up".
 */
export type MaintenanceState =
  /** A parsed notice that applies right now. Blocks every route. */
  | 'active'
  /** A parsed notice with an `enabled: true` that has not started yet. */
  | 'scheduled'
  /** A parsed notice that has finished, or a published all-clear. */
  | 'clear'
  /**
   * Nothing authoritative is known: the document is absent, refused, unreadable or the read
   * failed. Deliberately does NOT block — an outage of the notice must not be a lockout, and a
   * device that cannot read the switch is not evidence that maintenance is on.
   */
  | 'unknown';

/** How the user-facing message is chosen when the document carries no usable one. */
export const MAINTENANCE_DEFAULT_MESSAGE =
  'StreamZ is being updated and will be back shortly. Thanks for your patience.';

/**
 * The longest message the gate will show. The same bound is enforced by the rules on the
 * write, so a document that got in another way still cannot push an essay onto the screen.
 */
export const MAINTENANCE_MESSAGE_MAX = 500;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/**
 * An absent epoch field (`null`/`undefined`) is a legitimate "no window bound". A present
 * field that is not a positive finite number is a malformed document, not an absent one:
 * repairing it into `null` would decide the window's meaning on the operator's behalf.
 */
const EPOCH_INVALID = Symbol('epoch-invalid');

const epochField = (value: unknown): number | null | typeof EPOCH_INVALID => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  return EPOCH_INVALID;
};

const epochMs = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

/**
 * Parse a document into a policy, or null when it does not state one. A malformed document is
 * never repaired into a guess: `enabled` has to be a real boolean, because defaulting it would
 * decide an outage on the operator's behalf.
 */
export function parseMaintenancePolicy(raw: unknown): MaintenancePolicy | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = asRecord(raw);
  if (typeof record.enabled !== 'boolean') return null;

  // A missing message field is malformed, not empty: the rules require `message` on every
  // write, so its absence means the document did not come from the operator's path. An
  // empty-but-present string is still repaired into the default notice.
  if (typeof record.message !== 'string') return null;
  const message = record.message.trim().slice(0, MAINTENANCE_MESSAGE_MAX);
  const startsAt = epochField(record.startsAt);
  const endsAt = epochField(record.endsAt);
  const updatedAt = epochField(record.updatedAt);
  if (startsAt === EPOCH_INVALID || endsAt === EPOCH_INVALID || updatedAt === EPOCH_INVALID) {
    return null;
  }
  // An end before the start never applies, and reading it as "already finished" would hide a
  // notice the operator meant to schedule. Refusing the document is the honest answer.
  if (startsAt !== null && endsAt !== null && endsAt <= startsAt) return null;

  return {
    enabled: record.enabled,
    message: message || MAINTENANCE_DEFAULT_MESSAGE,
    startsAt,
    endsAt,
    updatedAt,
  };
}

/**
 * Whether a parsed policy applies at `nowMs`. Pure, so the clock question is testable without
 * Firestore and so the gate and the console read the same rule.
 */
export function maintenanceStateAt(
  policy: MaintenancePolicy | null,
  nowMs: number,
): MaintenanceState {
  if (!policy) return 'unknown';
  if (!policy.enabled) return 'clear';
  if (policy.startsAt !== null && nowMs < policy.startsAt) return 'scheduled';
  if (policy.endsAt !== null && nowMs >= policy.endsAt) return 'clear';
  return 'active';
}

/**
 * The sentence the blocking screen shows. Only called for a policy that is actually in force, so
 * every caller is already on the one path where the operator's message is the right copy.
 */
export const maintenanceMessage = (policy: MaintenancePolicy | null): string =>
  policy?.message?.trim() ? policy.message.trim() : MAINTENANCE_DEFAULT_MESSAGE;

/**
 * The one place that decides whether a read blocks the app. A read that is not `ok` can never
 * block, and neither can a policy that is not in force right now.
 */
export const maintenanceBlocks = (read: MaintenanceRead, nowMs: number): boolean =>
  read.outcome === 'ok' && maintenanceStateAt(read.policy, nowMs) === 'active';

/** Copy for the console and for a manual check, so both name the same state. */
export const MAINTENANCE_STATE_LABEL: Record<MaintenanceState, string> = {
  active: 'In force — every device is blocked',
  scheduled: 'Scheduled — not yet started',
  clear: 'Off — the app is open',
  unknown: 'Not known — no notice could be read',
};

export const maintenanceStateLabel = (state: MaintenanceState): string =>
  MAINTENANCE_STATE_LABEL[state];
