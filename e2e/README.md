# StreamZ End-to-End Flows

Maestro flows for the Android app (`appId: stream.z`).

## Running with Maestro

Maestro is **not installed** in the Android-only workspace where these flows were authored, and no emulator/Android SDK is present there. On a workstation/CI runner with Android tooling:

```bash
# install once
curl -Ls "https://get.maestro.mobile.dev" | bash

# device/emulator connected via adb, app installed
maestro test e2e/smoke/01-launch-home.yaml

# whole smoke suite
maestro test e2e/smoke

# one flow with optional env
MAESTRO_TEST_TITLE="Breaking Bad" maestro test e2e/smoke/02-search-and-open-detail.yaml
```

The flows assume the device already has a signed-in, entitled session unless the flow name says otherwise. Do not run flows that sign out or clear state on a device whose account state must be preserved. Never put credentials, API keys, or personal tokens in flow files; use `MAESTRO_*` env placeholders.

## Fallback: MCP device execution

When Maestro/emulator is unavailable, execute the same steps against the physically connected device using the `android_automation_mcp` tools on the virtual screen:

1. Read `android_get_ui_tree` and confirm the foreground window is `stream.z`.
2. Act with `android_tap` (by element id from the latest tree, or coordinates from the latest screenshot; 720px screenshot width ≈ 1224px device width, scale ≈ 1.7).
3. Re-read the tree / take a screenshot to assert state. Element ids expire on every read.
4. Check logcat for `FATAL EXCEPTION` / `ReactNativeJS` errors during the flow.
5. Record PASS/FAIL/BLOCKED with the observed text/bounds, not just "looks fine".

## Flow index

| Flow | Purpose | State assumptions |
| --- | --- | --- |
| `smoke/01-launch-home.yaml` | Cold launch reaches a resolved gate screen; Home renders hero + tabs | Any account state |
| `smoke/02-search-and-open-detail.yaml` | Search opens, accepts text, results/detail load, back works | Signed-in/entitled session for full Home |
| `smoke/03-tabs-navigation.yaml` | Home/Live/Settings tabs switch and tab bar stays visible | Signed-in session |
| `smoke/04-settings-and-back.yaml` | Settings scrolls and a sub-screen opens/returns | Signed-in session; no destructive toggles |
| `smoke/05-player-open-back.yaml` | Opening a title reaches player or explicit playback error; back restores portrait | Signed-in session, network optional |
| `smoke/06-ai-finder.yaml` | AI screen opens, prompt sends, cancellation/back works | Signed-in session; AI key may be user-provided (skip if unconfigured) |

Flows were authored from the current UI tree and source labels; selectors may need tightening after a Maestro run on a fresh build. Equivalent MCP executions are reported separately from actual Maestro runs.
