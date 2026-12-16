# StreamZ QA Tooling Inventory and Configuration Plan

Audited for the QA stabilization task at commit `3070b82` (React Native `0.86.0`, Expo `~57.0.7`, React `19.2.3`, TypeScript strict).

No new runtime or dev dependencies were installed by this QA pass: the FUSE checkout cannot host `node_modules`, the mirror is network/offline constrained, and the task explicitly avoids speculative architecture/dependency changes. This document records what exists, what is missing, and the exact compatible setup to adopt when dependency installation is approved.

## Existing tooling

| Layer | Tool | Configuration / location | Status |
| --- | --- | --- | --- |
| TypeScript | `typescript ^5.9.3` | `tsconfig.json` (extends `expo/tsconfig.base`, strict, `@/*` paths, excludes `functions/`, `cloudflare/`, `party-server/`) | Configured; passes in mirror |
| Unit/component tests | `jest ^29.7.0`, `jest-expo ~57.0.0` | `jest.config.js` + `jest.config.shared.js`; matches `__tests__/*.test.ts` only | Configured; 61 suites / 1016 tests baseline |
| Emulator tests | `@firebase/rules-unit-testing` | `jest.emulator.config.js`; matches `__tests__/rules/**/*.test.ts`, `__tests__/functions/**/*.test.ts`; timeout 30s | Configured for rules; no functions tests directory yet; emulator run not performed here |
| Firebase tools | `firebase-tools ^13.35.1`, `firebase-admin ^13.10.0` | `firebase.json` (auth 9099, firestore 8080, functions 5001, single project mode) | Installed in root mirror; emulator execution unverified here |
| Cloudflare Worker | Own `package.json`, `tsconfig.json` | `cloudflare/notifications-worker/`: `npm test` = `tsc && node --test test/*.test.mjs`; wrangler deploy | Prebuilt `dist/`, worker tests not installed/run here |
| Firebase Functions | Own `package.json`, `tsconfig.json` | `functions/src` → `lib`; `npm run build` = `tsc` | `functions/node_modules` not present locally |
| CI build | GitHub Actions | `.github/workflows/android-ci.yml`, `build.yml`, `deploy-notifications-worker.yml` | No E2E/QA job yet |

Notes:
- Tests do not currently use `react-test-renderer` or `@testing-library/react-native`; the prevailing pattern is pure-module tests plus source-invariant guards reading files (`__tests__/anr-performance-regressions.test.ts` etc.) because many screens import native modules unavailable in Jest.
- `jest.config.shared.js` transform allowlist must include any new package that ships untranspiled ESM if it is imported by Jest tests.
- `app.json` includes Android permissions and config plugins; tests pin manifest/network policy invariants.

## Requested tooling: status and compatible setup

### 1. Maestro (Android E2E)
- **Status**: Not installed (no CLI binary, no emulator). Flows authored under `e2e/` (`e2e/smoke/*.yaml`, instructions in `e2e/README.md`); device flows executed via `android_automation_mcp` where possible.
- **Setup when available**:
  ```bash
  curl -Ls "https://get.maestro.mobile.dev" | bash
  # start an emulator/device with a debug or release build of stream.z installed
  maestro test e2e/smoke
  ```
- **CI**: add a job after APK build (or on an emulator action) running Maestro against the produced APK; do not put it in the blocking build job without a device runner.

### 2. Jest + React Native Testing Library
- **Status**: Jest is configured and passing; `@testing-library/react-native` is **not installed**. Existing tests avoid full component mounting.
- **Setup when approved**:
  ```bash
  npm i -D @testing-library/react-native @testing-library/jest-native
  ```
  Add `jest.setup.ts` with `import '@testing-library/jest-native/extend-expect'` and `setupFilesAfterEnv: ['<rootDir>/jest.setup.ts']` to `jest.config.shared.js`. Mock native modules per screen (`@react-native-firebase/*`, `react-native-video`, `expo-*`, `react-native-reanimated`) as existing tests do. Add component tests under `__tests__/components/*.test.tsx` and widen `testMatch` (currently only `.test.ts`, root-level).
- **Caution**: adding RNTL may require transform allowlist updates and mocks; keep it additive and preserve the 1016-test baseline.

### 3. ESLint + TypeScript static analysis
- **Status**: TypeScript strict check passes; **no ESLint config or dependency**.
- **Setup when approved** (Expo SDK 57 compatible, flat config):
  ```bash
  npx expo install -- --save-dev eslint eslint-config-expo
  ```
  Create `eslint.config.js`:
  ```js
  const { defineConfig } = require('eslint/config');
  const expoConfig = require('eslint-config-expo/flat');
  module.exports = defineConfig([
    expoConfig,
    { ignores: ['dist/*', 'android/*', 'ios/*', 'functions/*', 'cloudflare/*', 'party-server/*'] },
    { rules: { 'react-hooks/exhaustive-deps': 'warn', '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }] } },
  ]);
  ```
  Add `"lint": "eslint ."` script. Run once and fix/ignore only pre-existing warnings before gating CI; do not enable auto-fix across the whole tree blindly.

### 4. Android Studio Profiler (runtime performance)
- **Status**: Not available in this environment (no Android Studio/SDK build). Static/source review + Jest perf guards + device UI/log observations used instead.
- **Setup**: on a workstation with Android Studio and a debuggable build (`npx expo run:android --variant debug`), attach profiler to `stream.z`: CPU (JS thread vs UI thread), Memory (native + Hermes heap), Network (TMDB/provider calls), and System Trace (`gfxinfo`) for scroll/transition jank. Record before/after baselines for Home load, Search typing, Detail open, Live TV scroll, Player controls. Use `adb shell dumpsys gfxinfo stream.z framestats` for scripted frame stats where shell access permits.

### 5. Firebase Crashlytics (crash monitoring)
- **Status**: **Not present in `package.json`** (`@react-native-firebase/analytics`, `app`, `auth`, `firestore`, `functions` are present; no `@react-native-firebase/crashlytics`/`perf`). `android/app/google-services.json` exists. No `firebase.json` crashlytics config required on client besides Gradle plugin and SDK.
- **Setup when approved**:
  - `npm i @react-native-firebase/crashlytics @react-native-firebase/perf` (or at minimum crashlytics).
  - Ensure `@react-native-firebase/crashlytics` plugin in `android/app/build.gradle` (apply, or Expo config plugin via `@react-native-firebase/app` + `expo-build-properties`/manual plugin) and Crashlytics Gradle plugin (`com.google.firebase.crashlytics`) + `google-services` plugin are applied.
  - Session gating: `firebase/crashlytics().setCrashlyticsCollectionEnabled(...)` tied to the app's privacy/session policy; log non-fatal errors at service boundaries (redacting tokens/emails).
  - Record baseline native build via encrypted release workflow (`.github/workflows/android-ci.yml`); crash symbol upload requires the Gradle Crashlytics task.
- **Do not claim Crashlytics coverage** for crashes until a new build with the SDK is installed and verified in the Firebase console.

## Configuration/artifact map added by QA pass

- `.agents/skills/`: 8 QA skills (`react-native-debugging`, `android-native-debugging`, `mobile-e2e-testing`, `ui-visual-regression-testing`, `react-native-performance-analysis`, `firebase-security-audit`, `api-network-debugging`, `accessibility-testing`).
- `e2e/README.md` + `e2e/smoke/*.yaml`: Maestro flows and MCP fallback protocol.
- `docs/qa/QA_RUNBOOK.md`, `docs/qa/QA_REPORT_TEMPLATE.md`, `docs/qa/QA_REPORT.md`: process, template, and final report.
