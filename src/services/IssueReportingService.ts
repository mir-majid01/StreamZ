/**
 * Automatic issue reporting.
 *
 * Playback failures (no video, long buffering, unavailable content, dub
 * failures) are written as `issueReports/{reportId}` documents so an admin can
 * see what failed on the user's device. Each report carries the app/device
 * details, a network snapshot, the secret-free playback telemetry for the
 * session, and the recent sanitized console log ring buffer.
 *
 * Nothing here may disturb playback: every failure path is swallowed and the
 * screen never waits on a report. Reports are only written for a signed-in
 * subscriber because the Firestore rule requires `uid == request.auth.uid`.
 */

import Constants from 'expo-constants';
import * as Application from 'expo-application';
import * as Device from 'expo-device';
import * as Network from 'expo-network';
import { Platform } from 'react-native';
import { addDoc, collection, getFirestore } from '@react-native-firebase/firestore';

import { currentUserUid, ensureFirebase } from '@/src/firebase/init';
import { getAppVersion } from '@/src/utils/appVersion';
import {
  buildIssueReportDoc,
  deriveIssueDedupeKey,
  IssueReportDedupe,
  MAX_ISSUE_LOGS_CHARS,
  MAX_ISSUE_PLAYBACK_CHARS,
  type IssueDeviceInfo,
  type IssueNetworkInfo,
  type IssueReportContext,
  type IssueReportDoc,
  type IssueReportInput,
} from '@/src/utils/issueReport';
import { getCapturedLogs } from '@/src/utils/logBuffer';
import {
  formatPlaybackSummary,
  peekPlaybackSnapshot,
} from '@/src/utils/playbackTelemetry';

const dedupe = new IssueReportDedupe();
let inFlight = 0;
const MAX_IN_FLIGHT = 3;

const versionCodeOf = (): number | null => {
  const configured = Constants.expoConfig?.android?.versionCode;
  if (typeof configured === 'number' && configured > 0) return configured;
  const native = Number.parseInt(Application.nativeBuildVersion ?? '', 10);
  return Number.isFinite(native) && native > 0 ? native : null;
};

export const getIssueDeviceInfo = (): IssueDeviceInfo => ({
  model: Device.modelName ?? 'unknown',
  manufacturer: Device.manufacturer ?? 'unknown',
  brand: Device.brand ?? 'unknown',
  osName: Device.osName ?? Platform.OS,
  osVersion: Device.osVersion ?? String(Platform.Version ?? ''),
  osBuildId: Device.osBuildId ?? '',
  deviceType: Device.deviceType != null ? String(Device.deviceType) : '',
  totalMemoryMb:
    Device.totalMemory != null && Device.totalMemory > 0
      ? Math.round(Device.totalMemory / (1024 * 1024))
      : null,
});

export const getIssueNetworkInfo = async (): Promise<IssueNetworkInfo> => {
  try {
    const state = await Network.getNetworkStateAsync();
    const connected = state.isConnected === true;
    const reachable =
      state.isInternetReachable == null
        ? null
        : Boolean(state.isInternetReachable);
    return {
      online: connected && reachable !== false,
      connected,
      reachable,
      type: state.type ? String(state.type) : 'UNKNOWN',
    };
  } catch {
    return {
      online: false,
      connected: false,
      reachable: null,
      type: 'UNKNOWN',
    };
  }
};

export const collectIssueReportContext = async (
  uid: string,
  now = Date.now(),
): Promise<IssueReportContext> => {
  const network = await getIssueNetworkInfo();
  return {
    uid,
    now,
    appVersion: getAppVersion(),
    versionCode: versionCodeOf(),
    platform: Platform.OS,
    platformVersion: String(Platform.Version ?? ''),
    device: getIssueDeviceInfo(),
    network,
    logs: getCapturedLogs(MAX_ISSUE_LOGS_CHARS),
  };
};

const buildFromLiveContext = async (
  input: IssueReportInput,
  uid: string,
): Promise<IssueReportDoc> => {
  const snapshot = peekPlaybackSnapshot();
  const context = await collectIssueReportContext(uid);
  return buildIssueReportDoc(
    {
      ...input,
      playback:
        input.playback !== undefined
          ? input.playback
          : snapshot
            ? JSON.stringify(snapshot).slice(0, MAX_ISSUE_PLAYBACK_CHARS)
            : null,
      playbackSummary:
        input.playbackSummary !== undefined
          ? input.playbackSummary
          : snapshot
            ? formatPlaybackSummary(snapshot)
            : null,
    },
    context,
  );
};

/**
 * Fire-and-forget issue report. Returns the written report id, or null when
 * skipped (signed out, duplicate within the dedupe window, too many writes in
 * flight) or failed. Never throws.
 */
export const reportIssue = async (
  input: IssueReportInput,
): Promise<string | null> => {
  try {
    if (!ensureFirebase()) return null;
    const uid = currentUserUid();
    if (!uid) return null;
    if (inFlight >= MAX_IN_FLIGHT) return null;
    if (!dedupe.shouldReport(deriveIssueDedupeKey(input))) return null;

    inFlight += 1;
    try {
      const data = await buildFromLiveContext(input, uid);
      const ref = await addDoc(collection(getFirestore(), 'issueReports'), data);
      return ref.id;
    } finally {
      inFlight -= 1;
    }
  } catch {
    // Reporting must never surface an error or block playback.
    return null;
  }
};

/** Synchronous capture used right before a failure changes screen state. */
export const reportIssueNow = (input: IssueReportInput): void => {
  void reportIssue(input);
};

export const __resetIssueReportingForTests = (): void => {
  dedupe.reset();
  inFlight = 0;
};
