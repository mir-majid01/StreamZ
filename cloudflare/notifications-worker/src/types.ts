export interface Env {
  FIREBASE_PROJECT_ID: string;
  FIREBASE_CLIENT_EMAIL: string;
  FIREBASE_PRIVATE_KEY: string;
  WORKER_ADMIN_SECRET?: string;
  FREE_KEY_SIGNING_SECRET?: string;
  TMDB_API_KEY?: string;
  NVIDIA_API_KEY?: string;
  YOUTUBE_API_KEY?: string;
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_CLIENT_SECRET?: string;
  BREVO_API_KEY?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  EMAIL_FROM_NAME?: string;
  KEYS_STOCK_THRESHOLD?: string;
  KEYS_STOCK_COOLDOWN_HOURS?: string;
  ABUSE_ROTATION_THRESHOLD?: string;
  ENABLE_RELEASE_BROADCAST?: string;
  ENABLE_NEW_MOVIE_BROADCAST?: string;

  // Telegram growth bot. The token, webhook secret and metrics salt are Worker
  // secrets; the remaining values are non-secret deployment variables.
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_METRICS_SALT?: string;
  TELEGRAM_PUBLISHING_ENABLED?: string;
  TELEGRAM_CHANNEL_ID?: string;
  TELEGRAM_BOT_USERNAME?: string;
  TELEGRAM_WEBSITE_URL?: string;
  TELEGRAM_APK_URL?: string;
  TELEGRAM_SUPPORT_URL?: string;
  TELEGRAM_PRIVACY_URL?: string;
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

/**
 * The maintenance notice as the Worker sees it when writing `maintenancePolicy/latest`.
 * `enabled` flips the block for every device; `message` is what every blocked device shows.
 * `startsAt`/`endsAt` bound the window; `updatedAt` is stamped by the Worker on every write.
 */
// A `type` alias rather than an `interface`: type aliases carry an implicit index
// signature, so the object is assignable to `Record<string, unknown>` where the Firestore
// REST writer consumes it. Interfaces are not, which broke the build.
export type MaintenancePolicyDoc = {
  enabled: boolean;
  message: string;
  startsAt?: number | null;
  endsAt?: number | null;
  updatedAt: number;
  updatedBy: string;
}

export interface MaintenancePolicyAdminState {
  policy: MaintenancePolicyDoc | null;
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
