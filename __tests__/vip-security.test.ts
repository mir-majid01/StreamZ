import { Platform } from 'react-native';
import { isPrivateVipRoute } from '@/src/utils/vipPrivacy';

describe('isPrivateVipRoute', () => {
  it('treats the Adult Vault and portrait VIP detail screens as private', () => {
    expect(isPrivateVipRoute({ name: 'AdultVault' })).toBe(true);
    expect(isPrivateVipRoute({ name: 'VipDetail', params: { source: 'catalog' } })).toBe(true);
  });

  it('treats any route marked privateVault as private even after the stack resets', () => {
    expect(isPrivateVipRoute({ name: 'Player', params: { privateVault: true } })).toBe(true);
    expect(isPrivateVipRoute({ name: 'LivePlayer', params: { privateVault: true } })).toBe(true);
    expect(isPrivateVipRoute({ name: 'Detail', params: { privateVault: true } })).toBe(true);
  });

  it('treats the VIP 18+ anime catalog (ViewMore with animeHentai query) as private', () => {
    expect(
      isPrivateVipRoute({
        name: 'ViewMore',
        params: { title: 'Hentai Anime (18+)', query: { kind: 'animeHentai' } },
      }),
    ).toBe(true);
    // The ordinary anime catalog is public and is not treated as private.
    expect(
      isPrivateVipRoute({
        name: 'ViewMore',
        params: { title: 'Anime', query: { kind: 'anime' } },
      }),
    ).toBe(false);
    // Other public catalogs stay unprotected too.
    expect(
      isPrivateVipRoute({
        name: 'ViewMore',
        params: { title: 'Movies', query: { kind: 'trendingMovies' } },
      }),
    ).toBe(false);
  });

  it('does not keep secure-screen mode for public routes', () => {
    expect(isPrivateVipRoute({ name: 'Main' })).toBe(false);
    expect(isPrivateVipRoute({ name: 'Player', params: { privateVault: false } })).toBe(false);
    expect(isPrivateVipRoute({ name: 'Detail', params: { item: {} } })).toBe(false);
    expect(isPrivateVipRoute({ name: 'ViewMore', params: {} })).toBe(false);
    expect(isPrivateVipRoute(null)).toBe(false);
    expect(isPrivateVipRoute(undefined)).toBe(false);
  });
});

describe('apk-integrity screenshot blocker removal and intact security exports', () => {
  const originalOS = Platform.OS;

  const setPlatformOS = (os: string) => {
    (Platform as unknown as { OS: string }).OS = os;
  };

  const loadModules = (requireNativeModule: jest.Mock) => {
    let nativeWrapper: Record<string, any> | null = null;
    let appWrapper: Record<string, any> | null = null;
    jest.isolateModules(() => {
      jest.doMock('expo-modules-core', () => ({ requireNativeModule }));
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      nativeWrapper = require('../modules/apk-integrity/src') as Record<string, any>;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      appWrapper = require('../src/utils/apkIntegrity') as Record<string, any>;
    });
    jest.dontMock('expo-modules-core');
    return { nativeWrapper: nativeWrapper!, appWrapper: appWrapper! };
  };

  afterEach(() => {
    setPlatformOS(originalOS);
  });

  it('no longer exports setSecureScreenEnabled from native wrapper or app utility', () => {
    setPlatformOS('android');
    const requireNativeModule = jest.fn(() => ({ setSecureScreen: jest.fn() }));
    const { nativeWrapper, appWrapper } = loadModules(requireNativeModule);

    expect(nativeWrapper.setSecureScreenEnabled).toBeUndefined();
    expect(appWrapper.setSecureScreenEnabled).toBeUndefined();
  });

  it('preserves unrelated integrity, Play Integrity, installer, and keep-alive APIs', async () => {
    setPlatformOS('android');
    const report = {
      ok: true,
      debuggable: false,
      debuggerAttached: false,
      hookDetected: false,
      clonedPackage: false,
      signatureValid: true,
      reasons: [],
    };
    const native = {
      setSecureScreen: jest.fn(async () => true),
      verifyRuntimeIntegrityAsync: jest.fn(async () => report),
      requestPlayIntegrityToken: jest.fn(async () => ({ ok: true, token: 'pi-token' })),
      canInstallFromUnknownSources: jest.fn(async () => true),
      startBackgroundDownload: jest.fn(async () => true),
      stopBackgroundDownload: jest.fn(async () => true),
      inspectApk: jest.fn(async () => ({
        sha256: 'abc123',
        packageName: 'stream.z',
        signingCertSha256: 'def456',
        sizeBytes: 1024,
      })),
    };
    const { appWrapper } = loadModules(jest.fn(() => native));

    expect(appWrapper.apkIntegrityAvailable()).toBe(true);
    await expect(appWrapper.checkRuntimeIntegrity()).resolves.toEqual(report);
    await expect(appWrapper.requestPlayIntegrityToken('nonce-123456789012', '12345')).resolves.toEqual({
      ok: true,
      token: 'pi-token',
    });
    await expect(appWrapper.canInstallFromUnknownSources()).resolves.toBe(true);
    await expect(appWrapper.startNativeDownloadKeepAlive('t', 'b', 50, false)).resolves.toBe(true);
    await expect(appWrapper.stopNativeDownloadKeepAlive()).resolves.toBe(true);
    await expect(appWrapper.inspectApk('file:///tmp/app.apk')).resolves.toEqual({
      sha256: 'abc123',
      packageName: 'stream.z',
      signingCertSha256: 'def456',
      sizeBytes: 1024,
    });
    expect(native.setSecureScreen).not.toHaveBeenCalled();
  });
});
