---
name: react-native-debugging
description: Debug React Native / Expo runtime and logic defects in StreamZ (redboxes, frozen screens, state races, navigation/back and keyboard bugs, hooks/cleanup leaks, loading/error states). Use when a screen misbehaves, a JS exception appears in logcat, or a state/navigation flow needs a minimal reproducible fix.
---

# React Native Debugging (StreamZ)

## Project facts

- React Native `0.86.0`, Expo `~57.0.7`, React `19.2.3`, TypeScript strict. Do not downgrade or "modernize" the stack to match older advice; check the Expo v57 docs before using a changed API.
- App package is `stream.z`. Real device testing uses the `android_automation_mcp` tools against the virtual screen (`screen: "virtual"`). Screenshot coordinates are 720x1600; device is 1224x2720 (multiply by ~1.7) unless the tool returns element ids.
- `node_modules` cannot be installed in the FUSE checkout. Typecheck and Jest run in the mirror `/data/user/0/ai.antigem/files/home/projects/streamz-verify`. After editing repo files, copy changed `src/`, `__tests__/`, `components/`, `index.ts`, configs and tests into the mirror, then run there.
- Baseline to preserve: `node node_modules/typescript/bin/tsc --noEmit` passes and `node node_modules/jest/bin/jest.js --runInBand` passes 61 suites / 1016 tests (plus any tests you add).
- Unit tests use the `jest-expo` preset and only match `__tests__/*.test.ts` (not `.tsx`). There is no `@testing-library/react-native` and no ESLint installed; do not add dependencies without user approval. Prefer extracting pure logic into `src/` and testing it directly, plus source-invariant guards (`readFileSync` + assertions) for screen wiring, as existing tests do.

## Debug workflow

1. Reproduce first. Write down exact steps, screen dimensions, account/gate state, and whether it happens on cold start, resume, rotation, back press, or offline.
2. Collect evidence before theorizing:
   - `android_get_ui_tree` (exact elements/bounds), `android_screenshot`, `android_adb_shell` for logcat:
     `adb shell logcat -d -t 400 | grep -E "ReactNativeJS|AndroidRuntime|FATAL|stream\\.z"` (use the MCP shell tool; Shizuku/ADB user may restrict logcat — if denied, say so and fall back to UI evidence).
   - Check ANR/crash: `adb shell dumpsys activity processes | grep -i stream.z`, `adb shell dumpsys activity exit-info stream.z`.
3. Locate the layer: JS screen/component vs hook/service vs native module vs gate (`SessionProvider` / `AppNavigator` GateSync). Read the actual file; do not guess from names.
4. Form one root-cause hypothesis and prove it with a failing Jest test, a runtime log, or deterministic UI repro. A code smell alone is a "suspected risk", not a confirmed bug.
5. Apply the smallest fix that preserves existing contracts. Never bypass the session gate, never remove an existing safety invariant to make a test pass.
6. Verify: failing test now passes, run full tsc + full Jest in the mirror, then re-run the device repro and check neighboring flows for regressions.

## StreamZ hotspots and invariants

- `src/firebase/auth/SessionProvider.tsx` + `src/navigation/AppNavigator.tsx` (`GateSync`) own auth/subscription gating. Any navigation change must respect `gateResetFor` and existing tests in `__tests__/subscription-*.test.ts`, `startup-sequence.test.ts`, `launch-surface.test.ts`.
- Home data: `src/services/homeFeedFetch.ts` + `src/hooks/useHomeData.tsx` are designed so one failed endpoint does not blank Home. Preserve partial failure handling (`home-resilience.test.ts`).
- Search ↔ Home focus/tab behavior is pinned by `__tests__/search-field-focus.test.ts`; tab bar keyboard/timing behavior by `floating-tab-bar.test.ts` and `shell-layout-stability.test.ts`.
- Live TV keeps `removeClippedSubviews` (`live-tv-drawer-performance.test.ts`); Detail is lazily/progressively loaded (`anr-performance-regressions.test.ts`). Do not undo perf fixes from commit `3070b82`.
- AI chat: `src/screens/AiAssistantScreen.tsx`, `src/services/MovieAiService.ts`, `src/services/AiConversationStore.ts`. Check abort controllers, request locks, stale closures, conversation switching mid-stream, image size/type validation.
- Player/back handling: `src/components/player/PlayerCore.tsx`, `PlayerScreen.tsx`, `LivePlayerScreen.tsx`, `SplashScreen.tsx`, `UpdateModal.tsx` register `BackHandler`. Check listener cleanup and modal/stack ordering.
- Keyboard: check `KeyboardAvoidingView` behavior on Android (edge-to-edge) and inputs inside `ScrollView`/modals, especially AI composer, Search field, Settings inputs, Login.

## Common StreamZ failure classes

- Stale async writes after unmount/navigation/account switch (guard with a request id or `cancelled` flag).
- Loading flag never cleared on catch/finally, or cleared by an older request after a newer one started.
- `useEffect` missing cleanup for subscriptions, timers, `BackHandler`, `AppState`, `EventEmitter`.
- Duplicate fetches on re-render/focus; missing dedupe (see `tmdbCache.ts` in-flight map).
- Image failures with no fallback; `onError` handlers this repo uses (`content-card-poster-failure.test.ts`).
- Promise rejections swallowed or unhandled (`void` without catch).
- Text clipping: fixed heights/`numberOfLines` on long titles; test with long titles and large font scale (device Settings → Display → Font size) when relevant.

## Evidence and reporting rules

Report each finding with severity (Critical/High/Medium/Low), exact `file:line`, confirmed vs suspected, repro steps, root cause, minimal fix, and verification performed. Never say "fixed" without a reproduction that failed before and passed after, plus tsc/Jest results. If a test or device check could not be run, state why explicitly (e.g. no Android SDK, installed app version differs from HEAD).
