/**
 * Automatic issue reporting: payload shape, log ring buffer and the writer that
 * lands reports in `issueReports` (rules in firestore.rules gate the real write).
 */
let mockSignedIn = true;
let mockAddDoc = jest.fn(async (..._args: unknown[]) => ({ id: 'report-1' }));

jest.mock('@react-native-firebase/firestore', () => ({
  getFirestore: jest.fn(() => ({})),
  collection: jest.fn((_db: unknown, path: string) => ({ path })),
  addDoc: jest.fn((ref: unknown, data: unknown) => mockAddDoc(ref, data)),
}));
jest.mock('@react-native-firebase/app', () => ({ getApps: () => [{}], getApp: () => ({ options: {} }) }));
jest.mock('@react-native-firebase/auth', () => ({ getAuth: () => ({ currentUser: null }) }));
jest.mock('@react-native-firebase/analytics', () => ({}));
jest.mock('@/src/firebase/init', () => ({
  ensureFirebase: jest.fn(() => true),
  currentUserUid: jest.fn(() => (mockSignedIn ? 'uid-alice' : null)),
  firebaseProjectId: jest.fn(() => 'streamz-test'),
}));
jest.mock('@/src/utils/appVersion', () => ({ getAppVersion: () => '2.4.0' }));
jest.mock('expo-application', () => ({ nativeBuildVersion: '20400', nativeApplicationVersion: '2.4.0' }));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '2.4.0', android: { versionCode: 20400 } } },
}));
jest.mock('expo-device', () => ({
  modelName: 'Pixel 7',
  manufacturer: 'Google',
  brand: 'google',
  osName: 'Android',
  osVersion: '15',
  osBuildId: 'BP2A.250101.001',
  deviceType: 'PHONE',
  totalMemory: 8 * 1024 * 1024 * 1024,
}));
jest.mock('expo-network', () => ({
  getNetworkStateAsync: jest.fn(async () => ({
    type: 'WIFI',
    isConnected: true,
    isInternetReachable: true,
  })),
}));

import {
  buildIssueReportDoc,
  deriveIssueDedupeKey,
  IssueReportDedupe,
  type IssueReportContext,
} from '@/src/utils/issueReport';
import {
  getCapturedLogs,
  installLogCapture,
  sanitizeLogText,
  __resetLogBufferForTests,
} from '@/src/utils/logBuffer';
import {
  collectIssueReportContext,
  reportIssue,
  __resetIssueReportingForTests,
} from '@/src/services/IssueReportingService';
import {
  markPlayback,
  startPlaybackSession,
  endPlaybackSession,
} from '@/src/utils/playbackTelemetry';

const context: IssueReportContext = {
  uid: 'uid-alice',
  now: 1_700_000_000_000,
  appVersion: '2.3.30',
  versionCode: 20330,
  platform: 'android',
  platformVersion: '35',
  device: {
    model: 'Pixel 7',
    manufacturer: 'Google',
    brand: 'google',
    osName: 'Android',
    osVersion: '15',
    osBuildId: 'BP2A.250101.001',
    deviceType: 'PHONE',
    totalMemoryMb: 8192,
  },
  network: { online: true, connected: true, reachable: true, type: 'WIFI' },
  logs: 'line one\nline two',
};

describe('issue report payloads', () => {
  it('normalizes optional fields and truncates oversized values', () => {
    const doc = buildIssueReportDoc(
      {
        kind: 'no_video',
        message: `  ${'x'.repeat(600)}  `,
        title: 'Naruto',
        tmdbId: 1429,
        mediaType: 'tv',
        season: 1,
        episode: 1,
        sourceName: 'streamflix',
        requestedLanguage: 'hi',
        extras: { tried_servers: 3, note: 'a'.repeat(400), 'bad key!': 'ok' },
        dedupeKey: 'k'.repeat(300),
      },
      { ...context, logs: `${'a'.repeat(100_000)}\nTAIL-LOG` },
    );
    expect(doc.kind).toBe('no_video');
    expect(doc.message.length).toBe(400);
    expect(doc.tmdbId).toBe('1429');
    expect(doc.season).toBe(1);
    expect(doc.episode).toBe(1);
    expect(doc.status).toBe('open');
    expect(doc.uid).toBe('uid-alice');
    expect(doc.dedupeKey.length).toBe(160);
    expect(doc.extras.bad_key_).toBe('ok');
    expect(doc.extras.note.length).toBe(240);
    expect(doc.logs.length).toBeLessThanOrEqual(60_000);
    expect(doc.logs.endsWith('TAIL-LOG')).toBe(true);
    expect(doc.versionCode).toBe(20330);
    expect(doc.network).toEqual(context.network);
  });

  it('derives a stable dedupe key from the playback target', () => {
    const base = {
      kind: 'dub_failure' as const,
      message: 'm',
      title: 'Naruto',
      tmdbId: 1429,
      mediaType: 'tv' as const,
      season: 1,
      episode: 1,
      requestedLanguage: 'hi',
    };
    expect(deriveIssueDedupeKey(base)).toBe(
      'dub_failure:1429:tv:1:1:hi',
    );
  });

  it('suppresses duplicates only inside the dedupe window', () => {
    let now = 1_000;
    const dedupe = new IssueReportDedupe(() => now, 60_000);
    expect(dedupe.shouldReport('a')).toBe(true);
    expect(dedupe.shouldReport('a')).toBe(false);
    now += 60_001;
    expect(dedupe.shouldReport('a')).toBe(true);
  });
});

describe('log buffer', () => {
  it('masks credentials before buffering', () => {
    const text = sanitizeLogText(
      'Authorization: Bearer abc.def.ghi?id=1 key=SECRET123 token=xyz',
    );
    expect(text).not.toContain('SECRET123');
    expect(text).not.toContain('xyz');
    expect(text).toContain('[hidden]');
    expect(sanitizeLogText('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig')).toBe(
      '[jwt]',
    );
  });

  it('captures console output and returns oldest-to-newest within the limit', () => {
    __resetLogBufferForTests();
    installLogCapture();
    console.log('[issue-test] first line');
    console.warn('[issue-test] second', { a: 1 });
    const logs = getCapturedLogs(60_000, 50);
    const lines = logs.split('\n').filter((l) => l.includes('[issue-test]'));
    expect(lines.length).toBe(2);
    expect(lines[0]).toContain('first line');
    expect(lines[1]).toContain('second');
    expect(lines[1]).toContain('{"a":1}');
    expect(getCapturedLogs(20, 50).length).toBeLessThanOrEqual(20 + 30);
  });
});

describe('IssueReportingService', () => {
  beforeEach(() => {
    mockSignedIn = true;
    mockAddDoc = jest.fn(async () => ({ id: 'report-1' }));
    __resetIssueReportingForTests();
    __resetLogBufferForTests();
  });

  afterEach(() => {
    endPlaybackSession('test');
  });

  it('collects device and network details', async () => {
    const ctx = await collectIssueReportContext('uid-alice');
    expect(ctx.uid).toBe('uid-alice');
    expect(ctx.appVersion).toBe('2.4.0');
    expect(ctx.versionCode).toBe(20400);
    expect(ctx.device.model).toBe('Pixel 7');
    expect(ctx.device.totalMemoryMb).toBe(8192);
    expect(ctx.network).toEqual({
      online: true,
      connected: true,
      reachable: true,
      type: 'WIFI',
    });
  });

  it('writes a report with live playback telemetry and logs', async () => {
    console.log('[issue-service-test] source stalled');
    startPlaybackSession({ mode: 'stream', mediaType: 'tv' });
    markPlayback('listing_done');
    const id = await reportIssue({
      kind: 'no_video',
      message: 'No source started playing',
      title: 'Naruto',
      tmdbId: 1429,
      mediaType: 'tv',
      season: 1,
      episode: 1,
      sourceName: 'streamflix',
      extras: { retries: 3 },
    });
    expect(id).toBe('report-1');
    expect(mockAddDoc).toHaveBeenCalledTimes(1);
    const [ref, data] = mockAddDoc.mock.calls[0] as unknown as [
      { path: string },
      Record<string, any>,
    ];
    expect(ref.path).toBe('issueReports');
    expect(data.uid).toBe('uid-alice');
    expect(data.kind).toBe('no_video');
    expect(data.title).toBe('Naruto');
    expect(data.tmdbId).toBe('1429');
    expect(data.device.model).toBe('Pixel 7');
    expect(data.network.type).toBe('WIFI');
    expect(data.playbackSummary).toContain('stage=preparing');
    expect(JSON.parse(data.playback).marks.listing_done).toBeGreaterThan(0);
    expect(data.logs).toContain('[issue-service-test] source stalled');
    expect(data.extras.retries).toBe('3');
  });

  it('does nothing for signed-out users', async () => {
    mockSignedIn = false;
    const id = await reportIssue({ kind: 'dub_failure', message: 'no hindi' });
    expect(id).toBeNull();
    expect(mockAddDoc).not.toHaveBeenCalled();
  });

  it('dedupes repeated failures for the same target inside the window', async () => {
    const input = {
      kind: 'unavailable_content' as const,
      message: 'Nothing found',
      tmdbId: 99,
      mediaType: 'movie' as const,
    };
    expect(await reportIssue(input)).toBe('report-1');
    expect(await reportIssue(input)).toBeNull();
    expect(mockAddDoc).toHaveBeenCalledTimes(1);
  });

  it('swallows write failures so playback is never interrupted', async () => {
    mockAddDoc = jest.fn(async () => {
      throw new Error('permission-denied');
    });
    await expect(
      reportIssue({ kind: 'long_buffering', message: 'stalled', tmdbId: 5 }),
    ).resolves.toBeNull();
  });
});
