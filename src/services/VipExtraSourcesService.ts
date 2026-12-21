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

export interface VipExtraFeedResult {
  items: VipExtraItem[];
  errors: string[];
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
const fetchTextWithTimeout = async (
  url: string,
  init: RequestInit,
  ms: number,
  message: string,
): Promise<{ ok: boolean; status: number; text: string }> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = res.ok ? await res.text() : '';
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    if (controller.signal.aborted) throw new Error(message);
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
export function parseTelegramChannelHtml(
  html: string,
  channelInput: string,
): VipExtraItem[] {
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

    const videoSrcMatch =
      block.match(/<video[^>]*\bsrc="([^"]+)"/i) ??
      block.match(/<(?:video|source)[^>]*\bsrc="([^"]+)"/i);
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

    const captionMatch = block.match(
      /class="[^"]*tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    );
    const caption = captionMatch ? htmlToPlainText(captionMatch[1]) : '';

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

    const firstLine = caption.split('\n').map((line) => line.trim()).find(Boolean);
    const title =
      (firstLine?.length ?? 0) > 0
        ? firstLine!.slice(0, 120)
        : `${channel} · Video ${postId}`;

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

  // The preview page lists posts oldest -> newest; surface the newest first.
  return items.reverse();
}

export async function fetchTelegramChannelVideos(
  channelInput: string,
): Promise<VipExtraItem[]> {
  const channel = normalizeTelegramChannel(channelInput);
  if (!channel) {
    throw new Error('Enter a public channel like @channelname or t.me/channelname.');
  }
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
  if (!res.ok) {
    throw new Error(`Telegram responded HTTP ${res.status}.`);
  }
  const html = res.text;
  return parseTelegramChannelHtml(html, channel);
}

export async function loadTelegramFeed(channels: string[]): Promise<VipExtraFeedResult> {
  const unique: string[] = [];
  for (const raw of channels) {
    const channel = normalizeTelegramChannel(raw);
    if (channel && !unique.some((c) => c.toLowerCase() === channel.toLowerCase())) {
      unique.push(channel);
    }
  }
  if (unique.length === 0) return { items: [], errors: [] };

  const settled = await Promise.allSettled(
    unique.map((channel) => fetchTelegramChannelVideos(channel)),
  );
  const errors: string[] = [];
  const all: VipExtraItem[] = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      if (result.value.length === 0) {
        // 200 with no inline video posts used to vanish silently, leaving an
        // empty tab with no explanation.
        errors.push(
          `@${unique[index]}: no playable video posts in the public preview (posts may be text/photo only, or videos need the Telegram app).`,
        );
      }
      all.push(...result.value);
    } else {
      const message =
        result.reason instanceof Error ? result.reason.message : 'Channel could not be loaded.';
      errors.push(`@${unique[index]}: ${message}`);
    }
  });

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
  return { items: deduped, errors };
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

async function fetchTeraboxSharePage(surl: string): Promise<TeraboxShortInfo | null> {
  const urls = [
    `https://www.terabox.com/s/1${encodeURIComponent(surl)}`,
    `https://www.1024terabox.com/s/1${encodeURIComponent(surl)}`,
  ];
  for (const url of urls) {
    try {
      const res = await fetchTextWithTimeout(
        url,
        {
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
        },
        12_000,
        'Terabox request timed out.',
      );
      if (!res.ok) continue;
      const parsed = parseTeraboxSharePageHtml(res.text);
      if (!parsed) continue;
      const raw: Record<string, unknown> = {
        ...parsed.raw,
        shareid: parsed.shareId,
        uk: parsed.uk,
      };
      return { host: 'https://www.terabox.com', raw, list: parsed.list };
    } catch {
      /* try the next host / API fallback */
    }
  }
  return null;
}

async function fetchTeraboxShortInfo(surl: string): Promise<TeraboxShortInfo> {
  const fromPage = await fetchTeraboxSharePage(surl);
  if (fromPage) return fromPage;

  let lastError: string | null = null;
  const candidates = Array.from(new Set([surl, `1${surl}`]));
  for (const host of TERABOX_HOSTS) {
    for (const candidate of candidates) {
      try {
        const url = `${host}/api/shorturlinfo?app_id=250528&web=1&channel=dubox&clienttype=0&shorturl=${encodeURIComponent(candidate)}&root=1`;
        const res = await fetchTextWithTimeout(
          url,
          { headers: TERABOX_API_HEADERS },
          12_000,
          'Terabox request timed out.',
        );
        if (!res.ok) {
          lastError = `Terabox responded HTTP ${res.status}.`;
          continue;
        }
        const data = parseJsonObject(res.text);
        if (!data) {
          lastError = 'Terabox returned an unreadable response.';
          continue;
        }
        if (typeof data.errno === 'number' && data.errno !== 0) {
          lastError =
            typeof data.errmsg === 'string' && data.errmsg
              ? `Terabox: ${data.errmsg}`
              : `Terabox error ${data.errno}.`;
          continue;
        }
        const list = Array.isArray(data.list)
          ? (data.list.filter(
              (row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object',
            ) as Array<Record<string, unknown>>)
          : [];
        if (list.length === 0) {
          lastError = 'Terabox share has no accessible files (it may be private or expired).';
          continue;
        }
        return { host, raw: data, list };
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Terabox request failed.';
      }
    }
  }
  throw new Error(lastError ?? 'Could not load this Terabox link.');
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

export async function resolveTeraboxShare(linkInput: string): Promise<VipExtraItem[]> {
  const info = parseTeraboxLink(linkInput);
  if (!info) {
    throw new Error('Paste a valid Terabox share link (terabox.com/s/… or 1024terabox.com/s/…).');
  }
  const shortInfo = await fetchTeraboxShortInfo(info.surl);
  const items: VipExtraItem[] = [];
  for (const row of flattenTeraboxRows(shortInfo.list)) {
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
    const title = filename.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim() || filename;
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
  if (items.length === 0) {
    throw new Error('No video files were found in that Terabox link.');
  }
  return items;
}

export async function loadTeraboxFeed(links: string[]): Promise<VipExtraFeedResult> {
  const unique = new Map<string, TeraboxLinkInfo>();
  for (const raw of links) {
    const info = parseTeraboxLink(raw);
    if (info && !unique.has(info.surl)) unique.set(info.surl, info);
  }
  if (unique.size === 0) return { items: [], errors: [] };

  const entries = Array.from(unique.values());
  const settled = await Promise.allSettled(
    entries.map((entry) => resolveTeraboxShare(entry.url)),
  );
  const errors: string[] = [];
  const all: VipExtraItem[] = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      all.push(...result.value);
    } else {
      const message =
        result.reason instanceof Error ? result.reason.message : 'Terabox link could not be loaded.';
      errors.push(`${entries[index].url}: ${message}`);
    }
  });

  const seen = new Set<string>();
  const deduped = all.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  return { items: deduped, errors };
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

export async function loadVipExtraSources(): Promise<{
  telegramChannels: string[];
  telegramStored: string[];
  teraboxLinks: string[];
  teraboxStored: string[];
  /** Admin Firestore config failure, surfaced instead of swallowed. */
  configError: string | null;
}> {
  const [storedChannels, storedLinks] = await Promise.all([
    listStoredTelegramChannels(),
    listStoredTeraboxLinks(),
  ]);
  const channels = [...storedChannels];
  const links = [...storedLinks];
  let configError: string | null = null;
  try {
    const cfg = await fetchVipCatalogConfig();
    for (const raw of cfg.telegramChannels ?? []) {
      const channel = normalizeTelegramChannel(raw);
      if (channel && !channels.some((c) => c.toLowerCase() === channel.toLowerCase())) {
        channels.push(channel);
      }
    }
    for (const raw of cfg.teraboxLinks ?? []) {
      const info = parseTeraboxLink(raw);
      if (info && !links.some((u) => parseTeraboxLink(u)?.surl === info.surl)) {
        links.push(info.url);
      }
    }
  } catch {
    // Local/built-in sources still work, but the failure is surfaced so an
    // empty admin-configured section is explainable instead of silent.
    configError =
      'Admin VIP config could not be loaded; showing built-in and saved sources only.';
  }
  return {
    telegramChannels: channels,
    telegramStored: storedChannels,
    teraboxLinks: links,
    teraboxStored: storedLinks,
    configError,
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
