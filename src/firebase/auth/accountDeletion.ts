import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAuth } from '@react-native-firebase/auth';
import { NOTIFICATIONS_CONFIG } from '@/src/config/env';
import { signOut } from '@/src/firebase/auth/googleAuth';
import { clearSealedAccessCache } from '@/src/firebase/subscriptions/offlineCache';
import { clearActivationKey } from '@/src/firebase/subscriptions/savedKey';
import { clearCachedVipSession } from '@/src/firebase/vip/api';
import { mangaLibraryKeyFor } from '@/src/hooks/useMangaLibrary';
import { DownloadService } from '@/src/services/DownloadService';
import { clearPersonalNvidiaApiKey } from '@/src/services/MovieAiService';
import { clearReopenResume } from '@/src/utils/reopenResume';
import { WATCH_HISTORY_STORAGE_KEY } from '@/src/utils/watchHistory';

const REQUEST_TIMEOUT_MS = 12_000;

export type DeletionRequestOutcome =
  | {
      ok: true;
      email: string;
      expiresAt: number;
    }
  | {
      ok: false;
      code: string;
      message: string;
      retryAfterSec?: number;
    };

export type DeletionStatusOutcome = {
  deleted: boolean;
  status:
    | 'none'
    | 'pending'
    | 'processing'
    | 'completed'
    | 'cancelled'
    | 'expired'
    | 'unknown';
  email?: string;
  expiresAt?: number;
};

async function getCallerToken(): Promise<string | null> {
  const user = getAuth().currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken();
  } catch {
    return null;
  }
}

export async function requestAccountDeletionEmail(options: {
  reason?: string;
  keepDownloads?: boolean;
  fetchFn?: typeof fetch;
}): Promise<DeletionRequestOutcome> {
  const workerUrl = NOTIFICATIONS_CONFIG.workerUrl.trim().replace(/\/+$/, '');
  if (!workerUrl) {
    return {
      ok: false,
      code: 'UNCONFIGURED',
      message: 'Account deletion service URL is not configured in this build.',
    };
  }

  const idToken = await getCallerToken();
  if (!idToken) {
    return {
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Please sign in again before deleting your account.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const fetchImpl = options.fetchFn ?? fetch;

  try {
    const res = await fetchImpl(`${workerUrl}/account/delete/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        reason: options.reason ?? '',
        keepDownloads: Boolean(options.keepDownloads),
      }),
      signal: controller.signal,
    });

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      email?: unknown;
      expiresAt?: unknown;
      code?: unknown;
      error?: unknown;
      retryAfterSec?: unknown;
    };

    if (!res.ok) {
      return {
        ok: false,
        code: typeof data.code === 'string' ? data.code : 'REQUEST_FAILED',
        message:
          typeof data.error === 'string' && data.error.trim()
            ? data.error
            : 'Unable to send confirmation email right now. Please try again.',
        retryAfterSec:
          typeof data.retryAfterSec === 'number' ? data.retryAfterSec : undefined,
      };
    }

    return {
      ok: true,
      email:
        typeof data.email === 'string'
          ? data.email
          : getAuth().currentUser?.email ?? 'your email',
      expiresAt:
        typeof data.expiresAt === 'number'
          ? data.expiresAt
          : Date.now() + 30 * 60_000,
    };
  } catch (err) {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message:
        err instanceof Error && err.name === 'AbortError'
          ? 'Confirmation email request timed out. Check your connection and retry.'
          : 'Could not reach StreamZ server. Check your internet connection and retry.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkAccountDeletionStatus(
  fetchFn: typeof fetch = fetch,
): Promise<DeletionStatusOutcome> {
  const user = getAuth().currentUser;
  if (!user) {
    return { deleted: true, status: 'completed' };
  }

  // Reloading first catches confirmed Firebase Auth account deletion immediately.
  try {
    await user.reload();
  } catch (err) {
    const code = String((err as { code?: unknown })?.code ?? '').toLowerCase();
    if (
      code.includes('user-not-found') ||
      code.includes('user-disabled') ||
      code.includes('user-token-revoked') ||
      code.includes('invalid-user-token')
    ) {
      return { deleted: true, status: 'completed' };
    }
  }

  const workerUrl = NOTIFICATIONS_CONFIG.workerUrl.trim().replace(/\/+$/, '');
  const idToken = await getCallerToken();
  if (!workerUrl || !idToken) {
    return { deleted: false, status: 'unknown' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchFn(`${workerUrl}/account/delete/status`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
      signal: controller.signal,
    });
    if (!res.ok) return { deleted: false, status: 'unknown' };
    const data = (await res.json().catch(() => ({}))) as {
      status?: unknown;
      email?: unknown;
      expiresAt?: unknown;
    };
    const st =
      data.status === 'pending' ||
      data.status === 'processing' ||
      data.status === 'completed' ||
      data.status === 'cancelled' ||
      data.status === 'expired' ||
      data.status === 'none'
        ? data.status
        : 'unknown';
    return {
      deleted: st === 'completed',
      status: st,
      email: typeof data.email === 'string' ? data.email : undefined,
      expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : undefined,
    };
  } catch {
    return { deleted: false, status: 'unknown' };
  } finally {
    clearTimeout(timer);
  }
}

export async function cancelAccountDeletionRequest(
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const workerUrl = NOTIFICATIONS_CONFIG.workerUrl.trim().replace(/\/+$/, '');
  const idToken = await getCallerToken();
  if (!workerUrl || !idToken) return false;
  try {
    const res = await fetchFn(`${workerUrl}/account/delete/cancel`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function finalizeDeletedAccountLocally(options: {
  uid: string | null;
  deleteDownloads: boolean;
}): Promise<void> {
  const { uid, deleteDownloads } = options;

  if (deleteDownloads) {
    try {
      const jobs = DownloadService.snapshot();
      await Promise.all(jobs.map((job) => DownloadService.remove(job.id).catch(() => {})));
    } catch {
      // Best-effort cleanup of local downloads.
    }
  }

  const keysToRemove = [
    WATCH_HISTORY_STORAGE_KEY,
    'flick.continueWatching',
    'flick.finishedMovies',
    'flick.myList',
    mangaLibraryKeyFor(uid),
  ];
  if (uid) {
    keysToRemove.push(`flick.myList.${uid}`);
  }

  await Promise.all([
    ...keysToRemove.map((k) => AsyncStorage.removeItem(k).catch(() => {})),
    clearSealedAccessCache(),
    clearCachedVipSession(),
    clearPersonalNvidiaApiKey(uid),
    clearReopenResume(),
    uid ? clearActivationKey(uid) : Promise.resolve(),
  ]).catch(() => {});

  await signOut().catch(() => {});
}
