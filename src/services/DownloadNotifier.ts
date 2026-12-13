/**
 * Notifee-backed notification driver for the download pipeline.
 *
 * Active download keepalive & progress on Android are handled by the native
 * `DownloadKeepAliveService` foreground service (`dataSync`) when active, with
 * per-job fallback here if the native service cannot start. Terminal outcomes
 * (`completed` / `failed`) are delivered on a high-importance alert channel so
 * users immediately get notified when a movie or episode finishes downloading in
 * the background.
 */

import notifee, {
  AndroidImportance,
  AndroidVisibility,
} from '@notifee/react-native';
import { Platform } from 'react-native';
import type { DownloadJob } from './DownloadService';

const CHANNEL_ID = 'flick-downloads';
const CHANNEL_NAME = 'Downloads';
const COMPLETE_CHANNEL_ID = 'streamz-downloads-complete';
const COMPLETE_CHANNEL_NAME = 'Completed downloads';

const notifId = (jobId: string): string => `flick-download-${jobId}`;
const terminalNotifId = (jobId: string): string => `streamz-download-done-${jobId}`;

/**
 * Minimum ms between two `displayNotification` calls for the same job.
 * Terminal states (`completed`, `failed`) bypass this.
 */
const MIN_PUBLISH_INTERVAL_MS = 500;

const lastPublishAt = new Map<string, number>();
/** Deduplicate terminal notifications when post-completion sidecar writes fire. */
const lastTerminalStatus = new Map<string, DownloadJob['status']>();

let channelReady: Promise<void> | null = null;

/**
 * Idempotently create the download progress & completion channels.
 */
export const ensureChannel = (): Promise<void> => {
  if (channelReady) return channelReady;
  if (Platform.OS !== 'android') {
    channelReady = Promise.resolve();
    return channelReady;
  }
  channelReady = Promise.all([
    notifee.createChannel({
      id: CHANNEL_ID,
      name: CHANNEL_NAME,
      importance: AndroidImportance.LOW, // no heads-up, no sound for ticks
      visibility: AndroidVisibility.PUBLIC,
      vibration: false,
    }),
    notifee.createChannel({
      id: COMPLETE_CHANNEL_ID,
      name: COMPLETE_CHANNEL_NAME,
      importance: AndroidImportance.HIGH, // heads-up alert when download finishes
      visibility: AndroidVisibility.PUBLIC,
      sound: 'default',
      vibration: true,
    }),
  ])
    .then(() => undefined)
    .catch((e) => {
      // eslint-disable-next-line no-console
      console.log('[DownloadNotifier] ensureChannel failed', e);
    });
  return channelReady;
};

export const computeDownloadPct = (job: DownloadJob): number => {
  if (job.totalSegments > 0) {
    return Math.round((job.completedSegments / job.totalSegments) * 100);
  }
  if (job.totalBytes > 0) {
    return Math.round((job.bytesWritten / job.totalBytes) * 100);
  }
  return 0;
};

const bodyFor = (job: DownloadJob, pct: number): string => {
  switch (job.status) {
    case 'resolving':
      return 'Preparing…';
    case 'queued':
      return 'Queued';
    case 'paused':
      return `Paused — ${pct}%`;
    case 'failed':
      return `Failed: ${job.error ?? 'unknown error'}`;
    case 'completed':
      return `${job.qualityLabel} · Ready to watch offline`;
    case 'downloading':
    default:
      return `${pct}%`;
  }
};

const isTerminalStatus = (job: DownloadJob): boolean =>
  job.status === 'completed' || job.status === 'failed';

export const clearJobNotificationDedupe = (jobId: string): void => {
  lastTerminalStatus.delete(jobId);
  lastPublishAt.delete(jobId);
};

/**
 * Post or update notifications for `job`.
 *
 * When `nativeKeepAliveActive` is true on Android, the native foreground service
 * already renders the persistent live progress notification, so this skips
 * redundant low-priority ticks and fires a high-priority completion/failure
 * notification when the job finishes.
 */
export const publishJobNotification = async (
  job: DownloadJob,
  options?: { nativeKeepAliveActive?: boolean },
): Promise<void> => {
  await ensureChannel();

  const terminal = isTerminalStatus(job);

  if (Platform.OS === 'ios' && !terminal) return;

  if (terminal) {
    if (lastTerminalStatus.get(job.id) === job.status) return;
    lastTerminalStatus.set(job.id, job.status);
  } else {
    lastTerminalStatus.delete(job.id);
    if (Platform.OS === 'android' && options?.nativeKeepAliveActive) {
      return;
    }
  }

  const now = Date.now();
  if (!terminal) {
    const last = lastPublishAt.get(job.id) ?? 0;
    if (now - last < MIN_PUBLISH_INTERVAL_MS) return;
    lastPublishAt.set(job.id, now);
  } else {
    lastPublishAt.set(job.id, now);
  }

  const pct = computeDownloadPct(job);
  const isActive =
    job.status === 'downloading' ||
    job.status === 'resolving' ||
    job.status === 'queued';

  const showProgress =
    job.status === 'downloading' || job.status === 'paused' || job.status === 'resolving';
  const indeterminate = job.status === 'resolving' || pct === 0;

  try {
    if (terminal) {
      // Remove any fallback progress notification before posting completion alert.
      await notifee.cancelNotification(notifId(job.id)).catch(() => undefined);
      await notifee.displayNotification({
        id: terminalNotifId(job.id),
        title:
          job.status === 'completed'
            ? `${job.title} — Download complete`
            : `${job.title} — Download failed`,
        body: bodyFor(job, pct),
        android: {
          channelId: COMPLETE_CHANNEL_ID,
          smallIcon: 'ic_launcher',
          autoCancel: true,
          ongoing: false,
          onlyAlertOnce: true,
          pressAction: { id: 'default' },
        },
      });
      return;
    }

    await notifee.displayNotification({
      id: notifId(job.id),
      title: `${job.title} — ${job.qualityLabel}`,
      body: bodyFor(job, pct),
      android: {
        channelId: CHANNEL_ID,
        smallIcon: 'ic_launcher',
        ongoing: isActive,
        onlyAlertOnce: true,
        showTimestamp: false,
        pressAction: { id: 'default' },
        progress: showProgress
          ? {
              max: 100,
              current: pct,
              indeterminate,
            }
          : undefined,
      },
    });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.log('[DownloadNotifier] publish failed', e);
  }
};

/**
 * Remove notifications for `jobId` (used when the user deletes/cancels a job).
 */
export const dismissJobNotification = async (jobId: string): Promise<void> => {
  lastPublishAt.delete(jobId);
  lastTerminalStatus.delete(jobId);
  try {
    await Promise.all([
      notifee.cancelNotification(notifId(jobId)),
      notifee.cancelNotification(terminalNotifId(jobId)),
    ]);
  } catch {
    /* noop */
  }
};
