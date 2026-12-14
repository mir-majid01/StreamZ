import {
  getFirestoreDoc,
  patchFirestoreDoc,
  patchFirestoreDocPrecondition,
  runFirestoreQuery,
} from './firestoreRest.js';
import { getGoogleAccessToken } from './googleAuth.js';
import type { ReleasePolicyDoc } from './releasePolicy.js';
import type { Env } from './types.js';

/**
 * StreamZ Telegram growth bot.
 *
 * Design rules:
 * - The bot only answers people who message it or press its buttons. It never
 *   initiates private conversations, scrapes members, or sends unsolicited DMs.
 * - Channel publishing is opt-in through both `TELEGRAM_PUBLISHING_ENABLED` and
 *   the Firestore config document, so a deploy alone cannot post anything.
 * - Telegram user IDs are never stored. Campaign attribution uses a keyed HMAC.
 * - Channel copy is plain text; release notes from GitHub are never trusted as HTML.
 */

export const TELEGRAM_CONFIG_DOC_PATH = 'notificationState/telegramAutomationConfig';
export const TELEGRAM_CAMPAIGN_COLLECTION = 'telegramCampaigns';
export const TELEGRAM_CAMPAIGN_USER_COLLECTION = 'telegramCampaignUsers';
export const TELEGRAM_CAMPAIGN_CLICK_COLLECTION = 'telegramCampaignClicks';
export const TELEGRAM_WEBHOOK_PATH = '/telegram/webhook';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const DEFAULT_WEBSITE_URL = 'https://streamz-launchpad.vercel.app';
const DEFAULT_APK_URL =
  'https://github.com/mir-majid01/StreamZ/releases/latest/download/app-release.apk';
const DEFAULT_SUPPORT_URL = 'https://t.me/Mirmajid01';
const DEFAULT_SUPPORT_EMAIL = 'Mirmajid@proton.me';
const DEFAULT_PRIVACY_URL = 'https://streamz-launchpad.vercel.app/privacy';
const MAX_CAMPAIGN_LENGTH = 48;
const MAX_POST_LENGTH = 3900;
const API_TIMEOUT_MS = 12_000;
const DAY_MS = 86_400_000;

export type TelegramPostStatus = 'scheduled' | 'published' | 'failed' | 'cancelled';
export type TelegramPostKind = 'custom' | 'weekly' | 'release';

export interface TelegramPost {
  id: string;
  text: string;
  campaign: string;
  publishAt: number;
  status: TelegramPostStatus;
  kind: TelegramPostKind;
  createdAt: number;
  publishedAt?: number;
  messageId?: number;
  error?: string;
}

export interface TelegramAutomationConfig {
  enabled: boolean;
  weeklyPlanEnabled: boolean;
  announceCurrentReleaseOnFirstRun: boolean;
  channelId: string;
  maxPostsPerDay: number;
  minGapHours: number;
  posts: TelegramPost[];
  lastPublishedAt: number;
  lastReleaseAnnouncedVersion: string | null;
  lastWeeklySlots: string[];
}

export interface TelegramBotInfo {
  id: number;
  is_bot: boolean;
  first_name: string;
  username?: string;
}

export interface TelegramCampaign {
  campaign: string;
  starts: number;
  uniqueStarts: number;
  downloadClicks: number;
  websiteClicks: number;
  latestClicks: number;
  supportClicks: number;
  updatedAt: number;
}

export interface TelegramAutomationResult {
  checkedAt: number;
  dryRun: boolean;
  configured: boolean;
  published: boolean;
  skippedReason?: string;
  post?: Pick<TelegramPost, 'id' | 'campaign' | 'kind' | 'text'>;
  messageId?: number;
}

interface TelegramApiEnvelope<T> {
  ok: boolean;
  result: T;
  description?: string;
}

interface TelegramChat {
  id: number;
  type: string;
}

interface TelegramUser {
  id: number;
  is_bot?: boolean;
  username?: string;
  first_name?: string;
}

interface TelegramMessage {
  message_id: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: {
    message_id: number;
    chat: TelegramChat;
  };
  data?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

interface InlineKeyboardButton {
  text: string;
  url?: string;
  callback_data?: string;
}

interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

interface WeeklySlot {
  key: string;
  day: number;
  hour: number;
  title: string;
  text: string;
}

const WEEKLY_SLOTS: WeeklySlot[] = [
  {
    key: 'monday-feature',
    day: 1,
    hour: 14,
    title: 'Feature spotlight',
    text:
      'Your StreamZ library, your way.\n\n' +
      'Browse films, series and live channels in one app, keep subtitles under control, ' +
      'and download what you want to watch offline.\n\n' +
      'The current signed Android build is available below.',
  },
  {
    key: 'wednesday-install',
    day: 3,
    hour: 14,
    title: 'Install guide',
    text:
      'New to StreamZ?\n\n' +
      '1. Open the official download page.\n' +
      '2. Install the signed Android APK and allow installs from that source once.\n' +
      '3. Open StreamZ, sign in, and choose something to watch.\n\n' +
      'Tap below and the bot will take you to the current release.',
  },
  {
    key: 'friday-watch-party',
    day: 5,
    hour: 14,
    title: 'Watch party',
    text:
      'Watching with friends this weekend?\n\n' +
      'StreamZ watch party keeps play, pause and seek in sync while everyone watches ' +
      'on their own device. Create a room and share the code, or join from the web companion.\n\n' +
      'Get the app below to try it.',
  },
];

let cachedBotInfo: { token: string; info: TelegramBotInfo } | null = null;

const encoder = new TextEncoder();

const nowMsDefault = (): number => Date.now();

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
};

const cleanString = (value: unknown, max: number): string =>
  typeof value === 'string'
    ? value.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim().slice(0, max)
    : '';

const boolFrom = (value: unknown, fallback: boolean): boolean => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (value.toLowerCase() === 'true') return true;
    if (value.toLowerCase() === 'false') return false;
  }
  return fallback;
};

export const sanitizeCampaign = (value: unknown, fallback = 'direct'): string => {
  const cleaned = cleanString(value, 180)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_CAMPAIGN_LENGTH);
  return cleaned || fallback;
};

export const sanitizeTelegramText = (value: unknown, max = MAX_POST_LENGTH): string =>
  cleanString(value, max + 200).slice(0, max);

const safeHttpsUrl = (value: string, fallback: string): string => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
};

const websiteUrl = (env: Env): string =>
  safeHttpsUrl(cleanString(env.TELEGRAM_WEBSITE_URL, 500), DEFAULT_WEBSITE_URL);

const apkUrl = (env: Env): string =>
  safeHttpsUrl(cleanString(env.TELEGRAM_APK_URL, 500), DEFAULT_APK_URL);

const supportUrl = (env: Env): string =>
  safeHttpsUrl(cleanString(env.TELEGRAM_SUPPORT_URL, 500), DEFAULT_SUPPORT_URL);

const privacyUrl = (env: Env): string =>
  safeHttpsUrl(cleanString(env.TELEGRAM_PRIVACY_URL, 500), DEFAULT_PRIVACY_URL);

const downloadUrl = (env: Env): string => {
  try {
    const url = new URL(websiteUrl(env));
    url.pathname = url.pathname.replace(/\/+$/, '') + '/download';
    return url.toString();
  } catch {
    return websiteUrl(env);
  }
};

const botToken = (env: Env): string => cleanString(env.TELEGRAM_BOT_TOKEN, 300);

const publishingEnabled = (env: Env): boolean =>
  boolFrom(env.TELEGRAM_PUBLISHING_ENABLED, false);

const configuredChannelId = (config: TelegramAutomationConfig, env: Env): string =>
  cleanString(config.channelId, 200) || cleanString(env.TELEGRAM_CHANNEL_ID, 200);

const todayUtcKey = (timestamp: number): string => new Date(timestamp).toISOString().slice(0, 10);

const compareVersions = (a: string, b: string): number => {
  const pa = a.replace(/^v/i, '').split('.').map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < 3; index += 1) {
    const diff = (pa[index] ?? 0) - (pb[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

const randomId = (): string => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
};

const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');

const sha256HexLocal = async (input: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
};

const hmacHex = async (secret: string, input: string): Promise<string> => {
  const keyBytes = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`${secret}:telegram-campaign-v1`),
  );
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(input));
  return bytesToHex(new Uint8Array(signature));
};

const metricSecret = (env: Env): string =>
  cleanString(env.TELEGRAM_METRICS_SALT, 300) || botToken(env);

const campaignDocId = async (campaign: string): Promise<string> =>
  (await sha256HexLocal(campaign)).slice(0, 40);

const campaignUserDocId = async (
  env: Env,
  campaign: string,
  telegramUserId: number,
): Promise<string> => {
  const secret = metricSecret(env);
  if (!secret) throw new Error('Telegram metrics secret is not configured');
  return (await hmacHex(secret, `${campaign}:start:${telegramUserId}`)).slice(0, 48);
};

const campaignClickDocId = async (
  env: Env,
  campaign: string,
  telegramUserId: number,
  kind: string,
): Promise<string> => {
  const secret = metricSecret(env);
  if (!secret) throw new Error('Telegram metrics secret is not configured');
  return (await hmacHex(secret, `${campaign}:${kind}:${telegramUserId}`)).slice(0, 48);
};

const telegramRequest = async <T>(
  env: Env,
  method: string,
  payload: Record<string, unknown> = {},
  fetchFn: typeof fetch = fetch,
): Promise<T> => {
  const token = botToken(env);
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not configured');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const response = await fetchFn(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: TelegramApiEnvelope<T> | null = null;
    try {
      parsed = JSON.parse(text) as TelegramApiEnvelope<T>;
    } catch {
      // Telegram normally answers JSON, but a proxy or outage may not.
    }
    if (!response.ok || !parsed?.ok) {
      const description = parsed?.description ? String(parsed.description) : `HTTP ${response.status}`;
      throw new Error(`Telegram ${method} failed: ${description.slice(0, 250)}`);
    }
    return parsed.result;
  } finally {
    clearTimeout(timer);
  }
};

export const getTelegramBotInfo = async (
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<TelegramBotInfo> => {
  const token = botToken(env);
  if (cachedBotInfo?.token === token) return cachedBotInfo.info;
  const info = await telegramRequest<TelegramBotInfo>(env, 'getMe', {}, fetchFn);
  cachedBotInfo = { token, info };
  return info;
};

const resolveBotUsername = async (
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<string> => {
  const configured = cleanString(env.TELEGRAM_BOT_USERNAME, 100).replace(/^@/, '');
  if (configured) return configured;
  const info = await getTelegramBotInfo(env, fetchFn);
  return cleanString(info.username, 100).replace(/^@/, '');
};

const botStartUrl = (botUsername: string, campaign: string): string =>
  `https://t.me/${encodeURIComponent(botUsername)}?start=${encodeURIComponent(campaign)}`;

const callbackData = (kind: string, campaign: string): string =>
  `${kind}:${sanitizeCampaign(campaign)}`.slice(0, 64);

const parseCallbackData = (value: string | undefined): { kind: string; campaign: string } => {
  const [kind = '', ...rest] = (value ?? '').split(':');
  return { kind, campaign: sanitizeCampaign(rest.join(':'), 'direct') };
};

const defaultConfig = (env: Env): TelegramAutomationConfig => ({
  enabled: false,
  weeklyPlanEnabled: true,
  announceCurrentReleaseOnFirstRun: false,
  channelId: cleanString(env.TELEGRAM_CHANNEL_ID, 200),
  maxPostsPerDay: 3,
  minGapHours: 4,
  posts: [],
  lastPublishedAt: 0,
  lastReleaseAnnouncedVersion: null,
  lastWeeklySlots: [],
});

const sanitizePost = (value: unknown): TelegramPost | null => {
  if (!isPlainObject(value)) return null;
  const id = cleanString(value.id, 80);
  const text = sanitizeTelegramText(value.text);
  if (!id || !text) return null;
  const statusValue = cleanString(value.status, 20);
  const status: TelegramPostStatus =
    statusValue === 'published' || statusValue === 'failed' || statusValue === 'cancelled'
      ? statusValue
      : 'scheduled';
  const kindValue = cleanString(value.kind, 20);
  const kind: TelegramPostKind =
    kindValue === 'weekly' || kindValue === 'release' ? kindValue : 'custom';
  const publishAt =
    typeof value.publishAt === 'number' && Number.isFinite(value.publishAt)
      ? value.publishAt
      : Date.now();
  return {
    id,
    text,
    campaign: sanitizeCampaign(value.campaign, id),
    publishAt,
    status,
    kind,
    createdAt:
      typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
        ? value.createdAt
        : Date.now(),
    ...(typeof value.publishedAt === 'number' && Number.isFinite(value.publishedAt)
      ? { publishedAt: value.publishedAt }
      : {}),
    ...(typeof value.messageId === 'number' && Number.isInteger(value.messageId)
      ? { messageId: value.messageId }
      : {}),
    ...(typeof value.error === 'string' && value.error
      ? { error: cleanString(value.error, 300) }
      : {}),
  };
};

export const parseTelegramConfig = (
  raw: Record<string, unknown> | null,
  env: Env,
): TelegramAutomationConfig => {
  const base = defaultConfig(env);
  if (!raw) return base;
  const postsRaw = Array.isArray(raw.posts) ? raw.posts : [];
  const posts = postsRaw
    .map(sanitizePost)
    .filter((post): post is TelegramPost => post !== null)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 60);
  return {
    enabled: boolFrom(raw.enabled, base.enabled),
    weeklyPlanEnabled: boolFrom(raw.weeklyPlanEnabled, base.weeklyPlanEnabled),
    announceCurrentReleaseOnFirstRun: boolFrom(
      raw.announceCurrentReleaseOnFirstRun,
      base.announceCurrentReleaseOnFirstRun,
    ),
    channelId: cleanString(raw.channelId, 200) || base.channelId,
    maxPostsPerDay: clampInt(raw.maxPostsPerDay, base.maxPostsPerDay, 1, 10),
    minGapHours: clampInt(raw.minGapHours, base.minGapHours, 0, 72),
    posts,
    lastPublishedAt:
      typeof raw.lastPublishedAt === 'number' && Number.isFinite(raw.lastPublishedAt)
        ? raw.lastPublishedAt
        : 0,
    lastReleaseAnnouncedVersion:
      typeof raw.lastReleaseAnnouncedVersion === 'string' &&
      raw.lastReleaseAnnouncedVersion.trim()
        ? raw.lastReleaseAnnouncedVersion.trim()
        : null,
    lastWeeklySlots: Array.isArray(raw.lastWeeklySlots)
      ? raw.lastWeeklySlots
          .filter((item): item is string => typeof item === 'string')
          .map((item) => cleanString(item, 80))
          .filter(Boolean)
          .slice(-20)
      : [],
  };
};

export const readTelegramConfig = async (
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<TelegramAutomationConfig> => {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const raw = await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    TELEGRAM_CONFIG_DOC_PATH,
    fetchFn,
  );
  return parseTelegramConfig(raw, env);
};

const writeTelegramConfig = async (
  env: Env,
  config: TelegramAutomationConfig,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    TELEGRAM_CONFIG_DOC_PATH,
    config as unknown as Record<string, unknown>,
    fetchFn,
  );
};

const channelKeyboard = (
  env: Env,
  botUsername: string,
  campaign: string,
): InlineKeyboardMarkup => ({
  inline_keyboard: [
    [{ text: 'Get StreamZ on Android', url: botStartUrl(botUsername, campaign) }],
    [{ text: 'Official website', url: websiteUrl(env) }],
  ],
});

const sendChannelMessage = async (
  env: Env,
  text: string,
  campaign: string,
  fetchFn: typeof fetch = fetch,
): Promise<number> => {
  const channel = cleanString(env.TELEGRAM_CHANNEL_ID, 200);
  if (!channel) throw new Error('TELEGRAM_CHANNEL_ID is not configured');
  const botUsername = await resolveBotUsername(env, fetchFn);
  const sent = await telegramRequest<{ message_id: number }>(
    env,
    'sendMessage',
    {
      chat_id: channel,
      text: sanitizeTelegramText(text),
      link_preview_options: { is_disabled: true },
      reply_markup: channelKeyboard(env, botUsername, campaign),
    },
    fetchFn,
  );
  return sent.message_id;
};

const sendPrivateMessage = async (
  env: Env,
  chatId: number,
  text: string,
  replyMarkup?: InlineKeyboardMarkup,
  fetchFn: typeof fetch = fetch,
): Promise<number> => {
  const sent = await telegramRequest<{ message_id: number }>(
    env,
    'sendMessage',
    {
      chat_id: chatId,
      text: sanitizeTelegramText(text),
      link_preview_options: { is_disabled: true },
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    },
    fetchFn,
  );
  return sent.message_id;
};

const welcomeKeyboard = (campaign: string): InlineKeyboardMarkup => ({
  inline_keyboard: [
    [
      { text: 'Download for Android', callback_data: callbackData('d', campaign) },
      { text: 'Official website', callback_data: callbackData('w', campaign) },
    ],
    [
      { text: 'Latest release', callback_data: callbackData('l', campaign) },
      { text: 'Support', callback_data: callbackData('s', campaign) },
    ],
  ],
});

const downloadKeyboard = (campaign: string): InlineKeyboardMarkup => ({
  inline_keyboard: [
    [{ text: 'Open download page', callback_data: callbackData('d', campaign) }],
    [{ text: 'Latest signed release', callback_data: callbackData('l', campaign) }],
  ],
});

const supportKeyboard = (campaign: string): InlineKeyboardMarkup => ({
  inline_keyboard: [
    [{ text: 'Message support on Telegram', callback_data: callbackData('s', campaign) }],
    [{ text: 'Email support', url: `mailto:${DEFAULT_SUPPORT_EMAIL}` }],
  ],
});

const recordCampaignStart = async (
  env: Env,
  campaignInput: unknown,
  telegramUserId: number,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  const campaign = sanitizeCampaign(campaignInput, 'direct');
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const campaignId = await campaignDocId(campaign);
  const userDocId = await campaignUserDocId(env, campaign, telegramUserId);
  const now = Date.now();

  const unique = await patchFirestoreDocPrecondition(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `${TELEGRAM_CAMPAIGN_USER_COLLECTION}/${userDocId}`,
    { campaign, firstSeenAt: now },
    { exists: false },
    fetchFn,
  ).catch(() => false);

  const existing = await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `${TELEGRAM_CAMPAIGN_COLLECTION}/${campaignId}`,
    fetchFn,
  );
  const starts = (typeof existing?.starts === 'number' ? existing.starts : 0) + 1;
  const uniqueStarts =
    (typeof existing?.uniqueStarts === 'number' ? existing.uniqueStarts : 0) +
    (unique ? 1 : 0);

  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `${TELEGRAM_CAMPAIGN_COLLECTION}/${campaignId}`,
    {
      campaign,
      starts,
      uniqueStarts,
      downloadClicks: typeof existing?.downloadClicks === 'number' ? existing.downloadClicks : 0,
      websiteClicks: typeof existing?.websiteClicks === 'number' ? existing.websiteClicks : 0,
      latestClicks: typeof existing?.latestClicks === 'number' ? existing.latestClicks : 0,
      supportClicks: typeof existing?.supportClicks === 'number' ? existing.supportClicks : 0,
      updatedAt: now,
    },
    fetchFn,
  );
};

const CLICK_FIELD: Record<string, keyof TelegramCampaign> = {
  d: 'downloadClicks',
  w: 'websiteClicks',
  l: 'latestClicks',
  s: 'supportClicks',
};

const recordCampaignClick = async (
  env: Env,
  campaignInput: unknown,
  telegramUserId: number,
  kind: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  const campaign = sanitizeCampaign(campaignInput, 'direct');
  const field = CLICK_FIELD[kind];
  if (!field) return;
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const campaignId = await campaignDocId(campaign);
  const clickDocId = await campaignClickDocId(env, campaign, telegramUserId, kind);
  const now = Date.now();

  const firstClick = await patchFirestoreDocPrecondition(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `${TELEGRAM_CAMPAIGN_CLICK_COLLECTION}/${clickDocId}`,
    { campaign, kind, firstClickedAt: now },
    { exists: false },
    fetchFn,
  ).catch(() => false);
  if (!firstClick) return;

  const existing = await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `${TELEGRAM_CAMPAIGN_COLLECTION}/${campaignId}`,
    fetchFn,
  );
  const current =
    typeof existing?.[field] === 'number' ? (existing[field] as number) : 0;
  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `${TELEGRAM_CAMPAIGN_COLLECTION}/${campaignId}`,
    {
      campaign,
      starts: typeof existing?.starts === 'number' ? existing.starts : 0,
      uniqueStarts: typeof existing?.uniqueStarts === 'number' ? existing.uniqueStarts : 0,
      ...Object.fromEntries(
        Object.entries(CLICK_FIELD).map(([, key]) => [
          key,
          typeof existing?.[key] === 'number' ? existing[key] : 0,
        ]),
      ),
      [field]: current + 1,
      updatedAt: now,
    },
    fetchFn,
  );
};

const sendWelcome = async (
  env: Env,
  chatId: number,
  campaign: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  await sendPrivateMessage(
    env,
    chatId,
    'Welcome to StreamZ.\n\n' +
      'This bot shares the official StreamZ Android release, support links, and update notes. ' +
      'Choose a button below to continue.',
    welcomeKeyboard(campaign),
    fetchFn,
  );
};

const sendDownload = async (
  env: Env,
  chatId: number,
  campaign: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  await sendPrivateMessage(
    env,
    chatId,
    'StreamZ is distributed as a signed Android APK from the official site and GitHub Releases.\n\n' +
      'Open the download page, install the APK, then allow installs from that source once.',
    downloadKeyboard(campaign),
    fetchFn,
  );
};

const sendLatest = async (
  env: Env,
  chatId: number,
  campaign: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  let versionLine = 'The latest signed build is available from GitHub Releases.';
  try {
    const accessToken = await getGoogleAccessToken(env, fetchFn);
    const raw = await getFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      'releasePolicy/latest',
      fetchFn,
    );
    const policy = raw as Partial<ReleasePolicyDoc> | null;
    if (policy?.latestVersion) {
      versionLine = `Latest signed release: StreamZ v${policy.latestVersion}.`;
    }
  } catch {
    // A release read must never stop the user from getting the download link.
  }
  await sendPrivateMessage(
    env,
    chatId,
    `${versionLine}\n\n` +
      'Only install builds from the official StreamZ website or the linked GitHub release.',
    {
      inline_keyboard: [
        [{ text: 'Open latest release', callback_data: callbackData('l', campaign) }],
        [{ text: 'Download page', callback_data: callbackData('d', campaign) }],
      ],
    },
    fetchFn,
  );
};

const sendSupport = async (
  env: Env,
  chatId: number,
  campaign: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  await sendPrivateMessage(
    env,
    chatId,
    `StreamZ support\n\nEmail: ${DEFAULT_SUPPORT_EMAIL}\nTelegram: @Mirmajid01\n\n` +
      'Include your app version and a short description of the issue.',
    supportKeyboard(campaign),
    fetchFn,
  );
};

const sendHelp = async (
  env: Env,
  chatId: number,
  campaign: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  await sendPrivateMessage(
    env,
    chatId,
    'StreamZ bot commands\n\n' +
      '/download — official Android download\n' +
      '/latest — current signed release\n' +
      '/support — contact support\n' +
      '/privacy — privacy information\n' +
      '/help — show this list',
    welcomeKeyboard(campaign),
    fetchFn,
  );
};

const handleCallback = async (
  env: Env,
  query: TelegramCallbackQuery,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  const { kind, campaign } = parseCallbackData(query.data);
  const url =
    kind === 'd'
      ? downloadUrl(env)
      : kind === 'w'
        ? websiteUrl(env)
        : kind === 'l'
          ? apkUrl(env)
          : kind === 's'
            ? supportUrl(env)
            : '';
  if (!url) {
    await telegramRequest(
      env,
      'answerCallbackQuery',
      { callback_query_id: query.id, text: 'That button is not available.', show_alert: false },
      fetchFn,
    );
    return;
  }

  try {
    await recordCampaignClick(env, campaign, query.from.id, kind, fetchFn);
  } catch (error) {
    console.error('[telegram] campaign click record failed:', error);
  }

  await telegramRequest(
    env,
    'answerCallbackQuery',
    { callback_query_id: query.id, url },
    fetchFn,
  );
};

export const processTelegramUpdate = async (
  env: Env,
  update: TelegramUpdate,
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  if (update.callback_query) {
    await handleCallback(env, update.callback_query, fetchFn);
    return;
  }

  const message = update.message;
  if (!message || message.chat.type !== 'private' || !message.from || !message.text) return;

  const chatId = message.chat.id;
  const userId = message.from.id;
  const parts = message.text.trim().split(/\s+/);
  const command = (parts[0] ?? '').toLowerCase().split('@')[0];
  const campaign = command === '/start' ? sanitizeCampaign(parts[1], 'direct') : 'direct';

  if (command === '/start') {
    await recordCampaignStart(env, campaign, userId, fetchFn).catch((error) => {
      console.error('[telegram] campaign start record failed:', error);
    });
    await sendWelcome(env, chatId, campaign, fetchFn);
    return;
  }
  if (command === '/download') {
    await sendDownload(env, chatId, campaign, fetchFn);
    return;
  }
  if (command === '/latest') {
    await sendLatest(env, chatId, campaign, fetchFn);
    return;
  }
  if (command === '/support') {
    await sendSupport(env, chatId, campaign, fetchFn);
    return;
  }
  if (command === '/privacy') {
    await sendPrivateMessage(
      env,
      chatId,
      'StreamZ privacy information\n\n' +
        'Campaign links record only aggregate clicks and an HMAC of the Telegram user ID. ' +
        'Raw Telegram IDs and usernames are not stored by this bot.\n\n' +
        `Read the full policy: ${privacyUrl(env)}`,
      undefined,
      fetchFn,
    );
    return;
  }
  if (command === '/help' || command === '/commands') {
    await sendHelp(env, chatId, campaign, fetchFn);
    return;
  }
  if (command.startsWith('/')) {
    await sendHelp(env, chatId, campaign, fetchFn);
  }
};

export const verifyTelegramWebhookSecret = (request: Request, env: Env): boolean => {
  const expected = cleanString(env.TELEGRAM_WEBHOOK_SECRET, 256);
  const provided = request.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '';
  if (!expected || !provided || expected.length !== provided.length) return false;
  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) {
    mismatch |= expected.charCodeAt(index) ^ provided.charCodeAt(index);
  }
  return mismatch === 0;
};

export const setupTelegramWebhook = async (
  env: Env,
  baseUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ url: string; botUsername: string | null; commandsSet: boolean }> => {
  const secret = cleanString(env.TELEGRAM_WEBHOOK_SECRET, 256);
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
    throw new Error(
      'TELEGRAM_WEBHOOK_SECRET must be 1–256 characters using only A-Z, a-z, 0-9, _ and -.',
    );
  }
  const origin = new URL(baseUrl).origin;
  const webhookUrl = `${origin}${TELEGRAM_WEBHOOK_PATH}`;
  await telegramRequest(
    env,
    'setWebhook',
    {
      url: webhookUrl,
      secret_token: secret,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false,
      max_connections: 10,
    },
    fetchFn,
  );
  const commandsSet = await setTelegramCommands(env, fetchFn);
  const info = await getTelegramBotInfo(env, fetchFn).catch(() => null);
  return { url: webhookUrl, botUsername: info?.username ?? null, commandsSet };
};

export const setTelegramCommands = async (
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> => {
  await telegramRequest(
    env,
    'setMyCommands',
    {
      commands: [
        { command: 'download', description: 'Official Android download' },
        { command: 'latest', description: 'Current signed release' },
        { command: 'support', description: 'Contact StreamZ support' },
        { command: 'privacy', description: 'Privacy information' },
        { command: 'help', description: 'Show bot commands' },
      ],
    },
    fetchFn,
  );
  return true;
};

export const getTelegramWebhookInfo = async (
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<Record<string, unknown> | null> => {
  if (!botToken(env)) return null;
  try {
    return await telegramRequest<Record<string, unknown>>(env, 'getWebhookInfo', {}, fetchFn);
  } catch {
    return null;
  }
};

export const getTelegramChannelMemberCount = async (
  env: Env,
  channelId: string,
  fetchFn: typeof fetch = fetch,
): Promise<number | null> => {
  if (!channelId) return null;
  try {
    const count = await telegramRequest<number>(
      env,
      'getChatMemberCount',
      { chat_id: channelId },
      fetchFn,
    );
    return typeof count === 'number' ? count : null;
  } catch {
    return null;
  }
};

const weeklyCandidate = (
  config: TelegramAutomationConfig,
  now: number,
): { post: TelegramPost; slot: WeeklySlot } | null => {
  if (!config.weeklyPlanEnabled) return null;
  const date = new Date(now);
  const day = date.getUTCDay();
  const slot = WEEKLY_SLOTS.find((item) => item.day === day);
  if (!slot) return null;
  const scheduledAt = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    slot.hour,
    0,
    0,
    0,
  );
  // A cron outage should not dump a stale post at an unrelated time.
  if (now < scheduledAt || now - scheduledAt > 6 * 3_600_000) return null;
  const slotKey = `${slot.key}:${todayUtcKey(now)}`;
  if (config.lastWeeklySlots.includes(slotKey)) return null;
  return {
    slot,
    post: {
      id: `weekly_${slotKey}`,
      text: sanitizeTelegramText(slot.text),
      campaign: sanitizeCampaign(`weekly_${slot.key}`),
      publishAt: scheduledAt,
      status: 'scheduled',
      kind: 'weekly',
      createdAt: now,
    },
  };
};

const releaseCandidate = async (
  env: Env,
  config: TelegramAutomationConfig,
  now: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ post: TelegramPost; version: string } | null> => {
  if (!config.lastReleaseAnnouncedVersion && !config.announceCurrentReleaseOnFirstRun) {
    return null;
  }
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const raw = await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    'releasePolicy/latest',
    fetchFn,
  );
  const policy = raw as Partial<ReleasePolicyDoc> | null;
  const version = cleanString(policy?.latestVersion, 32);
  if (!version) return null;
  const baseline = config.lastReleaseAnnouncedVersion;
  if (baseline && compareVersions(version, baseline) <= 0) return null;
  const summary = cleanString(policy?.releaseNotes, 600) || 'Bug fixes and improvements.';
  const text = sanitizeTelegramText(
    `StreamZ v${version} is live\n\n${summary}\n\n` +
      'The latest signed Android build is available now. Tap below to get it.',
  );
  return {
    version,
    post: {
      id: `release_${sanitizeCampaign(version)}`,
      text,
      campaign: sanitizeCampaign(`release_${version}`),
      publishAt: now,
      status: 'scheduled',
      kind: 'release',
      createdAt: now,
    },
  };
};

const dueCustomPost = (
  config: TelegramAutomationConfig,
  now: number,
): TelegramPost | null => {
  const due = config.posts
    .filter((post) => post.status === 'scheduled' && post.publishAt <= now)
    .sort((a, b) => a.publishAt - b.publishAt);
  return due[0] ?? null;
};

const postsPublishedToday = (config: TelegramAutomationConfig, now: number): number => {
  const day = todayUtcKey(now);
  return config.posts.filter(
    (post) =>
      post.status === 'published' &&
      typeof post.publishedAt === 'number' &&
      todayUtcKey(post.publishedAt) === day,
  ).length;
};

const markPost = (
  config: TelegramAutomationConfig,
  post: TelegramPost,
): TelegramAutomationConfig => ({
  ...config,
  posts: [post, ...config.posts.filter((item) => item.id !== post.id)].slice(0, 60),
  lastPublishedAt: post.publishedAt ?? config.lastPublishedAt,
  lastReleaseAnnouncedVersion:
    post.kind === 'release' && post.status === 'published'
      ? post.campaign.replace(/^release_/, '').replace(/_/g, '.')
      : config.lastReleaseAnnouncedVersion,
});

const publishCandidate = async (
  env: Env,
  config: TelegramAutomationConfig,
  post: TelegramPost,
  now: number,
  dryRun: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<{ messageId: number; config: TelegramAutomationConfig }> => {
  const channelId = configuredChannelId(config, env);
  if (!channelId) throw new Error('Set a Telegram channel in the admin console first.');

  const channelEnv: Env = { ...env, TELEGRAM_CHANNEL_ID: channelId };
  const messageId = dryRun
    ? 0
    : await sendChannelMessage(channelEnv, post.text, post.campaign, fetchFn);

  const published: TelegramPost = {
    ...post,
    status: dryRun ? 'scheduled' : 'published',
    publishedAt: dryRun ? undefined : now,
    messageId: dryRun ? undefined : messageId,
  };
  const nextConfig = markPost(config, published);
  if (!dryRun) {
    await writeTelegramConfig(env, nextConfig, fetchFn);
  }
  return { messageId, config: nextConfig };
};

const dueSlotKeyFromPost = (post: TelegramPost): string =>
  post.id.startsWith('weekly_') ? post.id.slice('weekly_'.length) : '';

export const runTelegramAutomation = async (
  env: Env,
  options: { nowMs?: number; dryRun?: boolean; force?: boolean } = {},
  fetchFn: typeof fetch = fetch,
): Promise<TelegramAutomationResult> => {
  const now = options.nowMs ?? nowMsDefault();
  const dryRun = Boolean(options.dryRun);
  if (!botToken(env)) {
    return {
      checkedAt: now,
      dryRun,
      configured: false,
      published: false,
      skippedReason: 'bot-token-or-channel-missing',
    };
  }
  if (!publishingEnabled(env) && !dryRun) {
    return {
      checkedAt: now,
      dryRun,
      configured: Boolean(cleanString(env.TELEGRAM_CHANNEL_ID, 200)),
      published: false,
      skippedReason: 'TELEGRAM_PUBLISHING_ENABLED is false',
    };
  }
  let config = await readTelegramConfig(env, fetchFn);
  const channelId = configuredChannelId(config, env);
  const configured = Boolean(botToken(env) && channelId);

  if (!configured) {
    return {
      checkedAt: now,
      dryRun,
      configured: false,
      published: false,
      skippedReason: 'bot-token-or-channel-missing',
    };
  }
  if (!config.enabled && !options.force) {
    return {
      checkedAt: now,
      dryRun,
      configured,
      published: false,
      skippedReason: 'publishing-disabled-in-config',
    };
  }

  // Seed the release baseline once, so enabling the bot does not retroactively
  // announce a release that subscribers already know about.
  if (!config.lastReleaseAnnouncedVersion && !config.announceCurrentReleaseOnFirstRun) {
    try {
      const accessToken = await getGoogleAccessToken(env, fetchFn);
      const raw = await getFirestoreDoc(
        env.FIREBASE_PROJECT_ID,
        accessToken,
        'releasePolicy/latest',
        fetchFn,
      );
      const version = cleanString((raw as Partial<ReleasePolicyDoc> | null)?.latestVersion, 32);
      if (version) {
        config = { ...config, lastReleaseAnnouncedVersion: version };
        if (!dryRun) await writeTelegramConfig(env, config, fetchFn);
      }
    } catch (error) {
      console.error('[telegram] release baseline seed failed:', error);
    }
  }

  if (!options.force) {
    const publishedToday = postsPublishedToday(config, now);
    if (publishedToday >= config.maxPostsPerDay) {
      return {
        checkedAt: now,
        dryRun,
        configured,
        published: false,
        skippedReason: 'daily-post-limit-reached',
      };
    }
    const gapMs = config.minGapHours * 3_600_000;
    if (config.lastPublishedAt > 0 && now - config.lastPublishedAt < gapMs) {
      return {
        checkedAt: now,
        dryRun,
        configured,
        published: false,
        skippedReason: 'minimum-gap-not-elapsed',
      };
    }
  }

  let candidate = dueCustomPost(config, now);
  let releaseVersion: string | null = null;
  if (!candidate) {
    const release = await releaseCandidate(env, config, now, fetchFn);
    if (release) {
      candidate = release.post;
      releaseVersion = release.version;
    }
  }
  if (!candidate) {
    candidate = weeklyCandidate(config, now)?.post ?? null;
  }
  if (!candidate) {
    return {
      checkedAt: now,
      dryRun,
      configured,
      published: false,
      skippedReason: 'nothing-due',
    };
  }

  try {
    const result = await publishCandidate(env, config, candidate, now, dryRun, fetchFn);
    let nextConfig = result.config;
    if (!dryRun && candidate.kind === 'weekly') {
      const slotKey = dueSlotKeyFromPost(candidate);
      nextConfig = {
        ...nextConfig,
        lastWeeklySlots: [...nextConfig.lastWeeklySlots, slotKey].slice(-20),
      };
      await writeTelegramConfig(env, nextConfig, fetchFn);
    }
    if (!dryRun && releaseVersion) {
      nextConfig = { ...nextConfig, lastReleaseAnnouncedVersion: releaseVersion };
      await writeTelegramConfig(env, nextConfig, fetchFn);
    }
    return {
      checkedAt: now,
      dryRun,
      configured,
      published: !dryRun,
      post: {
        id: candidate.id,
        campaign: candidate.campaign,
        kind: candidate.kind,
        text: candidate.text,
      },
      ...(result.messageId ? { messageId: result.messageId } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failed: TelegramPost = {
      ...candidate,
      status: 'failed',
      error: message.slice(0, 300),
    };
    if (!dryRun) {
      const nextConfig = {
        ...config,
        posts: [failed, ...config.posts.filter((item) => item.id !== failed.id)].slice(0, 60),
      };
      await writeTelegramConfig(env, nextConfig, fetchFn).catch((writeError) => {
        console.error('[telegram] failed to persist failed post:', writeError);
      });
    }
    throw new Error(`Telegram publish failed: ${message}`);
  }
};

export interface TelegramAdminOverview {
  configured: boolean;
  publishingGloballyEnabled: boolean;
  channelId: string;
  botUsername: string | null;
  memberCount: number | null;
  webhookUrl: string | null;
  pendingUpdateCount: number | null;
  lastError: string | null;
  config: TelegramAutomationConfig;
  posts: TelegramPost[];
  campaigns: TelegramCampaign[];
}

const readCampaigns = async (
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<TelegramCampaign[]> => {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  try {
    const rows = await runFirestoreQuery(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      {
        from: [{ collectionId: TELEGRAM_CAMPAIGN_COLLECTION }],
        orderBy: [{ field: { fieldPath: 'updatedAt' }, direction: 'DESCENDING' }],
        limit: 40,
      },
      fetchFn,
    );
    return rows.map((row) => ({
      campaign: cleanString(row.data.campaign, 80) || row.id,
      starts: typeof row.data.starts === 'number' ? row.data.starts : 0,
      uniqueStarts: typeof row.data.uniqueStarts === 'number' ? row.data.uniqueStarts : 0,
      downloadClicks:
        typeof row.data.downloadClicks === 'number' ? row.data.downloadClicks : 0,
      websiteClicks:
        typeof row.data.websiteClicks === 'number' ? row.data.websiteClicks : 0,
      latestClicks: typeof row.data.latestClicks === 'number' ? row.data.latestClicks : 0,
      supportClicks: typeof row.data.supportClicks === 'number' ? row.data.supportClicks : 0,
      updatedAt: typeof row.data.updatedAt === 'number' ? row.data.updatedAt : 0,
    }));
  } catch (error) {
    console.error('[telegram] campaign query failed:', error);
    return [];
  }
};

export const getTelegramAdminOverview = async (
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<TelegramAdminOverview> => {
  const config = await readTelegramConfig(env, fetchFn);
  const channelId = configuredChannelId(config, env);
  const [botInfo, memberCount, webhookInfo, campaigns] = await Promise.all([
    getTelegramBotInfo(env, fetchFn).catch(() => null),
    getTelegramChannelMemberCount(env, channelId, fetchFn),
    getTelegramWebhookInfo(env, fetchFn),
    readCampaigns(env, fetchFn),
  ]);
  const lastError =
    typeof webhookInfo?.last_error_message === 'string'
      ? webhookInfo.last_error_message
      : null;
  return {
    configured: Boolean(botToken(env) && channelId),
    publishingGloballyEnabled: publishingEnabled(env),
    channelId,
    botUsername: botInfo?.username ?? null,
    memberCount,
    webhookUrl: typeof webhookInfo?.url === 'string' ? webhookInfo.url : null,
    pendingUpdateCount:
      typeof webhookInfo?.pending_update_count === 'number'
        ? webhookInfo.pending_update_count
        : null,
    lastError,
    config,
    posts: config.posts.slice(0, 30),
    campaigns,
  };
};

export interface TelegramConfigUpdate {
  enabled?: boolean;
  weeklyPlanEnabled?: boolean;
  announceCurrentReleaseOnFirstRun?: boolean;
  channelId?: string;
  maxPostsPerDay?: number;
  minGapHours?: number;
}

const validateChannelId = (value: string): string => {
  const channel = cleanString(value, 200);
  if (!channel) return '';
  if (/^@[A-Za-z][A-Za-z0-9_]{3,63}$/.test(channel)) return channel;
  if (/^-100\d{5,20}$/.test(channel)) return channel;
  throw new Error('Channel must be a public @username or a numeric -100… channel ID.');
};

export const updateTelegramConfig = async (
  env: Env,
  input: TelegramConfigUpdate,
  fetchFn: typeof fetch = fetch,
): Promise<TelegramAutomationConfig> => {
  const current = await readTelegramConfig(env, fetchFn);
  const next: TelegramAutomationConfig = {
    ...current,
    ...(typeof input.enabled === 'boolean' ? { enabled: input.enabled } : {}),
    ...(typeof input.weeklyPlanEnabled === 'boolean'
      ? { weeklyPlanEnabled: input.weeklyPlanEnabled }
      : {}),
    ...(typeof input.announceCurrentReleaseOnFirstRun === 'boolean'
      ? { announceCurrentReleaseOnFirstRun: input.announceCurrentReleaseOnFirstRun }
      : {}),
    ...(typeof input.channelId === 'string'
      ? { channelId: validateChannelId(input.channelId) }
      : {}),
    ...(typeof input.maxPostsPerDay === 'number'
      ? { maxPostsPerDay: clampInt(input.maxPostsPerDay, current.maxPostsPerDay, 1, 10) }
      : {}),
    ...(typeof input.minGapHours === 'number'
      ? { minGapHours: clampInt(input.minGapHours, current.minGapHours, 0, 72) }
      : {}),
  };
  await writeTelegramConfig(env, next, fetchFn);
  return next;
};

export interface TelegramPostInput {
  text?: unknown;
  campaign?: unknown;
  publishAt?: unknown;
}

export const addTelegramPost = async (
  env: Env,
  input: TelegramPostInput,
  fetchFn: typeof fetch = fetch,
): Promise<TelegramPost> => {
  const text = sanitizeTelegramText(input.text);
  if (text.length < 10) {
    throw new Error('Post text must be at least 10 characters.');
  }
  const campaign = sanitizeCampaign(input.campaign, `post_${randomId().slice(0, 8)}`);
  const publishAtRaw =
    typeof input.publishAt === 'number'
      ? input.publishAt
      : typeof input.publishAt === 'string'
        ? Date.parse(input.publishAt)
        : Date.now();
  const publishAt = Number.isFinite(publishAtRaw) ? publishAtRaw : Date.now();
  const post: TelegramPost = {
    id: randomId(),
    text,
    campaign,
    publishAt,
    status: 'scheduled',
    kind: 'custom',
    createdAt: Date.now(),
  };
  const current = await readTelegramConfig(env, fetchFn);
  await writeTelegramConfig(
    env,
    { ...current, posts: [post, ...current.posts].slice(0, 60) },
    fetchFn,
  );
  return post;
};

export const cancelTelegramPost = async (
  env: Env,
  postId: string,
  fetchFn: typeof fetch = fetch,
): Promise<TelegramPost> => {
  const id = cleanString(postId, 80);
  if (!id) throw new Error('postId is required.');
  const current = await readTelegramConfig(env, fetchFn);
  const existing = current.posts.find((post) => post.id === id);
  if (!existing) throw new Error('Post not found.');
  if (existing.status === 'published') throw new Error('Published posts cannot be cancelled.');
  const cancelled: TelegramPost = { ...existing, status: 'cancelled' };
  await writeTelegramConfig(
    env,
    {
      ...current,
      posts: current.posts.map((post) => (post.id === id ? cancelled : post)),
    },
    fetchFn,
  );
  return cancelled;
};

export const publishTelegramPostNow = async (
  env: Env,
  postId: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ messageId: number; post: TelegramPost }> => {
  const id = cleanString(postId, 80);
  if (!id) throw new Error('postId is required.');
  if (!publishingEnabled(env)) {
    throw new Error('TELEGRAM_PUBLISHING_ENABLED is false in the Worker environment.');
  }
  const current = await readTelegramConfig(env, fetchFn);
  if (!configuredChannelId(current, env)) {
    throw new Error('Set a Telegram channel in the admin console first.');
  }
  const existing = current.posts.find((post) => post.id === id);
  if (!existing) throw new Error('Post not found.');
  if (existing.status === 'published') throw new Error('Post was already published.');
  if (existing.status === 'cancelled') throw new Error('Cancelled posts cannot be published.');

  const now = Date.now();
  const post: TelegramPost = { ...existing, publishAt: now, status: 'scheduled' };
  const result = await publishCandidate(env, current, post, now, false, fetchFn);
  const published = result.config.posts.find((item) => item.id === id) ?? post;
  return { messageId: result.messageId, post: published };
};

export const sendTelegramTestPost = async (
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<{ messageId: number; botUsername: string | null }> => {
  if (!publishingEnabled(env)) {
    throw new Error('TELEGRAM_PUBLISHING_ENABLED is false in the Worker environment.');
  }
  const config = await readTelegramConfig(env, fetchFn);
  const channelId = configuredChannelId(config, env);
  if (!channelId) throw new Error('Set a Telegram channel in the admin console first.');
  const channelEnv: Env = { ...env, TELEGRAM_CHANNEL_ID: channelId };
  const botInfo = await getTelegramBotInfo(env, fetchFn).catch(() => null);
  const messageId = await sendChannelMessage(
    channelEnv,
    'StreamZ is ready.\n\n' +
      'This is a test post from the StreamZ Telegram bot. If you can see the ' +
      'download button, the bot has permission to post in this channel.',
    'setup_test',
    fetchFn,
  );
  return { messageId, botUsername: botInfo?.username ?? null };
};
