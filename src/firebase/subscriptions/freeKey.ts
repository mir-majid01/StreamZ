import { getAuth } from '@react-native-firebase/auth';
import { NOTIFICATIONS_CONFIG, PLAY_INTEGRITY_CONFIG } from '@/src/config/env';
import { getInstallationId } from '@/src/firebase/installation/installationId';
import { canonicalPlaintext } from '@/src/firebase/subscriptions/keyFormat';
import {
  requestPlayIntegrityToken,
  type PlayIntegrityTokenResult,
} from '@/src/utils/apkIntegrity';

export type FreeKeyLaunchResult =
  | {
      ok: true;
      launchUrl: string;
      mode: 'static' | 'api';
      durationHours: number;
      cooldownHours: number;
    }
  | {
      ok: false;
      code: string;
      message: string;
      retryAfterMs?: number;
    };

const REQUEST_TIMEOUT_MS = 12_000;

/**
 * Formats a cooldown duration in milliseconds for inline user copy (e.g. "14h 20m").
 */
export function formatCooldownWait(ms: number): string {
  const totalMin = Math.max(1, Math.ceil(ms / 60_000));
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${mins}m`;
}

/**
 * Parses `streamz://activate?key=XXXXX-XXXXX-XXXXX-XXXXX` (or `stream.z://activate?key=...`)
 * into a canonical key string. Rejects all other schemes/hosts and malformed keys.
 */
export function parseActivationDeepLink(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  const match = trimmed.match(/^(?:streamz|stream\.z):\/\/activate\/?(?:\?([^#]+))?/i);
  if (!match || !match[1]) return null;
  try {
    const params = new URLSearchParams(match[1]);
    const rawKey = params.get('key');
    return canonicalPlaintext(rawKey);
  } catch {
    return null;
  }
}

type PendingListener = (key: string | null) => void;
let pendingActivationKey: string | null = null;
const listeners = new Set<PendingListener>();

export function setPendingFreeKey(key: string): void {
  const canonical = canonicalPlaintext(key);
  if (!canonical) return;
  pendingActivationKey = canonical;
  for (const listener of listeners) listener(canonical);
}

export function peekPendingFreeKey(): string | null {
  return pendingActivationKey;
}

export function consumePendingFreeKey(): string | null {
  const value = pendingActivationKey;
  pendingActivationKey = null;
  if (value !== null) {
    for (const listener of listeners) listener(null);
  }
  return value;
}

export function subscribePendingFreeKey(listener: PendingListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetPendingFreeKeyForTest(): void {
  pendingActivationKey = null;
  listeners.clear();
}

export interface RequestFreeKeyOptions {
  workerUrl?: string;
  fetchFn?: typeof fetch;
  getIdToken?: () => Promise<string | null>;
  getInstallId?: () => Promise<string>;
  requestIntegrity?: (nonce: string, cloudProjectNumber: string) => Promise<PlayIntegrityTokenResult>;
  cloudProjectNumber?: string;
}

const INTEGRITY_NONCE_TIMEOUT_MS = 5_000;

async function collectPlayIntegrityFields(params: {
  workerUrl: string;
  idToken: string;
  fetchImpl: typeof fetch;
  requestIntegrity: (nonce: string, cloudProjectNumber: string) => Promise<PlayIntegrityTokenResult>;
  cloudProjectNumber: string;
}): Promise<{ integrityNonce?: string; integrityToken?: string; integrityError?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), INTEGRITY_NONCE_TIMEOUT_MS);
  try {
    const res = await params.fetchImpl(`${params.workerUrl}/integrity/nonce`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.idToken}`,
      },
      body: JSON.stringify({ purpose: 'free-key' }),
      signal: controller.signal,
    });
    if (!res.ok) return {};
    const data = (await res.json().catch(() => ({}))) as {
      mode?: unknown;
      nonce?: unknown;
      cloudProjectNumber?: unknown;
    };
    if (data.mode === 'off') return {};
    const nonce = typeof data.nonce === 'string' ? data.nonce.trim() : '';
    if (!nonce) return {};
    const projectNum =
      typeof data.cloudProjectNumber === 'string' && data.cloudProjectNumber.trim()
        ? data.cloudProjectNumber.trim()
        : params.cloudProjectNumber;
    if (!projectNum) return { integrityNonce: nonce, integrityError: 'MISSING_PROJECT_NUMBER' };

    const tokenRes = await params.requestIntegrity(nonce, projectNum);
    if (tokenRes.ok && tokenRes.token) {
      return { integrityNonce: nonce, integrityToken: tokenRes.token };
    }
    return {
      integrityNonce: nonce,
      integrityError: tokenRes.errorCode || 'TOKEN_FAILED',
    };
  } catch {
    return { integrityError: 'NONCE_FETCH_FAILED' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calls the Cloudflare Worker to create a single-use free-key launch session before opening
 * Link$terr in the browser. Keeps Firebase ID tokens out of browser URLs and surfaces
 * cooldown/configuration messages immediately before the user sits through ads.
 */
export async function requestFreeKeyLaunchUrl(
  options: RequestFreeKeyOptions = {},
): Promise<FreeKeyLaunchResult> {
  const workerUrl = (options.workerUrl ?? NOTIFICATIONS_CONFIG.workerUrl).trim().replace(/\/+$/, '');
  if (!workerUrl || !/^https:\/\//i.test(workerUrl)) {
    return {
      ok: false,
      code: 'UNCONFIGURED',
      message: 'Free key service is not configured in this build.',
    };
  }

  let idToken: string | null = null;
  try {
    if (options.getIdToken) {
      idToken = await options.getIdToken();
    } else {
      const current = getAuth().currentUser;
      idToken = current ? await current.getIdToken() : null;
    }
  } catch {
    idToken = null;
  }

  if (!idToken) {
    return {
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Sign in with Google first to request a free key.',
    };
  }

  let installationId: string;
  try {
    installationId = options.getInstallId ? await options.getInstallId() : await getInstallationId();
  } catch {
    return {
      ok: false,
      code: 'INVALID_INSTALLATION',
      message: 'Could not read device ID. Restart the app and try again.',
    };
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const projectNumber = (options.cloudProjectNumber ?? PLAY_INTEGRITY_CONFIG.cloudProjectNumber).trim();
  const integrityFields =
    projectNumber && (PLAY_INTEGRITY_CONFIG.enabled || options.cloudProjectNumber)
      ? await collectPlayIntegrityFields({
          workerUrl,
          idToken,
          fetchImpl,
          requestIntegrity: options.requestIntegrity ?? requestPlayIntegrityToken,
          cloudProjectNumber: projectNumber,
        })
      : {};

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetchImpl(`${workerUrl}/free-key/start-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        installationId,
        ...integrityFields,
      }),
      signal: controller.signal,
    });

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      launchUrl?: unknown;
      mode?: unknown;
      durationHours?: unknown;
      cooldownHours?: unknown;
      error?: unknown;
      code?: unknown;
      retryAfterMs?: unknown;
    };

    if (!res.ok) {
      const retryAfterMs =
        typeof data.retryAfterMs === 'number' && Number.isFinite(data.retryAfterMs)
          ? data.retryAfterMs
          : undefined;
      const fallbackMsg =
        res.status === 429 && retryAfterMs
          ? `Free key cooldown active. Next 24h key available in ${formatCooldownWait(retryAfterMs)}.`
          : 'Could not open the free key page right now. Please try again.';
      return {
        ok: false,
        code: typeof data.code === 'string' ? data.code : `HTTP_${res.status}`,
        message: typeof data.error === 'string' && data.error.trim() ? data.error.trim() : fallbackMsg,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      };
    }

    const launchUrl = typeof data.launchUrl === 'string' ? data.launchUrl.trim() : '';
    if (!launchUrl || !/^https:\/\//i.test(launchUrl)) {
      return {
        ok: false,
        code: 'INVALID_LAUNCH_URL',
        message: 'Server returned an invalid verification link. Try again shortly.',
      };
    }

    return {
      ok: true,
      launchUrl,
      mode: data.mode === 'api' ? 'api' : 'static',
      durationHours: typeof data.durationHours === 'number' ? data.durationHours : 24,
      cooldownHours: typeof data.cooldownHours === 'number' ? data.cooldownHours : 20,
    };
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      code: aborted ? 'TIMEOUT' : 'NETWORK_ERROR',
      message: aborted
        ? 'Request timed out. Check your internet connection and try again.'
        : 'Could not reach the free key server. Check your connection and try again.',
    };
  } finally {
    clearTimeout(timer);
  }
}
