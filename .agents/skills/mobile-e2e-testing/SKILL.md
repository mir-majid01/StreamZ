---
name: mobile-e2e-testing
description: Author and run end-to-end mobile flow checks for StreamZ - Maestro YAML flows for Android and equivalent device execution through the Android automation MCP when the Maestro CLI/emulator is unavailable.
---

# Mobile End-to-End Testing (StreamZ)

## Tooling reality in this environment

- Maestro CLI is **not installed** here and there is no local Android emulator/SDK. Author Maestro flows under `e2e/` (repo root) as the portable, CI-ready source of truth, and execute the equivalent steps on the real device using `android_automation_mcp` (`android_launch_app`, `android_get_ui_tree`, `android_tap`, `android_type_text`, `android_scroll`, `android_press_key`, `android_screenshot`, `android_adb_shell`).
- Do not claim a Maestro flow "passed" if Maestro itself did not run it. Report it as "executed equivalent steps on device via MCP" with the observed UI tree/screenshot/log evidence, or "not executed (Maestro unavailable)".
- App under test on device: package `stream.z` (installed version recorded via `adb shell dumpsys package stream.z | grep versionName`). The app may be running on the virtual screen; check `android_get_ui_tree({screen:"virtual"})` before tapping. Element ids (`e12`) change on every tree read — re-read the tree right before acting, or use coordinates from the latest tree/screenshot. Screenshot width 720 corresponds to device width 1224 (~1.7x).
- No `setTimeout` in Code Mode `execute` scripts; use separate calls / `android_wait_for` / `android_get_ui_tree` re-reads instead of sleeping.

## Flow layout

```
e2e/
  README.md                 # how to run (Maestro locally/CI, MCP fallback), env vars, account notes
  smoke/
    01-launch-home.yaml
    02-search-and-open-detail.yaml
    03-tabs-navigation.yaml
    04-settings-and-back.yaml
    05-player-open-back.yaml
    06-ai-finder.yaml
  regression/               # add one flow per confirmed bug fixed that is reachable in UI
```

Maestro conventions:
- Start with `appId: stream.z` and `---`.
- Use `launchApp: { clearState: false }` by default — clearing state logs the user out and bypasses/undergoes onboarding; never clear state on a real logged-in device without saying so. Capture auth state requirements in `env:` or comments.
- Prefer accessibility text selectors visible in the UI tree (`text: "Search"`, `id:` if testID exists) over hard-coded coordinates; fall back to `tapOn: { point: "50%,90%" }` only when no label exists, and record why.
- Add `takeScreenshot:` at the decision points/assertions so failures are inspectable.
- Use `assertVisible` for state checks, not just taps. Include back-navigation assertions.
- Never include secrets (API keys, passwords, tokens) in flows; use `${MAESTRO_*}` env placeholders documented in `e2e/README.md`.

## Critical flows (minimum coverage)

1. Cold launch → Splash resolves to either Login, Subscription/Blocked, or Home (gate must never hang on Splash).
2. Home: hero renders, Play/Details visible, Streaming Platforms, Continue Watching (if history exists), bottom tabs Home/Live/Settings visible; no blank sections; scroll works; pull-to-refresh/retry path if present.
3. Search: open from Home header, focus field, type a known title, results appear, keyboard does not cover results/close control, back closes/resets appropriately.
4. Detail: open a movie/TV item, metadata/sections load, back returns to prior tab/search preserving state, no duplicate titles or infinite spinner.
5. Tabs: switch Home ↔ Live ↔ Settings and other tabs; state preserved; tab bar not obscured by keyboard.
6. Player: open a title and play (network stream may fail in test env — distinguish player-UI failure from content-source failure), landscape orientation, controls show/hide, back exits player and restores portrait + previous screen.
7. AI finder: open AI screen, send a short prompt, streaming/loading state resolves or shows a clear error, stop/cancel works, history persists, back returns cleanly; image attach permission denial path handled.
8. Settings: scroll sections, toggle a safe setting, open a sub-screen, back returns; logout shows confirmation and returns to Login without crashing.
9. Live TV: list loads or shows explicit error/empty state (never endless spinner), back behavior from player.
10. Background/resume: Home → recents/background → resume; player → background → resume.
11. Offline/error: airplane mode on Home/Search/Detail/AI shows explicit error state (not infinite spinner) and recovers on reconnect.
12. TV/D-pad (if TV build/emulator available): focus ring visible, D-pad navigates hero/cards/tabs, back works; otherwise mark not executed.

## Execution protocol on device

1. Record precondition: app version, logged-in state (`android_get_ui_tree`), network state (online/offline), current screen. If on the user's main screen, don't disturb it; use virtual screen.
2. For each flow: get UI tree → act → get UI tree/screenshot → assert expected visible text/state → check logcat for `FATAL EXCEPTION`/`ReactNativeJS` errors during the flow.
3. Save failure evidence (UI tree excerpt + screenshot path if saved) in the QA report; never fabricate a pass.
4. Destructive/outward actions (logout only with care, account deletion, payments, sending messages, uninstalling, changing security settings) require explicit user confirmation. Avoid account deletion in E2E.
5. After fixes: rerun the failing flow plus adjacent smoke flows and full Jest/tsc in the mirror (`/data/user/0/ai.antigem/files/home/projects/streamz-verify`).

## Report format

For each flow: Flow name | Environment/version | Steps executed | Result (PASS/FAIL/BLOCKED) | Evidence (text observed / screenshot / log line) | Defect ID if FAIL. Clearly separate flows actually executed from authored-but-not-executed flows.
