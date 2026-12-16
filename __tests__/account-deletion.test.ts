const removedAsyncKeys: string[] = [];
const removedDownloads: string[] = [];

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async (k: string) => {
      removedAsyncKeys.push(k);
    }),
  },
}));

const mockReload = jest.fn(async () => {});
let mockCurrentUser: {
  uid: string;
  email: string | null;
  getIdToken: () => Promise<string>;
  reload: () => Promise<void>;
} | null = {
  uid: 'user-del-1',
  email: 'user@example.com',
  getIdToken: async () => 'fb-id-token-1',
  reload: () => mockReload(),
};

jest.mock('@react-native-firebase/auth', () => ({
  getAuth: jest.fn(() => ({ currentUser: mockCurrentUser })),
}));

const mockSignOut = jest.fn(async () => {});
jest.mock('@/src/firebase/auth/googleAuth', () => ({
  signOut: () => mockSignOut(),
}));
jest.mock('@/src/firebase/subscriptions/offlineCache', () => ({
  clearSealedAccessCache: jest.fn(async () => {}),
}));
jest.mock('@/src/firebase/subscriptions/savedKey', () => ({
  clearActivationKey: jest.fn(async () => {}),
}));
jest.mock('@/src/firebase/vip/api', () => ({
  clearCachedVipSession: jest.fn(async () => {}),
}));
jest.mock('@/src/services/MovieAiService', () => ({
  clearPersonalNvidiaApiKey: jest.fn(async () => {}),
}));
jest.mock('@/src/utils/reopenResume', () => ({
  clearReopenResume: jest.fn(async () => {}),
}));
jest.mock('@/src/hooks/useMangaLibrary', () => ({
  mangaLibraryKeyFor: (uid: string | null) =>
    uid ? `streamz.mangaLibrary.${uid}` : 'streamz.mangaLibrary.guest',
}));
jest.mock('@/src/services/DownloadService', () => ({
  DownloadService: {
    snapshot: jest.fn(() => [{ id: 'dl-1' }]),
    remove: jest.fn(async (id: string) => {
      removedDownloads.push(id);
    }),
  },
}));

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  checkAccountDeletionStatus,
  finalizeDeletedAccountLocally,
  requestAccountDeletionEmail,
} from '@/src/firebase/auth/accountDeletion';

describe('Account deletion confirmation & local cleanup flow', () => {
  beforeEach(() => {
    removedAsyncKeys.length = 0;
    removedDownloads.length = 0;
    mockCurrentUser = {
      uid: 'user-del-1',
      email: 'user@example.com',
      getIdToken: async () => 'fb-id-token-1',
      reload: () => mockReload(),
    };
    mockReload.mockResolvedValue(undefined);
    jest.clearAllMocks();
  });

  it('requests a deletion confirmation email and surfaces clear errors when unconfigured', async () => {
    const okRes = await requestAccountDeletionEmail({
      reason: 'Privacy concerns',
      keepDownloads: true,
      fetchFn: (async () =>
        new Response(
          JSON.stringify({ ok: true, email: 'user@example.com', expiresAt: 12345 }),
          { status: 200 },
        )) as typeof fetch,
    });
    expect(okRes).toEqual({
      ok: true,
      email: 'user@example.com',
      expiresAt: 12345,
    });

    const missingMailRes = await requestAccountDeletionEmail({
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            error: 'Email service unconfigured',
            code: 'EMAIL_NOT_CONFIGURED',
          }),
          { status: 503 },
        )) as typeof fetch,
    });
    expect(missingMailRes.ok).toBe(false);
    if (!missingMailRes.ok) {
      expect(missingMailRes.code).toBe('EMAIL_NOT_CONFIGURED');
    }
  });

  it('detects confirmed deletion either via auth/user-not-found reload or backend status', async () => {
    mockReload.mockRejectedValueOnce({ code: 'auth/user-not-found' });
    const viaReload = await checkAccountDeletionStatus();
    expect(viaReload).toEqual({ deleted: true, status: 'completed' });

    const viaStatus = await checkAccountDeletionStatus((async () =>
      new Response(JSON.stringify({ status: 'completed' }), { status: 200 })) as typeof fetch);
    expect(viaStatus.deleted).toBe(true);
  });

  it('erases account-scoped local state and respects keep-downloads option', async () => {
    await finalizeDeletedAccountLocally({ uid: 'user-del-1', deleteDownloads: true });
    expect(removedDownloads).toEqual(['dl-1']);
    expect(removedAsyncKeys).toContain('streamz.mangaLibrary.user-del-1');
    expect(removedAsyncKeys).toContain('flick.myList.user-del-1');
    expect(mockSignOut).toHaveBeenCalledTimes(1);

    removedDownloads.length = 0;
    await finalizeDeletedAccountLocally({ uid: 'user-del-1', deleteDownloads: false });
    expect(removedDownloads).toEqual([]);
  });

  it('surfaces Spam/Junk reminder and warning checklist in DeleteAccountModal', () => {
    const modal = readFileSync(
      resolve(__dirname, '../src/components/DeleteAccountModal.tsx'),
      'utf8',
    );
    expect(modal).toContain('Spam');
    expect(modal).toContain('Delete Account');
    expect(modal).toContain('Also delete offline downloaded videos on this device');
  });
});
