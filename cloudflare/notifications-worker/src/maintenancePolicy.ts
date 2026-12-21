import { getFirestoreDoc } from './firestoreRest.js';
import { patchFirestoreDoc } from './firestoreRest.js';
import { getGoogleAccessToken } from './googleAuth.js';
import { sendFcmTopicNotification } from './fcm.js';
import type {
  Env,
  MaintenancePolicyAdminState,
  MaintenancePolicyDoc,
} from './types.js';

export const MAINTENANCE_POLICY_DOC_PATH = 'maintenancePolicy/latest';

/** The topic every normal device subscribes to — the all-user broadcast target. */
const MAINTENANCE_BROADCAST_TOPIC = 'streamz-users';

/**
 * Reads the current maintenance policy document for the admin console.
 * Returns null when nothing has ever been published.
 */
export const readMaintenancePolicyAdminState = async (
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<MaintenancePolicyAdminState> => {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const raw = await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    MAINTENANCE_POLICY_DOC_PATH,
    fetchFn,
  );
  return {
    policy: (raw as MaintenancePolicyDoc | null) ?? null,
  };
};

/**
 * Writes `maintenancePolicy/latest` and, when the notice is switched on, broadcasts to every
 * device on `streamz-users` so the block lands immediately instead of waiting for the next
 * app open.
 *
 * The broadcast is fire-and-forget after the write: if Firestore accepts the document but FCM
 * is momentarily down, devices still block on their next read, and the next listener nudge
 * picks it up. We only broadcast on enable — clearing the notice lets devices recover through
 * their normal reads and the "Check again" button.
 */
export const writeMaintenancePolicy = async (
  env: Env,
  policy: MaintenancePolicyDoc,
  fetchFn: typeof fetch = fetch,
): Promise<{ broadcast?: { ok: boolean; messageId?: string; error?: string } }> => {
  const accessToken = await getGoogleAccessToken(env, fetchFn);

  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    MAINTENANCE_POLICY_DOC_PATH,
    policy,
    fetchFn,
  );

  // Only an enabled notice needs to shout — clearing it is an all-clear, not an interruption.
  if (!policy.enabled) return {};

  let broadcast: { ok: boolean; messageId?: string; error?: string } | undefined;
  try {
    const sent = await sendFcmTopicNotification({
      projectId: env.FIREBASE_PROJECT_ID,
      accessToken,
      topic: MAINTENANCE_BROADCAST_TOPIC,
      title: 'StreamZ is temporarily unavailable',
      body: typeof policy.message === 'string' && policy.message.trim()
        ? policy.message.trim()
        : 'The service is undergoing maintenance and will be back shortly.',
      channelId: 'maintenance',
      data: {
        type: 'maintenance',
        screen: 'Maintenance',
        enabled: 'true',
      },
    });
    broadcast = { ok: true, messageId: sent.name };
  } catch (err) {
    broadcast = {
      ok: false,
      error: err instanceof Error ? err.message : 'broadcast failed',
    };
  }

  return { broadcast };
};
