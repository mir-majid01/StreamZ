/**
 * Secret-free playback lifecycle telemetry.
 *
 * One session is started when the Player screen mounts and ended on unmount.
 * Marks are first-occurrence timestamps relative to session start; counters
 * cover failovers, post-start rebuffers, and sanitized error codes. Lines are
 * plain `[playback]` console logs so release builds (read via `adb logcat -s
 * ReactNativeJS`) carry the same numbers as development.
 *
 * Never pass URLs, headers, tokens, or raw error messages into this module.
 * Details are sanitized defensively anyway, but call sites keep to codes.
 */

export type PlaybackMark =
  | 'screen_mount'
  | 'config_ready'
  | 'listing_start'
  | 'listing_done'
  | 'first_candidate'
  | 'ranking_done'
  | 'resolution_start'
  | 'resolution_done'
  | 'probe_done'
  | 'player_mount'
  | 'manifest'
  | 'native_load_start'
  | 'native_load'
  | 'ready'
  | 'first_frame'
  | 'first_progress'
  | 'ended';

export interface PlaybackTelemetryMeta {
  mode?: 'stream' | 'direct' | 'offline' | 'party';
  mediaType?: 'movie' | 'tv';
}

export interface PlaybackTelemetrySnapshot {
  id: string;
  startedAt: number;
  now: number;
  marks: Partial<Record<PlaybackMark, number>>;
  failovers: number;
  rebuffers: number;
  rebufferTotalMs: number;
  errorCount: number;
  errorCodes: string[];
  /**
   * How many times a player was mounted for this session (1 = the first
   * mount). `player_mount` is a first-occurrence mark, so a remount storm —
   * the player being torn down and rebuilt repeatedly on one target — was
   * invisible in the summary. Audit finding F1.
   */
  playerMounts: number;
  endedReason: string | null;
}

export interface PlaybackTelemetryOptions {
  now?: () => number;
  log?: (line: string) => void;
  idFactory?: () => string;
}

const ERROR_CODE_LIMIT = 5;
const ERROR_CODE_MAX_LENGTH = 48;

/** Strip URL-like strings and credential query values from free-form text. */
export const sanitizePlaybackDetail = (
  raw: string,
  maxLength = 48,
): string => {
  const cleaned = raw
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]')
    .replace(
      /\b(key|token|sig|signature|auth|authorization|password|secret)=[^&\s]+/gi,
      '$1=[hidden]',
    )
    .replace(/[^\x20-\x7e]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'unknown').slice(0, maxLength);
};

/**
 * Turn a native/JS playback error into a short, safe code. Prefers structured
 * codes (e.g. RNV's Android `errorCode`) and never emits a raw URL or body.
 */
export const describePlaybackError = (error: unknown): string => {
  if (error == null) return 'unknown';
  if (typeof error === 'string') return sanitizePlaybackDetail(error);
  if (typeof error !== 'object') return 'unknown';
  const outer = error as Record<string, unknown>;
  const nested =
    outer.error && typeof outer.error === 'object'
      ? (outer.error as Record<string, unknown>)
      : null;
  for (const key of [
    'errorCode',
    'errorException',
    'code',
    'errorString',
    'localizedDescription',
    'message',
    'name',
  ]) {
    const value = nested?.[key] ?? outer[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return sanitizePlaybackDetail(`${key}:${value}`, ERROR_CODE_MAX_LENGTH);
    }
    if (typeof value === 'string' && value.trim()) {
      return sanitizePlaybackDetail(
        `${key}:${value}`,
        ERROR_CODE_MAX_LENGTH,
      );
    }
  }
  return 'unknown';
};

const markRelative = (
  snapshot: PlaybackTelemetrySnapshot,
  name: PlaybackMark,
): number | null => {
  const at = snapshot.marks[name];
  return at == null ? null : Math.max(0, at - snapshot.startedAt);
};

const span = (
  snapshot: PlaybackTelemetrySnapshot,
  from: PlaybackMark,
  to: PlaybackMark,
): number | null => {
  const start = snapshot.marks[from];
  const end = snapshot.marks[to];
  if (start == null || end == null) return null;
  return Math.max(0, end - start);
};

const valueOrDash = (value: number | null): string =>
  value == null ? '-' : `${Math.round(value)}`;

/**
 * One-line, logcat-friendly summary. Missing marks render as `-`; unobserved
 * stages are never invented as zero.
 */
export const formatPlaybackSummary = (
  snapshot: PlaybackTelemetrySnapshot,
): string => {
  const stage = snapshot.marks.first_progress != null
    ? 'playing'
    : snapshot.marks.ready != null
      ? 'ready'
      : snapshot.marks.native_load != null
        ? 'loaded'
        : 'preparing';
  const lastError =
    snapshot.errorCodes.length > 0
      ? snapshot.errorCodes[snapshot.errorCodes.length - 1]
      : null;
  return [
    `id=${snapshot.id}`,
    `stage=${stage}`,
    `total_ms=${Math.max(0, snapshot.now - snapshot.startedAt)}`,
    `config=${valueOrDash(markRelative(snapshot, 'config_ready'))}`,
    `listing=${valueOrDash(span(snapshot, 'listing_start', 'listing_done'))}`,
    `first_candidate=${valueOrDash(markRelative(snapshot, 'first_candidate'))}`,
    `ranking=${valueOrDash(span(snapshot, 'listing_done', 'ranking_done'))}`,
    `resolution=${valueOrDash(span(snapshot, 'resolution_start', 'resolution_done'))}`,
    `probe=${valueOrDash(markRelative(snapshot, 'probe_done'))}`,
    `player_mount=${valueOrDash(markRelative(snapshot, 'player_mount'))}`,
    `mounts=${snapshot.playerMounts}`,
    `resolution_done=${valueOrDash(markRelative(snapshot, 'resolution_done'))}`,
    `resolution_to_mount=${valueOrDash(
      span(snapshot, 'resolution_done', 'player_mount'),
    )}`,
    `manifest=${valueOrDash(markRelative(snapshot, 'manifest'))}`,
    `native_load=${valueOrDash(markRelative(snapshot, 'native_load'))}`,
    `ready=${valueOrDash(markRelative(snapshot, 'ready'))}`,
    `first_frame=${valueOrDash(markRelative(snapshot, 'first_frame'))}`,
    `first_progress=${valueOrDash(markRelative(snapshot, 'first_progress'))}`,
    `failovers=${snapshot.failovers}`,
    `rebuffers=${snapshot.rebuffers}`,
    `rebuffer_ms=${Math.round(snapshot.rebufferTotalMs)}`,
    `errors=${snapshot.errorCount}`,
    lastError ? `last_error=${lastError}` : null,
    snapshot.endedReason ? `ended=${sanitizePlaybackDetail(snapshot.endedReason, 16)}` : null,
  ]
    .filter(Boolean)
    .join(' ');
};

interface ActivePlaybackSession {
  id: string;
  startedAt: number;
  marks: Partial<Record<PlaybackMark, number>>;
  failovers: number;
  rebuffers: number;
  rebufferStartedAt: number | null;
  rebufferTotalMs: number;
  errorCount: number;
  errorCodes: string[];
  playerMounts: number;
  endedReason: string | null;
}

export class PlaybackTelemetry {
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly makeId: () => string;
  private active: ActivePlaybackSession | null = null;

  constructor(options: PlaybackTelemetryOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.log =
      options.log ??
      ((line) => {
        // eslint-disable-next-line no-console
        console.log(line);
      });
    this.makeId =
      options.idFactory ??
      (() =>
        `pb_${Date.now().toString(36)}_${Math.random()
          .toString(36)
          .slice(2, 8)}`);
  }

  start(meta: PlaybackTelemetryMeta = {}): string {
    const startedAt = this.now();
    const id = this.makeId();
    this.active = {
      id,
      startedAt,
      marks: {},
      failovers: 0,
      rebuffers: 0,
      rebufferStartedAt: null,
      rebufferTotalMs: 0,
      errorCount: 0,
      errorCodes: [],
      playerMounts: 0,
      endedReason: null,
    };
    this.log(
      `[playback] session_start ${this.metaLine(meta)}`,
    );
    return id;
  }

  private metaLine(meta: PlaybackTelemetryMeta): string {
    const session = this.active;
    const parts = [
      `id=${session?.id ?? 'none'}`,
      meta.mode ? `mode=${sanitizePlaybackDetail(meta.mode, 16)}` : null,
      meta.mediaType
        ? `type=${sanitizePlaybackDetail(meta.mediaType, 16)}`
        : null,
    ].filter(Boolean);
    return parts.join(' ');
  }

  mark(name: PlaybackMark): void {
    const session = this.active;
    if (!session || session.marks[name] != null) return;
    const at = this.now();
    session.marks[name] = at;
    this.log(
      `[playback] id=${session.id} mark=${name} +${Math.max(0, at - session.startedAt)}ms`,
    );
    if (name === 'first_frame' || name === 'first_progress') {
      this.log(`[playback] ${formatPlaybackSummary(this.snapshot())}`);
    }
  }

  /**
   * Count a player mount and mark the first one.
   *
   * `player_mount` stays a first-occurrence mark (it is what the startup
   * timeline measures), but every later mount is counted separately, so a
   * repeated remount of the same target is visible in the summary instead of
   * looking like a healthy single mount.
   */
  recordPlayerMount(): void {
    const session = this.active;
    if (!session) return;
    session.playerMounts += 1;
    const first = session.marks.player_mount == null;
    if (first) session.marks.player_mount = this.now();
    this.log(
      `[playback] id=${session.id} player_mount=${session.playerMounts} ` +
        `+${Math.max(0, this.now() - session.startedAt)}ms`,
    );
  }

  recordFailover(reason?: string): void {
    const session = this.active;
    if (!session) return;
    session.failovers += 1;
    this.log(
      `[playback] id=${session.id} failover=${session.failovers}` +
        (reason ? ` reason=${sanitizePlaybackDetail(reason, 32)}` : '') +
        ` +${Math.max(0, this.now() - session.startedAt)}ms`,
    );
  }

  recordError(error: unknown): void {
    const session = this.active;
    if (!session) return;
    session.errorCount += 1;
    const code = describePlaybackError(error);
    session.errorCodes.push(code);
    if (session.errorCodes.length > ERROR_CODE_LIMIT) {
      session.errorCodes.shift();
    }
    this.log(
      `[playback] id=${session.id} error=${session.errorCount} code=${code} +${Math.max(
        0,
        this.now() - session.startedAt,
      )}ms`,
    );
  }

  recordBufferState(isBuffering: boolean): void {
    const session = this.active;
    if (!session) return;
    const at = this.now();
    if (isBuffering) {
      // Startup buffering belongs to preparation, not to a mid-playback
      // rebuffer; only count once playback has actually advanced.
      if (session.marks.first_progress == null) return;
      if (session.rebufferStartedAt != null) return;
      session.rebufferStartedAt = at;
      session.rebuffers += 1;
      this.log(
        `[playback] id=${session.id} rebuffer_start=${session.rebuffers}`,
      );
      return;
    }
    if (session.rebufferStartedAt == null) return;
    const duration = Math.max(0, at - session.rebufferStartedAt);
    session.rebufferStartedAt = null;
    session.rebufferTotalMs += duration;
    this.log(`[playback] id=${session.id} rebuffer_end=${Math.round(duration)}ms`);
  }

  /** Current session snapshot, or null before a session starts (never throws). */
  peek(): PlaybackTelemetrySnapshot | null {
    if (!this.active) return null;
    return this.snapshot();
  }

  snapshot(): PlaybackTelemetrySnapshot {
    const session = this.active;
    if (!session) {
      throw new Error('No active playback session');
    }
    const now = this.now();
    const ongoing = session.rebufferStartedAt != null
      ? Math.max(0, now - session.rebufferStartedAt)
      : 0;
    return {
      id: session.id,
      startedAt: session.startedAt,
      now,
      marks: { ...session.marks },
      failovers: session.failovers,
      rebuffers: session.rebuffers,
      rebufferTotalMs: session.rebufferTotalMs + ongoing,
      errorCount: session.errorCount,
      errorCodes: [...session.errorCodes],
      playerMounts: session.playerMounts,
      endedReason: session.endedReason,
    };
  }

  end(reason = 'unmount'): PlaybackTelemetrySnapshot | null {
    const session = this.active;
    if (!session) return null;
    // Close an in-flight rebuffer so its duration is counted before summary.
    if (session.rebufferStartedAt != null) {
      const at = this.now();
      session.rebufferTotalMs += Math.max(0, at - session.rebufferStartedAt);
      session.rebufferStartedAt = null;
    }
    session.endedReason = reason;
    session.marks.ended = this.now();
    const snapshot = this.snapshot();
    this.log(`[playback] ${formatPlaybackSummary(snapshot)}`);
    this.active = null;
    return snapshot;
  }
}

export const playbackTelemetry = new PlaybackTelemetry();
export const startPlaybackSession = (meta?: PlaybackTelemetryMeta): string =>
  playbackTelemetry.start(meta);
export const markPlayback = (name: PlaybackMark): void =>
  playbackTelemetry.mark(name);
export const recordPlaybackFailover = (reason?: string): void =>
  playbackTelemetry.recordFailover(reason);
export const recordPlaybackError = (error: unknown): void =>
  playbackTelemetry.recordError(error);
export const recordPlaybackBufferState = (isBuffering: boolean): void =>
  playbackTelemetry.recordBufferState(isBuffering);
export const recordPlayerMount = (): void =>
  playbackTelemetry.recordPlayerMount();
export const peekPlaybackSnapshot = (): PlaybackTelemetrySnapshot | null =>
  playbackTelemetry.peek();
export const endPlaybackSession = (
  reason?: string,
): PlaybackTelemetrySnapshot | null => playbackTelemetry.end(reason);
