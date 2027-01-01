import { GoogleSignin, statusCodes } from '@react-native-google-signin/google-signin';
import {
  GoogleAuthProvider,
  getAuth,
  signInWithCredential,
  signOut as firebaseSignOut,
} from '@react-native-firebase/auth';
import { GOOGLE_WEB_CLIENT_ID, NOTIFICATIONS_CONFIG } from '@/src/config/env';
import { describeAuthError } from '@/src/firebase/errors';
import { clearCachedVipSession } from '@/src/firebase/vip/api';
import { clearPersonalNvidiaApiKey } from '@/src/services/MovieAiService';
import { unregisterPushNotifications } from '@/src/services/PushNotificationService';

export type SignInOutcome =
  | { kind: 'success'; uid: string }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string };

export function configureGoogleSignIn(): void {
  GoogleSignin.configure({ webClientId: GOOGLE_WEB_CLIENT_ID });
}

export async function signInWithGoogle(): Promise<SignInOutcome> {
  try {
    // Configure is idempotent and cheap; doing it here (not in a screen effect)
    // means the client can never reach the API unconfigured — the exact failure
    // the device test caught ("apiClient is null - call configure() first").
    configureGoogleSignIn();
    if (!(await GoogleSignin.hasPlayServices())) {
      return {
        kind: 'error',
        message: 'This device is missing the Google Play services needed for sign-in.',
      };
    }
    // Clear any lingering Play Services account cache when Firebase has no active
    // session so Android always opens the account chooser instead of silently
    // reusing the previously signed-out Google account.
    if (!getAuth().currentUser) {
      try {
        if (GoogleSignin.hasPreviousSignIn()) {
          await GoogleSignin.signOut();
        }
      } catch {
        // Proceed with interactive sign-in even if cache clearing fails.
      }
    }
    const result = await GoogleSignin.signIn();
    const idToken = result?.data?.idToken;
    if (!idToken) return { kind: 'error', message: describeAuthError('invalid-credential') };

    const credential = GoogleAuthProvider.credential(idToken);
    const signedIn = await signInWithCredential(getAuth(), credential);
    if (!signedIn.user) return { kind: 'error', message: describeAuthError('invalid-credential') };
    return { kind: 'success', uid: signedIn.user.uid };
  } catch (e) {
    const code = (e as { code?: number | string })?.code;
    if (code === statusCodes.SIGN_IN_CANCELLED || code === 'cancel') return { kind: 'cancelled' };
    // Users get friendly copy, developers get the number. Google's numeric status codes
    // (10 = DEVELOPER_ERROR, 2 = timeout, 12500 series) are the only way to tell a
    // mis-registered SHA-1 apart from a cancelled prompt, and they arrive here as numbers.
    if (__DEV__) {
      console.warn('[auth] Google sign-in failed', code, (e as { message?: string })?.message);
    }
    return {
      kind: 'error',
      message: describeAuthError(typeof code === 'string' ? code : 'unknown'),
    };
  }
}

export async function signOut(): Promise<void> {
  const prevUser = getAuth().currentUser;
  const prevUid = prevUser?.uid ?? null;
  // Unregister user-scoped FCM topic while the ID token is still valid.
  if (prevUser) {
    await unregisterPushNotifications({
      uid: prevUid,
      workerUrl: NOTIFICATIONS_CONFIG.workerUrl,
      getIdToken: () => prevUser.getIdToken(),
    }).catch(() => undefined);
  }
  await Promise.all([
    clearCachedVipSession(),
    clearPersonalNvidiaApiKey(prevUid),
  ]).catch(() => undefined);
  try {
    configureGoogleSignIn();
    await GoogleSignin.revokeAccess().catch(() => undefined);
    await GoogleSignin.signOut();
  } catch {
    // A Google-side failure must not prevent the Firebase session from ending.
  }
  await firebaseSignOut(getAuth());
}
