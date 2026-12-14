export interface Env {
  FIREBASE_PROJECT_ID: string;
  FIREBASE_CLIENT_EMAIL: string;
  FIREBASE_PRIVATE_KEY: string;
  WORKER_ADMIN_SECRET?: string;
  FREE_KEY_SIGNING_SECRET?: string;
  TMDB_API_KEY?: string;
  NVIDIA_API_KEY?: string;
  KEYS_STOCK_THRESHOLD?: string;
  KEYS_STOCK_COOLDOWN_HOURS?: string;
  ABUSE_ROTATION_THRESHOLD?: string;
  ENABLE_RELEASE_BROADCAST?: string;
  ENABLE_NEW_MOVIE_BROADCAST?: string;
}

export type NotificationTopic =
  | 'keys-stock'
  | 'expirations'
  | 'abuse-signals'
  | 'streamz-users'
  | `user-${string}`;

export interface NotificationStateDoc {
  lastKeysStockAlertAt?: number;
  lastKeysStockCount?: number;
  lastExpirationsDay?: string;
  lastAbuseCheckAt?: number;
  lastAbuseAlertAt?: number;
  lastAnnouncedVersion?: string;
  lastMovieDay?: string;
  lastAnnouncedMovieId?: number;
  userExpiryNotified?: Record<string, string>;
  lastCronRunAt?: number;
}

export interface BroadcastRequest {
  target: NotificationTopic | 'all-admin';
  title: string;
  body: string;
  channelId?: string;
  data?: Record<string, string>;
  dryRun?: boolean;
}

export interface CheckRunResult {
  checkedAt: number;
  dryRun: boolean;
  metrics: {
    unusedKeys: number;
    freeUnusedKeys?: number;
    expiringToday: number;
    abuseRefusals: number;
    suspiciousRotationUids: number;
    userExpiryAlerts: number;
    latestReleaseVersion: string | null;
  };
  sent: Array<{
    topic: NotificationTopic;
    title: string;
    body: string;
    messageId?: string;
    skippedReason?: string;
  }>;
}
