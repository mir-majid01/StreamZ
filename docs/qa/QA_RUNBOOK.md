# StreamZ QA Runbook

This runbook describes the repeatable QA process for the StreamZ React Native app. It accompanies the eight project skills under `.agents/skills/` and the Maestro flows under `e2e/`.

## 1. Environment and build constraints

| Capability | Status in this workspace |
| --- | --- |
| TypeScript check (`tsc --noEmit`) | Available in the verification mirror |
| Jest unit suites (61 suites / 1016 tests baseline) | Available in the verification mirror |
| Android Gradle build / APK | **Unavailable** locally: no Android SDK/Gradle cache, JDK 21 vs CI 17 |
| Android emulator | **Unavailable** locally |
| Physical Android device | Reachable through `android_automation_mcp` (virtual screen) |
| Maestro CLI | **Not installed**; flows authored in `e2e/` and mirrored by manual MCP steps |
| ESLint | Not configured/installed (see `QA_TOOLING.md`) |
| `@testing-library/react-native` | Not installed; tests use pure modules + source-invariant guards |
| Android Studio Profiler / Firebase Crashlytics & Performance | Not available in this environment |

The project checkout lives on FUSE storage (`/storage/emulated/0/Download/Modifications/streamz`), where `node_modules` installs fail with `EACCES`. Use the prepared mirror at `/data/user/0/ai.antigem/files/home/projects/streamz-verify` for Node tooling. Keep the mirror in sync for the files under test (`src/`, `__tests__/`, `components/`, `index.ts`, configs, and any new tests).

## 2. Baseline gate (run before and after changes)

```bash
MIRROR=/data/user/0/ai.antigem/files/home/projects/streamz-verify
cd "$MIRROR"
node node_modules/typescript/bin/tsc --noEmit
node node_modules/jest/bin/jest.js --runInBand
```

Expected baseline: TypeScript clean; all Jest suites pass (61 suites / 1016 tests at commit `3070b82`, plus any tests added by QA work). Any failure in the baseline must be recorded before attributing it to a change.

Optional service checks (may be unavailable offline):

```bash
# Cloudflare notifications worker (needs its own node_modules or mirror copy)
cd cloudflare/notifications-worker && npm test

# Firebase Functions typecheck (needs functions/node_modules)
npx tsc -p functions/tsconfig.json --noEmit

# Firestore rules + Functions emulator tests (needs firebase emulators/Java and network)
npm run test:rules
npm run test:emulator   # note: current Jest pattern expects __tests__/functions, which does not exist yet
```

## 3. Testing layers and sequence

1. **Static analysis / typecheck** — `tsc --noEmit`; manual invariant review against `__tests__/*`.
2. **Unit tests** — existing suites first; add tests for confirmed defects and important uncovered flows (auth gate logic, Firestore rules shape, AI stream parser, download resolver, player seek/back logic, provider mapping).
3. **API/network tests** — mock `globalThis.fetch` for non-2xx, timeout/abort, malformed JSON, empty responses, dedupe/race ordering.
4. **Rules/function emulator tests** — `__tests__/rules/firestore.rules.test.ts` and rules changes; run in emulator when available.
5. **E2E on device** — Maestro flows in `e2e/` when CLI/emulator exists; otherwise equivalent MCP-driven execution on the virtual screen with UI-tree/screenshot/logcat evidence. See `e2e/README.md`.
6. **Visual/accessibility/perf inspection** — screenshot + UI-tree checks, bounds-based touch-target checks, source-level label/contrast checks; runtime profiling noted as unavailable unless a profiled build is provided.
7. **Fix + verify loop** — reproduce failure (test or device/log evidence), apply minimal fix, confirm the same reproduction passes, rerun full tsc + Jest, re-run affected device flow and adjacent smoke checks.

## 4. Device check protocol (MCP)

1. Record installed version: `dumpsys package stream.z | grep versionName`.
2. Confirm foreground window from `android_get_ui_tree({ screen: "virtual" })` before acting.
3. Act only on element ids from the latest tree (they expire) or coordinates derived from the latest screenshot/tree (720px screenshot width ≈ 1224px device width, factor ≈ 1.7). Do not use timers in Code Mode scripts.
4. For each flow capture: precondition, UI evidence (text/bounds), screenshot where useful, and logcat excerpt if available. Logcat may be restricted by shell permissions; report that instead of guessing.
5. Never perform unconfirmed destructive/outward actions (account deletion, logout of the user's session, purchases, messages, uninstall/security setting changes).
6. The installed app may lag `HEAD`; note version/commit mismatch when a source-level fix cannot be observed on device without rebuilding.

## 5. Critical flows to cover

- Auth/gate: Splash → Login / Subscription / Blocked / Home; session restore; logout; revocation/blocked redirect; offline cached gate.
- Home: hero, Play, Streaming Platforms, Continue Watching, region chips, header Search/AI, bottom tabs.
- Search: focus + keyboard, query typing, results/empty/error, open detail, back preserving state.
- Detail: progressive sections, long synopsis, episodes virtualization, providers, back.
- Player/Live player: open, buffering/error messaging, controls/seek, subtitles/audio, landscape lock, background/resume, back restores portrait and shell.
- Live TV: load/empty/error states, channel selection, playback failure handling, back.
- AI finder: send, streaming updates, cancel/stop, error, conversation switch/history, image attach (permissions/size), personal key storage/delete, back.
- Settings: scroll, toggles, sub-screens, logout/delete-account modal copy and cancel path, theme/region/quality settings.
- Library: My List, History, Continue Watching, Downloads (state transitions, delete, offline).
- Account/subscription: key activation, expiry/revocation, blocked screen, account deletion request flow (not executed destructively).
- Android native: permissions (camera/audio/notifications/storage), deep links (`streamz://`), push notification handler, update modal/APK install intent, TV/D-pad focus.
- Resilience: airplane mode/offline, slow/failed network, malformed responses, keyboard occlusion, rotation, background/resume, long titles/large font scale.

## 6. Reporting

Use `docs/qa/QA_REPORT_TEMPLATE.md`. Every entry must state severity, exact file/component, repro, root cause, recommended fix, status, and actual test evidence. Separate:

- **Confirmed defects** (proven by failing test, runtime/log evidence, or deterministic code-path proof);
- **Fixed & verified defects** (with before/after reproduction evidence);
- **Suspected risks** (plausible from code but not reproduced);
- **Not run / blocked checks** (environment limits, e.g. no SDK build, no Maestro CLI, no emulator).

Do not claim a bug is fixed without reproducing the failure and verifying the fix.
