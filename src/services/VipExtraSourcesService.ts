import AsyncStorage from '@react-native-async-storage/async-storage';
import { hmac } from '@noble/hashes/hmac.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { fetchVipCatalogConfig } from '@/src/firebase/vip/api';

/**
 * Extra VIP Vault sources: public Telegram channel videos and Terabox share files.
 * Both are resolved inside the app to direct media URLs so playback never bounces
 * the user into a browser or an ad-supported download page.
 */

export interface VipExtraItem {
  id: string;
  source: 'telegram' | 'terabox';
  title: string;
  thumbUrl?: string;
  description?: string;
  durationLabel?: string;
  views?: number;
  category?: string;
  streamUrl?: string;
  headers?: Record<string, string>;
  pageUrl?: string;
  channel?: string;
  postId?: string;
  publishedAt?: string;
  surl?: string;
  fsId?: string;
  filePath?: string;
  sizeBytes?: number;
}

export interface VipResolvedExtraStreams {
  bestPlaybackUrl: string;
  mp4Qualities: Array<{ label: string; url: string; height: number }>;
  hlsUrl: string | null;
  headers: Record<string, string>;
}

export type VipSourceOrigin = 'builtin' | 'admin' | 'stored' | 'unknown';

export type VipConfigState =
  | 'ok'
  | 'doc-missing'
  | 'permission-denied'
  | 'timeout'
  | 'firebase-off'
  | 'error';

export interface VipConfigSourceCounts {
  /** Entries present in the admin config list before validation. */
  raw: number;
  /** Entries that parsed as a usable channel / share link. */
  valid: number;
  /** raw - valid (bad format, non-string, duplicates dropped upstream). */
  invalid: number;
}

export interface VipConfigDiagnostics {
  state: VipConfigState;
  telegram: VipConfigSourceCounts;
  terabox: VipConfigSourceCounts;
  storedTelegram: number;
  storedTerabox: number;
}

export type TelegramErrorClass =
  | 'ok'
  | 'restricted-or-join-page'
  | 'no-posts'
  | 'posts-no-inline-video'
  | 'http'
  | 'timeout'
  | 'network';

export interface TelegramSourceDiagnostic {
  kind: 'telegram';
  channel: string;
  origin: VipSourceOrigin;
  httpStatus: number | null;
  /** Host only (no path/query) of the final URL after redirects. */
  finalHost: string | null;
  postCount: number;
  /** <video> tags seen in the preview markup. */
  videoCount: number;
  /** Document attachments that look like videos but have no inline player. */
  documentVideoCount: number;
  parsedCount: number;
  errorClass: TelegramErrorClass;
  ms: number;
}

export type TeraboxErrorClass =
  | 'ok'
  | 'folder-only'
  | 'private-expired'
  | 'captcha'
  | 'http'
  | 'timeout'
  | 'network'
  | 'no-videos'
  | `errno-${number}`;

export interface TeraboxAttemptDiagnostic {
  host: string;
  via: 'share-page' | 'shorturlinfo';
  status: number | null;
  errno: number | null;
  errorClass: TeraboxErrorClass | 'unparseable';
  ms: number;
}

export interface TeraboxSourceDiagnostic {
  kind: 'terabox';
  /** Masked share code, e.g. "LN…yQ" — never the full code or URL. */
  maskedSurl: string;
  origin: VipSourceOrigin;
  attempts: TeraboxAttemptDiagnostic[];
  rowCount: number;
  folderCount: number;
  videoCount: number;
  droppedCount: number;
  parsedCount: number;
  errorClass: TeraboxErrorClass;
  budgetExhausted: boolean;
  ms: number;
}

export type VipSourceDiagnostic = TelegramSourceDiagnostic | TeraboxSourceDiagnostic;

export interface VipExtraDiagnostics {
  kind: 'telegram' | 'terabox';
  config: VipConfigDiagnostics | null;
  sources: VipSourceDiagnostic[];
  /** One-line human summary for the tab header / empty state. */
  summary: string;
}

export interface VipExtraFeedResult {
  items: VipExtraItem[];
  errors: string[];
  diagnostics: VipExtraDiagnostics;
}

export interface VipFeedLoadOptions {
  config?: VipConfigDiagnostics | null;
  /** Origin per channel name (telegram) or surl (terabox). */
  origins?: Record<string, VipSourceOrigin>;
  /** Terabox only: total per-link budget across all attempts. */
  budgetMs?: number;
}

export interface TeraboxLinkInfo {
  url: string;
  surl: string;
}

const TELEGRAM_CHANNELS_STORAGE_KEY = 'streamz.vipTelegramChannels.v1';
const TERABOX_LINKS_STORAGE_KEY = 'streamz.vipTeraboxLinks.v1';

const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

const TERABOX_API_HEADERS: Record<string, string> = {
  'User-Agent': 'LogStatistic',
  Accept: 'application/json',
  Referer: 'https://www.terabox.app/',
};

const TERABOX_STREAM_HEADERS: Record<string, string> = {
  'User-Agent': 'LogStatistic',
  Referer: 'https://www.terabox.com/',
};

const TELEGRAM_STREAM_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_UA,
  Referer: 'https://t.me/',
};

const TERABOX_HOSTS = [
  'https://www.terabox.com',
  'https://www.1024terabox.com',
  'https://www.terabox.app',
  'https://www.1024tera.com',
];

// Terabox's web share player signs its HLS request with HMAC-SHA1 over
// clienttype + channel + browser id + timestamp. The browser id can be freshly generated:
// the streaming endpoint only verifies the signature, so no login or share cookie is needed.
const TERABOX_STREAM_HOST = 'https://www.terabox.com';
const TERABOX_STREAM_KEY = 'iuuPc64E4Fhn0rTXEzrnbLph0o5qyEEa';
const TERABOX_STREAM_CLIENT_TYPE = '5';
const TERABOX_STREAM_CHANNEL = 'dubox';
const TERABOX_STREAM_TYPE = 'M3U8_FLV_264_480';
const TERABOX_BROWSER_ID_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const TERABOX_LINK_DOMAINS = [
  'terabox.com',
  '1024terabox.com',
  'terabox.app',
  '1024tera.com',
  'teraboxshare.com',
  'teraboxlink.com',
  'terasharelink.com',
  'terasharefile.com',
  'terafileshare.com',
  '4funbox.com',
];

const VIDEO_EXTENSION_RE = /\.(mp4|mkv|mov|webm|m4v|avi|flv|ts|3gp)(\?|$)/i;
const IMAGE_EXTENSION_RE = /\.(jpe?g|png|webp|gif|bmp|svg)(\?|$)/i;

const safeHttpsUrl = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return /^https:\/\//i.test(trimmed) ? trimmed : null;
};

const decodeHtmlEntities = (input: string): string =>
  input
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');

const htmlToPlainText = (html: string): string =>
  decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const formatCompactCount = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined;
  const match = raw.trim().match(/^([\d.]+)\s*([KMB])?/i);
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return undefined;
  const unit = (match[2] ?? '').toUpperCase();
  const factor = unit === 'K' ? 1_000 : unit === 'M' ? 1_000_000 : unit === 'B' ? 1_000_000_000 : 1;
  return Math.round(value * factor);
};

const formatBytesCompact = (bytes: number): string | undefined => {
  if (!Number.isFinite(bytes) || bytes <= 0) return undefined;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
};

/**
 * Fetch + body read under one abort deadline. The old Promise.race timeout
 * left the underlying request running and the body read unbounded.
 */
export interface VipFetchTimeoutError extends Error {
  vipTimeout: true;
}

const isVipTimeoutError = (err: unknown): boolean =>
  Boolean(err && typeof err === 'object' && (err as { vipTimeout?: unknown }).vipTimeout);

const hostOfUrl = (raw: string | undefined | null): string | null => {
  if (!raw) return null;
  try {
    return new URL(raw).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
};

const fetchTextWithTimeout = async (
  url: string,
  init: RequestInit,
  ms: number,
  message: string,
): Promise<{ ok: boolean; status: number; text: string; finalUrl: string }> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    // Read the body even on HTTP errors: Terabox captcha / verification
    // pages arrive as HTML bodies that diagnostics need to classify.
    const text = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, text, finalUrl: res.url ?? '' };
  } catch (err) {
    if (controller.signal.aborted) {
      const timeout = new Error(message) as VipFetchTimeoutError;
      timeout.vipTimeout = true;
      throw timeout;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
};

// ---------------------------------------------------------------------------
// Telegram public channels
// ---------------------------------------------------------------------------

export function normalizeTelegramChannel(input: string): string | null {
  let text = input.trim();
  if (!text) return null;
  text = text.replace(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\//i, '');
  text = text.replace(/^\/+/, '');
  text = text.replace(/^s\//i, '');
  const username = text.split(/[/?#]/)[0].replace(/^@/, '').trim();
  if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(username)) return null;
  return username;
}

/**
 * Extracts video posts from Telegram's public channel preview page (`t.me/s/<channel>`).
 * Exported separately so the parser can be tested against stored page markup.
 */
export interface TelegramPreviewStats {
  postCount: number;
  videoCount: number;
  documentVideoCount: number;
  parsedCount: number;
  restrictedOrJoin: boolean;
}

/**
 * Markers of Telegram's join / restricted placeholder instead of a post
 * list: the tg://join deep link, the "Join Channel" / "View in Telegram"
 * action buttons, and the sensitive-content notice. Only meaningful when
 * the page carries no posts at all.
 */
const TELEGRAM_RESTRICTED_RE =
  /tg:\/\/join|join channel|view in telegram|sensitive content|can(?:'|’)t be displayed|cannot be displayed|channel is private|this channel is unavailable/i;

export function classifyTelegramPreview(
  stats: Pick<TelegramPreviewStats, 'postCount' | 'parsedCount' | 'restrictedOrJoin'>,
): TelegramErrorClass {
  if (stats.parsedCount > 0) return 'ok';
  if (stats.postCount === 0) {
    return stats.restrictedOrJoin ? 'restricted-or-join-page' : 'no-posts';
  }
  return 'posts-no-inline-video';
}

export function parseTelegramChannelHtmlWithStats(
  html: string,
  channelInput: string,
): { items: VipExtraItem[]; stats: TelegramPreviewStats } {
  const channel = normalizeTelegramChannel(channelInput) ?? channelInput.replace(/^@/, '');
  const postMarkers: Array<{ post: string; index: number }> = [];
  const markerRe = /data-post="([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = markerRe.exec(html)) !== null) {
    postMarkers.push({ post: match[1], index: match.index });
  }

  const items: VipExtraItem[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < postMarkers.length; i += 1) {
    const marker = postMarkers[i];
    const block = html.slice(
      marker.index,
      i + 1 < postMarkers.length ? postMarkers[i + 1].index : html.length,
    );

    // Inline player shapes seen in preview markup: <video src>, nested
    // <source src>, and lazy data-src variants of both. https-only below.
    const videoSrcMatch =
      block.match(/<video[^>]*\b(?:src|data-src)=["']([^"']+)["']/i) ??
      block.match(/<(?:video|source)[^>]*\b(?:src|data-src)=["']([^"']+)["']/i);
    const rawVideoSrc = videoSrcMatch?.[1];
    if (!rawVideoSrc) continue;
    const streamUrl = safeHttpsUrl(decodeHtmlEntities(rawVideoSrc));
    if (!streamUrl) continue;

    const posterMatch =
      block.match(/<video[^>]*\bposter="([^"]+)"/i) ??
      block.match(
        /tgme_widget_message_video_thumb[^>]*style="[^"]*background-image\s*:\s*url\((['"]?)([^'")]+)\1\)/i,
      );
    const posterRaw = posterMatch
      ? posterMatch[2] && posterMatch[2].startsWith('http')
        ? posterMatch[2]
        : posterMatch[1]
      : undefined;
    const thumbUrl = safeHttpsUrl(decodeHtmlEntities(posterRaw ?? '')) ?? undefined;

    const extractBalancedCaption = (html: string): string => {
      const startMatch = /<div[^>]*class="[^"]*tgme_widget_message_text[^"]*"[^>]*>/i.exec(html);
      if (!startMatch) return '';
      const contentStart = startMatch.index + startMatch[0].length;
      let depth = 1;
      const tagRe = /<\/?div\b[^>]*>/gi;
      tagRe.lastIndex = contentStart;
      let m: RegExpExecArray | null;
      while ((m = tagRe.exec(html)) !== null) {
        if (/^<\//i.test(m[0])) depth -= 1;
        else if (!/\/>$/.test(m[0])) depth += 1;
        if (depth === 0) {
          return htmlToPlainText(html.slice(contentStart, m.index));
        }
      }
      return htmlToPlainText(html.slice(contentStart, contentStart + 1200));
    };
    const caption = extractBalancedCaption(block);

    // Telegram's current markup uses <time class="message_video_duration">;
    // older widgets used a span with tgme_widget_message_video_duration.
    const durationMatch =
      block.match(
        /<[^>]*class="[^"]*(?:message_video_duration|tgme_widget_message_video_duration)[^"]*"[^>]*>\s*([^<]+?)\s*</i,
      ) ?? block.match(/class="[^"]*tgme_widget_message_video_duration[^"]*"[^>]*>\s*([^<]+?)\s*</i);
    const durationLabel = durationMatch?.[1]?.trim() || undefined;

    const viewsMatch = block.match(
      /class="[^"]*tgme_widget_message_views[^"]*"[^>]*>\s*([^<]+?)\s*</i,
    );
    const views = formatCompactCount(viewsMatch?.[1]);

    const timeMatch = block.match(/<time[^>]*datetime="([^"]+)"/i);
    const publishedAt = timeMatch?.[1] ? decodeHtmlEntities(timeMatch[1]) : undefined;

    const post = marker.post.trim();
    const postId = post.split('/').slice(-1)[0] ?? post;
    const id = `tg:${post}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const cleanedLines = caption
      .split('\n')
      .map((line) =>
        line
          .replace(/https?:\/\/\S+/gi, '')
          .replace(/@[a-z0-9_]+/gi, '')
          .replace(/(?:^|\s)#[a-z0-9_]+/gi, '')
          .replace(/\b(?:join|subscribe|follow|share|mirror|backup)\s*(?:us|now|here|channel)?\b[:!-]*/gi, '')
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .filter((line) => line.length >= 3);
    const title =
      cleanedLines[0]?.slice(0, 120) ||
      (caption.trim().length > 0 ? caption.trim().slice(0, 120) : '') ||
      `${channel} · Clip #${postId}`;

    items.push({
      id,
      source: 'telegram',
      title,
      thumbUrl,
      description: caption || undefined,
      durationLabel,
      views,
      category: 'Telegram',
      streamUrl,
      headers: TELEGRAM_STREAM_HEADERS,
      pageUrl: `https://t.me/${post}`,
      channel,
      postId,
      publishedAt,
    });
  }

  // Document attachments (tgme_widget_message_document) carrying a video
  // file have no inline player in the preview — count them so an empty tab
  // can say "videos exist but need the Telegram app" instead of "no videos".
  let documentVideoCount = 0;
  for (let i = 0; i < postMarkers.length; i += 1) {
    const block = html.slice(
      postMarkers[i].index,
      i + 1 < postMarkers.length ? postMarkers[i + 1].index : html.length,
    );
    if (
      /tgme_widget_message_document/i.test(block) &&
      !/<video[\s>]/i.test(block) &&
      /(?:video\/|\.(?:mp4|mkv|mov|webm|m4v)\b)/i.test(block)
    ) {
      documentVideoCount += 1;
    }
  }

  // The preview page lists posts oldest -> newest; surface the newest first.
  const ordered = items.reverse();
  return {
    items: ordered,
    stats: {
      postCount: postMarkers.length,
      videoCount: (html.match(/<video[\s>]/gi) ?? []).length,
      documentVideoCount,
      parsedCount: ordered.length,
      restrictedOrJoin: postMarkers.length === 0 && TELEGRAM_RESTRICTED_RE.test(html),
    },
  };
}

export function parseTelegramChannelHtml(
  html: string,
  channelInput: string,
): VipExtraItem[] {
  return parseTelegramChannelHtmlWithStats(html, channelInput).items;
}

export async function fetchTelegramChannelWithDiagnostic(
  channelInput: string,
  origin: VipSourceOrigin = 'unknown',
): Promise<{ items: VipExtraItem[]; diagnostic: TelegramSourceDiagnostic }> {
  const started = Date.now();
  const channel = normalizeTelegramChannel(channelInput) ?? channelInput.replace(/^@/, '');
  const base: TelegramSourceDiagnostic = {
    kind: 'telegram',
    channel,
    origin,
    httpStatus: null,
    finalHost: null,
    postCount: 0,
    videoCount: 0,
    documentVideoCount: 0,
    parsedCount: 0,
    errorClass: 'network',
    ms: 0,
  };
  const finish = (
    items: VipExtraItem[],
    patch: Partial<TelegramSourceDiagnostic>,
  ): { items: VipExtraItem[]; diagnostic: TelegramSourceDiagnostic } => ({
    items,
    diagnostic: { ...base, ...patch, ms: Date.now() - started },
  });

  if (!normalizeTelegramChannel(channelInput)) {
    return finish([], { errorClass: 'network' });
  }
  try {
    const res = await fetchTextWithTimeout(
      `https://t.me/s/${encodeURIComponent(channel)}`,
      {
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml',
        },
      },
      15_000,
      'Telegram channel request timed out.',
    );
    const finalHost = hostOfUrl(res.finalUrl) ?? 't.me';
    if (!res.ok) {
      return finish([], { httpStatus: res.status, finalHost, errorClass: 'http' });
    }
    const { items, stats } = parseTelegramChannelHtmlWithStats(res.text, channel);
    return finish(items, {
      httpStatus: res.status,
      finalHost,
      postCount: stats.postCount,
      videoCount: stats.videoCount,
      documentVideoCount: stats.documentVideoCount,
      parsedCount: stats.parsedCount,
      errorClass: classifyTelegramPreview(stats),
    });
  } catch (err) {
    return finish([], {
      errorClass: isVipTimeoutError(err) ? 'timeout' : 'network',
    });
  }
}

export async function fetchTelegramChannelVideos(
  channelInput: string,
): Promise<VipExtraItem[]> {
  if (!normalizeTelegramChannel(channelInput)) {
    throw new Error('Enter a public channel like @channelname or t.me/channelname.');
  }
  const { items, diagnostic } = await fetchTelegramChannelWithDiagnostic(channelInput);
  if (diagnostic.errorClass === 'http') {
    throw new Error(`Telegram responded HTTP ${diagnostic.httpStatus}.`);
  }
  if (diagnostic.errorClass === 'timeout') {
    throw new Error('Telegram channel request timed out.');
  }
  if (diagnostic.errorClass === 'network') {
    throw new Error('Telegram channel request failed.');
  }
  return items;
}

const telegramDiagnosticErrorText = (d: TelegramSourceDiagnostic): string | null => {
  switch (d.errorClass) {
    case 'ok':
      return null;
    case 'restricted-or-join-page':
      return `@${d.channel}: preview is a restricted/join page — no playable video posts in the public preview (channel may be private, age-restricted, or app-only).`;
    case 'no-posts':
      return `@${d.channel}: preview returned no posts — no playable video posts in the public preview.`;
    case 'posts-no-inline-video':
      return `@${d.channel}: no playable video posts in the public preview (${d.postCount} posts, ${d.videoCount} inline videos${d.documentVideoCount > 0 ? `, ${d.documentVideoCount} video documents` : ''}; posts may be text/photo only, or videos need the Telegram app).`;
    case 'http':
      return `@${d.channel}: Telegram responded HTTP ${d.httpStatus}.`;
    case 'timeout':
      return `@${d.channel}: Telegram channel request timed out.`;
    case 'network':
      return `@${d.channel}: Telegram channel request failed.`;
  }
};

export async function loadTelegramFeed(
  channels: string[],
  opts: VipFeedLoadOptions = {},
): Promise<VipExtraFeedResult> {
  const unique: string[] = [];
  for (const raw of channels) {
    const channel = normalizeTelegramChannel(raw);
    if (channel && !unique.some((c) => c.toLowerCase() === channel.toLowerCase())) {
      unique.push(channel);
    }
  }
  const results = await Promise.all(
    unique.map((channel) =>
      fetchTelegramChannelWithDiagnostic(
        channel,
        opts.origins?.[channel] ?? opts.origins?.[channel.toLowerCase()] ?? 'unknown',
      ),
    ),
  );
  const errors: string[] = [];
  const all: VipExtraItem[] = [];
  for (const { items, diagnostic } of results) {
    const text = telegramDiagnosticErrorText(diagnostic);
    if (text) errors.push(text);
    all.push(...items);
  }

  const seen = new Set<string>();
  const deduped = all.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  deduped.sort((a, b) => {
    const ta = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const tb = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });
  const diagnostics: VipExtraDiagnostics = {
    kind: 'telegram',
    config: opts.config ?? null,
    sources: results.map((r) => r.diagnostic),
    summary: '',
  };
  diagnostics.summary = vipDiagnosticsSummaryLine(diagnostics, deduped.length);
  return { items: deduped, errors, diagnostics };
}

// ---------------------------------------------------------------------------
// Terabox share links
// ---------------------------------------------------------------------------

export function parseTeraboxLink(input: string): TeraboxLinkInfo | null {
  const raw = input.trim();
  if (!raw) return null;

  if (/^[A-Za-z0-9_-]{6,100}$/.test(raw)) {
    const surl = raw.startsWith('1') && raw.length > 8 ? raw.slice(1) : raw;
    return { url: `https://www.terabox.com/s/1${surl}`, surl };
  }

  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!/^https?:$/i.test(parsed.protocol)) return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (!TERABOX_LINK_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    return null;
  }

  let surl = '';
  const pathMatch = parsed.pathname.match(/\/s\/([A-Za-z0-9_-]+)/i);
  if (pathMatch?.[1]) {
    const code = pathMatch[1];
    surl = code.startsWith('1') && code.length > 8 ? code.slice(1) : code;
  } else {
    const querySurl = parsed.searchParams.get('surl') ?? parsed.searchParams.get('shorturl');
    if (querySurl) {
      const code = querySurl.trim();
      surl = code.startsWith('1') && code.length >= 16 ? code.slice(1) : code;
    }
  }
  if (!/^[A-Za-z0-9_-]{5,100}$/.test(surl)) return null;
  return { url: `https://www.terabox.com/s/1${surl}`, surl };
}

interface TeraboxShortInfo {
  host: string;
  raw: Record<string, unknown>;
  list: Array<Record<string, unknown>>;
}

const parseJsonObject = (text: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const extractBalancedJsonObject = (text: string, startAt: number): string | null => {
  const start = text.indexOf('{', startAt);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
};

/**
 * Terabox's public share page (the mobile `wap/share/filelist` view) embeds the
 * share metadata and file list in `window.__INITIAL_STATE__`. The JSON API has
 * started requiring browser verification on some hosts, while this page stays
 * readable and contains the same `shareid`/`uk`/`sign`/list values.
 */
export function parseTeraboxSharePageHtml(
  html: string,
): { shareId: string; uk: string; raw: Record<string, unknown>; list: Array<Record<string, unknown>> } | null {
  const marker = /window\.__INITIAL_STATE__\s*=\s*\{/.exec(html);
  let state: Record<string, unknown> | null = null;
  if (marker) {
    const jsonText = extractBalancedJsonObject(html, marker.index + marker[0].lastIndexOf('{'));
    const parsed = jsonText ? parseJsonObject(jsonText) : null;
    if (parsed) state = parsed;
  }
  if (!state) {
    // Some responses are pure state JSON (useful for cached/test fixtures).
    state = parseJsonObject(html.trim());
  }
  const share =
    state?.share && typeof state.share === 'object' && !Array.isArray(state.share)
      ? (state.share as Record<string, unknown>)
      : state;
  if (!share) return null;

  const shareInfo =
    share.shareInfo && typeof share.shareInfo === 'object' && !Array.isArray(share.shareInfo)
      ? (share.shareInfo as Record<string, unknown>)
      : null;
  const raw = shareInfo ?? share;
  const shareIdRaw = raw.shareid ?? share.shareid ?? state?.shareid;
  const ukRaw = raw.uk ?? share.uk ?? state?.uk;
  const shareId =
    typeof shareIdRaw === 'string' || typeof shareIdRaw === 'number' ? String(shareIdRaw).trim() : '';
  const uk = typeof ukRaw === 'string' || typeof ukRaw === 'number' ? String(ukRaw).trim() : '';
  if (!shareId || !uk) return null;

  const list: Array<Record<string, unknown>> = [];
  const fileList = share.fileList;
  if (Array.isArray(fileList)) {
    for (const row of fileList) {
      if (row && typeof row === 'object' && !Array.isArray(row)) {
        list.push(row as Record<string, unknown>);
      }
    }
  }
  if (list.length === 0) {
    const single = raw.fileInfo;
    if (single && typeof single === 'object' && !Array.isArray(single)) {
      list.push(single as Record<string, unknown>);
    }
  }
  if (list.length === 0) return null;
  return { shareId, uk, raw, list };
}

/** Total per-link budget across share-page + API attempts (was ~120s sequential worst case). */
export const TERABOX_TOTAL_BUDGET_MS = 20_000;
const TERABOX_ATTEMPT_TIMEOUT_MS = 12_000;

export function maskTeraboxSurl(surl: string): string {
  const clean = surl.trim();
  if (clean.length <= 4) return '••••';
  return `${clean.slice(0, 2)}…${clean.slice(-2)}`;
}

const TERABOX_CAPTCHA_RE = /captcha|verify you are human|security verification|滑动验证|验证码/i;
const TERABOX_PRIVATE_RE = /private|expired|not exist|deleted|invalid (?:share|link)|分享.*(?:失效|过期|不存在)/i;

export function classifyTeraboxErrno(
  errno: number,
  errmsg: string | undefined,
  bodyText?: string,
): TeraboxErrorClass {
  if (TERABOX_CAPTCHA_RE.test(`${errmsg ?? ''} ${bodyText ?? ''}`)) return 'captcha';
  if (errmsg && TERABOX_PRIVATE_RE.test(errmsg)) return 'private-expired';
  return `errno-${errno}`;
}

interface TeraboxAttemptContext {
  attempts: TeraboxAttemptDiagnostic[];
  deadline: number;
  budgetExhausted: boolean;
}

const newTeraboxContext = (budgetMs: number): TeraboxAttemptContext => ({
  attempts: [],
  deadline: Date.now() + Math.max(1_000, budgetMs),
  budgetExhausted: false,
});

/** Per-attempt timeout bounded by the remaining total budget; null = budget spent. */
const teraboxAttemptTimeout = (ctx: TeraboxAttemptContext): number | null => {
  const remaining = ctx.deadline - Date.now();
  if (remaining <= 250) {
    ctx.budgetExhausted = true;
    return null;
  }
  return Math.min(TERABOX_ATTEMPT_TIMEOUT_MS, remaining);
};

const pickTeraboxErrorClass = (
  attempts: TeraboxAttemptDiagnostic[],
): TeraboxErrorClass => {
  const classes = attempts.map((a) => a.errorClass).filter((c) => c !== 'ok');
  if (classes.includes('captcha')) return 'captcha';
  const errnoClass = classes.find(
    (c) => c === 'private-expired' || c.startsWith('errno-'),
  );
  if (errnoClass) return errnoClass as TeraboxErrorClass;
  if (classes.includes('http')) return 'http';
  if (classes.includes('timeout')) return 'timeout';
  return 'network';
};

interface TeraboxLoadFailure extends Error {
  teraboxAttempts?: TeraboxAttemptDiagnostic[];
  teraboxErrorClass?: TeraboxErrorClass;
  teraboxBudgetExhausted?: boolean;
}

async function fetchTeraboxSharePage(
  surl: string,
  ctx: TeraboxAttemptContext,
): Promise<TeraboxShortInfo | null> {
  const urls = [
    `https://www.terabox.com/s/1${encodeURIComponent(surl)}`,
    `https://www.1024terabox.com/s/1${encodeURIComponent(surl)}`,
  ];
  for (const url of urls) {
    const timeout = teraboxAttemptTimeout(ctx);
    if (timeout === null) return null;
    const started = Date.now();
    const host = hostOfUrl(url) ?? 'terabox.com';
    try {
      const res = await fetchTextWithTimeout(
        url,
        {
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
        },
        timeout,
        'Terabox request timed out.',
      );
      if (!res.ok) {
        ctx.attempts.push({
          host,
          via: 'share-page',
          status: res.status,
          errno: null,
          errorClass: TERABOX_CAPTCHA_RE.test(res.text) ? 'captcha' : 'http',
          ms: Date.now() - started,
        });
        continue;
      }
      const parsed = parseTeraboxSharePageHtml(res.text);
      if (!parsed) {
        ctx.attempts.push({
          host,
          via: 'share-page',
          status: res.status,
          errno: null,
          errorClass: TERABOX_CAPTCHA_RE.test(res.text) ? 'captcha' : 'unparseable',
          ms: Date.now() - started,
        });
        continue;
      }
      ctx.attempts.push({
        host,
        via: 'share-page',
        status: res.status,
        errno: null,
        errorClass: 'ok',
        ms: Date.now() - started,
      });
      const raw: Record<string, unknown> = {
        ...parsed.raw,
        shareid: parsed.shareId,
        uk: parsed.uk,
      };
      return { host: 'https://www.terabox.com', raw, list: parsed.list };
    } catch (err) {
      ctx.attempts.push({
        host,
        via: 'share-page',
        status: null,
        errno: null,
        errorClass: isVipTimeoutError(err) ? 'timeout' : 'network',
        ms: Date.now() - started,
      });
      /* try the next host / API fallback */
    }
  }
  return null;
}

async function fetchTeraboxShortInfo(
  surl: string,
  ctx: TeraboxAttemptContext = newTeraboxContext(TERABOX_TOTAL_BUDGET_MS),
): Promise<TeraboxShortInfo> {
  const fromPage = await fetchTeraboxSharePage(surl, ctx);
  if (fromPage) return fromPage;

  let lastError: string | null = null;
  const candidates = Array.from(new Set([surl, `1${surl}`]));
  for (const candidate of candidates) {
    if (teraboxAttemptTimeout(ctx) === null) break;
    // Hosts are independent mirrors of the same API: race them in parallel
    // (bounded by the shared budget) instead of 4 sequential 12s waits.
    // Every attempt is recorded; the first success in host order wins.
    const settled = await Promise.all(
      TERABOX_HOSTS.map(async (host): Promise<TeraboxShortInfo | null> => {
        const timeout = teraboxAttemptTimeout(ctx);
        if (timeout === null) return null;
        const started = Date.now();
        const hostName = hostOfUrl(host) ?? host;
        const record = (
          patch: Partial<TeraboxAttemptDiagnostic>,
        ): void => {
          ctx.attempts.push({
            host: hostName,
            via: 'shorturlinfo',
            status: null,
            errno: null,
            errorClass: 'network',
            ms: Date.now() - started,
            ...patch,
          });
        };
        try {
          const url = `${host}/api/shorturlinfo?app_id=250528&web=1&channel=dubox&clienttype=0&shorturl=${encodeURIComponent(candidate)}&root=1`;
          const res = await fetchTextWithTimeout(
            url,
            { headers: TERABOX_API_HEADERS },
            timeout,
            'Terabox request timed out.',
          );
          if (!res.ok) {
            record({
              status: res.status,
              errorClass: TERABOX_CAPTCHA_RE.test(res.text) ? 'captcha' : 'http',
            });
            lastError = `Terabox responded HTTP ${res.status}.`;
            return null;
          }
          const data = parseJsonObject(res.text);
          if (!data) {
            record({
              status: res.status,
              errorClass: TERABOX_CAPTCHA_RE.test(res.text) ? 'captcha' : 'unparseable',
            });
            lastError = 'Terabox returned an unreadable response.';
            return null;
          }
          const errno = typeof data.errno === 'number' ? data.errno : null;
          if (errno !== null && errno !== 0) {
            const errmsg = typeof data.errmsg === 'string' ? data.errmsg : undefined;
            record({
              status: res.status,
              errno,
              errorClass: classifyTeraboxErrno(errno, errmsg, res.text),
            });
            lastError = errmsg ? `Terabox: ${errmsg}` : `Terabox error ${errno}.`;
            return null;
          }
          const list = Array.isArray(data.list)
            ? (data.list.filter(
                (row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object',
              ) as Array<Record<string, unknown>>)
            : [];
          if (list.length === 0) {
            record({ status: res.status, errno, errorClass: 'private-expired' });
            lastError =
              'Terabox share has no accessible files (it may be private or expired).';
            return null;
          }
          record({ status: res.status, errno, errorClass: 'ok' });
          return { host, raw: data, list };
        } catch (err) {
          record({ errorClass: isVipTimeoutError(err) ? 'timeout' : 'network' });
          lastError = err instanceof Error ? err.message : 'Terabox request failed.';
          return null;
        }
      }),
    );
    const winner = settled.find((entry) => entry !== null);
    if (winner) return winner;
  }
  const failure = new Error(
    ctx.budgetExhausted
      ? `Terabox did not answer within ${Math.round(TERABOX_TOTAL_BUDGET_MS / 1000)}s (${lastError ?? 'no host responded'}).`
      : (lastError ?? 'Could not load this Terabox link.'),
  ) as TeraboxLoadFailure;
  failure.teraboxAttempts = ctx.attempts;
  failure.teraboxErrorClass = pickTeraboxErrorClass(ctx.attempts);
  failure.teraboxBudgetExhausted = ctx.budgetExhausted;
  throw failure;
}

const pickThumbFromTerabox = (row: Record<string, unknown>): string | undefined => {
  const thumbs =
    row.thumbs && typeof row.thumbs === 'object'
      ? (row.thumbs as Record<string, unknown>)
      : null;
  if (!thumbs) return undefined;
  for (const key of ['url3', 'url2', 'url1', 'icon']) {
    const url = safeHttpsUrl(thumbs[key]);
    if (url) return url;
  }
  return undefined;
};

const teraboxItemIsVideo = (row: Record<string, unknown>, filename: string, thumb?: string): boolean => {
  if (String(row.isdir) === '1' || row.isdir === 1 || row.isdir === true) return false;
  if (VIDEO_EXTENSION_RE.test(filename)) return true;
  if (IMAGE_EXTENSION_RE.test(filename)) return false;
  if (thumb && /[?&]ft=video/i.test(thumb)) return true;
  if (/\.(zip|rar|7z|pdf|txt|doc|docx|xls|apk|iso|exe)(\?|$)/i.test(filename)) return false;
  return String(row.category) === '1';
};

/** Recursively flatten nested folder rows (`list`/`children`) when present. */
export function flattenTeraboxRows(
  rows: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    out.push(row);
    for (const key of ['list', 'children'] as const) {
      const nested = row[key];
      if (Array.isArray(nested)) {
        out.push(
          ...flattenTeraboxRows(
            nested.filter(
              (r): r is Record<string, unknown> =>
                Boolean(r) && typeof r === 'object',
            ),
          ),
        );
      }
    }
  }
  return out;
}

export interface TeraboxRowStats {
  rowCount: number;
  folderCount: number;
  videoCount: number;
  droppedCount: number;
}

/** Counts over the flattened rows (nested list/children included). */
export function teraboxRowStats(
  rows: Array<Record<string, unknown>>,
  parsedCount: number,
): TeraboxRowStats {
  const flat = flattenTeraboxRows(rows);
  let folderCount = 0;
  let videoCount = 0;
  for (const row of flat) {
    if (String(row.isdir) === '1' || row.isdir === 1 || row.isdir === true) {
      folderCount += 1;
      continue;
    }
    const filename =
      typeof row.server_filename === 'string' && row.server_filename.trim()
        ? row.server_filename.trim()
        : typeof row.path === 'string'
          ? (row.path.split('/').filter(Boolean).slice(-1)[0] ?? '')
          : '';
    if (String(row.fs_id ?? '').trim() && teraboxItemIsVideo(row, filename, pickThumbFromTerabox(row))) {
      videoCount += 1;
    }
  }
  return {
    rowCount: flat.length,
    folderCount,
    videoCount,
    droppedCount: Math.max(0, flat.length - parsedCount),
  };
}

const buildTeraboxItems = (
  info: TeraboxLinkInfo,
  rows: Array<Record<string, unknown>>,
): VipExtraItem[] => {
  const items: VipExtraItem[] = [];
  for (const row of flattenTeraboxRows(rows)) {
    const fsId = String(row.fs_id ?? '').trim();
    if (!fsId) continue;
    const filename =
      typeof row.server_filename === 'string' && row.server_filename.trim()
        ? row.server_filename.trim()
        : typeof row.path === 'string'
          ? row.path.split('/').filter(Boolean).slice(-1)[0] ?? `terabox-${fsId}`
          : `terabox-${fsId}`;
    const thumbUrl = pickThumbFromTerabox(row);
    if (!teraboxItemIsVideo(row, filename, thumbUrl)) continue;
    const sizeBytes = Number(row.size ?? 0);
    const title =
      filename
        .replace(/\.[^.]+$/, '')
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/[._-]+/g, ' ')
        .replace(/\b(?:2160p|1080p|720p|480p|360p|4k|uhd|hdr|web[- ]?dl|webrip|bluray|brrip|hdtv|x264|x265|hevc|aac|ac3|mp4|mkv|avi)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim() ||
      filename.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim() ||
      filename;
    const directUrl = safeHttpsUrl(row.dlink) ?? undefined;
    const sizeLabel = formatBytesCompact(Number.isFinite(sizeBytes) ? sizeBytes : 0);
    items.push({
      id: `tb:${info.surl}:${fsId}`,
      source: 'terabox',
      title,
      thumbUrl,
      description: [filename, sizeLabel].filter(Boolean).join(' · '),
      category: 'Terabox',
      streamUrl: directUrl,
      headers: TERABOX_STREAM_HEADERS,
      pageUrl: info.url,
      surl: info.surl,
      fsId,
      filePath: typeof row.path === 'string' ? row.path : undefined,
      sizeBytes: Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : undefined,
    });
  }
  return items;
};

export async function resolveTeraboxShareWithDiagnostic(
  linkInput: string,
  opts: { origin?: VipSourceOrigin; budgetMs?: number } = {},
): Promise<{ items: VipExtraItem[]; diagnostic: TeraboxSourceDiagnostic; error: Error | null }> {
  const started = Date.now();
  const info = parseTeraboxLink(linkInput);
  const diagnostic: TeraboxSourceDiagnostic = {
    kind: 'terabox',
    maskedSurl: info ? maskTeraboxSurl(info.surl) : 'invalid',
    origin: opts.origin ?? 'unknown',
    attempts: [],
    rowCount: 0,
    folderCount: 0,
    videoCount: 0,
    droppedCount: 0,
    parsedCount: 0,
    errorClass: 'network',
    budgetExhausted: false,
    ms: 0,
  };
  const finish = (items: VipExtraItem[], error: Error | null) => {
    diagnostic.parsedCount = items.length;
    diagnostic.ms = Date.now() - started;
    return { items, diagnostic, error };
  };
  if (!info) {
    return finish(
      [],
      new Error('Paste a valid Terabox share link (terabox.com/s/… or 1024terabox.com/s/…).'),
    );
  }
  const ctx = newTeraboxContext(opts.budgetMs ?? TERABOX_TOTAL_BUDGET_MS);
  try {
    const shortInfo = await fetchTeraboxShortInfo(info.surl, ctx);
    diagnostic.attempts = ctx.attempts;
    diagnostic.budgetExhausted = ctx.budgetExhausted;
    const items = buildTeraboxItems(info, shortInfo.list);
    Object.assign(diagnostic, teraboxRowStats(shortInfo.list, items.length));
    if (items.length === 0) {
      // No per-directory list call exists in this codebase (only
      // shorturlinfo?root=1 + nested rows), so a folder share whose videos
      // are not nested in the response cannot be expanded honestly.
      // Surface that as folder-only instead of a generic empty tab.
      diagnostic.errorClass = diagnostic.folderCount > 0 ? 'folder-only' : 'no-videos';
      return finish(
        [],
        new Error(
          diagnostic.folderCount > 0
            ? `That Terabox link lists ${diagnostic.folderCount} folder(s) and no directly playable videos — open the share and add a link to a folder/file inside it, or check the share is still public.`
            : 'No video files were found in that Terabox link.',
        ),
      );
    }
    diagnostic.errorClass = 'ok';
    return finish(items, null);
  } catch (err) {
    const failure = err as TeraboxLoadFailure;
    diagnostic.attempts = failure.teraboxAttempts ?? ctx.attempts;
    diagnostic.errorClass =
      failure.teraboxErrorClass ?? pickTeraboxErrorClass(diagnostic.attempts);
    diagnostic.budgetExhausted =
      failure.teraboxBudgetExhausted ?? ctx.budgetExhausted;
    return finish([], err instanceof Error ? err : new Error('Could not load this Terabox link.'));
  }
}

export async function resolveTeraboxShare(linkInput: string): Promise<VipExtraItem[]> {
  const { items, error } = await resolveTeraboxShareWithDiagnostic(linkInput);
  if (error) throw error;
  return items;
}

export async function loadTeraboxFeed(
  links: string[],
  opts: VipFeedLoadOptions = {},
): Promise<VipExtraFeedResult> {
  const unique = new Map<string, TeraboxLinkInfo>();
  for (const raw of links) {
    const info = parseTeraboxLink(raw);
    if (info && !unique.has(info.surl)) unique.set(info.surl, info);
  }
  const entries = Array.from(unique.values());
  const results = await Promise.all(
    entries.map((entry) =>
      resolveTeraboxShareWithDiagnostic(entry.url, {
        origin: opts.origins?.[entry.surl] ?? 'unknown',
        budgetMs: opts.budgetMs,
      }),
    ),
  );
  const errors: string[] = [];
  const all: VipExtraItem[] = [];
  for (const { items, diagnostic, error } of results) {
    // Masked code only — the full share URL must not reach UI/share text.
    if (error) errors.push(`Terabox ${diagnostic.maskedSurl}: ${error.message}`);
    all.push(...items);
  }

  const seen = new Set<string>();
  const deduped = all.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  const diagnostics: VipExtraDiagnostics = {
    kind: 'terabox',
    config: opts.config ?? null,
    sources: results.map((r) => r.diagnostic),
    summary: '',
  };
  diagnostics.summary = vipDiagnosticsSummaryLine(diagnostics, deduped.length);
  return { items: deduped, errors, diagnostics };
}

const randomTeraboxBrowserId = (): string => {
  let out = '';
  for (let i = 0; i < 60; i += 1) {
    out += TERABOX_BROWSER_ID_ALPHABET.charAt(
      Math.floor(Math.random() * TERABOX_BROWSER_ID_ALPHABET.length),
    );
  }
  return out;
};

/**
 * Builds the signed HLS manifest URL used by Terabox's own web player. This is the
 * ad-free playback path used when the share API does not return a direct MP4 link.
 */
export function buildTeraboxStreamingUrl(params: {
  shareId: string;
  uk: string;
  fsId: string;
  surl: string;
  timestamp?: number;
  browserId?: string;
}): string {
  const timestamp = params.timestamp ?? Math.floor(Date.now() / 1000);
  const browserId = params.browserId ?? randomTeraboxBrowserId();
  const signMessage = `${TERABOX_STREAM_CLIENT_TYPE}${TERABOX_STREAM_CHANNEL}${browserId}${timestamp}`;
  const sign = bytesToHex(
    hmac(sha1, utf8ToBytes(TERABOX_STREAM_KEY), utf8ToBytes(signMessage)),
  );
  const query = new URLSearchParams({
    uk: params.uk,
    shareid: params.shareId,
    type: TERABOX_STREAM_TYPE,
    fid: params.fsId,
    sign,
    timestamp: String(timestamp),
    esl: '1',
    isplayer: '1',
    ehps: '1',
    clienttype: TERABOX_STREAM_CLIENT_TYPE,
    app_id: '250528',
    web: '1',
    channel: TERABOX_STREAM_CHANNEL,
    share_exp_num: 'a',
    episode_id: '',
    play_from: '',
    short_link: params.surl,
  });
  return `${TERABOX_STREAM_HOST}/share/streaming.m3u8?${query.toString()}`;
}

async function resolveTeraboxPlayback(
  info: TeraboxShortInfo,
  surl: string,
  row: Record<string, unknown>,
): Promise<{ url: string; kind: 'direct' | 'hls' }> {
  const fsId = String(row.fs_id ?? '').trim();
  const existing = safeHttpsUrl(row.dlink);
  if (existing) return { url: existing, kind: 'direct' };

  const shareId =
    typeof info.raw.shareid === 'number' || typeof info.raw.shareid === 'string'
      ? String(info.raw.shareid).trim()
      : '';
  const uk =
    typeof info.raw.uk === 'number' || typeof info.raw.uk === 'string'
      ? String(info.raw.uk).trim()
      : '';
  if (!fsId || !shareId || !uk) {
    throw new Error('Terabox share metadata is incomplete, so playback could not be prepared.');
  }
  return {
    url: buildTeraboxStreamingUrl({ shareId, uk, fsId, surl }),
    kind: 'hls',
  };
}

export async function resolveTeraboxFile(params: {
  surl: string;
  fsId?: string;
  filePath?: string;
  fallbackUrl?: string;
}): Promise<VipResolvedExtraStreams> {
  const cleanSurl = params.surl.trim().replace(/^.*\/s\/1?/, '') || params.surl.trim();
  let playback: { url: string; kind: 'direct' | 'hls' } | null = null;
  try {
    const shortInfo = await fetchTeraboxShortInfo(cleanSurl);
    const flatList = flattenTeraboxRows(shortInfo.list);
    const row =
      (params.fsId
        ? flatList.find((entry) => String(entry.fs_id ?? '') === params.fsId)
        : undefined) ??
      (params.filePath
        ? flatList.find((entry) => entry.path === params.filePath)
        : undefined) ??
      flatList[0];
    if (!row) throw new Error('That file is no longer in the Terabox share.');
    playback = await resolveTeraboxPlayback(shortInfo, cleanSurl, row);
  } catch (err) {
    if (!params.fallbackUrl) {
      throw err instanceof Error ? err : new Error('Could not resolve this Terabox link.');
    }
  }
  const fallback = safeHttpsUrl(params.fallbackUrl);
  const resolved = playback ?? (fallback ? { url: fallback, kind: VIDEO_EXTENSION_RE.test(fallback) ? 'direct' as const : 'hls' as const } : null);
  if (!resolved) {
    throw new Error('Terabox did not return a playable link. The share may be private or expired.');
  }
  return {
    bestPlaybackUrl: resolved.url,
    mp4Qualities:
      resolved.kind === 'direct'
        ? [{ label: 'Original', url: resolved.url, height: 0 }]
        : [],
    hlsUrl: resolved.kind === 'hls' ? resolved.url : null,
    headers: { ...TERABOX_STREAM_HEADERS },
  };
}

export async function resolveVipExtraItem(
  item: VipExtraItem,
): Promise<VipResolvedExtraStreams> {
  if (item.source === 'telegram') {
    const url = safeHttpsUrl(item.streamUrl);
    if (!url) throw new Error('This Telegram post has no direct video source.');
    return {
      bestPlaybackUrl: url,
      mp4Qualities: VIDEO_EXTENSION_RE.test(url)
        ? [{ label: 'Original', url, height: 0 }]
        : [],
      hlsUrl: null,
      headers: item.headers ?? { ...TELEGRAM_STREAM_HEADERS },
    };
  }
  if (item.source === 'terabox') {
    if (!item.surl) throw new Error('This Terabox item is missing its share code.');
    return resolveTeraboxFile({
      surl: item.surl,
      fsId: item.fsId,
      filePath: item.filePath,
      fallbackUrl: item.streamUrl,
    });
  }
  throw new Error('Unsupported VIP source.');
}

export function isDirectVideoUrl(url: string | undefined): boolean {
  return Boolean(url && VIDEO_EXTENSION_RE.test(url));
}

// ---------------------------------------------------------------------------
// Local per-device source lists (merged with admin vipConfig/catalog lists)
// ---------------------------------------------------------------------------

async function readStoredStringList(key: string): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

async function writeStoredStringList(key: string, list: string[]): Promise<void> {
  await AsyncStorage.setItem(key, JSON.stringify(list)).catch(() => undefined);
}

export async function listStoredTelegramChannels(): Promise<string[]> {
  const stored = await readStoredStringList(TELEGRAM_CHANNELS_STORAGE_KEY);
  const unique: string[] = [];
  for (const entry of stored) {
    const channel = normalizeTelegramChannel(entry);
    if (channel && !unique.some((c) => c.toLowerCase() === channel.toLowerCase())) {
      unique.push(channel);
    }
  }
  return unique;
}

export async function addStoredTelegramChannel(input: string): Promise<string[]> {
  const channel = normalizeTelegramChannel(input);
  if (!channel) {
    throw new Error('Enter a public channel like @channelname or t.me/channelname.');
  }
  const current = await listStoredTelegramChannels();
  if (!current.some((c) => c.toLowerCase() === channel.toLowerCase())) {
    current.push(channel);
    await writeStoredStringList(TELEGRAM_CHANNELS_STORAGE_KEY, current);
  }
  return current;
}

export async function removeStoredTelegramChannel(channel: string): Promise<string[]> {
  const normalized = normalizeTelegramChannel(channel) ?? channel.trim().replace(/^@/, '');
  const current = await listStoredTelegramChannels();
  const next = current.filter((c) => c.toLowerCase() !== normalized.toLowerCase());
  await writeStoredStringList(TELEGRAM_CHANNELS_STORAGE_KEY, next);
  return next;
}

export async function listStoredTeraboxLinks(): Promise<string[]> {
  const stored = await readStoredStringList(TERABOX_LINKS_STORAGE_KEY);
  const unique: string[] = [];
  for (const entry of stored) {
    const info = parseTeraboxLink(entry);
    if (info && !unique.some((u) => parseTeraboxLink(u)?.surl === info.surl)) {
      unique.push(info.url);
    }
  }
  return unique;
}

export async function addStoredTeraboxLink(input: string): Promise<string[]> {
  const info = parseTeraboxLink(input);
  if (!info) {
    throw new Error('Paste a valid Terabox share link.');
  }
  const current = await listStoredTeraboxLinks();
  if (!current.some((url) => parseTeraboxLink(url)?.surl === info.surl)) {
    current.push(info.url);
    await writeStoredStringList(TERABOX_LINKS_STORAGE_KEY, current);
  }
  return current;
}

export async function removeStoredTeraboxLink(url: string): Promise<string[]> {
  const target = parseTeraboxLink(url)?.surl;
  const current = await listStoredTeraboxLinks();
  const next = current.filter((entry) => parseTeraboxLink(entry)?.surl !== target);
  await writeStoredStringList(TERABOX_LINKS_STORAGE_KEY, next);
  return next;
}

export interface VipExtraSources {
  telegramChannels: string[];
  telegramStored: string[];
  teraboxLinks: string[];
  teraboxStored: string[];
  /** Admin Firestore config failure, surfaced instead of swallowed. */
  configError: string | null;
  configDiagnostics: VipConfigDiagnostics;
  /** Origin per channel name (stored/admin; screen adds builtin). */
  telegramOrigins: Record<string, VipSourceOrigin>;
  /** Origin per surl. */
  teraboxOrigins: Record<string, VipSourceOrigin>;
}

export function classifyVipConfigError(err: unknown): VipConfigState {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (/permission-denied/i.test(`${code} ${message}`)) return 'permission-denied';
  if (/timed? ?out|deadline/i.test(`${code} ${message}`)) return 'timeout';
  if (/firebase unavailable|no firebase|not initialized/i.test(message)) return 'firebase-off';
  return 'error';
}

async function loadVipExtraSourcesOnce(): Promise<VipExtraSources> {
  const [storedChannels, storedLinks] = await Promise.all([
    listStoredTelegramChannels(),
    listStoredTeraboxLinks(),
  ]);
  const channels = [...storedChannels];
  const links = [...storedLinks];
  const telegramOrigins: Record<string, VipSourceOrigin> = {};
  for (const channel of storedChannels) telegramOrigins[channel] = 'stored';
  const teraboxOrigins: Record<string, VipSourceOrigin> = {};
  for (const link of storedLinks) {
    const info = parseTeraboxLink(link);
    if (info) teraboxOrigins[info.surl] = 'stored';
  }
  const counts = (
    rawCount: number | undefined,
    list: string[],
    isValid: (entry: string) => boolean,
  ): VipConfigSourceCounts => {
    const raw = rawCount ?? list.length;
    const valid = list.filter(isValid).length;
    return { raw, valid, invalid: Math.max(0, raw - valid) };
  };
  let configError: string | null = null;
  let configDiagnostics: VipConfigDiagnostics = {
    state: 'error',
    telegram: { raw: 0, valid: 0, invalid: 0 },
    terabox: { raw: 0, valid: 0, invalid: 0 },
    storedTelegram: storedChannels.length,
    storedTerabox: storedLinks.length,
  };
  try {
    const cfg = await fetchVipCatalogConfig();
    configDiagnostics = {
      state: cfg.docState ?? 'ok',
      telegram: counts(cfg.telegramRawCount, cfg.telegramChannels ?? [], (raw) =>
        Boolean(normalizeTelegramChannel(raw)),
      ),
      terabox: counts(cfg.teraboxRawCount, cfg.teraboxLinks ?? [], (raw) =>
        Boolean(parseTeraboxLink(raw)),
      ),
      storedTelegram: storedChannels.length,
      storedTerabox: storedLinks.length,
    };
    if (configDiagnostics.state === 'doc-missing') {
      configError =
        'Admin VIP config document (vipConfig/catalog) does not exist; showing built-in and saved sources only.';
    } else if (configDiagnostics.state === 'firebase-off') {
      configError =
        'Firebase is unavailable, so admin VIP config could not be read; showing built-in and saved sources only.';
    }
    for (const raw of cfg.telegramChannels ?? []) {
      const channel = normalizeTelegramChannel(raw);
      if (channel && !channels.some((c) => c.toLowerCase() === channel.toLowerCase())) {
        channels.push(channel);
        telegramOrigins[channel] = 'admin';
      }
    }
    for (const raw of cfg.teraboxLinks ?? []) {
      const info = parseTeraboxLink(raw);
      if (info && !links.some((u) => parseTeraboxLink(u)?.surl === info.surl)) {
        links.push(info.url);
        teraboxOrigins[info.surl] = 'admin';
      }
    }
  } catch (err) {
    // Local/built-in sources still work, but the failure is surfaced with
    // its class so an empty admin-configured section is explainable.
    const state = classifyVipConfigError(err);
    configDiagnostics = { ...configDiagnostics, state };
    configError =
      state === 'permission-denied'
        ? 'Admin VIP config could not be loaded (permission denied — check Firestore rules); showing built-in and saved sources only.'
        : state === 'timeout'
          ? 'Admin VIP config could not be loaded (timed out); showing built-in and saved sources only.'
          : 'Admin VIP config could not be loaded; showing built-in and saved sources only.';
  }
  return {
    telegramChannels: channels,
    telegramStored: storedChannels,
    teraboxLinks: links,
    teraboxStored: storedLinks,
    configError,
    configDiagnostics,
    telegramOrigins,
    teraboxOrigins,
  };
}

let vipExtraSourcesInFlight: Promise<VipExtraSources> | null = null;

/**
 * Shared single load: concurrent callers (Explore + Telegram + Terabox
 * sections mounting together) share one config read instead of racing
 * three. `force` (explicit Retry/refresh) starts a fresh read and
 * supersedes the in-flight one for later callers.
 */
export function loadVipExtraSources(
  opts: { force?: boolean } = {},
): Promise<VipExtraSources> {
  if (vipExtraSourcesInFlight && !opts.force) return vipExtraSourcesInFlight;
  let promise!: Promise<VipExtraSources>;
  promise = loadVipExtraSourcesOnce().finally(() => {
    if (vipExtraSourcesInFlight === promise) vipExtraSourcesInFlight = null;
  });
  vipExtraSourcesInFlight = promise;
  return promise;
}

/**
 * Per-section load guard: in-flight dedupe plus a generation counter.
 * A forced reload supersedes a slower earlier load; the stale task sees
 * isCurrent() === false and must not write state, and its run() resolves
 * undefined so callers can skip follow-up state writes too.
 */
export interface VipSectionLoadGuard {
  run<T>(
    task: (isCurrent: () => boolean) => Promise<T>,
    opts?: { force?: boolean },
  ): Promise<T | undefined>;
  generation(): number;
  inFlight(): boolean;
}

export function createVipSectionLoadGuard(): VipSectionLoadGuard {
  let generation = 0;
  let current: Promise<unknown> | null = null;
  return {
    run<T>(task: (isCurrent: () => boolean) => Promise<T>, opts: { force?: boolean } = {}) {
      if (current && !opts.force) return current as Promise<T | undefined>;
      generation += 1;
      const mine = generation;
      const isCurrent = () => mine === generation;
      let promise!: Promise<T | undefined>;
      promise = (async (): Promise<T | undefined> => {
        try {
          const result = await task(isCurrent);
          return isCurrent() ? result : undefined;
        } finally {
          if (current === promise) current = null;
        }
      })();
      current = promise;
      return promise;
    },
    generation: () => generation,
    inFlight: () => current !== null,
  };
}

/**
 * Empty-state copy that names the active search. The shared search box
 * filters every tab; an empty Telegram/Terabox tab used to say "no videos
 * yet" even when the real cause was the search text.
 */
export function vipEmptyStateText(
  kind: 'telegram' | 'terabox' | 'favorites' | 'downloads',
  query: string,
  fallback: string,
): string {
  const q = query.trim();
  if (!q) return fallback;
  const label =
    kind === 'telegram'
      ? 'Telegram videos'
      : kind === 'terabox'
        ? 'Terabox videos'
        : kind === 'favorites'
          ? 'favorites'
          : 'downloads';
  return `No ${label} matched your search "${q}". Clear the search to see everything.`;
}

// ---------------------------------------------------------------------------
// Diagnostics summary / share text (redacted: hosts + masked codes only)
// ---------------------------------------------------------------------------

/** Strip anything URL- or token-shaped from diagnostic text before sharing. */
export function redactVipDiagnosticText(text: string): string {
  return text
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\b(?:sign|token|key|auth)=[^\s&]+/gi, 'value=[redacted]')
    // Long mixed alphanumeric tokens (share codes, signatures) — but keep
    // @channel names and hyphenated error classes readable.
    .replace(/(@?)[A-Za-z0-9_-]{20,}/g, (match, at: string) =>
      at || !/[0-9]/.test(match) || !/[A-Za-z]/.test(match) ? match : '[code]',
    );
}

const configSummaryPart = (config: VipConfigDiagnostics | null, kind: 'telegram' | 'terabox'): string => {
  if (!config) return 'config unknown';
  const counts = kind === 'telegram' ? config.telegram : config.terabox;
  return `config ${config.state} (raw ${counts.raw}, valid ${counts.valid}, invalid ${counts.invalid})`;
};

export function vipDiagnosticsSummaryLine(
  diagnostics: VipExtraDiagnostics,
  itemCount: number,
): string {
  const label = diagnostics.kind === 'telegram' ? 'Telegram' : 'Terabox';
  const unit = diagnostics.kind === 'telegram' ? 'channels' : 'links';
  const byClass = new Map<string, number>();
  for (const source of diagnostics.sources) {
    if (source.errorClass !== 'ok') {
      byClass.set(source.errorClass, (byClass.get(source.errorClass) ?? 0) + 1);
    }
  }
  const failures =
    byClass.size > 0
      ? ` · ${Array.from(byClass.entries())
          .map(([cls, n]) => `${n} ${cls}`)
          .join(', ')}`
      : '';
  return `${label}: ${itemCount} videos · ${diagnostics.sources.length} ${unit}${failures} · ${configSummaryPart(diagnostics.config, diagnostics.kind)}`;
}

export function formatVipSourceDiagnosticLine(source: VipSourceDiagnostic): string {
  if (source.kind === 'telegram') {
    return (
      `@${source.channel} [${source.origin}] ${source.errorClass}` +
      ` · http ${source.httpStatus ?? '—'} · host ${source.finalHost ?? '—'}` +
      ` · posts ${source.postCount} · videos ${source.videoCount}` +
      (source.documentVideoCount > 0 ? ` · doc-videos ${source.documentVideoCount}` : '') +
      ` · parsed ${source.parsedCount} · ${source.ms}ms`
    );
  }
  const attempts = source.attempts
    .map(
      (a) =>
        `${a.host}/${a.via} ${a.errorClass}${a.status !== null ? ` http ${a.status}` : ''}${a.errno !== null ? ` errno ${a.errno}` : ''} ${a.ms}ms`,
    )
    .join('; ');
  return (
    `Terabox ${source.maskedSurl} [${source.origin}] ${source.errorClass}` +
    ` · rows ${source.rowCount} · folders ${source.folderCount} · videos ${source.videoCount}` +
    ` · dropped ${source.droppedCount} · parsed ${source.parsedCount}` +
    (source.budgetExhausted ? ' · budget-exhausted' : '') +
    ` · ${source.ms}ms` +
    (attempts ? ` · attempts: ${attempts}` : '')
  );
}

export function formatVipDiagnosticsForShare(diagnostics: VipExtraDiagnostics): string {
  const lines = [
    `StreamZ VIP ${diagnostics.kind} diagnostics`,
    diagnostics.summary,
  ];
  if (diagnostics.config) {
    const c = diagnostics.config;
    lines.push(
      `config state=${c.state} telegram raw=${c.telegram.raw} valid=${c.telegram.valid} invalid=${c.telegram.invalid}` +
        ` terabox raw=${c.terabox.raw} valid=${c.terabox.valid} invalid=${c.terabox.invalid}` +
        ` stored telegram=${c.storedTelegram} terabox=${c.storedTerabox}`,
    );
  }
  for (const source of diagnostics.sources) {
    lines.push(formatVipSourceDiagnosticLine(source));
  }
  return redactVipDiagnosticText(lines.join('\n'));
}
