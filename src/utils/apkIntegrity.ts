/**
 * The app-facing name for the local `apk-integrity` Expo Module. The implementation lives with
 * the native code it calls (`modules/apk-integrity`); this exists so app code can keep importing
 * from `@/src/utils/...` without a path into the modules directory.
 */
export {
  apkIntegrityAvailable,
  canInstallFromUnknownSources,
  checkRuntimeIntegrity,
  checkRuntimeIntegritySync,
  getInstalledVersionCode,
  getMonotonicUptimeMs,
  inspectApk,
  readSealedEnvConfig,
  requestPlayIntegrityToken,
  setSecureScreenEnabled,
  startNativeDownloadKeepAlive,
  stopNativeDownloadKeepAlive,
  type ApkMeasurements,
  type PlayIntegrityTokenResult,
  type RuntimeIntegrityReport,
  type SealedEnvConfig,
} from '../../modules/apk-integrity/src';
