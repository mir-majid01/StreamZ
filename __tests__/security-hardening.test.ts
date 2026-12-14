import { readFileSync } from 'node:fs';
import path from 'node:path';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock('expo-crypto', () => ({
  randomUUID: jest.fn(() => '11111111-2222-3333-4444-555555555555'),
}));

import { decideGate } from '@/src/firebase/subscriptions/gate';
import {
  computeAccessRecordMac,
  effectiveOfflineNowMs,
  verifyAccessEnvelope,
  type SealedAccessRecord,
} from '@/src/firebase/subscriptions/offlineCache';
import {
  parseHttpDateHeader,
  resolveTrustedNowMs,
} from '@/src/firebase/subscriptions/trustedClock';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

describe('trustedClock anti-rollback protection', () => {
  it('parses HTTP Date headers and overrides a rolled-back system clock', () => {
    const netMs = parseHttpDateHeader('Sun, 13 Dec 2026 10:00:00 GMT')!;
    expect(netMs).toBeGreaterThan(1_700_000_000_000);
    const tamperedDeviceClock = netMs - 365 * 86_400_000;
    expect(
      resolveTrustedNowMs(tamperedDeviceClock, netMs, null, null),
    ).toBe(netMs);
  });

  it('uses process monotonic uptime to resist offline clock rollback after launch', () => {
    const startWall = 1_750_000_000_000;
    const anchor = { wallMs: startWall, monotonicMs: 100_000 };
    const laterMonotonic = 100_000 + 2 * 3_600_000;
    const rolledBackClock = startWall - 86_400_000;
    expect(
      resolveTrustedNowMs(rolledBackClock, null, anchor, laterMonotonic),
    ).toBe(startWall + 2 * 3_600_000);
  });
});

describe('sealed offline subscription cache HMAC', () => {
  const SECRET = 'device-keystore-secret-123456';
  const CERT = 'abcd'.repeat(16);
  const record: SealedAccessRecord = {
    uid: 'user-1',
    lastGoodAuthorizedAt: 1_750_000_000_000,
    expiresAt: 1_750_500_000_000,
    monotonicAt: 50_000,
    certAnchor: CERT,
  };

  it('accepts an untampered envelope for the matching user and certificate', () => {
    const mac = computeAccessRecordMac(record, SECRET);
    expect(
      verifyAccessEnvelope({ payload: record, mac }, SECRET, 'user-1', CERT),
    ).toEqual(record);
  });

  it('rejects edited expiry, swapped user, wrong signing cert, or altered MAC', () => {
    const mac = computeAccessRecordMac(record, SECRET);
    expect(
      verifyAccessEnvelope(
        { payload: { ...record, expiresAt: record.expiresAt + 999_999 }, mac },
        SECRET,
        'user-1',
        CERT,
      ),
    ).toBeNull();
    expect(
      verifyAccessEnvelope({ payload: record, mac }, SECRET, 'user-2', CERT),
    ).toBeNull();
    expect(
      verifyAccessEnvelope({ payload: record, mac }, SECRET, 'user-1', 'ff'.repeat(32)),
    ).toBeNull();
    expect(
      verifyAccessEnvelope({ payload: record, mac: '0'.repeat(64) }, SECRET, 'user-1', CERT),
    ).toBeNull();
  });

  it('advances offline clock monotonically within the same boot', () => {
    const now = effectiveOfflineNowMs(
      record.lastGoodAuthorizedAt - 10_000,
      record,
      150_000,
    );
    expect(now).toBe(record.lastGoodAuthorizedAt + 100_000);
  });
});

describe('runtime integrity & bypass gate checks', () => {
  const NOW = 1_750_000_000_000;
  const baseFacts = {
    uid: 'u1',
    authHydrated: true,
    authInitFailed: false,
    liveUid: 'u1',
    live: { status: 'authorized' as const, expiresAt: NOW + 86_400_000, serverTimeMs: NOW },
    transportFailed: false,
    lastGoodAuthorizedAt: NOW - 1000,
    nowMs: NOW,
    graceMs: 86_400_000,
  };

  it('blocks immediately when native runtime integrity reports tampering', () => {
    expect(decideGate({ ...baseFacts, integrityOk: false })).toBe('blocked');
    expect(decideGate({ ...baseFacts, transportFailed: true, integrityOk: false })).toBe('blocked');
  });

  it('blocks offline grace once the subscription cached expiry timestamp has elapsed', () => {
    expect(
      decideGate({
        ...baseFacts,
        live: null,
        transportFailed: true,
        cachedExpiresAt: NOW - 10,
      }),
    ).toBe('blocked');
  });

  it('hardens Android manifest backup, foreground download service, and Gradle sealing', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android.permission.FOREGROUND_SERVICE_DATA_SYNC');
    expect(manifest).toContain('android.permission.POST_NOTIFICATIONS');
    expect(manifest).toContain('android:name=".DownloadKeepAliveService"');
    expect(manifest).toContain('android:foregroundServiceType="dataSync"');

    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('AES/GCM/NoPadding');
    expect(gradle).toContain('streamz_sealed_creds');
    expect(gradle).toContain('streamz_cert_anchor');

    const ci = read('.github/workflows/android-ci.yml');
    expect(ci).toContain('STREAMZ_SEAL_TMDB_BASE_URL');
    expect(ci).not.toContain('EXPO_PUBLIC_TMDB_API_KEY=${EXPO_PUBLIC_TMDB_API_KEY}');

    const dlService = read('src/services/DownloadService.ts');
    expect(dlService).toContain('startNativeDownloadKeepAlive');
    expect(dlService).toContain('stopNativeDownloadKeepAlive');

    const dlNotifier = read('src/services/DownloadNotifier.ts');
    expect(dlNotifier).toContain('streamz-downloads-complete');
    expect(dlNotifier).toContain('AndroidImportance.HIGH');

    const webViewScraper = read('src/components/player/WebViewScraper.tsx');
    expect(webViewScraper).toContain('allowFileAccess={false}');
    expect(webViewScraper).toContain('allowUniversalAccessFromFileURLs={false}');
    expect(webViewScraper).not.toContain("originWhitelist={['*']}");

    const updateModal = read('src/components/UpdateModal.tsx');
    expect(updateModal).toContain('verifyDownloadedApk');

    const updateSvc = read('src/services/UpdateService.ts');
    expect(updateSvc).toContain('APK download URL must use HTTPS.');
    expect(updateSvc).toContain('!/^https:\\/\\//i.test');

    const vipModal = read('src/components/VipUnlockModal.tsx');
    expect(vipModal).toContain('secureTextEntry');

    const vipScreen = read('src/screens/AdultVaultScreen.tsx');
    expect(vipScreen).toContain('isRequestCanceledError');
    expect(vipScreen).not.toContain("Alert.alert('Playback unavailable'");

    const googleAuth = read('src/firebase/auth/googleAuth.ts');
    expect(googleAuth).toContain('unregisterPushNotifications');
    expect(googleAuth).toContain('clearPersonalNvidiaApiKey');
    expect(googleAuth).toContain('clearCachedVipSession');
  });
});
