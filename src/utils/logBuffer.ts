/**
 * In-memory ring buffer of recent app logs for automatic issue reports.
 *
 * Installed once at startup. Every console call still goes to the original
 * console (logcat / Metro) and is also kept, with a timestamp and level, so a
 * playback failure report can carry the same lines a developer would read in
 * `adb logcat -s ReactNativeJS`. Credentials that occasionally pass through
 * free-form log text are masked before buffering.
 *
 * Bounded on purpose: the buffer lives in JS memory for the whole app lifetime
 * and a report document must stay far under Firestore's 1 MiB limit.
 */

export type CapturedLogLevel = 'debug' | 'log' | 'info' | 'warn' | 'error';

interface CapturedLogEntry {
  at: number;
  level: CapturedLogLevel;
  message: string;
}

const MAX_ENTRIES = 600;
const MAX_MESSAGE_CHARS = 2_000;

const entries: CapturedLogEntry[] = [];
let installed = false;

const SECRET_RULES: ReadonlyArray<[RegExp, string]> = [
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [hidden]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[jwt]'],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, '[api-key]'],
  [
    /\b(access_token|refresh_token|id_token|token|api_key|apikey|api-key|password|secret|authorization|signature|sig|auth|key)=([^&\s"']+)/gi,
    '$1=[hidden]',
  ],
];

export const sanitizeLogText = (raw: string): string => {
  let out = raw;
  for (const [pattern, replacement] of SECRET_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
};

const stringifyArg = (arg: unknown): string => {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) {
    return `${arg.name}: ${arg.message}${arg.stack ? `\n${arg.stack}` : ''}`;
  }
  if (
    typeof arg === 'number' ||
    typeof arg === 'boolean' ||
    typeof arg === 'bigint'
  ) {
    return String(arg);
  }
  if (arg == null) return String(arg);
  if (typeof arg === 'function') {
    return `[Function ${arg.name || 'anonymous'}]`;
  }
  try {
    const seen = new WeakSet<object>();
    return JSON.stringify(arg, (_key, value) => {
      if (typeof value === 'bigint') return value.toString();
      if (value && typeof value === 'object') {
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
      }
      return value;
    });
  } catch {
    return Object.prototype.toString.call(arg);
  }
};

const append = (level: CapturedLogLevel, args: unknown[]): void => {
  const message = sanitizeLogText(args.map(stringifyArg).join(' ')).slice(
    0,
    MAX_MESSAGE_CHARS,
  );
  entries.push({ at: Date.now(), level, message });
  if (entries.length > MAX_ENTRIES) {
    entries.splice(0, entries.length - MAX_ENTRIES);
  }
};

/** Patch console methods once; safe to call from multiple entry points. */
export const installLogCapture = (): void => {
  if (installed) return;
  installed = true;
  const target = console as unknown as Record<
    CapturedLogLevel,
    (...args: unknown[]) => void
  >;
  const levels: CapturedLogLevel[] = ['log', 'info', 'warn', 'error', 'debug'];
  for (const level of levels) {
    const original = target[level];
    if (typeof original !== 'function') continue;
    try {
      target[level] = (...args: unknown[]) => {
        try {
          append(level, args);
        } catch {
          // Capturing logs must never break logging.
        }
        return original.apply(console, args);
      };
    } catch {
      // A frozen/read-only console simply leaves this level uncaptured.
    }
  }
};

/** Oldest → newest lines that fit within [maxChars], capped at [maxEntries]. */
export const getCapturedLogs = (
  maxChars = 60_000,
  maxEntries = 400,
): string => {
  const lines: string[] = [];
  let total = 0;
  for (
    let i = entries.length - 1;
    i >= 0 && lines.length < maxEntries;
    i -= 1
  ) {
    const entry = entries[i];
    const line = `${new Date(entry.at).toISOString()} ${entry.level
      .toUpperCase()
      .padEnd(5)} ${entry.message}`;
    const cost = line.length + 1;
    if (total + cost > maxChars) break;
    lines.push(line);
    total += cost;
  }
  lines.reverse();
  return lines.join('\n');
};

/** Test-only: empties the buffer. */
export const __resetLogBufferForTests = (): void => {
  entries.length = 0;
};
