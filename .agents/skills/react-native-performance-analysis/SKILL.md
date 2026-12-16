---
name: react-native-performance-analysis
description: Diagnose and prevent StreamZ performance problems - JS thread stalls, slow transitions, janky scroll, redundant re-renders, duplicate fetches, memory/listener leaks, slow startup, and excessive bundle/media work. Covers static evidence, unit-testable perf guards, device profiling with Android Studio Profiler/logcat, Firebase Performance/Crashlytics where configured.
---

# React Native Performance Analysis (StreamZ)

## Stack and baseline

- RN `0.86.0` / Expo `~57.0.7` / React `19.2.3` (New Architecture default). Hermes is the JS engine; React Compiler is not assumed.
- Commit `3070b82` fixed known ANR/lag sources: virtualized episodes (`DetailScreen`), progressive detail loading, Search↔Home thrash. Regression guards live in `__tests__/anr-performance-regressions.test.ts`, `live-tv-drawer-performance.test.ts` (keeps `removeClippedSubviews`), `home-resilience.test.ts`, `tmdb-cache.test.ts`, `shell-layout-stability.test.ts`, `startup-sequence.test.ts`. Never regress these; run them after touching those areas.
- `@shopify/flash-list` is **not** installed. Virtualization uses React Native `FlatList`/`SectionList`/`ScrollView` patterns already in the screens; do not add libraries without approval.
- Typecheck/Jest run in the verification mirror `/data/user/0/ai.antigem/files/home/projects/streamz-verify` (sync changed files from the FUSE checkout). Local full `expo export` is not available (missing CLI binary path); native profiling builds require Android SDK/Gradle which are absent here.

## Measurement layers

1. **Static/source review** (always available): read the changed screen/hook, count renders, effects, list virtualization props, image sizes, timers.
2. **Unit-level guards** (fast, repeatable): pure modules under `src/utils`, `src/services` can be exercised by Jest with fake timers/fetch mocks. Existing patterns: in-flight dedupe map + LRU/TTL cache in `tmdbCache.ts`; `startupTiming.ts` for phase markers; source-invariant tests pinning `FlatList` props/`React.memo`/`useCallback` wiring.
3. **Device runtime** (real, limited): `android_automation_mcp` for janky UI observation, screenshots, UI tree timing, logcat for dropped frames warnings/ANR. `adb shell dumpsys gfxinfo stream.z framestats` and `adb shell dumpsys meminfo stream.z` can give frame/memory statistics if shell permission allows; if denied, say so. `adb shell dumpsys activity exit-info stream.z` for ANR/process kills.
4. **Android Studio Profiler / Firebase Performance & Crashlytics**: not installed/runnable in this environment. Document the exact profile steps and mark runtime profiling as NOT RUN unless a build with profiling is available. Check whether Crashlytics/Performance SDK is actually present before assuming it collects data (this repo uses `@react-native-firebase/analytics`, auth, firestore, functions — verify `package.json`/`google-services.json` before claiming Crashlytics coverage).

## Workflow for a perf claim

1. Define the symptom measurably: e.g. "Home first content takes >X s with dead network", "typing in Search re-renders Home list", "opening Detail mounts all episode rows", "player controls respond more than 100 ms late".
2. Identify the mechanism in code: unnecessary data fetch in render/focus, missing memo/deps causing effects to rerun, list without virtualization or with unbounded `initialNumToRender`, `JSON.parse`/base64 of large payloads on JS thread, synchronous work at module import, large re-render trees triggered by context value identity changes, polling/timers not cleared, WebView overdraw, image without explicit size/resize.
3. Prove where possible with a failing test (fake timer timing, call-count assertion for duplicate fetch, render count via extracted selector/pure function, source guard) or device measurement behind the symptom.
4. Fix with the smallest change: memoize context values, stabilize callbacks, split state, defer non-critical work (`InteractionManager.runAfterInteractions`, waves like Home wave1/wave2), add cache/dedupe, add `getItemLayout`/`keyExtractor`/window tuning only with measured benefit, use `React.memo` on heavy rows. Avoid speculative optimization that changes behavior.
5. Verify: perf test + full tsc/Jest in mirror + device smoke of the affected flow (scroll, transition, resume) and ensure no regression in neighboring flows.

## High-value areas in StreamZ

- **Startup/Splash**: `SplashScreen.tsx`, `startupSequence.ts`, `SessionProvider` bootstrap (auth + integrity + sealed cache). Watch for serial awaits that could run in parallel, main-thread native module init, and splash timeouts.
- **Home**: `HomeScreen.tsx`, `useHomeData.tsx`, `homeFeedFetch.ts` (wave1/wave2, partial failure), `tmdbCache.ts` (TTL+LRU+in-flight dedupe), `imageHealth.ts`. Check image prefetch/downscaling (TMDB `w500` vs original) and re-renders from header/region state.
- **Search**: debounce, cancellation of stale queries, avoiding tab remount/focus thrash (`search-field-focus.test.ts`), result list virtualization.
- **Detail**: progressive section loading, episode list virtualization, memoized rows, no eager fetch of every season.
- **Live TV**: large channel lists, `removeClippedSubviews` invariant, EPG/probe timers, playlist parsing off the render path (`DaddyLiveService`, `liveTv/*`).
- **Player**: `PlayerCore.tsx` (81 KB) — state updates on `onProgress`/buffering must not re-render whole tree every tick; seek preview state frequency; subtitle parsing (`VdrkSubtitleService`, `nativeSubtitleCache`); WebView scraper overhead (`WebViewScraper.tsx`), background timers.
- **AI**: streaming deltas (`AiAssistantScreen`) should not re-render the whole conversation list per token (batching/throttling); image base64 size cap (1.5 MB) prevents memory spikes.
- **Downloads**: `DownloadService.ts` (52 KB) — progress update frequency, persistence writes, listeners.
- **Lists & images**: `FloatingTabBar` animations, `Reanimated` worklets, `Pressable` ripple, `Image` cache policy; watch leaked event listeners/AbortControllers/AppState subscriptions/unmounted setState.

## Evidence rules

Report measured facts separately from hypotheses: "confirmed (test/measurement)" vs "suspected (code inspection)". Include file:line, render/trigger path, and whether the issue is JS thread, UI thread, native, network, or memory. Never claim a performance improvement without before/after evidence under comparable conditions (same account/data/network/build).
