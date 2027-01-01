const mockGoogleConfigure = jest.fn(() => {
  mockCallOrder.push('configure');
});
const mockHasPlayServices = jest.fn(async () => true);
const mockCheckPreviousSignIn = jest.fn(() => mockHasPreviousSignIn);
const mockGoogleSignIn = jest.fn(async () => {
  mockCallOrder.push('signIn');
  return { data: { idToken: 'google-id-token' } };
});
const mockGoogleSignOut = jest.fn(async () => {
  mockCallOrder.push('googleSignOut');
  return null;
});
const mockRevokeAccess = jest.fn(async () => {
  mockCallOrder.push('revokeAccess');
  return null;
});

const mockCallOrder: string[] = [];
let mockHasPreviousSignIn = true;
let mockFirebaseUser: { uid: string; getIdToken: () => Promise<string> } | null = {
  uid: 'uid-1',
  getIdToken: async () => 'tok-1',
};

const mockFirebaseSignOut = jest.fn<Promise<void>, unknown[]>(async () => {
  mockCallOrder.push('firebaseSignOut');
  mockFirebaseUser = null;
});

const mockSignInWithCredential = jest.fn<Promise<{ user: { uid: string } }>, unknown[]>(
  async () => {
    mockCallOrder.push('firebaseSignIn');
    return { user: { uid: 'uid-2' } };
  },
);

jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: {
    configure: () => mockGoogleConfigure(),
    hasPlayServices: () => mockHasPlayServices(),
    hasPreviousSignIn: () => mockCheckPreviousSignIn(),
    signIn: () => mockGoogleSignIn(),
    signOut: () => mockGoogleSignOut(),
    revokeAccess: () => mockRevokeAccess(),
  },
  statusCodes: { SIGN_IN_CANCELLED: 'SIGN_IN_CANCELLED' },
}));

jest.mock('@react-native-firebase/auth', () => ({
  GoogleAuthProvider: { credential: jest.fn((t: string) => ({ token: t })) },
  getAuth: jest.fn(() => ({ currentUser: mockFirebaseUser })),
  signInWithCredential: (...args: unknown[]) => mockSignInWithCredential(...args),
  signOut: (...args: unknown[]) => mockFirebaseSignOut(...args),
}));

jest.mock('@/src/firebase/vip/api', () => ({
  clearCachedVipSession: jest.fn(async () => {}),
}));
jest.mock('@/src/services/MovieAiService', () => ({
  clearPersonalNvidiaApiKey: jest.fn(async () => {}),
}));
jest.mock('@/src/services/PushNotificationService', () => ({
  unregisterPushNotifications: jest.fn(async () => {}),
}));

import { signInWithGoogle, signOut } from '@/src/firebase/auth/googleAuth';
import { unregisterPushNotifications } from '@/src/services/PushNotificationService';

describe('Google Auth account selection after logout', () => {
  beforeEach(() => {
    mockCallOrder.length = 0;
    mockHasPreviousSignIn = true;
    mockFirebaseUser = { uid: 'uid-1', getIdToken: async () => 'tok-1' };
    jest.clearAllMocks();
  });

  it('configures GoogleSignin before revoking and signing out so cold-started sessions clear GMS cache', async () => {
    await signOut();

    expect(unregisterPushNotifications).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'uid-1' }),
    );
    expect(mockGoogleConfigure).toHaveBeenCalledTimes(1);
    expect(mockRevokeAccess).toHaveBeenCalledTimes(1);
    expect(mockGoogleSignOut).toHaveBeenCalledTimes(1);
    expect(mockFirebaseSignOut).toHaveBeenCalledTimes(1);
    expect(mockCallOrder.indexOf('configure')).toBeLessThan(mockCallOrder.indexOf('revokeAccess'));
    expect(mockCallOrder.indexOf('revokeAccess')).toBeLessThan(mockCallOrder.indexOf('googleSignOut'));
  });

  it('clears lingering Play Services cached sign-in when Firebase has no active user before prompting Google sign-in', async () => {
    mockFirebaseUser = null;
    mockHasPreviousSignIn = true;

    const res = await signInWithGoogle();
    expect(res).toEqual({ kind: 'success', uid: 'uid-2' });
    expect(mockCallOrder.indexOf('googleSignOut')).toBeLessThan(mockCallOrder.indexOf('signIn'));
  });
});
