---
name: accessibility-testing
description: Audit StreamZ for accessibility - screen reader labels/roles/states, touch target sizes, contrast, font scaling/text clipping, focus order, keyboard/D-pad navigation, TV remote focus, reduced motion, and captions/subtitles controls.
---

# Accessibility Testing (StreamZ)

## Scope & stack

React Native `0.86.0` / Expo `~57.0.7`, React `19.2.3`. UI uses Gluestack UI v5 components and React Native primitives; icons are `lucide-react-native`; animations use Reanimated with an existing `usePrefersReducedMotion` hook (`src/components/streamz`). The repo already has ~149 accessibility prop usages; the goal is coverage and correctness on primary flows, not a rewrite.

## Audit checklist

1. **Names & roles on interactive elements**:
   - Every `Pressable`/`TouchableOpacity`/icon-only button needs `accessibilityRole` (button/tab/link) and `accessibilityLabel` (or visible text). Known good examples: `HomeScreen.tsx` header buttons (`accessibilityLabel="StreamZ AI"`, `"Search"`), `FloatingTabBar.tsx` (`accessibilityRole="tablist"` / `"tab"`).
   - Images: meaningful posters/backdrops need accessible labels or be marked decorative (`accessible={false}` / `importantForAccessibility="no"`); repeated card images shouldn't double-announce title text (avoid duplicate focus stops inside a card).
   - States: `accessibilityState={{ selected, disabled, busy, checked }}` on tabs, toggles, buttons; `accessibilityHint` only where action isn't obvious.
   - Text inputs: `accessibilityLabel` or associated label + `placeholder` not used as the only label; errors announced (`accessibilityLiveRegion="polite"` / `role="alert"`).
2. **Touch targets**: minimum ~44x44dp (iOS) / 48x48dp (Android). Check icon-only buttons in headers, player controls, close buttons, tab bar items, chips, seek bar. Use layout bounds from the UI tree where available; report actual measured bounds converted from px at device density (1224px width device).
3. **Focus order & navigation**: logical top-to-bottom order; modals trap/restore focus; bottom sheet/drawer focus not left behind; Android hardware keyboard Tab and TV D-pad reach all controls; back closes topmost modal/sheet.
4. **Text scaling & clipping**: long titles with `numberOfLines` (ellipsize, don't clip); layouts survive larger font scale (device Settings → Display → Font size, if adjusted, restore afterwards and record it); avoid fixed-height text containers; buttons expand or wrap rather than truncate labels. Test `allowFontScaling` defaults (RN scales by default; don't disable globally to hide bugs).
5. **Contrast & color**: WCAG AA 4.5:1 normal text, 3:1 large text/UI components. Inspect theme tokens (`src/theme/tokens.ts`, `global.css`, `src/components/streamz`), translucent overlays on hero images, disabled states, muted metadata, error text on dark backgrounds. If margins are close, note approximate contrast ratio and whether it's measured or estimated.
6. **Motion**: Reanimated animations respect `usePrefersReducedMotion`; no essential information conveyed only through animation; no flashing >3Hz; player transitions/skeletons don't block interaction with Reduce Motion.
7. **Media accessibility**: player controls labels (play/pause, seek ±10s, subtitles, audio track, fullscreen), current time/seek position state (`accessibilityValue`), captions available/toggleable, subtitle styling/readability, live TV channel labels, no audio-only cues without text.
8. **Error/status announcements**: loading spinners have labels/roles, offline/error banners are live regions, toast announcements reachable, empty states read clearly.
9. **TV/remote**: visible focus ring (not color-only, not hidden behind clipping container), D-pad traversal of hero/cards/tabs/drawers, `hasTVPreferredFocus` only where appropriate, overscan padding (`src/utils/tv.ts`, `TVNavigator.tsx`).
10. **Localization/RTL**: Turkish/other language strings not truncated in buttons/tabs; `textAlign`/flex layouts don't assume LTR where RTL matters (likely English/Turkish only — verify strings are not hard-coded in layout-crashing ways; don't invent unsupported-language claims).

## How to test here

- **Static review** (primary, reliable): grep/inspect `accessibilityLabel|accessibilityRole|accessibilityState|accessible|importantForAccessibility|accessibilityLiveRegion|allowFontScaling|numberOfLines` per screen/component; read component trees for missing labels on icon buttons and duplicate stops. Produce exact file:line evidence.
- **Source-invariant Jest tests** (available): add tests in `__tests__/*.test.ts` pinning accessibility contracts on key components (like existing `shell-layout-stability.test.ts` / `home-header-layout.test.ts` pin structure) where a regression is likely. Pure helpers can be unit tested directly.
- **Device UI tree** (`android_automation_mcp.android_get_ui_tree`): the tree exposes content-desc (from `accessibilityLabel`) and clickable nodes with bounds. Use it to verify what a screen reader/service would see on major screens (Home, Search, Detail, Player, Settings, AI, Live TV) and measure target sizes. This is not TalkBack itself — state that TalkBack/voice-over wasn't exercised if it wasn't.
- **TalkBack / Accessibility Scanner / Espresso AccessChecks**: not installed/available here; do not claim those tools ran. You may guide the user on enabling TalkBack if hands-on screen-reader confirmation is needed.
- **Contrast**: compute WCAG ratios from hex tokens in source with a small Node script; state values as computed from tokens (actual rendered opacity/gradients may differ).
- Run tests/typecheck in mirror `/data/user/0/ai.antigem/files/home/projects/streamz-verify`.

## Severity

- Critical: primary action unreachable/unlabeled so screen-reader users cannot complete a core flow (login, play, back, search, AI send), focus trapped, keyboard/D-pad unusable.
- High: key controls missing labels/roles/states, touch targets far below minimum on primary actions, text unreadable due to contrast/clipping at common scale, player controls inaccessible.
- Medium: secondary icon buttons unlabeled, missing state announcements, duplicate/confusing focus stops, text clipping with long titles, focus ring weak.
- Low: hint polish, decorative image labeling nits, minor spacing of focus outline.

Report confirmed issues vs suspected/potential with exact file:line, affected user impact, minimal recommended fix, and verification performed (source inspection / UI tree / test). Do not overstate compliance ("WCAG AA compliant") — state what was checked and what wasn't.
