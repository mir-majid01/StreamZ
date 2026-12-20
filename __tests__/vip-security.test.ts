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
    // The ordinary anime catalog is public and must not hold FLAG_SECURE.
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

describe('setSecureScreenEnabled native wrapper', () => {
  const originalOS = Platform.OS;

  const setPlatformOS = (os: string) => {
    (Platform as unknown as { OS: string }).OS = os;
  };

  const loadWrapper = (requireNativeModule: jest.Mock) => {
    let mod: {
      setSecureScreenEnabled: (enabled: boolean) => Promise<boolean>;
    } | null = null;
    jest.isolateModules(() => {
      jest.doMock('expo-modules-core', () => ({ requireNativeModule }));
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      mod = require('../modules/apk-integrity/src') as typeof mod;
    });
    jest.dontMock('expo-modules-core');
    return mod!;
  };

  afterEach(() => {
    setPlatformOS(originalOS);
  });

  it('forwards FLAG_SECURE changes to the Android native module', async () => {
    setPlatformOS('android');
    const native = {
      setSecureScreen: jest.fn(async (enabled: boolean) => enabled),
    };
    const requireNativeModule = jest.fn(() => native);
    const mod = loadWrapper(requireNativeModule);

    await expect(mod.setSecureScreenEnabled(true)).resolves.toBe(true);
    await expect(mod.setSecureScreenEnabled(false)).resolves.toBe(false);
    expect(requireNativeModule).toHaveBeenCalledWith('ExpoApkIntegrity');
    expect(native.setSecureScreen).toHaveBeenNthCalledWith(1, true);
    expect(native.setSecureScreen).toHaveBeenNthCalledWith(2, false);
  });

  it('returns false without touching the native module on non-Android platforms', async () => {
    setPlatformOS('ios');
    const requireNativeModule = jest.fn();
    const mod = loadWrapper(requireNativeModule);
    await expect(mod.setSecureScreenEnabled(true)).resolves.toBe(false);
    expect(requireNativeModule).not.toHaveBeenCalled();
  });

  it('returns false when the native module is missing or throws', async () => {
    setPlatformOS('android');
    const missing = loadWrapper(
      jest.fn(() => {
        throw new Error('not linked');
      }),
    );
    await expect(missing.setSecureScreenEnabled(true)).resolves.toBe(false);

    const throwing = loadWrapper(
      jest.fn(() => ({
        setSecureScreen: jest.fn(async () => {
          throw new Error('activity gone');
        }),
      })),
    );
    await expect(throwing.setSecureScreenEnabled(true)).resolves.toBe(false);
  });
});
