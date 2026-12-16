---
name: android-native-debugging
description: Debug StreamZ's Android native layer - permissions, manifests/network security config, deep links, back/gesture handling, orientation, immersive mode, foreground services, notifications, native modules, Gradle/CI build failures, and logcat/ANR/tombstone triage.
---

# Android Native Debugging (StreamZ)

## Scope

Use for problems crossing the JS/native boundary: crashes in native modules (`react-native-video`, Notifee, background downloader, static server, WebRTC, screen orientation, navigation bar, volume manager, intent launcher), Manifest/permission changes, cleartext/network security config, Android TV Leanback, deep links (`streamz://`), notification/FCM channels, and Gradle/CI failures.

## Environment constraints

- Repo: `/storage/emulated/0/Download/Modifications/streamz`. Native project lives in `android/` and `plugins/` (config plugins: `withLeanbackTv.js`, `withMacCatalyst.js`, `withNotifeeAndroidMaven.js`).
- Local machine has **no Android SDK/Gradle/emulator**; local `adb devices` is empty. JDK here is 21 while CI uses 17. Do not claim you built or installed an APK locally.
- A physical Android 16 (API 36) device is reachable via `android_automation_mcp` (`android_adb_shell`, `android_screenshot`, `android_get_ui_tree`, `android_launch_app`, `android_press_key`, etc.). Default to the virtual screen; use `screen: "main"` only when explicitly inspecting the user's screen.
- Installed app is `stream.z` 2.3.25 (versionName) unless `dumpsys package stream.z | grep version` says otherwise; verify it matches the checkout before attributing UI behavior to HEAD.
- Verification mirror for TypeScript/Jest: `/data/user/0/ai.antigem/files/home/projects/streamz-verify` (no Gradle build either).

## Triage workflow

1. Confirm app build/version on device:
   `adb shell dumpsys package stream.z | grep -E "versionName|versionCode|firstInstallTime|lastUpdateTime"`
2. Capture crash/ANR/log evidence:
   - `adb shell logcat -d -t 1000 | grep -E "AndroidRuntime|FATAL EXCEPTION|ReactNativeJS|ANR in|stream\\.z|SoLoader|UnsatisfiedLink"`
   - `adb shell dumpsys activity exit-info stream.z` (recent process deaths, reason, timestamp)
   - `adb shell dumpsys activity processes | grep -i stream.z` (foreground service, oom adj)
   - For native crashes on rooted/accessible builds: `adb shell ls /data/tombstones` may be permission-denied — report that instead of guessing.
3. Inspect merged manifest expectations against source:
   - `android/app/src/main/AndroidManifest.xml`, `android/app/src/release/AndroidManifest.xml` (debug-only cleartext? `usesCleartextTraffic`? network security config), `plugins/*.js`, `app.json`, `android/gradle.properties`, `android/app/build.gradle`.
   - Existing invariants: `__tests__/android-manifest-permissions.test.ts`, `android-network-policy.test.ts`, `launch-surface.test.ts`. Run them before/after any native-config edit.
4. Permission checks at runtime:
   `adb shell dumpsys package stream.z | grep -A2 -E "granted=|POST_NOTIFICATIONS|RECORD_AUDIO|CAMERA|FOREGROUND_SERVICE"`
   Request flows live in `src/services/` / screens (camera/audio for watch party, notifications for pushes, storage/downloads). Never add a permission without checking whether the feature actually needs it and updating manifest tests.
5. Reproduce with the exact Android lifecycle: cold start, background→resume, rotation (player forces landscape), back gesture (`predictiveBackGestureEnabled: true`), notification tap, incoming `streamz://` link, low battery/doze for downloads.
6. Fix minimally at the right layer:
   - JS behavior → JS fix.
   - Manifest/permission/plugin → edit source manifest or config plugin, not generated build outputs.
   - Native-module API → verify versioned Expo/RN docs first (Expo 57 / RN 0.86).
7. Verify: run relevant Jest invariant tests + tsc in the mirror; for runtime changes, reinstall is normally required, which is blocked locally — state that explicitly and use equivalent device checks only for JS-level behavior already present in the installed build.

## Key files

- `android/app/src/main/AndroidManifest.xml`, `android/app/src/release/AndroidManifest.xml`
- `android/app/build.gradle`, `android/build.gradle`, `android/gradle.properties`, `android/settings.gradle`
- `plugins/withLeanbackTv.js`, `plugins/withNotifeeAndroidMaven.js`
- `.github/workflows/android-ci.yml`, `.github/workflows/build.yml`, `scripts/apk-ci.sh`
- Native integration JS: `src/services/PushNotificationService.ts`, `src/components/PushNotificationHandler.tsx`, `src/services/DownloadService.ts`, `src/services/DownloadNotifier.ts`, `src/services/LocalDownloadServer.ts`, `src/hooks/` orientation/immersive helpers, `src/components/player/PlayerCore.tsx`.

## What to check for

- Foreground service type and notification channel correctness (Android 14+ requires declaring `foregroundServiceType`; Android 13+ needs `POST_NOTIFICATIONS` for visible notifications).
- PendingIntent flags on Android 12+ (`FLAG_IMMUTABLE`/`FLAG_UPDATE_CURRENT`).
- Cleartext HTTP exceptions in network security config: only intentional hosts, never global cleartext in release (see `android-network-policy.test.ts`).
- Android TV: Leanback launcher intent/category, `uses-feature` touchscreen not required, D-pad focusability (`isTVLayout` in `src/utils/tv.ts`), overscan.
- Orientation/immersive leaks: player exits must restore portrait/default orientation, system bars, and brightness/keep-awake.
- Back/gesture: predictive back enabled; `BackHandler` listeners return `true` only when they consume the event and are removed on unmount; modals/player handle back before the navigator exits.
- Package visibility (Android 11+): `queries` for external intents (browser, WhatsApp/Telegram share, install APK) in the manifest.
- Deep links: `streamz://` scheme, universal/app links, `PartyLinkHandler`, `FreeKeyLinkHandler`, update APK `FileProvider`/install permission (`REQUEST_INSTALL_PACKAGES`).

## Evidence rules

- Quote exact command output (logcat snippet, exit-info reason) for confirmed bugs.
- Distinguish "confirmed on installed 2.3.25" from "confirmed in source/HEAD but needs a rebuild to verify".
- Never present a source-only suspicion as a reproduced crash. Never claim a native fix is verified on-device if no new APK could be installed; say what remains to verify in CI/device.
