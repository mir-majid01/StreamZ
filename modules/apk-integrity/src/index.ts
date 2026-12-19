import { Platform } from 'react-native';
import { requireNativeModule } from 'expo-modules-core';

/**
 * What the device could actually measure about a file on disk. Every field is nullable because a
 * measurement that failed is not a measurement of zero — the caller refuses on null rather than
 * treating "unknown" as "verified".
 */
export interface ApkMeasurements {
  sha256: string | null;
  packageName: string | null;
  signingCertSha256: string | null;
  sizeBytes: number | null;
}

export interface RuntimeIntegrityReport {
  ok: boolean;
  releaseBuild: boolean;
  reasons: string[];
  signingAnchorValid: boolean;
  certAnchor: string;
  packageName: string;
  monotonicMs: number;
}

export interface SealedEnvConfig {
  unsealed: boolean;
  tampered: boolean;
  tmdbApiKey?: string;
  tmdbBaseUrl?: string;
  tmdbImageBaseUrl?: string;
  wyzieBaseUrl?: string;
  wyzieApiKey?: string;
  watchPartyUrl?: string;
  flixquestApiUrl?: string;
  googleWebClientId?: string;
}

export interface PlayIntegrityTokenResult {
  ok: boolean;
  token?: string;
  errorCode?: string;
}

interface NativeApkIntegrity {
  sealedConfig?: SealedEnvConfig;
  runtimeIntegrity?: RuntimeIntegrityReport;
  unsealConfig?: () => SealedEnvConfig;
  monotonicUptimeMs?: (() => number) | number;
  verifyRuntimeIntegrity?: () => RuntimeIntegrityReport;
  verifyRuntimeIntegrityAsync?: () => Promise<RuntimeIntegrityReport>;
  requestPlayIntegrityToken?: (
    nonce: string,
    cloudProjectNumber: string,
  ) => Promise<PlayIntegrityTokenResult>;
  inspectApk(path: string): Promise<Partial<ApkMeasurements> | null>;
  canInstallFromUnknownSources(): Promise<boolean>;
  installedVersionCode(): Promise<number | null>;
  startBackgroundDownload?: (
    title: string,
    body: string,
    progress: number,
    indeterminate: boolean,
  ) => Promise<boolean>;
  stopBackgroundDownload?: () => Promise<boolean>;
  setSecureScreen?: (enabled: boolean) => Promise<boolean>;
}

// Resolved lazily: the native side only exists on Android, and touching it at module scope would
// throw in Jest and on web long before any update code had a chance to run.
let nativeModule: NativeApkIntegrity | null | undefined;

const getNative = (): NativeApkIntegrity | null => {
  if (nativeModule !== undefined) return nativeModule;
  if (Platform.OS !== 'android') {
    nativeModule = null;
    return nativeModule;
  }
  try {
    nativeModule = requireNativeModule('ExpoApkIntegrity') as NativeApkIntegrity;
  } catch {
    nativeModule = null;
  }
  return nativeModule;
};

/**
 * `java.io.File` needs a filesystem path. Files the app wrote for itself through
 * `expo-file-system` arrive as `file://` URIs, so the scheme is stripped here rather than handing
 * a URI to a native API that would not understand it.
 */
const toFsPath = (uriOrPath: string): string =>
  uriOrPath.startsWith('file://') ? uriOrPath.slice('file://'.length) : uriOrPath;

/** False when the platform, the build, or the link is missing the native verifier. */
export const apkIntegrityAvailable = (): boolean => getNative() !== null;

/** Synchronously reads the build-time AES-256-GCM unsealed credentials on Android. */
export const readSealedEnvConfig = (): SealedEnvConfig | null => {
  const native = getNative();
  if (!native) return null;
  if (native.sealedConfig) return native.sealedConfig;
  try {
    return typeof native.unsealConfig === 'function' ? native.unsealConfig() : null;
  } catch {
    return null;
  }
};

/** Synchronously checks runtime tamper signals (signature anchor, debug/hook/clone checks). */
export const checkRuntimeIntegritySync = (): RuntimeIntegrityReport | null => {
  const native = getNative();
  if (!native) return null;
  try {
    if (typeof native.verifyRuntimeIntegrity === 'function') {
      return native.verifyRuntimeIntegrity();
    }
    return native.runtimeIntegrity ?? null;
  } catch {
    return null;
  }
};

export const checkRuntimeIntegrity = async (): Promise<RuntimeIntegrityReport | null> => {
  const native = getNative();
  if (!native) return null;
  try {
    if (typeof native.verifyRuntimeIntegrityAsync === 'function') {
      return await native.verifyRuntimeIntegrityAsync();
    }
    return checkRuntimeIntegritySync();
  } catch {
    return checkRuntimeIntegritySync();
  }
};

/** Monotonic device uptime in milliseconds (immune to wall-clock rollback). */
export const getMonotonicUptimeMs = (): number | null => {
  const native = getNative();
  if (!native) return null;
  try {
    const val =
      typeof native.monotonicUptimeMs === 'function'
        ? native.monotonicUptimeMs()
        : native.monotonicUptimeMs;
    return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : null;
  } catch {
    return null;
  }
};

export const startNativeDownloadKeepAlive = async (
  title: string,
  body: string,
  progress: number,
  indeterminate: boolean,
): Promise<boolean> => {
  const native = getNative();
  if (!native?.startBackgroundDownload) return false;
  try {
    return await native.startBackgroundDownload(title, body, progress, indeterminate);
  } catch {
    return false;
  }
};

export const stopNativeDownloadKeepAlive = async (): Promise<boolean> => {
  const native = getNative();
  if (!native?.stopBackgroundDownload) return false;
  try {
    return await native.stopBackgroundDownload();
  } catch {
    return false;
  }
};

/**
 * Turns Android's FLAG_SECURE on/off for the current activity. VIP screens call this so the
 * recent-apps card, screenshots and screen recordings stay completely black instead of showing
 * adult catalog thumbnails or playback. Returns false when the native module is unavailable.
 */
export const setSecureScreenEnabled = async (enabled: boolean): Promise<boolean> => {
  const native = getNative();
  if (!native?.setSecureScreen) return false;
  try {
    return await native.setSecureScreen(enabled);
  } catch {
    return false;
  }
};

/**
 * Whether Android will let this app start an installer at all.
 */
export const canInstallFromUnknownSources = async (): Promise<boolean> => {
  const native = getNative();
  if (!native) return true;
  try {
    return await native.canInstallFromUnknownSources();
  } catch {
    return true;
  }
};

/**
 * The `versionCode` of the package the user is running, or null when nothing could be read.
 */
export const getInstalledVersionCode = async (): Promise<number | null> => {
  const native = getNative();
  if (!native) return null;
  try {
    const code = await native.installedVersionCode();
    return typeof code === 'number' && Number.isFinite(code) && code > 0
      ? Math.floor(code)
      : null;
  } catch {
    return null;
  }
};

/** Requests a Classic Google Play Integrity token bound to a server-issued base64url nonce. */
export const requestPlayIntegrityToken = async (
  nonce: string,
  cloudProjectNumber: string,
): Promise<PlayIntegrityTokenResult> => {
  const native = getNative();
  if (!native?.requestPlayIntegrityToken) {
    return { ok: false, errorCode: 'NATIVE_UNAVAILABLE' };
  }
  try {
    const res = await native.requestPlayIntegrityToken(nonce, cloudProjectNumber);
    if (!res || typeof res !== 'object') {
      return { ok: false, errorCode: 'EMPTY_RESPONSE' };
    }
    if (res.ok && typeof res.token === 'string' && res.token.length > 0) {
      return { ok: true, token: res.token };
    }
    return {
      ok: false,
      errorCode: typeof res.errorCode === 'string' ? res.errorCode : 'UNKNOWN_ERROR',
    };
  } catch {
    return { ok: false, errorCode: 'CALL_FAILED' };
  }
};

/**
 * Hash the file, read the package name it declares, and fingerprint the certificate that signed
 * it — or `null` when the device cannot answer, which the caller must treat as a refusal.
 */
export const inspectApk = async (
  uriOrPath: string,
): Promise<ApkMeasurements | null> => {
  const native = getNative();
  if (!native) return null;
  try {
    const report = await native.inspectApk(toFsPath(uriOrPath));
    if (!report) return null;
    return {
      sha256: typeof report.sha256 === 'string' && report.sha256.length > 0 ? report.sha256 : null,
      packageName:
        typeof report.packageName === 'string' && report.packageName.length > 0
          ? report.packageName
          : null,
      signingCertSha256:
        typeof report.signingCertSha256 === 'string' && report.signingCertSha256.length > 0
          ? report.signingCertSha256
          : null,
      sizeBytes:
        typeof report.sizeBytes === 'number' && Number.isFinite(report.sizeBytes) && report.sizeBytes > 0
          ? Math.floor(report.sizeBytes)
          : null,
    };
  } catch {
    return null;
  }
};
