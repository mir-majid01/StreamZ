import {
  getFirestoreDoc,
  patchFirestoreDoc,
  runFirestoreQuery,
} from './firestoreRest.js';
import { getGoogleAccessToken } from './googleAuth.js';
import type { Env } from './types.js';

const KEY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const DAY_MS = 86_400_000;
const encoder = new TextEncoder();

export interface VipKeySummary {
  keyId: string;
  status: string;
  durationDays: number;
  createdAt: number | null;
  createdBy: string | null;
  batchLabel: string | null;
  uid: string | null;
  activatedAt: number | null;
  expiresAt: number | null;
}

export interface VipCatalogConfig {
  enabled: boolean;
  playlistUrl: string;
  title: string;
  telegramChannels: string[];
  teraboxLinks: string[];
  updatedAt: number | null;
  updatedBy: string | null;
}

const TERABOX_SHARE_DOMAINS = [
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

function readStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const value = entry.trim();
    if (value && !out.includes(value)) out.push(value);
  }
  return out.slice(0, 50);
}

function normalizeTelegramChannels(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error('telegramChannels must be an array of public channel usernames');
  }
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      throw new Error('telegramChannels entries must be strings');
    }
    const channel = entry
      .trim()
      .replace(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\//i, '')
      .replace(/^s\//i, '')
      .split(/[/?#]/)[0]
      .replace(/^@/, '')
      .trim();
    if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(channel)) {
      throw new Error(`Invalid Telegram channel: ${entry}`);
    }
    if (out.some((existing) => existing.toLowerCase() === channel.toLowerCase())) continue;
    if (out.length >= 20) throw new Error('At most 20 Telegram channels are allowed');
    out.push(channel);
  }
  return out;
}

function normalizeTeraboxLinks(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error('teraboxLinks must be an array of public share links');
  }
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      throw new Error('teraboxLinks entries must be strings');
    }
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const normalized = trimmed.replace(/^http:\/\//i, 'https://');
    if (normalized.length > 500) throw new Error('Terabox links must be <= 500 characters');
    let parsed: URL;
    try {
      parsed = new URL(normalized);
    } catch {
      throw new Error(`Invalid Terabox link: ${entry}`);
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (
      parsed.protocol !== 'https:' ||
      !TERABOX_SHARE_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))
    ) {
      throw new Error(`Unsupported Terabox link host: ${host}`);
    }
    if (!out.includes(normalized)) out.push(normalized);
    if (out.length > 20) throw new Error('At most 20 Terabox links are allowed');
  }
  return out;
}

export function generateCanonicalVipBody(): string {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  let body = '';
  for (let i = 0; i < bytes.length; i += 1) {
    // Reject >= 248 so 248 % 31 === 0 gives zero modulo bias on the 31-char alphabet.
    let v = bytes[i];
    if (v >= 248) {
      const retry = new Uint8Array(1);
      do {
        crypto.getRandomValues(retry);
        v = retry[0];
      } while (v >= 248);
    }
    if (i > 0 && i % 5 === 0) body += '-';
    body += KEY_ALPHABET[v % KEY_ALPHABET.length];
  }
  return body;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function generateVipKeys(
  env: Env,
  params: { count?: number; durationDays?: number; batchLabel?: string; actor?: string | null },
  fetchFn: typeof fetch = fetch,
): Promise<{ keys: string[]; durationDays: number; batchLabel: string | null }> {
  const count = Math.min(50, Math.max(1, Math.floor(Number(params.count ?? 5) || 5)));
  const durationDays = Math.min(
    3650,
    Math.max(1, Math.floor(Number(params.durationDays ?? 30) || 30)),
  );
  const durationMs = durationDays * DAY_MS;
  const batchLabel =
    typeof params.batchLabel === 'string' && params.batchLabel.trim()
      ? params.batchLabel.trim().slice(0, 60)
      : null;
  const actor = params.actor?.trim() || 'worker-admin';
  const now = Date.now();
  const accessToken = await getGoogleAccessToken(env, fetchFn);

  const keys: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const body = generateCanonicalVipBody();
    const keyHash = await sha256Hex(body);
    await patchFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      `vipKeys/${keyHash}`,
      {
        keyHash,
        status: 'UNUSED',
        durationDays,
        durationMs,
        createdAt: now,
        createdBy: actor,
        batchLabel,
        activatedAt: null,
        expiresAt: null,
        uid: null,
        installationId: null,
        lastValidatedAt: null,
      },
      fetchFn,
    );
    keys.push(`VIP-${body}`);
  }

  return { keys, durationDays, batchLabel };
}

export async function listVipKeys(
  env: Env,
  limit = 40,
  fetchFn: typeof fetch = fetch,
): Promise<VipKeySummary[]> {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const rows = await runFirestoreQuery(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    {
      from: [{ collectionId: 'vipKeys' }],
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: Math.min(100, Math.max(1, limit)),
    },
    fetchFn,
  );

  return rows.map((row) => ({
    keyId: row.id,
    status: String(row.data.status ?? 'UNUSED'),
    durationDays: Number(row.data.durationDays ?? 30),
    createdAt: typeof row.data.createdAt === 'number' ? row.data.createdAt : null,
    createdBy: typeof row.data.createdBy === 'string' ? row.data.createdBy : null,
    batchLabel: typeof row.data.batchLabel === 'string' ? row.data.batchLabel : null,
    uid: typeof row.data.uid === 'string' ? row.data.uid : null,
    activatedAt: typeof row.data.activatedAt === 'number' ? row.data.activatedAt : null,
    expiresAt: typeof row.data.expiresAt === 'number' ? row.data.expiresAt : null,
  }));
}

export async function revokeVipKey(
  env: Env,
  keyId: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ revoked: boolean; uid: string | null }> {
  const cleanId = keyId.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanId)) {
    throw new Error('keyId must be a 64-char SHA-256 key document id');
  }
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const existing = await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `vipKeys/${cleanId}`,
    fetchFn,
  );
  if (!existing) return { revoked: false, uid: null };

  const uid = typeof existing.uid === 'string' ? existing.uid : null;
  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `vipKeys/${cleanId}`,
    { status: 'REVOKED', expiresAt: null },
    fetchFn,
  );
  if (uid && /^[A-Za-z0-9_.-]+$/.test(uid)) {
    const userDoc = await getFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      `users/${uid}`,
      fetchFn,
    );
    if (userDoc && userDoc.vipKeyId === cleanId) {
      await patchFirestoreDoc(
        env.FIREBASE_PROJECT_ID,
        accessToken,
        `users/${uid}`,
        { vipKeyId: null, vipExpiresAt: null },
        fetchFn,
      );
    }
  }
  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `adminAudit/vip-revoke-${cleanId.slice(0, 12)}-${Date.now()}`,
    { action: 'vip_revoke', keyId: cleanId, uid, createdAt: Date.now() },
    fetchFn,
  ).catch(() => undefined);
  return { revoked: true, uid };
}

export async function getVipCatalogConfig(
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<VipCatalogConfig> {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const doc = await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    'vipConfig/catalog',
    fetchFn,
  );
  return {
    enabled: Boolean(doc?.enabled),
    playlistUrl: typeof doc?.playlistUrl === 'string' ? doc.playlistUrl : '',
    title: typeof doc?.title === 'string' && doc.title.trim() ? doc.title.trim() : 'VIP Streams',
    telegramChannels: readStringList(doc?.telegramChannels),
    teraboxLinks: readStringList(doc?.teraboxLinks),
    updatedAt: typeof doc?.updatedAt === 'number' ? doc.updatedAt : null,
    updatedBy: typeof doc?.updatedBy === 'string' ? doc.updatedBy : null,
  };
}

export async function updateVipCatalogConfig(
  env: Env,
  params: {
    enabled?: boolean;
    playlistUrl?: string;
    title?: string;
    telegramChannels?: string[];
    teraboxLinks?: string[];
    actor?: string | null;
  },
  fetchFn: typeof fetch = fetch,
): Promise<VipCatalogConfig> {
  const url = typeof params.playlistUrl === 'string' ? params.playlistUrl.trim() : '';
  if (url) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('playlistUrl must be a valid https:// URL');
    }
    if (parsed.protocol !== 'https:' || url.length > 2048) {
      throw new Error('playlistUrl must be an https:// URL <= 2048 characters');
    }
  }
  const title =
    typeof params.title === 'string' && params.title.trim()
      ? params.title.trim().slice(0, 60)
      : 'VIP Streams';
  const enabled = Boolean(params.enabled);
  const telegramChannels = normalizeTelegramChannels(params.telegramChannels);
  const teraboxLinks = normalizeTeraboxLinks(params.teraboxLinks);
  const updatedAt = Date.now();
  const updatedBy = params.actor?.trim() || 'worker-admin';

  const accessToken = await getGoogleAccessToken(env, fetchFn);
  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    'vipConfig/catalog',
    {
      enabled,
      playlistUrl: url,
      title,
      updatedAt,
      updatedBy,
      ...(telegramChannels !== undefined ? { telegramChannels } : {}),
      ...(teraboxLinks !== undefined ? { teraboxLinks } : {}),
    },
    fetchFn,
  );

  return {
    enabled,
    playlistUrl: url,
    title,
    telegramChannels: telegramChannels ?? [],
    teraboxLinks: teraboxLinks ?? [],
    updatedAt,
    updatedBy,
  };
}
