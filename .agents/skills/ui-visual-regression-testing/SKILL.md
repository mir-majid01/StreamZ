---
name: ui-visual-regression-testing
description: Inspect and compare StreamZ screens visually for clipping, overlap, spacing, contrast, image failures, empty/loading states, keyboard occlusion, orientation changes and screen-size variants using device screenshots and image analysis.
---

# UI Visual Regression Testing (StreamZ)

## What this covers

Manual/systematic visual QA on real devices and screenshots, plus maintaining a small reference set of approved screenshots. There is no Detox/Appium/visual-diff dependency installed in this repo; do not add one without approval. Use the device tools and save evidence under `docs/qa/` (or `artifacts/qa/`, git-ignored if large) only when asked to persist artifacts.

## Device capture

- `android_automation_mcp.android_screenshot({ screen: "virtual", max_width: 720, quality: 65 })` returns a 720x1600 image (device 1224x2720; factor ≈ 1.7). For a higher-fidelity capture use a larger `max_width` and note the scale.
- `android_get_ui_tree` gives exact bounds/text for each element; pair it with the screenshot: visual defect claims need both the image observation and, where relevant, the bounds showing overflow/overlap/clipping or missing node.
- Screenshot only the app's virtual screen unless the user asks about their own screen. Verify the foreground window from the UI tree ("Window: stream.z") before attributing anything to the app.
- Save failure screenshots with a descriptive filename if artifacts are requested; never invent a screenshot path that doesn't exist.

## Checklist per screen

1. **Layout integrity**: no clipped text/titles (check long titles and non-Latin text where present), no elements under the status bar/nav bar/notch, bottom tab bar not covered by system gesture bar, safe areas respected on `Settings`, `Home`, `Player`, `Live TV`.
2. **Overlap & spacing**: header controls (AI/Search) don't collide with region chips; hero buttons don't overlap metadata; cards aligned; section headings consistent; no zero-height or stretched images.
3. **Images**: posters/backdrops/avatars/platform logos actually load; broken images show fallback/placeholder, never blank gaps or stuck skeletons. Distinguish slow network from permanent failure.
4. **States**: for every data screen capture/inspect loading, empty, error/offline, and populated states. A forever skeleton/spinner is a defect. Error copy must be actionable and not leak URLs/keys.
5. **Keyboard**: focus Search field, AI composer, Settings inputs; keyboard must not hide the active input/submit/close control; content should remain scrollable; dismissing keyboard returns layout cleanly. (Virtual screen keyboard visibility: check UI tree window size/IME or element bounds shift.)
6. **Orientation & size**: player landscape renders controls fitted, not cut off; rotating/returning portrait doesn't leave stale layout; if using emulator/device display size or font scale changes, restore them afterwards and record that you changed them. No tablet/TV-specific layout regressions on phones.
7. **Theme/contrast**: text readable on gradient/image backgrounds; disabled vs enabled controls distinguishable; focus rings visible on TV/D-pad.
8. **Touch targets & truncation**: buttons/cards large enough, `numberOfLines` ellipses properly (no mid-character clipping); modals fit small screens and scroll.
9. **TV/D-pad**: focus outline moves logically, focused item scrolls into view, no focus traps.

## Comparison methodology

- Establish a baseline per screen/state before a change (screenshot + UI tree notes); after the change, capture the same screen/state at the same scale and compare visually. Without a stored baseline, compare against the established expected structure from the source/components and platform conventions; label such findings "visual issue" not "regression".
- Automated pixel diff is optional and only if tooling exists in the environment; note the limitation honestly.

## Common StreamZ areas to inspect

- `HomeScreen`: hero, Play/Details, Streaming Platforms row, Continue Watching, region chips, header actions, bottom tab bar.
- `SearchScreen`: focused/unfocused, keyboard open, results grid, empty query, no results, error state.
- `DetailScreen`: progressive sections, poster/backdrop, metadata chips, episodes list, providers, long synopsis expansion.
- `SettingsScreen`: long scroll sections, toggles, inputs, dialogs (logout/delete account), sub-screens and back.
- `AiAssistantScreen`: conversation list, streaming message update, composer + image attach + keyboard, stage/loading indicators, error bubble.
- `PlayerScreen`/`LivePlayerScreen`: landscape controls, seek bar, drawers/settings, subtitles, buffering overlay, system bars/immersive state, safe areas/cutout.
- `LiveTvScreen`: channel list/grid virtualization, long channel names, logos missing, player error overlays.
- Auth/gate: `SplashScreen`, `LoginScreen`, `SubscriptionScreen`, `BlockedScreen`, `UpdateModal`.
- TV: `src/screens/tv/` or TVNavigator screens, D-pad focus states.

## Reporting

Classify visual defects by user impact: Critical (blocks use, content unreachable/unreadable), High (major screen broken/clipped, keyboard hides primary action), Medium (misalignment, missing fallback, clipped long text), Low (cosmetic spacing). Each finding needs screenshot/UI-tree evidence, screen name, device/scale, exact component file and style line where the cause lives, and repro steps. Separate confirmed visual bugs from subjective polish suggestions — do not pad the report with style nits.
