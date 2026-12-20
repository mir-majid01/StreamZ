/**
 * Automatic issue-report payloads.
 *
 * Pure helpers (no React Native / Firebase imports) so the shape and the
 * deduplication rules can be unit-tested in plain Node. The upload side lives
 * in `src/services/IssueReportingService.ts`.
 *
 * The document shape mirrors the `issueReports/{reportId}` rule in
 * `firestore.rules` and the Kotlin `IssueReport` model in the admin app. Keep
 * the three in sync.
 */

export type IssueKind =
  | 'no_video'
  | 'long_buffering'
  | 'unavailable_content'
  | 'dub_failure';

export const ISSUE_KINDS: readonly IssueKind[] = [
  'no_video',
  'long_buffering',
  'unavailable_content',
  'dub_failure',
];

/** How long playback may sit before the first confirmed frame before we call it long buffering. */
export const LONG_BUFFERING_STARTUP_MS = 15_000;
/** How long a mid-playback rebuffer may last before it is worth reporting. */
export const LONG_BUFFERING_REBUFFER_MS = 10_000;
/** The same trigger for the same target is reported at most once per window. */
export const ISSUE_DEDUPE_TTL_MS = 15 * 60_000;
export const MAX_ISSUE_LOGS_CHARS = 60_000;
export const MAX_ISSUE_PLAYBACK_CHARS = 12_000;

export interface IssueDeviceInfo {
  model: string;
  manufacturer: string;
  brand: string;
  osName: string;
  osVersion: string;
  osBuildId: string;
  deviceType: string;
  totalMemoryMb: number | null;
}

export interface IssueNetworkInfo {
  online: boolean;
  connected: boolean;
  reachable: boolean | null;
  type: string;
}

export interface IssueReportInput {
  kind: IssueKind;
  message: string;
  title?: string | null;
  tmdbId?: string | number | null;
  mediaType?: 'movie' | 'tv' | null;
  season?: number | null;
  episode?: number | null;
  sourceName?: string | null;
  requestedLanguage?: string | null;
  extras?: Record<string, string | number | boolean | null | undefined>;
  dedupeKey?: string;
  /** Overrides the snapshot captured by the service (used by tests). */
  playback?: string | null;
  playbackSummary?: string | null;
}

export interface IssueReportContext {
  uid: string;
  now: number;
  appVersion: string;
  versionCode: number | null;
  platform: string;
  platformVersion: string;
  device: IssueDeviceInfo;
  network: IssueNetworkInfo;
  logs: string;
}

/** Exact Firestore document written to `issueReports/{reportId}`. */
export interface IssueReportDoc {
  uid: string;
  kind: IssueKind;
  message: string;
  title: string;
  tmdbId: string | null;
  mediaType: 'movie' | 'tv' | null;
  season: number | null;
  episode: number | null;
  sourceName: string | null;
  requestedLanguage: string | null;
  dedupeKey: string;
  createdAt: number;
  status: 'open';
  appVersion: string;
  versionCode: number | null;
  platform: string;
  platformVersion: string;
  device: IssueDeviceInfo;
  network: IssueNetworkInfo;
  playback: string;
  playbackSummary: string;
  logs: string;
  extras: Record<string, string>;
}

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;

const cleanText = (value: unknown, maxLength: number): string => {
  if (value == null) return '';
  return String(value).replace(CONTROL_CHARS, ' ').trim().slice(0, maxLength);
};

const cleanNullable = (value: unknown, maxLength: number): string | null => {
  const cleaned = cleanText(value, maxLength);
  return cleaned.length > 0 ? cleaned : null;
};

const nonNegativeInt = (value: unknown): number | null => {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
};

const positiveInt = (value: unknown): number | null => {
  const n = nonNegativeInt(value);
  return n != null && n > 0 ? n : null;
};

const truncateTail = (raw: string, maxChars: number): string => {
  const withoutNulls = raw.replace(/\u0000/g, '');
  if (withoutNulls.length <= maxChars) return withoutNulls;
  const note = '[…earlier logs truncated…]\n';
  return note + withoutNulls.slice(withoutNulls.length - (maxChars - note.length));
};

const cleanExtras = (
  extras: IssueReportInput['extras'],
): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!extras) return out;
  for (const [rawKey, rawValue] of Object.entries(extras)) {
    if (Object.keys(out).length >= 16) break;
    if (rawValue == null) continue;
    const key = rawKey.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 40);
    if (!key) continue;
    out[key] = cleanText(rawValue, 240);
  }
  return out;
};

export const deriveIssueDedupeKey = (input: IssueReportInput): string =>
  cleanText(input.dedupeKey, 160) ||
  cleanText(
    `${input.kind}:${input.tmdbId ?? input.title ?? 'unknown'}:${input.mediaType ?? ''}:${input.season ?? ''}:${input.episode ?? ''}:${input.requestedLanguage ?? ''}`,
    160,
  );

export const buildIssueReportDoc = (
  input: IssueReportInput,
  context: IssueReportContext,
): IssueReportDoc => {
  const dedupeKey = deriveIssueDedupeKey(input);
  const mediaType =
    input.mediaType === 'movie' || input.mediaType === 'tv'
      ? input.mediaType
      : null;
  return {
    uid: cleanText(context.uid, 128),
    kind: ISSUE_KINDS.includes(input.kind) ? input.kind : 'no_video',
    message: cleanText(input.message, 400) || 'Playback issue',
    title: cleanText(input.title, 200),
    tmdbId: cleanNullable(input.tmdbId, 32),
    mediaType,
    season: nonNegativeInt(input.season),
    episode: nonNegativeInt(input.episode),
    sourceName: cleanNullable(input.sourceName, 120),
    requestedLanguage: cleanNullable(input.requestedLanguage, 40),
    dedupeKey,
    createdAt: Math.max(0, Math.floor(context.now)),
    status: 'open',
    appVersion: cleanText(context.appVersion, 40),
    versionCode: positiveInt(context.versionCode),
    platform: cleanText(context.platform, 16),
    platformVersion: cleanText(context.platformVersion, 32),
    device: {
      model: cleanText(context.device.model, 80),
      manufacturer: cleanText(context.device.manufacturer, 60),
      brand: cleanText(context.device.brand, 60),
      osName: cleanText(context.device.osName, 24),
      osVersion: cleanText(context.device.osVersion, 24),
      osBuildId: cleanText(context.device.osBuildId, 80),
      deviceType: cleanText(context.device.deviceType, 24),
      totalMemoryMb: positiveInt(context.device.totalMemoryMb),
    },
    network: {
      online: Boolean(context.network.online),
      connected: Boolean(context.network.connected),
      reachable:
        context.network.reachable == null
          ? null
          : Boolean(context.network.reachable),
      type: cleanText(context.network.type, 24) || 'UNKNOWN',
    },
    playback: truncateTail(input.playback ?? '', MAX_ISSUE_PLAYBACK_CHARS),
    playbackSummary: cleanText(input.playbackSummary, 600),
    logs: truncateTail(context.logs ?? '', MAX_ISSUE_LOGS_CHARS),
    extras: cleanExtras(input.extras),
  };
};

/**
 * Window-based dedupe so one broken title cannot spam the admin console every
 * time the user retries playback, while a genuinely new failure later is still
 * reported.
 */
export class IssueReportDedupe {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly ttlMs: number = ISSUE_DEDUPE_TTL_MS,
  ) {}

  shouldReport(key: string): boolean {
    if (!key) return false;
    const now = this.now();
    const previous = this.seen.get(key);
    if (previous != null && now - previous < this.ttlMs) return false;
    this.seen.set(key, now);
    if (this.seen.size > 200) {
      for (const [k, at] of this.seen) {
        if (now - at >= this.ttlMs) this.seen.delete(k);
      }
    }
    return true;
  }

  reset(): void {
    this.seen.clear();
  }
}
