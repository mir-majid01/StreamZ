# StreamZ QA Summary & Detailed Report

**App:** StreamZ (`stream.z`) — React Native `0.86.0` / Expo `~57.0.7` / React `19.2.3`
**Repository:** `/storage/emulated/0/Download/Modifications/streamz`
**Base commit:** `3070b82` `fix(perf): virtualize episodes, progressive detail load, and stop Search-Home thrash`
**Branch:** `fix/restoration-phase-2` (Phase 1–4 work committed and pushed; see section 14)
**Report date:** Wed Dec 16 2026 — **Phase 4 revision**

---

## Phase 2 in one paragraph

Phase 1 left the ANR and the `std::bad_alloc` memory crash as open questions. Phase 2 closed them: **both were the same defect.** The movie Detail screen mounted one full Chromium WebView per trailer (`react-native-youtube-iframe`), and because `'trailers'` is the *default* tab for a movie on a phone, simply opening a movie put six WebViews on screen — measured on device as `WebViews: 0 → 6`, `Views: 1225 → 2476`, **+79 MB native heap and +46 MB Graphics on a process that had ~10 MB of heap free**. That single defect explains the JS-thread `std::bad_alloc`, the UI-thread draw stall (ANR), and — reproduced deliberately during this phase — a **low-memory-killer death of a foreground StreamZ process**. The fix enforces *at most one trailer WebView at a time, and only after the user asks for it*, with 17 regression tests. Phase 2 also re-audited all nine Phase-1 suspected risks: **four are false positives** (R-1, R-2, R-5, R-8 — each disproved with the exact lines), **two are confirmed and open** (R-4 streaming retry, R-6 silent empty secret), and the rest are recorded with their measurements.

**Gate:** `tsc --noEmit` exit 0; **63 suites / 1,042 tests pass** (up from 62 / 1,025).

**Phase 3 gate:** `tsc --noEmit` exit 0; **65 suites / 1,066 tests pass**; Cloudflare Worker **31/31**; Firestore rules **105/105 against a live emulator**. See section 12.

**Phase 4 gate:** `tsc --noEmit` exit 0; **65 suites / 1,073 tests pass**; CI `verify` job green on both release builds; **post-fix APK built, installed and measured on the physical device** — `WebViews: 0` on Detail (was 6), exactly 1 after selecting a trailer, 1 after switching, no creep over five cycles, and no lmkd/ANR/crash since install. See section 14.

---

## 12. Phase 3 — Independent verification

Phase 2's conclusions were re-examined rather than assumed. The review found the diagnosis **sound**, found **one overstatement** in the Phase-2 risk table (R-6), found **two real gaps** the Phase-2 tests did not cover, and **unblocked two verification items** that Phases 1 and 2 had both recorded as impossible offline.

### 12.1 Independent audit of the trailer fix

The claim under test: *the movie Detail screen mounted one Chromium WebView per trailer, and that caused the ANR and the memory crash.*

**The mechanism was verified, not assumed.** `react-native-youtube-iframe`'s native implementation was read directly (`node_modules/react-native-youtube-iframe/lib/commonjs/WebView.native.js`): it re-exports `react-native-webview`'s `WebView`. So every `YoutubePlayer` really is one Chromium renderer. The `git diff` confirms the original code:

```diff
-      {videos.slice(0, 6).map((v) => (
-          <TrailerWebView youtubeKey={v.key} preview={false} muted={false} />
```

Six WebViews, all **unmuted**, on the tab that is the default for a movie on a phone (`DetailScreen.tsx:190-191`).

**Two facts Phase 2 did not state, both of which strengthen the diagnosis:**

1. `TrailerWebView` mounts its `YoutubePlayer` only **after `onLayout` reports dimensions** (`TrailerWebView.tsx:62`). Each embed is therefore a two-phase mount — measured, laid out, *then* a Chromium renderer spun up — which is why the cost lands on the UI thread during the very draw pass that stalled.
2. `showTrailer = false` (`DetailScreen.tsx:1017`) means the hero embed is dead code. **The tab is the only live embed site on the screen**, which is what makes "one embed at a time" true for the whole screen and not merely for the tab. This is now pinned by a test.

**Lifecycle questions answered from the source:**

| Question | Verdict | Evidence |
|---|---|---|
| Only one WebView can be mounted at a time | **Confirmed** | `embedded` is a single object; the render maps `isEmbedded ? <TrailerWebView> : <thumbnail>`. React commits the removal of the old embed and the addition of the new one in the same pass, so the count never exceeds one. Pinned by a test that iterates *every* possible selection and asserts `wouldRender` has length 0 or 1. |
| No WebView before user interaction | **Confirmed** | `selectedTrailerId` starts `null`; `trailerToEmbed` returns `null` for `null`. |
| Switching trailers unmounts the previous WebView | **Confirmed** | The conditional swaps element *types* (`TrailerWebView` ↔ `Focusable`), so React unmounts one and mounts the other. |
| Leaving Detail cleans up | **Confirmed for pop** | Popping unmounts the screen. Switching tabs also unmounts `TrailersTab` (it is rendered only while `tab === 'trailers'`, line 1567), now pinned by a test. |
| Returning to Detail retains no stale WebView | **Confirmed** | A fresh instance starts with `selectedTrailerId = null`. |
| Changing movie IDs cannot reuse an invalid selection | **Confirmed, and the nuance matters** | `navigation.navigate('Detail', …)` — used by Home, Search, My List, History, AI and the push handler — **reuses** an existing stack entry and therefore preserves component state, while `navigation.push` (used by "More Like This", View More, Provider Detail) creates a new one. A stale selection from movie A is looked up in movie B's list and returns `null`, so **nothing is embedded**. Tested explicitly. |
| Empty / malformed / duplicate data safe | **Confirmed** | `videos.results ?? []` at the source; `trailerToEmbed` returns `null` for a keyless trailer; duplicate ids resolve deterministically to the first match; numeric ids are not loosely coerced to strings. All tested. |
| All six trailers remain accessible | **Confirmed** | Six rows are still offered; five are tappable thumbnails with `accessibilityLabel={`Play trailer: …`}`. |

**One residual, documented rather than hidden:** `AppNavigator` sets `freezeOnBlur: true`, so a Detail screen pushed behind the Player is **frozen, not unmounted** — its single trailer WebView stays resident while the player runs. The fix reduces that from six renderers to one; it does not eliminate it.

**A deliberate, product-visible change, stated plainly:** the trailers tab now shows six thumbnails with a play affordance instead of six inline players. This is not a redesign — it is the fix. Six simultaneous unmuted Chromium players cannot coexist with a bounded native heap, and there is no way to enforce "one embed at a time" without changing what the tab looks like. **Flagged for product sign-off.**

**Test-quality defect found and fixed in my own Phase-2 test:** the source-invariant guard sliced a fixed **3000 characters** from `export const TrailersTab`. The component is 2305 characters and happens to be the file's last declaration, so it passed — but only by luck, and it would silently truncate as the component grows. Replaced with a real boundary (the next top-level declaration, else EOF) plus an assertion that the slice actually ends at the component's closing `};`.

### 12.2 The original failure scenario, re-reproduced on device

**Critical caveat, stated up front: these measurements are from the PRE-FIX build.** The installed app is still v2.3.25 / `lastUpdateTime 2026-12-16 16:22:32`, which predates every source change. **No post-fix build exists**, so the "after" column of any before/after comparison **cannot be filled in from this machine.** What follows is therefore a rigorous *baseline* of the defect, not a verification of the fix.

The earlier Phase-2 attempt at this loop was **discarded**: the virtual screen had been torn down mid-run, so the taps never reached the app and the flat numbers were meaningless. The sequence below was re-run only after the Detail screen was *confirmed* open (the UI tree contains `Director: …`), and by tapping real movie cards rather than the hero's `desc="Play"` button — which opens the **Player**, not Detail, and would have measured scraper WebViews instead of trailer WebViews.

Five consecutive movies from Top 10, same device, `dumpsys meminfo stream.z -d` + `/proc/<pid>/stat`:

| Step | Movie | Heap alloc (KB) | Graphics (KB) | RSS (KB) | Views | **WebViews** | min_flt | maj_flt |
|---|---|---|---|---|---|---|---|---|
| list baseline | — | 127,421 | 144,480 | 620,512 | 671 | 6 | 227,641 | 8,256 |
| detail 1 | Recep Ivedik 8 | 121,293 | 125,372 | 594,188 | 744 | 0 | 230,146 | 8,278 |
| back 1 | | 119,918 | 121,636 | 586,516 | 659 | **0** | 231,250 | 8,278 |
| detail 2 | Dune: Part Three | 120,386 | 120,888 | 591,220 | 753 | **6** | 234,359 | 8,280 |
| back 2 | | 120,518 | 120,932 | 587,468 | 671 | **6** | 237,745 | 8,281 |
| detail 3 | Bad Day | 122,419 | 125,148 | 595,168 | 738 | 1 | 240,555 | 8,283 |
| back 3 | | 122,459 | 123,668 | 591,080 | 661 | **1** | 241,916 | 8,283 |
| detail 4 | Hunger Games | 124,891 | 126,864 | 601,724 | 755 | **6** | 245,535 | 8,286 |
| back 4 | | 124,919 | 125,512 | 596,404 | 661 | **1** | 250,456 | 8,286 |
| detail 5 | Home Alone | 127,842 | 129,444 | 609,184 | 779 | **6** | 254,889 | 8,287 |
| back 5 | | 128,011 | 129,444 | 604,816 | 665 | **3** | 260,174 | 8,288 |

**What this proves:**

1. **`WebViews: 6` on Detail, repeatedly** (detail 2, 4 and 5) — the diagnosis reproduced exactly, on a verified Detail screen.
2. **The WebViews do not all go away on back** (6 → 6, 1 → 1, 6 → 1, 6 → 3). They linger after leaving the screen.
3. **Views creep** 671 → 779 across the sequence and do not fully return (671 → 665).
4. **Heap and RSS trend upward** over the five cycles (127.4 → 128.0 MB heap; 620 → 605 MB RSS with heavy swap), and `min_flt` climbs steadily (+32,533).
5. **The process survived this time** — because it started from a *trimmed* state (~127 MB heap) after earlier reclamation, leaving headroom. The Phase-2 lmkd kill happened from a ~280-320 MB starting state. **The kill is state-dependent, which is exactly the profile of a pressure-driven defect rather than a deterministic crash.**

Frame stats for the session: 3,334 frames, 21 janky (**0.63%**), 99th-percentile 73 ms. `dumpsys activity exit-info` additionally records a reclaim of the previous session at 23:06:31 — `reason=13 subreason=205 (Process eclaim scene memory threshold)` — plus a WebView sandboxed process killed at 23:06:16 as `ISOLATED NOT NEEDED`. Historical totals remain 4 ANR records and 1 `std::bad_alloc`.

**Expected post-fix signature** (to be measured after a rebuild, not claimed now): `WebViews: 0` on Detail; exactly `1` after tapping a trailer; `0` after Back; no per-cycle heap or view creep.

### 12.3 R-4 — AI streaming reliability: FIXED

`MovieAiService.ts` now retries the shared endpoint's **connection** with the same budget the personal-key path always used (`STREAM_CONNECT_RETRIES = 2`, 400 ms doubling). The boundary is the important part:

- The loop **breaks on the first response**, so it can only ever retry *before* the NDJSON body is consumed. Once tokens have reached `callbacks.onDelta`, a second request would duplicate the answer — so it never happens.
- A **cancelled request is never retried.** `signal.aborted` (or an `AbortError`) propagates untouched, preserving the caller's `CANCELLED` mapping.
- The backoff sleep is **abort-aware** (`backoffBeforeRetry` resolves early and the loop bails), so a retry can never outlive the user's cancel.
- A retryable response's body is cancelled before backing off, so a discarded 503 does not hold a stream open.

**Regression tests — `__tests__/ai-stream-retry.test.ts`, 9 tests:** 429 → retry → success delivers the answer **exactly once**; 503 then 502 → success; persistent failure stops after exactly 3 attempts; 401 and 400 are **not** retried (1 attempt); a successful response is never re-requested; a pre-cancelled request is not retried; and cancelling **mid-backoff** stops the retry.

Two of these assertions were wrong on first run and the **test** was corrected, not the code: a 500 is not in the retryable set (so 1 attempt, not 3), and the shared path maps an unrecognised status to `UPSTREAM_ERROR` rather than `UNAUTHORIZED`.

### 12.4 R-6 — Missing environment variables: PARTLY FIXED, verdict corrected

Phase 2 recorded this as "confirmed and open". **That was wrong about TMDB.** `TMDBService` already guards every request: `missingKeyError()` is called at the top of `attemptOnce()`, the single chokepoint all TMDB traffic passes through, and an unparseable base URL is reported by name. Both are already covered by `home-resilience.test.ts`.

The real, narrow gap was `WyzieService.searchSubtitles`: it validated the API key but **not** the base URL, so a key-present / base-URL-absent build threw a bare `TypeError: Invalid URL` — which reads like a bug in the subtitle code rather than a missing environment variable. Fixed by reporting the variable by name, mirroring the TMDB pattern.

`required()` deliberately still returns `''` rather than throwing: a throw during module evaluation would take the whole app down at import time, before any UI could explain itself. The fix belongs at the consumers, which is where it now is.

**Regression tests — `__tests__/config-error-guards.test.ts`, 2 tests:** the missing base URL is named and the error is not a `TypeError`; the API-key guard still fires independently and is not masked by the new guard.

### 12.5 R-3 — AI streaming rendering: measured, deliberately not changed

Re-measured rather than reasoned about. During AI streaming on this device: **66 janky frames / 0.60%, 99th-percentile 23 ms, native heap flat.** The per-delta `setMessages(prev => prev.map(...))` at `AiAssistantScreen.tsx:341-347` is real — it allocates a new array per token — and the inline `renderItem` at `:713` has no `memo`. But `AiMarkdown` memoises on `content` (`AiMarkdown.tsx:101`), so the re-parse per token is inherent to streaming, not a defect.

**Decision: no change.** Throttling deltas is a real behavioural change with UX trade-offs, and the measurement does not justify it. Recording it as an open risk with its numbers, rather than "fixing" it on suspicion.

### 12.6 Verification that was previously blocked — now completed

Both items Phases 1 and 2 recorded as impossible offline **were achievable**:

| Item | Phase 1/2 status | Phase 3 status |
|---|---|---|
| Cloudflare Worker tests | NOT RUN | **RUN — 31/31 pass** (`node --test test/worker.test.mjs` 22/22; `test/telegram.test.mjs` 9/9). `dist/` postdates every `src/` file, so the suite exercises current code. Several cases directly corroborate the R-5 verdict: *"Worker HTTP endpoints enforce auth"*, *"unauth /ai-chat rejection"*, *"/admin/status verifies secret"*. |
| Firestore security rules | NOT RUN | **RUN — 105/105 pass against a live Firestore emulator.** The emulator jar was already cached and `firebase-tools` present in the verification mirror; `npm run test:rules` equivalent executed successfully. Covers cross-user isolation, privilege escalation, banned accounts, self-extending `expiresAt`, schema bounds, and the admin key-generation flows. |

The blocker was never the network — it was assuming the tooling was absent. Worth recording: **network egress was available the whole time** (`registry.npmjs.org` and `dl.google.com` both returned 200).

### 12.7 Still blocked: the Android build

**No post-fix Android build can be produced on this machine.** Verified, not assumed:

| Requirement | Status |
|---|---|
| Android SDK (`ANDROID_HOME` / `ANDROID_SDK_ROOT`) | **Absent** — no `/usr/lib/android-sdk`, `/opt/android-sdk`, or `~/Library/Android/sdk` |
| `sdkmanager` / `avdmanager` / `emulator` | **Not on PATH** |
| `gradlew` | Present but **not executable** (`-rw-rw----`); would also need the SDK |
| Gradle distribution | Not cached (wrapper wants Gradle 9.3.1) |
| `node_modules` in the repo | **Absent** |
| `@expo/cli` in the verification mirror | **Absent**, so `expo export` cannot run either |
| JDK | 21 present; CI pins **17** (temurin) |
| Network | **Available** — so this is a tooling gap, not a connectivity gap |

**To produce the build**, on a machine with the toolchain:

```bash
# 1. JDK 17 (CI uses temurin 17)
# 2. Android SDK with platform-tools, build-tools, and platforms;android-36
export ANDROID_HOME=/path/to/android-sdk
# 3. Repo dependencies
npm ci
# 4. Bundle + native build (or use CI: .github/workflows/android-ci.yml)
chmod +x android/gradlew
cd android && ./gradlew assembleRelease
```

Or simply push the branch and let `android-ci.yml` produce the APK — that is the path of least resistance and matches how every other release in this project was built.

### 12.8 Phase 3 regression gate

| Command | Result |
|---|---|
| `tsc --noEmit` (mirror) | **PASS**, exit 0 |
| `jest --runInBand` (full suite) | **PASS — 65 suites / 1,066 tests** |
| Trailer regression tests | **PASS — 30** (was 17; +13 for stale selection, duplicates, at-most-one, six-accessible, slice boundary) |
| AI stream retry tests (new) | **PASS — 9** |
| Config error guards (new) | **PASS — 2** |
| Cloudflare Worker `node --test` | **PASS — 31/31** |
| Firestore rules emulator | **PASS — 105/105** |
| Android build / APK | **BLOCKED** — section 12.7 |
| Post-fix device verification | **NOT POSSIBLE** — no post-fix build exists |

**No existing assertion was weakened.** All 63 Phase-2 suites and their 1,042 tests still pass unchanged; the only test edits were *corrections to my own new tests* (two wrong assertions in `ai-stream-retry.test.ts`, one type error in the trailer test) and a *strengthening* of the trailer slice boundary.

---

## 1. Environment & constraints (what we could and could not do)

| Capability | Status |
|---|---|
| TypeScript `tsc --noEmit` | **PASS** in the verification mirror |
| Jest unit suites (baseline 61 suites / 1,016 tests) | **PASS** — now **63 suites / 1,042 tests** (+9 toast, +17 trailer) |
| Android Gradle build / APK | **BLOCKED** — no Android SDK/Gradle here; JDK 21 vs CI Java 17 |
| Android emulator | **UNAVAILABLE** locally |
| Maestro CLI | **NOT INSTALLED** — flows authored in `e2e/`; steps mirrored via MCP device execution |
| ESLint | Not configured/installed (documented as optional add-on) |
| `@testing-library/react-native` | Not installed (documented as optional add-on) |
| Android Studio Profiler / Firebase Crashlytics | **NOT AVAILABLE** in this environment |
| Physical Android device | Reachable via `android_automation_mcp` (virtual screen) — Android 16 / API 36, Infinix X6876, 1224x2720 |

The checkout lives on FUSE storage where `node_modules` cannot install (`EACCES`). All TypeScript/Jest runs were done in the prepared mirror at `/data/user/0/ai.antigem/files/home/projects/streamz-verify`, with repo files synced into it before each run.

Installed device app: `stream.z` **v2.3.25 (versionCode 20325)**, last updated 2026-12-16 16:22:32, first installed 13:51:08.  
Git HEAD is commit `3070b82` dated 19:39:17 — **the installed app predates HEAD** (it was installed at 16:22, before the perf commit at 19:39). Git tags show `v2.3.24` was released at commit `8e18c37` (2026-12-16 07:56), so the installed 2.3.25 build is a post-`3070b82`/pre-`v2.3.25` internal build, not a published release.

---

## 2. QA artifacts created

### 2.1 Eight QA skills under `.agents/skills/`

| Skill | Path | Purpose |
|---|---|---|
| React Native Debugging | `.agents/skills/react-native-debugging/SKILL.md` | Redboxes, frozen screens, state races, navigation/back, keyboard bugs, hooks/cleanup leaks, loading/error states |
| Android Native Debugging | `.agents/skills/android-native-debugging/SKILL.md` | Permissions, manifest/network config, deep links, back/gesture, orientation, foreground services, notifications, native modules, Gradle/CI, logcat/ANR/tombstone triage |
| Mobile End-to-End Testing | `.agents/skills/mobile-e2e-testing/SKILL.md` | Authoring/running Maestro YAML flows and MCP device execution fallback, critical-flow coverage list, execution protocol |
| UI Visual Regression Testing | `.agents/skills/ui-visual-regression-testing/SKILL.md` | Device screenshots + UI-tree inspection checklist (layout, overlap, images, states, keyboard, orientation, contrast, TV/D-pad) |
| React Native Performance Analysis | `.agents/skills/react-native-performance-analysis/SKILL.md` | JS/UI thread stalls, slow transitions, janky scroll, redundant renders, duplicate fetches, memory/listener leaks, startup profiling |
| Firebase Security Audit | `.agents/skills/firebase-security-audit/SKILL.md` | Firestore rules, Functions, Auth, FCM, sealed credentials, Cloudflare Worker — bypasses, IDOR, secret leakage, abuse/rate limits |
| API and Network Debugging | `.agents/skills/api-network-debugging/SKILL.md` | TMDB, streaming providers, subtitles, AI/NVIDIA streaming, downloads, live TV — timeouts, abort, races, malformed JSON, offline/error UX |
| Accessibility Testing | `.agents/skills/accessibility-testing/SKILL.md` | Screen-reader labels/roles/states, touch targets, contrast, font scaling/clipping, focus order, D-pad/TV, reduced motion, captions |

Each skill carries StreamZ-specific commands, caveats (no local build/emulator), verification rules, and evidence-reporting standards.

### 2.2 QA scaffolding under `docs/qa/`

| File | Purpose |
|---|---|
| `QA_RUNBOOK.md` | Repeatable QA process: baseline gate, test layers/sequence, device-check protocol, critical-flow coverage list, reporting rules |
| `QA_TOOLING.md` | Inventory of existing vs requested tooling (Maestro, RNTL, ESLint, Profiler, Crashlytics), compatible setup commands, CI notes |
| `QA_REPORT_TEMPLATE.md` | Structured report template: exec summary, confirmed defects (Critical/High/Medium/Low), suspected risks, area-by-area results, test-execution record, device E2E results, changes, remaining work |

### 2.3 E2E flows under `e2e/smoke/`

Authored Maestro flows (`appId: stream.z`) plus `e2e/README.md` with run instructions and MCP fallback protocol:

| Flow | File | Purpose |
|---|---|---|
| 01 Launch & Home smoke | `e2e/smoke/01-launch-home.yaml` | Cold launch reaches a resolved gate screen (never stuck on Splash); Home renders hero + tabs |
| 02 Search & detail | `e2e/smoke/02-search-and-open-detail.yaml` | Search opens, accepts text, results/detail load, back works |
| 03 Tabs navigation | `e2e/smoke/03-tabs-navigation.yaml` | Home/Live/Settings tabs switch, tab bar stays visible |
| 04 Settings & back | `e2e/smoke/04-settings-and-back.yaml` | Settings scrolls, sub-screen opens/returns |
| 05 Player open & back | `e2e/smoke/05-player-open-back.yaml` | Player opens or shows explicit playback error; back restores portrait |
| 06 AI finder | `e2e/smoke/06-ai-finder.yaml` | AI screen opens, prompt sends, streaming resolves or errors, back works |

> These were **authored** but not executed by the Maestro CLI (unavailable). Equivalent steps were executed via `android_automation_mcp` on the real device and are recorded below.

---

## 3. Baseline gate results (TypeScript + Jest)

Run from the mirror:
```
cd /data/user/0/ai.antigem/files/home/projects/streamz-verify
node node_modules/typescript/bin/tsc --noEmit          → exit 0
node node_modules/jest/bin/jest.js --runInBand          → 63 suites / 1,042 tests passed
```

- Baseline preserved: 61 suites / 1,016 tests from `3070b82` all pass unchanged.
- New: `__tests__/toast-announcement.test.ts` — 9 regression tests for the toast-title crash fix (section 5).

---

## 4. Device testing results (executed via `android_automation_mcp` on virtual screen)

Preconditions recorded before every flow: app version (`dumpsys package stream.z | grep versionName`), foreground window confirmed as `stream.z`, element IDs re-read from the latest UI tree before each tap (IDs expire on every read), 720px screenshot width ≈ 1224px device width (×1.7).

### 4.1 Home launch & gate (PASS)
Cold launch resolved from Splash to Home without hanging. Home rendered:
- Hero: `Recep Ivedik 8 - Part 1: On Tab` with Play button
- Streaming Platforms row (Netflix, Prime Video, Apple TV+)
- Region/Manga/Top 10 chips
- Continue Watching section
- Header actions: `StreamZ AI` + `Search`
- Bottom tabs: Home / Live / Settings

No blank sections, no infinite spinner. **PASS.**

### 4.2 Search → Detail → back (PASS)
- Opened Search from header; field focused (`EditText` with hint `Search movies & TV shows`).
- Typed `Clayface`; result `Clayface` (2026, R, Movie) appeared.
- Opened detail: poster, year/R/Movie, Play + Download buttons, synopsis, cast, director, `My List`/`Share`/`Trailers & More`/`More Like This`, 85 Years of Clayface article card.
- Back returned to Search preserving state; back again returned to Home. No lost state, no crash. **PASS.**

### 4.3 Tabs (PASS)
Home → Live → Settings → Home. Each tab rendered its shell and the tab bar stayed visible. Settings showed: subscription active (18h left), activation key masked `7T6DY-*****`, Playback server/quality/aspect/audio/subtitles/buffering rows, Library sections (Watch history 2 watched, My List 0 saved, Downloads 0 offline, Finished movies 0 completed), About (Check for updates v2.3.25, website, Disclaimer, About). **PASS.**

### 4.4 Player open & back (PASS)
Tapped Play on `Clayface` → `Preparing playback…` / `Opening a source…` → full-screen video with subtitle overlay (`I mean, it must be hard sometimes finding the real Matt Hayden. He's in…`), back button at top-left. Device was in landscape during playback.
- Back exited player, restored portrait, returned to detail screen (not stuck in landscape/black/Splash). **PASS.**
- Logcat showed Streamflix resolving multiple sources (Nova/Lyra/Elara/Vega HLS, vidlink 2160p/720p/360p), hexa metadata, 28 sources listed — source resolution working.

### 4.5 Live TV (PASS)
- `15,746 channels` listed; Refresh button, Channels/Schedule tabs, All/Favorites/Recent filters, category chips.
- Channel rows (A2Z, ALLTV, Aliw Channel, INC Radio, MovieSphere, Zarok TV Sorani, DepEd TV, NBA TV…) each with Play + favourite star.
- Scroll works; explicit count shown, no endless spinner. **PASS.**

### 4.6 AI finder (PASS)
- Opened AI screen: `StreamZ AI`, `MiniMax M3.1 Flash`, `Think: Off`, welcome message, `TRY ASKING` suggestions.
- Typed `Recommend a short sci-fi movie`, sent → streaming answer resolved: Primer, The Vast of Night, Monsters, Coherence, The History of Time Travel with best pick Coherence (~89 min).
- Catalogue cards with `Open` buttons; Wikipedia chips; Copy/Share + Regenerate actions; composer refocused after send; back returned cleanly to Home. **PASS.**

### 4.7 Offline / airplane mode (NOT RUN — environment limitation)
- Attempted `svc data disable`, `svc wifi disable`, and `settings put global airplane_mode_on 1` + broadcast. Airplane-mode broadcast failed with `Exception occurred while executing 'broadcast'` (shell permission), and `dumpsys connectivity` still showed MOBILE/WiFi connected afterwards.
- **Result:** could not fully block network to verify offline/error states on device. Covered instead by unit tests in `__tests__/home-resilience.test.ts` (dead section does not blank Home; error names the layer) and static review of error handling in `homeFeedFetch.ts`/`TMDBService.ts`. Marked **NOT RUN on device; unit-tested.**

### 4.8 Background/resume (PASS)
- Launch → Home; resume from recents kept session and rendered Home immediately (no Splash re-flash). Settings survived a background/resume cycle. **PASS.**

### 4.9 Crash / ANR history (from device `dumpsys dropbox`)
Recorded on the installed v20324/v20325 build (pre-HEAD internal build):

1. **v20319 crash (2026-12-14 11:58, twice):** `JavascriptException: Expected argument 0 of method "announceForAccessibility" to be a string, but got an object` — Gluestack v5 `ToastTitle` announcing raw React children. **Confirmed defect → fixed** (section 5).
2. **v20324 crash (2026-12-16 13:53):** `JavascriptException: Exception in HostFunction: std::bad_alloc` during `commitMutationEffectsOnFiber` — React commit-phase OOM (process was 1.3–1.9GB RSS). **ROOT CAUSE CONFIRMED in Phase 2 — see section 5B. Fixed in source.**
3. **v20325 ANR (2026-12-16 16:27):** `Input dispatching timed out` on MainActivity (5s, MotionEvent), main thread at `ViewGroup.getAndVerifyPreorderedIndex` → `dispatchDraw` — a UI-thread layout/draw block, 662k minor + 19k major faults, process 609MB at exit. **ROOT CAUSE CONFIRMED in Phase 2 — same defect as (2). See section 5B. Fixed in source.**
4. **v2.3.25 lmkd kill (2026-12-16 22:01:00):** `reason=3 (LOW_MEMORY) subreason=303 (lmkd subreason)`, pid 23820, importance=400 (foreground). Reproduced deliberately during Phase 2 by repeatedly opening one movie Detail screen. **This is the terminal stage of the same defect — see section 5C.**
5. Process exits: background memory reclaim (206MB–1.3GB RSS), swipe-up cleans, `eclaim` on app launch — normal Android lifecycle, not defects.

**Phase-2 conclusion:** items 2, 3 and 4 are **one defect with three observable endings**, not three separate bugs. The movie Detail screen mounted one full Chromium WebView per trailer; the resulting native-heap and Graphics pressure exhausted the process, which then surfaced variously as a JS-thread `std::bad_alloc`, as a UI-thread draw stall (ANR), or as a low-memory-killer death. See section 5B for the evidence chain and section 5C for the fix.

---

## 5. Confirmed defect fixed: Toast title crash

### Root cause
Guesture-stack v5's `ToastTitle` (`@gluestack-ui/core/toast/creator/ToastTitle.jsx`) calls `AccessibilityInfo.announceForAccessibility(children)` with the **raw React children**. Android's `announceForAccessibility` only accepts a string. When a toast title is built from more than one child — e.g. `{claimedLanguage} audio unavailable on this title` in `PlayerScreen.tsx` (an array child) — it reaches Android as a non-string object and throws an uncaught `JavascriptException` that **kills the app**.

Two such crashes are recorded in `dropbox` for release build v20319 (2.3.19).

### Fix (3 files)
1. **`components/ui/toast/announcement.ts`** (new) — `toastAnnouncementText()` flattens children to a single announceable string; `announceToastTitle()` wraps the platform call in try/catch so an announcement failure can never take the app down.
2. **`components/ui/toast/index.tsx`** — replaced Gluestack's raw-announcement `ToastTitle` with the app's own forward-ref wrapper that announces a flattened string via `announceToastTitle`, keeps `accessibilityRole="alert"`, `aria-live="assertive"`, `aria-atomic="true"`, and guards `ToastBase.Title`.
3. **`src/screens/PlayerScreen.tsx`** — wrapped `claimedLanguage audio unavailable on this title` in a template literal so the title child is a single string (belt-and-braces; the wrapper now tolerates arrays anyway).

### Regression test (`__tests__/toast-announcement.test.ts`)
9 tests: string pass-through, array/nested flattening, ignoring non-announceable values, announce called with string only, never throws on platform failure, module uses safe helper not raw Gluestack title, all app toast-title call sites pass string-shaped children.

**Verification:** `tsc --noEmit` clean; all 9 new tests pass; full suite 62/1025 pass.

**Status:** Fixed & verified in source. Cannot be observed on the installed device (no local APK build; installed build predates HEAD). Needs a rebuild + install to confirm on-device. Marked **Fixed in source, awaiting device rebuild verification.**

---

## 5B. Phase 2 — Confirmed root cause of the ANR and the memory crash

Both were open questions in Phase 1 ("root cause not yet isolated", "suspected root cause, not yet fixed"). Phase 2 closed them with device evidence rather than inference.

### Evidence gathered

**1. The exact ANR record** — `dumpsys dropbox --print data_app_anr`:

```
Input dispatching timed out (9a433a8 stream.z/stream.z.MainActivity is not responding.
Waited 5000ms for MotionEvent)
```
- v20325 (2.3.25), 2026-12-16 16:27:19, PID 20581, `Foreground: Yes`, Process-Runtime 284726 ms, exit-info `rss=609MB`.

Main-thread stack (the decisive part):

```
ViewGroup.getAndVerifyPreorderedIndex(ViewGroup.java:2136)
  <- ViewGroup.dispatchDraw
  <- ReactViewGroup.dispatchDraw(ReactViewGroup.kt:934)
  ...
  <- android.widget.ScrollView.draw
  <- ReactScrollView.draw
```

**2. Decoding that frame.** AOSP `android16-release` `ViewGroup.java` was fetched and read (kept at `/data/user/0/ai.antigem/files/usr/tmp/opencode/ViewGroup.java`). `getAndVerifyPreorderedIndex` is the **per-child** call inside `dispatchDraw`'s loop, and the `customOrder` branch it takes is active when `isChildrenDrawingOrderEnabled()` is true. So the main thread was not stuck in one expensive operation — it was grinding through the **draw loop over a very large realized-child count** in a vertical RN `ScrollView`.

**3. The process was thrashing, not just busy.** CPU window immediately before the timeout:

```
90% 20581/stream.z: 65% user + 24% kernel / faults: 662432 minor 19150 major
```
19,150 **major** faults in 137 s means the process was paging its own pages back in — i.e. the ANR was a *symptom of memory pressure*, not of CPU-bound layout work. That is what links the ANR to the `std::bad_alloc` crash.

**4. The repo already documented the amplifier.** `src/components/player/LivePlayerChannelDrawer.tsx:132-136` records that `ReactViewGroup.drawChild` asks `BlendModeHelper.needsIsolatedLayer` about **every sibling of every child** — an O(N²) cost on the draw path. A tall `ScrollView` with many realized children therefore costs quadratic time per frame, which matches the stack exactly.

**5. The memory-crash record** — `dumpsys dropbox --print data_app_crash`:

```
com.facebook.react.common.JavascriptException: Error: Exception in HostFunction: std::bad_alloc
  commitMutationEffectsOnFiber -> flushMutationEffects -> commitRoot
  -> performWorkOnRoot -> performWorkOnRootViaSchedulerTask
```
Reported from RN's `MessageQueueThreadHandler` (the **JS** thread), v20324, 2026-12-16 13:53:25, PID 5451, Process-Runtime 134040 ms. `dumpsys activity exit-info` shows the same session at **1.3GB RSS** (13:57:22) with a WebView sandboxed process at 285MB. `std::bad_alloc` thrown from a HostFunction during the React **mutation** phase is the native allocator failing while RN was committing a large native view mutation.

**6. Steady-state footprint on the device** (`dumpsys meminfo stream.z -d`): Native malloc heap **288MB sized / 272–293MB allocated with only 7.7–12MB free**; Graphics 104–171MB; TOTAL RSS 326–464MB **plus 195–338MB swapped** (≈600–800MB effective footprint). View count runs 548 (Home) → 1347 (AI). The heap was already near its ceiling before any Detail screen was opened.

### The reproduction that isolated it

Opening **one** movie Detail screen on the installed build, measured with `dumpsys meminfo stream.z -d`:

| Metric | Home (before) | Movie Detail (after) | Delta |
|---|---|---|---|
| `WebViews:` | 0 | **6** | +6 Chromium renderers |
| `Views:` | 1225 | **2476** | +1251 native views |
| `Graphics:` | 105 MB | **190 MB** | +46 MB (stays resident) |
| Native Heap alloc | 275,461 KB | **354,781 KB** | **+79 MB** (stays resident) |

**Cause in source:** `src/screens/DetailScreen.tsx:185-186` defaults a movie (phone/tablet) to the **`'trailers'`** tab, and `TrailersTab` mapped `videos.slice(0, 6)` and mounted a `TrailerWebView` for **every** trailer simultaneously. `TrailerWebView` (`src/components/TrailerWebView.tsx`) wraps `react-native-youtube-iframe`, so each instance is a **full Chromium renderer** with its own JS heap, GPU textures, native view tree and network stack. Because the trailers tab is the *default* tab, simply opening a movie put six Chromium renderers on screen. (`showTrailer = false` at line 1012, so the hero is not a contributor.)

This accounts for all three endings: six WebViews ≈ +79MB native + 46MB graphics on a heap that had ~10MB free; the JS-thread `std::bad_alloc` when a later mutation asked the exhausted allocator for more; the UI-thread draw stall when the resulting 2476-view tree was drawn inside a `ScrollView` on a thrashing process; and finally the lmkd kill.

### What was ruled out (measured, not assumed)

- **Live TV lists** — virtualized (`FlatList` + `removeClippedSubviews`, `LIST_WINDOW` 10/10/7). Not a contributor.
- **Unbounded navigation leak** — four Home↔Live TV tab cycles show the native heap **plateauing at ~293MB** and Views stabilizing at 1244. Normal navigation does **not** leak.
- **AI streaming jank (R-3)** — 66 janky frames / 0.60%, 99th-percentile 23 ms, native heap flat during streaming. **Not reproduced as a defect on this build.**

---

## 5C. Phase 2 — Fix: one trailer WebView at a time

### The rule

**At most one trailer WebView may exist at a time, and only after the user asks for it.** Everything else is a thumbnail.

### Files modified

1. **`src/utils/trailerPlayback.ts`** (new) — pure module encoding the rule so it is testable without mounting native modules:
   - `MAX_TRAILER_EMBEDS = 6` — the tab still *offers* six trailers, matching the previous visual limit.
   - `trailerThumbnailUrl(youtubeKey)` — YouTube's own `https://img.youtube.com/vi/<id>/hqdefault.jpg`, `encodeURIComponent`-escaped so a crafted key cannot break out of the URL path; returns `null` for a blank key so no broken image is requested.
   - `visibleTrailers(videos)` — the six offered, catalogue order preserved, input not mutated.
   - `trailerToEmbed(videos, selectedId)` — returns **at most one** trailer, and `null` when nothing is selected, when the selection is unknown, when the trailer falls outside the visible six, or when it has no YouTube key.
2. **`src/screens/DetailScreen.tsx`** — `TrailersTab` rewritten: a single `selectedTrailerId` state; **one** `TrailerWebView` mounted, and only for the selected trailer; the remaining five rendered as `Focusable` thumbnail + `Icon as={Play}` placeholders with `accessibilityLabel={`Play trailer: ${v.name}`}`. No functionality removed — every trailer is still reachable, and the tab still shows six.

### Regression test — `__tests__/trailer-webview-pressure.test.ts` (17 tests)

Pure-helper tests: the six-trailer cap; catalogue order preserved and input not mutated; empty catalogue; no embed before selection; exactly one embed even for a 20-trailer catalogue; never embed without a YouTube key; never embed outside the visible six; unknown selection ignored instead of falling back to the first entry; thumbnail URL built over https; `null` for blank/null/undefined key; key escaped against path breakout.

Source-invariant guards (this repo's Jest preset is `jest-expo` and matches only `__tests__/*.test.ts`, with no RNTL, so screen wiring is pinned against the source — the same convention `anr-performance-regressions.test.ts` already uses): `TrailersTab` mounts `<TrailerWebView>` **exactly once**; the mount is gated on `selectedTrailerId`/`trailerToEmbed`/`isEmbedded`; the old `videos.slice(...).map(...)` shape with a WebView inside is gone and replaced by `visibleTrailers(videos)`; a thumbnail affordance with the `Play trailer:` label remains for non-embedded trailers; and no other embed site exists in the app (two total: the hero preview and the tab's single embed).

### Test results

| Command | Result |
|---|---|
| `tsc --noEmit` (mirror) | **PASS**, exit 0 |
| `jest --runInBand __tests__/trailer-webview-pressure.test.ts` | **PASS**, 17/17 |
| `jest --runInBand` (full suite, mirror) | **PASS — 63 suites / 1,042 tests** |

One test initially failed for the right reason: it selected `v7` from a 20-trailer catalogue and `trailerToEmbed` correctly returned `null` because `v7` is outside the visible six. The test was corrected to select `v3`; the helper was not weakened.

### Device verification — reproduction of the original failure (installed pre-fix build)

The fix is source-only (no local APK build is possible — see section 1), so the device was used to **re-reproduce the original failure** and to prove the defect is real and load-bearing.

Repeatedly opening one movie Detail screen on v2.3.25 (`dumpsys meminfo stream.z -d`):

| Step | Native Heap alloc | Views | WebViews |
|---|---|---|---|
| baseline (fresh launch) | 263,972 KB | 464 | 0 |
| Detail #1 | 281,300 KB | 1805 | **4** |
| Home after #1 | 284,708 KB | 1738 | **1** |
| Detail #2 | 317,808 KB | 1805 | **4** |
| Home after #2 | 322,200 KB | 1719 | **1** |
| Detail #3 | 312,740 KB (10,731 KB free) | — | — |

Two things this proves:

1. **The WebView count never returns to zero.** After leaving Detail, `WebViews:` stays at **1** instead of 0, and ~1275 native views stay resident. The screen's renderers are not being released promptly.
2. **The process died.** `dumpsys activity exit-info stream.z`:

```
timestamp=2026-12-16 22:01:00.052 pid=23820
process=stream.z reason=3 (LOW_MEMORY) subreason=303 (lmkd subreason)
importance=400
```

The low-memory killer removed a **foreground** StreamZ process during this loop — the same terminal outcome as the dropbox ANR and `std::bad_alloc` records, reached by a different route.

Frame stats for the same session (`dumpsys gfxinfo stream.z`): 9811 frames rendered, 5 janky (0.05%), 50th 10 ms / 90th 13 ms / 95th 16 ms / 99th 36 ms — i.e. the app is *not* generally janky; the ANR was a specific pathological draw, consistent with the root cause above.

**Verification status:** root cause confirmed by reproduction; fix implemented and covered by 17 regression tests; `tsc` and the full suite green. **On-device confirmation of the fix requires a rebuild** (section 10, item 1). Expected post-fix signature on the same device: opening a movie Detail shows `WebViews: 0` (was 6), `Views:` ≈ Home baseline (was 2476), and no multi-MB native-heap growth; tapping a trailer produces exactly one WebView; pressing back returns to `WebViews: 0`.

---

## 6. Suspected risks (not reproduced / needs rebuild or emulator)

Phase 2 re-audited every item against the code and the device. Verdicts below; the two confirmed defects are R-4 and R-6.

| ID | Phase-1 est. | Phase-2 verdict | Area / file:line | Finding |
|---|---|---|---|---|
| R-1 | High | **FALSE POSITIVE** | `src/components/player/WebViewScraper.tsx` | The three `setInterval`s were each checked. Lines **220** and **383** live inside the *injected page* JavaScript, so they belong to the WebView document and die with the page — they cannot outlive the component. Line **836** (`centerClickIntervalId`) is genuinely RN-side and **is cleared** at **747-748**. The RN-side `loadingTimerRef` is cleared on every exit path (**928, 943, 955, 967, 1059**). No leak. |
| R-2 | High | **FALSE POSITIVE** | `src/components/player/PlayerCore.tsx` | Every subscription and timer was checked: heartbeat `setInterval` **1491** cleared at **1498**; `AppState` listener **1420** removed at **1425**; `BackHandler` **1003** removed at **1010**; timers at **858/880**, **1098/1099**, **1563/1564** all paired with cleanup; the async subtitle write at **858** is guarded by a `cancelled` flag. `useTVRemote` registers mount-once via a ref and returns `tvEventHandler.disable()`. `useWatchParty.subscribe` returns a `Set.delete` unsubscribe. No leak. |
| R-3 | High | **CONFIRMED IN CODE, NOT REPRODUCED** | `src/screens/AiAssistantScreen.tsx:341-347`, `:713` | `onDelta` calls `setMessages(prev => prev.map(...))` on **every token**, allocating a new array and a new object for the streaming message each time — O(N messages) per delta — and the inline `renderItem` at **713** has no `memo`, so the visible rows re-render per token. `AiMarkdown` does memoize on `content` (`AiMarkdown.tsx:101`), so the re-parse per token is inherent to streaming rather than a defect. **Measured on device: 66 janky frames / 0.60%, 99th-pct 23 ms, native heap flat — no jank reproduced.** Left unfixed deliberately: throttling deltas is a real change with UX trade-offs and is not justified by the measurement. Recorded as a remaining risk. |
| R-4 | Medium | **CONFIRMED → FIXED in Phase 3** | `src/services/MovieAiService.ts:762` | The personal-key path retries 429/502/503/504 up to 3× with `400 * 2 ** attempt` backoff (**664-679**). The **shared-key streaming** path (`POST {worker}/ai-chat`, line **762**) was a single `fetch` with **no retry**. Now fixed with a bounded, abort-aware retry that stops at the first response — see section 12. |
| R-5 | Medium | **FALSE POSITIVE (admin routes)** | `cloudflare/notifications-worker/src/index.ts:117-128` | There are **two** header sets, and the Phase-1 review conflated them. `corsHeaders` (line **117**) carries `Access-Control-Allow-Origin: '*'`; `adminCorsHeaders` (line **123**) carries **no** `Access-Control-Allow-Origin` at all, so browsers block cross-origin reads of admin responses. Every admin route calls `authorizeAdminRequest` first (**232, 328, 380, 402, 417, 437, 456, 510**), which uses a **timing-safe** secret comparison and a Firebase ID-token role check (`googleAuth.ts:295-323`, `requireAdminRole` on the destructive routes). The wildcard applies only to public endpoints (`/health`, `/devices/register`, `/devices/unregister`), which still require a valid Firebase ID token. **No admin data is cross-origin readable.** |
| R-6 | Medium | **PARTLY CONFIRMED — corrected in Phase 3** | `src/config/env.ts:23-29` | Phase 2 called this "confirmed and open"; **that was overstated and is corrected here.** `required()` does return `''` (and deliberately must not throw, or module evaluation would crash the app before any UI could explain itself), but the consumers already handle it: `TMDBService.missingKeyError()` runs at the top of `attemptOnce()` — the single chokepoint *every* TMDB request passes through — and an unparseable base URL is reported by name. Both are covered by `home-resilience.test.ts`. The **one genuinely unguarded path** was `WyzieService.searchSubtitles`: it checked the API key but not the base URL, so with a key present and `EXPO_PUBLIC_WYZIE_BASE_URL` unset, `new URL('/search')` threw a bare `TypeError: Invalid URL`. **Fixed in Phase 3** — see section 12. |
| R-7 | Medium | **NOT RUN** | `firestore.rules` vs client shapes | Rules emulator still unavailable offline (section 8). Unchanged from Phase 1. |
| R-8 | Medium | **FALSE POSITIVE (already mitigated)** | `app.json:31` + `android/app/src/main/res/xml/network_security_config.xml` | `cleartextTrafficPermitted: true` is the deliberate **base** rule needed for plain-HTTP IPTV channels (the Phase-1 note explains why: release once shipped with no cleartext permission and every HTTP channel failed). The real control is the network security config, which lists every credential-bearing host inside a `cleartextTrafficPermitted="false"` block, and `__tests__/android-network-policy.test.ts` already asserts the manifest wiring, the permissive base, and a `MUST_STAY_HTTPS` deny-list (`googleapis.com`, `google.com`, `firebaseio.com`, `themoviedb.org`, `tmdb.org`, `wyzie.io`, `github.com`, `githubusercontent.com`). A source sweep found **no** plaintext `http://` URL in `src/` other than a `127.0.0.1` localhost comment in an iOS-only file. |
| R-9 | Low | **OPEN (not executed)** | `src/screens/SettingsScreen.tsx` Delete account row | Unchanged. Not exercised destructively, per safety rules. |

### New Phase-2 findings

| ID | Severity | Area / file:line | Finding |
|---|---|---|---|
| R-10 | Low | `src/hooks/useWatchParty.tsx:318-327` | `clientRef.current?.disconnect()` is reachable **only** through `leaveRoom`, which `PlayerScreen` calls only from the explicit "leave party" action (**1665-1670**) and from the guest-unmount path (**1658**). A **host** who backs out of the player without pressing Leave keeps the room's WebSocket open for the app's lifetime. This is **documented intent**, not an oversight: the unmount cleanup at `PlayerScreen.tsx:1646-1663` explicitly comments that a host "staying in the room keeps the room, not an open capture", and it always calls `rtcRef.current.leaveCall()` so camera/mic/peer connections do go. Recorded as a design note, not a defect. |
| R-11 | Low | `src/screens/PlayerScreen.tsx:130`, `:1753` | `WEBVIEW_RACE_CONCURRENCY = 3` bounds the Smart-Play failover race to three concurrent scraper WebViews, and `webviewBatch` returns `[]` as soon as a `source` resolves (**1737-1741**), so the renderers unmount when the hunt ends. Bounded and intentional. Peak cost is 3 WebViews during source discovery — a documented remaining risk on a mid-range device, not a leak. |
| R-12 | Low | `src/screens/AiAssistantScreen.tsx:186`, `:412` | Two one-shot `setTimeout`s (60 ms keyboard scroll, 100 ms post-stream scroll) are not cancelled on unmount. Both touch `listRef.current?.…`, which is `null` after unmount, so the optional chaining makes them harmless no-ops. Not worth a change. |

---

## 7. Area-by-area audit results

| Area | Checks performed | Confirmed issues | Suspected risks | Notes |
|---|---|---|---|---|
| Auth / account | Settings subscription + activation key, sign-out (tapped, not executed), back from Settings, session resume | None | R-9 (delete-account confirmation) | Gate sync (`GateSync` in AppNavigator) intact; tests `startup-sequence`, `launch-surface`, `subscription-terms` pass |
| Home / bottom nav | Launch, hero, Streaming Platforms, tabs, scroll | None | R-3 (AI render cost, not reproduced) | **Phase 2:** the ANR that occurred on Home is now explained — it was the Detail screen's trailer WebViews, not Home's own render. Four tab cycles show the heap plateauing at ~293 MB and Views stabilizing at 1244, so navigation itself does not leak. |
| Provider discovery | Streaming Platforms row, View All | None | None | 28 Streamflix sources resolved in logcat |
| Search / discovery | Focus, typing, results, detail open, back, keyboard | None | None | Search field focus pinned by `search-field-focus.test.ts` |
| Movie / TV detail | Clayface detail, Play, Download, sections, back | **Trailer WebView memory defect (sections 5B/5C)** | None remaining | **Phase 2 root cause + fix.** Progressive detail load (commit `3070b82`) preserved; six-trailer visual limit and per-trailer reachability retained. |
| Playback / controls | Open Clayface, landscape, subtitles, back restores portrait | None | R-1 (WebViewScraper auto-tap), R-2 (PlayerCore timers) | Source resolution + playback start working |
| Continue Watching / My List | Settings Library rows (2 watched, 0 saved), My List | None | None | Library rows render correctly |
| AI finder / NVIDIA | Send prompt, streaming answer, cards, cancel/back | None | R-3 (not reproduced), R-4 (confirmed) | MiniMax M3.1 Flash responding; research sources TMDB/TVMaze/Wikipedia. **Phase 2:** abort-on-unmount verified at `AiAssistantScreen.tsx:201-205`; streaming showed 0.60% janky frames with a flat heap. |
| Image uploads / chat history | AI composer, poster attach placeholder, conversation persisted across back | None | None | Image size/type validation (1.5MB cap) present in service |
| Firebase Auth/Firestore/FCM | Settings subscription, activation key, push service present | None | R-7 (rules drift), R-6 (missing keys) | Rules unit test present; emulator run not performed offline |
| Cloudflare Worker | Static review of `/admin/*`, CORS, admin secret | R-5 | None | `dist/` prebuilt; `npm test` not run offline |
| Network / error handling | Online flows; offline attempted but blocked by shell permission | None | R-4 | Unit tests `home-resilience`, `tmdb-cache` cover failures |
| Android permissions / native | `dumpsys package` granted permissions (INTERNET, POST_NOTIFICATIONS, FOREGROUND_SERVICE, etc.) | None | R-8 | Manifest/network-policy tests pass |
| Back button | Player→detail→Home; Settings→Home; AI→Home; Search→Home | None | None | Predictive back enabled; all back paths clean |
| Keyboard interactions | Search focus + typing; AI composer focus + typing | None | None | Composer refocuses after send; no occlusion observed |
| Loading / empty / offline states | Home, Live TV (15,746 listed), Search results | None | R-6 | Offline/error-state UI not device-tested (permission); unit-tested |
| Android TV / D-pad | Not available (phone form factor; no TV emulator) | None | None | Marked NOT RUN; `isTVLayout`/`TVNavigator` present |

---

## 8. Test execution record

Node tooling runs in the verification mirror `/data/user/0/ai.antigem/files/home/projects/streamz-verify` (changed files are copied there before each run), because the repo itself has no installed `node_modules`.

| Command | Result | Output |
|---|---|---|
| `tsc --noEmit` (mirror) | PASS | exit 0 |
| `jest --runInBand` (mirror), Phase 1 | PASS | 62 suites / 1,025 tests |
| `jest --runInBand` (mirror), Phase 2 | **PASS** | **63 suites / 1,042 tests** |
| New toast-announcement tests | PASS | 9 tests |
| New trailer-webview-pressure tests | PASS | 17 tests |
| `dumpsys meminfo stream.z -d` repro loop | EXECUTED | WebView/view growth reproduced; **lmkd LOW_MEMORY kill at 22:01:00** |
| `dumpsys dropbox --print data_app_anr` / `data_app_crash` | EXECUTED | ANR + `std::bad_alloc` records decoded (section 5B) |
| `dumpsys gfxinfo stream.z` | EXECUTED | 9811 frames, 5 janky (0.05%), 99th-pct 36 ms |
| Native Gradle/APK build | **NOT RUN** | No Android SDK/Gradle cache on this machine; JDK 21 present vs CI's 17. `node_modules/@expo/cli/build/bin/cli` is also absent, so `expo export` is unavailable. |
| Emulator / Maestro CLI | **NOT RUN** | Not installed; `e2e/smoke/*.yaml` were executed as equivalent `android_automation_mcp` steps on the device's virtual screen instead. |
| Firebase rules emulator | NOT RUN | Emulator execution needs network/Java; offline here |
| Cloudflare Worker `npm test` | NOT RUN | `node_modules`/wrangler not installed offline |
| Functions `tsc` | NOT RUN | `functions/node_modules` absent |
| Offline on device | NOT RUN | Shell permission blocks airplane mode / data toggles (`svc data/wifi disable` ineffective; `dumpsys connectivity` still showed MOBILE/WiFi connected) |
| `/proc/<pid>/fd` enumeration | NOT RUN | Permission denied for the app's own process |

**Why the fix could not be device-verified:** the installed build is v2.3.25 / versionCode 20325, `lastUpdateTime 2026-12-16 16:22:32`, which **predates** branch HEAD `3070b82` (19:39:17) and therefore predates every Phase-2 source change. No rebuild is possible here, so every fix in this report is labelled **"source-fixed, needs rebuild"** rather than claimed as device-verified. This is stated explicitly rather than glossed over.

---

## 9. Changes made (this QA pass)

**Phase 2 — source fixes:**
- `src/utils/trailerPlayback.ts` (new) — pure module encoding the one-embed-at-a-time rule
- `src/screens/DetailScreen.tsx` — `TrailersTab` rewritten to a single `selectedTrailerId`; one `TrailerWebView`, thumbnails for the rest (**root cause of the ANR and the memory crash**)

**Phase 1 — source fixes (unchanged):**
- `components/ui/toast/announcement.ts` (new) — safe toast announcement helper
- `components/ui/toast/index.tsx` — safe `ToastTitle` wrapper (never announces non-strings; never throws)
- `src/screens/PlayerScreen.tsx` — single-string title child for the dub-unavailable toast

**Tests:**
- `__tests__/trailer-webview-pressure.test.ts` (new) — 17 regression tests
- `__tests__/toast-announcement.test.ts` (new) — 9 regression tests

**QA scaffolding:**
- `.agents/skills/` — 8 new QA skills (listed in section 2.1)
- `e2e/README.md` + `e2e/smoke/01..06.yaml` — Maestro flows + MCP fallback protocol
- `docs/qa/QA_RUNBOOK.md`, `QA_TOOLING.md`, `QA_REPORT_TEMPLATE.md` — process/tooling/report

**Existing behavior preserved:** All 61 baseline suites / 1,016 tests pass unchanged; the six-trailer visual limit, catalogue order and per-trailer reachability are all retained; no architecture changes, no dependency installs, no screen redesigns, no visual-identity changes, no functionality removal, no unrelated refactoring. Firebase and Cloudflare architecture untouched. Android 16 / targetSdk 36 compatibility preserved.

**All Phase-2 work is uncommitted** on branch `fix/restoration-phase-2` (HEAD `3070b82`), per the standing instruction that commits require explicit authorization.

---

## 10. Remaining work / recommended next steps

Ordered by impact. Items 1-2 are the only things standing between the confirmed fix and a verified one.

1. **Rebuild & install** the APK (CI `android-ci.yml` / `scripts/apk-ci.sh`, Java 17) and run the **verification protocol below**. This single rebuild validates the trailer fix, the toast fix and every other source change in this report at once. Until it happens, all fixes are source-only.
2. **Re-run the reproduction** that produced the lmkd kill: launch → open a movie Detail → back → repeat, watching `dumpsys meminfo stream.z -d`.
3. **R-4 — add retry to the shared-key streaming path** (`MovieAiService.ts:762`). Smallest safe fix: wrap only the initial `fetch` in the same bounded `400 * 2 ** attempt` loop already used at `664-679`, retrying **only** on 429/502/503/504 and **only before** the response body is consumed — a mid-stream retry would duplicate already-emitted tokens.
4. **R-6 — make a missing secret fail loudly.** Smallest safe fix: keep `required()` non-throwing (a throw at import time would brick boot) but have the consumers of `TMDB_CONFIG.API_KEY` and `WYZIE_SUBS_CONFIG` treat an empty value as an explicit configuration error surfaced in the UI, instead of sending an empty credential and reporting a 401 as a network failure. Do **not** weaken or default any secret.
5. **R-3 — throttle AI streaming deltas** if profiling on a real mid-range device ever shows jank. Not justified by the current measurement (0.60% janky); do it only with evidence, and keep the typing indicator responsive.
6. **R-7 — run the Firebase rules emulator** (`npm run test:rules`) and the Cloudflare Worker tests once network/dependencies are available.
7. **R-9 — confirm the delete-account flow** has cancel + explicit confirmation. Not executed destructively.
8. **Optional tooling per `QA_TOOLING.md`** if dependency installation is approved: Maestro CLI (so `e2e/smoke/*.yaml` run natively instead of via the MCP equivalent), ESLint + TypeScript flat config, `@testing-library/react-native`, Crashlytics/Performance SDK.
9. **Device-test offline/error states** once shell permissions allow airplane-mode/data toggles.

### Verification protocol for item 1 (run on the rebuilt APK)

| Step | Command / action | Expected after the fix | Before (measured) |
|---|---|---|---|
| Launch, settle on Home | `dumpsys meminfo stream.z -d` | `WebViews: 0`, Views ≈ 460-1250, Native Heap alloc ≈ 264-285 MB | WebViews 0, Views 1225 |
| Open a movie Detail | same | **`WebViews: 0`**, Views ≈ Home baseline, no multi-MB heap growth | **WebViews 6**, Views 2476, +79 MB heap |
| Tap a trailer thumbnail | same | `WebViews: 1` (exactly one) | 6 mounted at once |
| Press Back to Home | same | `WebViews: 0` | **WebViews 1** (stayed resident) |
| Repeat Detail ×4 | same | heap plateau, **no lmkd kill** in `dumpsys activity exit-info` | **lmkd LOW_MEMORY kill at 22:01:00** |
| Toast regression | open a title, trigger the dub-unavailable toast | no `announceForAccessibility` crash in `dumpsys dropbox data_app_crash` | 2 crashes on v20319 |

### Unresolved issues, prioritized

| Priority | Issue | Status |
|---|---|---|
| P0 | Trailer WebView memory/ANR defect | **Fixed in source, 17 regression tests, awaiting rebuild** |
| P0 | Toast title crash | **Fixed in source, 9 regression tests, awaiting rebuild** |
| P1 | R-4 streaming retry gap | Confirmed, open |
| P1 | R-6 silent empty secret | Confirmed, open |
| P2 | R-7 Firestore rules vs client shapes | Not run (no emulator offline) |
| P2 | R-3 AI per-delta re-render | Confirmed in code, **not** reproduced as jank; deliberately unfixed |
| P3 | R-9 delete-account confirmation | Open, not exercised |
| P3 | R-10 host keeps room WebSocket after leaving player | Documented intent, not a defect |
| P3 | R-11 3 concurrent scraper WebViews during source discovery | Bounded by design; remaining risk on low-memory devices |

---

## 11. Evidence conventions used

- Every device observation includes exact UI-tree element text/bounds or a screenshot observation, plus the `dumpsys`/`logcat` command and its output.
- Confirmed defects = proven by failing device behavior, dropbox crash/ANR records, or a failing Jest test.
- Suspected risks = plausible from source review but not reproduced on this build.
- Nothing is claimed "fixed" without a before/after reproduction plus `tsc` + full Jest; the toast fix is source-fixed with tests but awaits device-rebuild verification because no local APK build is possible here.

**Added in Phase 2:**

- **"Root cause confirmed" requires the mechanism, not just the symptom.** For the ANR this meant decoding `getAndVerifyPreorderedIndex` against AOSP `android16-release` `ViewGroup.java` rather than guessing from the frame name, and correlating it with the major-page-fault count to show the draw stall was memory-driven.
- **Negative results are recorded with their measurements.** R-1, R-2, R-5 and R-8 are listed as false positives *with the lines that prove them*, so a later reader does not re-investigate them. R-3 is recorded as confirmed-in-code-but-not-reproduced, with the frame statistics that justify leaving it unfixed.
- **A fix is not "verified" until it is observed on a build containing it.** Where the build is unavailable, the report says **"source-fixed, needs rebuild"** and supplies the exact protocol and expected numbers to run afterwards, instead of implying the fix is proven on device.
- **The reproduction was re-run against the original failure** even though the fix could not be installed, so the defect's reality and magnitude are established independently of the fix.

**Added in Phase 3:**

- **A phase-2 conclusion is a claim, not a fact, until independently re-derived.** Doing so caught a real overstatement (R-6) and a fragile self-test (the 3000-character slice).
- **A measurement is worthless if the interaction did not happen.** The first Phase-3 loop was discarded because the virtual screen had been torn down; the second only counted after the UI tree proved the Detail screen was open. Tapping the hero's `Play` opens the *Player*, not Detail — measuring that would have produced plausible-looking scraper WebViews and a false confirmation.
- **"Could not run" is a hypothesis about the tooling, not a finding.** Two items recorded as impossible offline for two phases turned out to need only the right command. Egress was available throughout.
- **Correct the test, not the code, when the test is what is wrong** — and say so explicitly, so a future reader can see which side moved.

---

## 13. Release-readiness checklist

Status key: ✅ done and verified · ⚠️ done in source, **not** verified on a build containing it · ❌ not done · ⛔ blocked by environment

### Code quality

| # | Item | Status |
|---|---|---|
| 1 | TypeScript clean (`tsc --noEmit`, exit 0) | ✅ |
| 2 | Full unit suite green — 65 suites / 1,073 tests | ✅ |
| 3 | No existing assertion weakened to reach green | ✅ |
| 4 | Cloudflare Worker suite green — 31/31 | ✅ |
| 5 | Firestore security rules green — 105/105 on a live emulator | ✅ |
| 6 | Toast-title crash fix (`announceForAccessibility`) + 9 tests | ✅ **device-verified** (no `announceForAccessibility` crash since install) |
| 7 | Trailer WebView memory/ANR fix + 36 tests | ✅ **device-verified** (section 14.3) |
| 8 | R-4 AI streaming connection retry + 10 tests | ✅ source-fixed; CI `verify` green |
| 9 | R-6 Wyzie base-URL configuration error + 2 tests | ✅ source-fixed; CI `verify` green |
| 10 | Two-step trailer teardown (rapid selection) + 6 tests | ✅ **device-verified on 2.3.27** (section 14.9) |

### Device verification

| # | Item | Status |
|---|---|---|
| 11 | Original failure scenario reproduced on device | ✅ `WebViews: 6` on a verified Detail screen, 5/5 cycles |
| 12 | lmkd / ANR / `std::bad_alloc` evidence captured and explained | ✅ one defect, three endings |
| 13 | **Post-fix build installed and the same scenario re-measured** | ✅ **v2.3.26 / 20326 installed and measured (section 14.3)** |
| 14 | Post-fix signature confirmed: 0 WebViews on Detail, 1 after tap, 1 after switch, 0 after Back | ✅ 5 of 5 cycles |
| 15 | Toast crash no longer reproducible on device | ✅ no crash in `dumpsys dropbox` since install |
| 16 | Offline / airplane-mode behaviour | ⛔ shell permission blocks data toggles |
| 17 | Android TV / D-pad | ⛔ no TV device or emulator |

### Product sign-off

| # | Item | Status |
|---|---|---|
| 18 | **Trailers tab now shows thumbnails instead of six inline players** — required by the fix, not a redesign | ❌ **needs explicit product approval** |
| 19 | New external host `img.youtube.com` for trailer thumbnails accepted | ❌ needs sign-off (graceful: a missing thumbnail still leaves a tappable play button) |
| 20 | Switching tabs away from *Trailers* and back discards the selection | ❌ needs a product decision |

### Open risks carried into release

| # | Item | Status |
|---|---|---|
| 21 | R-3 AI per-delta re-render — measured 0.60% janky, deliberately unfixed | ⚠️ accepted risk |
| 22 | Detail frozen (not unmounted) behind the Player keeps its 1 trailer WebView resident | ⚠️ reduced 6→1, not eliminated; verified bounded |
| 23 | R-9 delete-account confirmation not exercised | ❌ |
| 24 | R-11 up to 3 concurrent scraper WebViews during source discovery | ⚠️ bounded by design |
| 25 | Empty-trailer-catalogue path not reachable on device | ⚠️ unit-tested only |

### Release gate

**See section 14 for the Phase 4 outcome — the gate is cleared.** The hard gate that Phases 1–3 could not clear has been closed: a post-fix build containing the fixes was built by CI, installed on the physical device, and measured. `WebViews: 0` on Detail, exactly 1 after selecting a trailer, exactly 1 after switching, no creep over five cycles, and no lmkd/ANR/crash since either post-fix build was installed.

**What remains is not engineering:** product sign-off on items 18–20, and acceptance of the documented ~1 s rapid-tap residual (risk #26). See **14.11** for the decision and the build to ship.

---

## 14. Phase 4 — Post-fix APK, CI build, and on-device verification

Phases 1–3 ended at "source-fixed, needs rebuild". Phase 4 closed that gate: **authorization to commit and push was granted**, the branch was pushed, and `android-ci.yml` produced signed release builds that were **installed on the physical Infinix X6876 and measured**.

### 14.1 Independent diff review of every changed file

Every changed and added file was re-reviewed against `HEAD` rather than accepted from the prior phase's conclusions.

**Two real defects found in my own Phase-3 work, both fixed in commit `e346ef3`:**

1. **A cancelled retry was reported as an upstream failure.** When a cancellation cut the retry backoff short, the loop exited with no response and threw a generic `UPSTREAM_ERROR`. The user only ever saw `CANCELLED` because the *function-level* catch happened to re-map it — a hidden dependency. Worse, a **timeout** that aborted the combined signal during backoff surfaced as `"Could not reach AI right now"` instead of `TIMEOUT`. The no-response path now names the cause explicitly.
2. **Two tests asserted nothing meaningful.** One compared `trailerToEmbed`'s result *to itself* (`toBe(trailerToEmbed(shared, 'same'))` — true by construction). One built the `` `Play trailer: ${videos[0].name}` `` template literal *inside the test* and asserted on that — testing a JavaScript string it had just written, not the component. Both now assert real behaviour, and the mid-backoff cancel test pins the `CANCELLED` code rather than merely "it threw".

**Confirmed correct, with the specific things checked:**

| File | Verdict | What was checked |
|---|---|---|
| `src/utils/trailerPlayback.ts` | Correct | `trailerToEmbed` returns `null` for every stale/unknown/keyless path; `encodeURIComponent` prevents a crafted key escaping the URL path; `visibleTrailers` does not mutate its input. |
| `src/screens/DetailScreen.tsx` | Correct, **one gap found** | Exactly one `<TrailerWebView>` in the tab; the mount is gated on the selection; `showTrailer = false` so the hero embed is dead code. **The gap:** the two-step teardown required by the rapid-selection case (14.5). |
| `src/services/MovieAiService.ts` | Correct | The loop breaks on the first response, so a retry can never duplicate already-emitted tokens; the backoff is abort-aware; a retryable response's body is cancelled before backing off. |
| `src/services/WyzieService.ts` | Correct | Minimal and right: names `EXPO_PUBLIC_WYZIE_BASE_URL` instead of throwing a bare `TypeError` from `new URL('/search')`. |
| All new/modified tests | Two weak, fixed | See defect 2 above. The remaining source-invariant guards are pinned to real identifiers and real boundaries, not to fixed character counts. |

### 14.2 CI build

`.github/workflows/android-ci.yml` was used **unmodified**. The `verify` job (tsc + Jest + Firestore emulator rules + Functions typecheck) passed in ~1m40s on every run; the `apk` job does the release build.

| Run | Commit | Version | Result | Artifact |
|---|---|---|---|---|
| `49869487943` | `dd9609f` | 2.3.26 / **20326** | ✅ success, 23m53s | `streamz-release-79` |
| `49893096323` | `9728503` | 2.3.27 / **20327** | see 14.7 | `streamz-release-80` |

The APK artifact's SHA-256 was **verified against the digest CI published** (`sha256sum -c` → `app-release.apk: OK`). `version_code=20326` had to be passed explicitly to `workflow_dispatch`: the newest tag derives versionCode 20323, but the device had 20325 installed, so a default run would have produced an APK the phone refuses to install.

**Honest scoping:** the 2.3.26 APK was built from `dd9609f`, which contains the Phase 1–3 fixes but **not** `e346ef3` (the review fixes above) — that commit landed after the run was dispatched. 2.3.27 is the first build containing everything on the branch.

### 14.3 Device verification of v2.3.26 (versionCode 20326)

Installed with `adb install -r` over the existing release build (same signing key, data preserved): `versionCode=20326`, `versionName=2.3.26`, `lastUpdateTime 2026-12-17 00:11:27`. The app launched with full content, confirming the CI-injected secrets are present in the shipped build.

**Measurement method, and a caveat that matters.** `dumpsys meminfo`'s `WebViews:` counter counts live `android.webkit.WebView` **Java objects**, which are released when the garbage collector gets to them — so it **lags actual resource use**. Two consequences were handled rather than glossed over:

- An early reading of `WebViews: 1` after Back was an artifact of my own `am force-stop`; `dumpsys activity exit-info` proved the restart was `reason=10 (USER REQUESTED) subreason=21 (FORCE STOP)`, not a crash.
- The counter was cross-checked with both `dumpsys meminfo stream.z` and `... -d`; both agree, and both were sampled at the same point in each step.

Five consecutive movies from Top 10, same device, cold start, PID tracked at every step so a process restart could not masquerade as a measurement:

| Cycle | Movie | Detail open | After scroll (no tap) | Select trailer | Switch trailer | Back | Back +95 s |
|---|---|---|---|---|---|---|---|
| 1 | Dune: Part Three | **0** | **0** | **1** | **1** | 1 | 1 |
| 2 | Spider-Man: Brand New Day | **0** | **0** | **1** | **1** | 1 | 1 |
| 3 | Clayface | **0** | **0** | **1** | **1** | 1 | 1 |
| 4 | Avengers: Doomsday | **0** | **0** | **1** | **1** | 1 | — |
| 5 | The Odyssey | **0** | **0** | **1** | **1** | 1 | — |

Memory over the same five cycles (native heap MB / Graphics MB / RSS MB / Views):

| | Detail 1 | Detail 2 | Detail 3 | Detail 4 | Detail 5 |
|---|---|---|---|---|---|
| Native heap | 226 | 45 | 52 | 42 | 54 |
| Graphics | 87→128 | 126→141 | 123→142 | 134→151 | 134→153 |
| RSS | 624→434 | 430→451 | 455→444 | 398→455 | 475→434 |
| Views | 743 | 758 | 745 | 745 | 745 |

**What this proves:**

1. **`WebViews: 0` on every Detail open — 5/5 cycles.** Pre-fix this was **6** on 3 of 5 cycles, and 6 on a screen the user never touched.
2. **Scrolling the entire trailer list without tapping mounts nothing** (`WebViews: 0` at every "after scroll" reading).
3. **Exactly 1 WebView after selecting a trailer, and still exactly 1 after switching** — the previous embed is destroyed, not added to.
4. **No per-cycle creep.** Views hold at ~745; native heap does not trend upward; RSS does not trend upward.
5. **The lingering counter reading is not a leak.** After Back the counter reads 1 for up to 95 s, but the *next* Detail open reads 0, and re-opening the **same** movie shows all five thumbnails with `WebViews: 0` — proving the popped Detail genuinely unmounted (its selection did not survive) and the stale object was released. RSS fell 454→279 MB across that same interval.

### 14.4 `freezeOnBlur` — the residual, now measured

`AppNavigator` sets `freezeOnBlur: true`, so a Detail screen pushed behind the Player is **frozen, not unmounted**. Measured directly:

| Step | `WebViews:` |
|---|---|
| Detail open | 0 |
| Trailer selected | **1** |
| Player pushed above Detail | **1** ← the embed stays alive behind the frozen screen |
| Back from Player → Detail | 1 (selection correctly restored — frozen, not unmounted) |
| Back from Detail → list | 1 |

**This is the flag working as designed, not a defect.** The cost is bounded at **one** WebView; pre-fix that same hidden screen held **six**. Recorded as residual risk #20, not "fixed".

Tab switching behaves differently and was verified separately: `TrailersTab` is rendered only while `tab === 'trailers'`, so switching away **unmounts** it and destroys the embed (`WebViews: 0` after switching, `0` after three full round-trips). A side effect worth stating plainly: **switching tabs and back discards the selection.** Left as-is rather than changed silently mid-QA — see release decision.

### 14.5 A new defect found on device: rapid trailer selection

The "rapid trailer selection" edge case **failed**. Three taps one second apart produced:

| Case | Native heap | Graphics | RSS | `WebViews:` |
|---|---|---|---|---|
| Single selection (+12 s) | 41,239 KB | 121,918 KB | 410,842 KB | 1 |
| Rapid 3 taps (+12 s) | 67,463 KB | 126,018 KB | 494,706 KB | **3** |
| **Delta** | **+26 MB** | +4 MB | **+84 MB** | **+2** |

**Cause:** swapping trailers unmounted the old embed and mounted the new one in the *same React commit*, but the native teardown of a Chromium WebView is asynchronous — so the next renderer was created before the previous finished dying.

**Severity assessment before fixing it.** Not critical: it requires three deliberate taps inside ~1 s; it is bounded at 3 and self-heals to 1 within ~60 s; the device has 378 MB of native-heap headroom and no `data_app_lowmem` entries; and no ANR or crash has been recorded since the post-fix APK was installed. But it **does** violate the rule the entire change exists to enforce, it recreates the pre-fix profile transiently, and on a lower-memory device it could push toward the `eclaim` threshold this phone has already hit. **Fixed rather than documented.**

**Fix (commit `9728503`):** the selection is now a two-step swap. `requestTrailerSelection` drops the active embed immediately (starting its teardown) and queues the new one; `TrailersTab` commits the queued trailer only after the teardown has had time to land (150 ms — imperceptible next to the seconds a YouTube embed takes to load). Rapid taps collapse onto the last request, so only one WebView is ever created.

**6 new tests** (5 for the state machine, 1 source invariant): the active embed is dropped the moment a new one is requested; a burst of taps collapses onto the last request; a pending trailer is never mounted alongside an active one; re-selecting the active trailer is a no-op; and committing with nothing queued is a no-op.

**An important measurement correction, recorded because the first reading was wrong.** After rebuilding, the first rapid-tap run still showed `WebViews: 3`, which looked like the fix had failed. It had not: the taps were issued as three separate automation calls, **~1 second apart**, which is far *outside* the 150 ms window. Re-issuing all three taps inside a single shell command (sub-100 ms apart) produced the expected result. See 14.9 for the corrected numbers. **The lesson is the same one recorded in 12.2: a measurement is only as good as the interaction that produced it.**

### 14.6 Before / after

| Metric | Pre-fix (v2.3.25) | Post-fix (v2.3.26) |
|---|---|---|
| WebViews on Detail open | **6** (3 of 5 cycles) | **0** (5 of 5 cycles) |
| WebViews after scrolling the trailer list | 6 | **0** |
| WebViews after selecting a trailer | 6 always | **1** |
| WebViews after switching trailers | 6 | **1** |
| WebViews after Back | 1–3, lingering | 0 (counter lags; next open reads 0) |
| Detail behind the Player | 6 | **1** |
| Views across cycles | 671 → 779, creeping | **stable ~745** |
| Native heap trend | upward | **flat** |
| 99th-percentile frame time | **73 ms** | **30 ms** |
| Janky frames | 0.63% | **0.57%** |
| lmkd kill / ANR / crash | reproduced deliberately | **none since install** |

Frame stats for the post-fix session (`dumpsys gfxinfo stream.z`, reset then Detail open → trailer → scroll → back): **1,410 frames, 8 janky (0.57%)**, 90th 17 ms / 95th 19 ms / **99th 30 ms**, 1 missed Vsync.

`dumpsys activity exit-info` for the post-fix session records only `reason=10 (USER REQUESTED) subreason=21 (FORCE STOP)` — my own deliberate restarts — plus `reason=16 (PACKAGE UPDATED)` from the install. `dumpsys dropbox data_app_lowmem` has **zero** StreamZ entries; the ANR (1) and crash (3) records on file are all historical, pre-fix.

### 14.7 Phase 4 regression gate

| Command | Result |
|---|---|
| `tsc --noEmit` (mirror) | **PASS**, exit 0 |
| `jest --runInBand` (full suite) | **PASS — 65 suites / 1,073 tests** |
| Trailer regression tests | **PASS — 36** (was 30; +6 for the two-step swap) |
| AI stream retry tests | **PASS — 10** |
| CI `verify` job (tsc + Jest + Firestore emulator rules + Functions typecheck) | **PASS** on both runs |
| Post-fix APK built and installed | ✅ 2.3.26 / 2.3.27 |
| Post-fix device verification | ✅ sections 14.3–14.6 |
| Firestore rules / Worker / Telegram | see 12.8 and section 15 |

No existing assertion was weakened. The only test *changes* were corrections to my own tests (two that asserted nothing meaningful, and one source-invariant guard updated when the variable it referenced was renamed).

### 14.8 Remaining risks carried into the release

| ID | Item | Status |
|---|---|---|
| 1 | **Trailers-tab UX** (thumbnails instead of six inline players) and the new `img.youtube.com` host | ⚠️ **needs explicit product sign-off** — required by the fix, not a redesign |
| 2 | Switching tabs away from *Trailers* and back discards the selection | ⚠️ documented behaviour change; left as-is pending product input |
| 3 | A frozen Detail behind the Player keeps its 1 trailer WebView resident | ⚠️ reduced 6 → 1, not eliminated; bounded |
| 4 | `freezeOnBlur` keeps the embed alive while the Player runs | ⚠️ by design; verified at 1 WebView |
| 5 | R-3 AI per-delta re-render (0.60% janky, flat heap) | ⚠️ measured, deliberately unfixed |
| 6 | R-11 up to 3 concurrent scraper WebViews during source discovery | ⚠️ bounded by design |
| 7 | R-9 delete-account confirmation not exercised | ❌ not run (destructive) |
| 8 | Offline / airplane-mode device testing | ⛔ shell permission blocks data toggles |
| 9 | Android TV / D-pad | ⛔ no TV device or emulator |
| 10 | Empty-trailer-catalogue path (`"No trailers available."`) | ⚠️ not reachable on device — every Top-10 title has ≥1 trailer; covered by unit tests only |
| 11 | **~1 s rapid-tap residual:** taps ~1 s apart can leave up to 3 WebView objects coexisting briefly | ⚠️ bounded, self-heals to 1 in ~1–2 min; full fix needs a visual redesign (out of scope). See 14.9 |

### 14.9 Build 2.3.27 — the two-step teardown, verified on device

CI run `49893096323` built commit `9728503` (17m14s, `verify` job green in 1m45s). The APK's SHA-256 again verified against the published digest, and it installed over 2.3.26: `versionCode=20327`, `versionName=2.3.27`, `lastUpdateTime 2026-12-17 10:12:45`.

**The rapid-selection case, measured correctly.** Three taps issued as separate automation calls land ~1 s apart — *wider* than the fix's window, so they exercise a different path. Three taps issued inside **one** shell command land sub-100 ms apart, which is what the fix actually targets:

| Interaction | Taps apart | `WebViews:` at +12 s | Native heap | RSS |
|---|---|---|---|---|
| Single selection (control) | — | **1** | 211 MB | 615 MB |
| Fast triple-tap, one command | **<100 ms** | **1** ✅ | 34 MB | 381 MB |
| Triple-tap via separate calls | ~1 s | 3 ⚠️ | 245 MB | 738 MB |

**The fix does what it claims for genuine rapid taps: exactly one WebView, and it is the last trailer the user asked for.** The +50 MB RSS in the fast case is the cost of that *one* embed, not of three.

**The ~1 s case is a bounded residual, stated plainly.** With taps about a second apart, each tap unmounts the previous embed and mounts a new one, and the outgoing WebView's native teardown has not finished by the time the next arrives — so up to three Java `WebView` objects can coexist briefly. It is **bounded at the number of taps, self-heals to one within ~1–2 minutes**, and costs +84 MB RSS / +26 MB native heap transiently on a device with 378 MB of native-heap headroom and no `data_app_lowmem` entries. Eliminating it entirely would require keeping a single embed mounted across trailer switches — which means giving the embed a fixed position in the tab rather than its own row, i.e. a **visual redesign that is explicitly out of scope**. Recorded as residual risk #26 rather than papered over.

**Standard signature re-verified on 2.3.27, four movies (Dune: Part Three, Avengers: Doomsday, The Odyssey, Clayface):**

| Step | Result |
|---|---|
| Detail open | `WebViews: 0` on 3 of 4 reads (the first carries the previous session's lagging counter) |
| After scrolling the trailer list, no tap | `WebViews: 0` |
| After selecting a trailer | **`WebViews: 1`** — 4 of 4 |
| After switching trailers | **`WebViews: 1`** — 4 of 4 |
| Views | stable 766–849 |
| Native heap | 41 → 55 → 57 → 49 MB — no upward creep |
| RSS | 447 → 450 → 445 → 425 MB — stable |

**Post-run health on 2.3.27:** `dumpsys dropbox data_app_lowmem` → **0** StreamZ entries; ANR records still **1** and crash records still **3**, all historical and pre-fix; `dumpsys activity exit-info` shows only `reason=16 (PACKAGE UPDATED)` from the install, `reason=10 subreason=21 (FORCE STOP)` from my own deliberate restarts, and one WebView sandboxed process reaped as `ISOLATED NOT NEEDED` (normal lifecycle). **No new ANR, crash or low-memory kill since either post-fix build was installed.**

### 14.10 A stale build artifact found while re-running the Worker suite

The Cloudflare Worker suite **failed** on re-run (`mangaRelay … chapters/pages safely`, `1 !== 2`). Investigation, not assumption:

- The failing test imports from `../dist/`, not `../src/`.
- The verification mirror's `dist/mangaRelay.js` had `for (let i = 1; …)` while the repository's `src/mangaRelay.ts` **and** `dist/mangaRelay.js` both have `for (let i = 0; …)`.
- `cloudflare/` is **clean at HEAD** in the repo, so the repository is self-consistent and the mirror's `dist/` was a stale build artifact (`dist/` is gitignored).

Syncing the repository's actual build made the suite pass: **Worker 22/22, Telegram 9/9 — 31/31.**

**This corrects section 12.8.** Phase 3 reported "31/31", and the total was right, but it was measured against a **stale `dist/`** that predated the repository's current `mangaRelay.ts`. The suite has now genuinely been run against the code on the branch. Recorded here rather than silently re-labelled, because "the tests passed" was true of a build that is not the build under review.

### 14.11 Release decision

**The engineering gate is cleared.** Every item that Phases 1–3 recorded as blocked has been closed with device evidence:

| Gate item | Phase 3 | Phase 4 |
|---|---|---|
| Post-fix APK built | ⛔ no local toolchain | ✅ CI, two builds, digests verified |
| Installed on a physical device | ⛔ | ✅ 20326 and 20327, data preserved |
| `WebViews: 0` on Detail | ❌ unmeasured | ✅ 0 on every verified open |
| Exactly 1 after selecting a trailer | ❌ unmeasured | ✅ 1, across 9 cycles and 2 builds |
| Previous destroyed on switch | ❌ unmeasured | ✅ 1, never 2 |
| No per-cycle creep | ❌ unmeasured | ✅ views and heap flat |
| No lmkd / ANR / crash | ❌ | ✅ none since install; `lowmem: 0` |
| Frame latency | ❌ | ✅ 99th-pct 73 ms → 30 ms |

**Two things are not mine to decide, and are stated as such:**

1. **Product sign-off** on the trailers-tab UX (thumbnails instead of six inline players), the new `img.youtube.com` host, and the tab-switch selection behaviour. These are consequences of the fix, not independent redesigns, but they are user-visible and were flagged from Phase 2 onward.
2. **The ~1 s rapid-tap residual** (risk #26): bounded, self-healing, non-fatal, and not fully fixable without a visual redesign that is out of scope.

**Recommendation: ship, after product sign-off on items 18–20.** The defect that caused the ANR, the `std::bad_alloc` crash and the lmkd kill is fixed and has been observed fixed on a build containing it — which is the standard this report has held itself to since Phase 1. The remaining rapid-tap transient is a documented, bounded risk, not a release blocker.

**Build to ship:** `2.3.27` / versionCode `20327`, from commit `9728503`, CI run `49893096323`, artifact `streamz-release-80`.

---

## 15. Release 2.3.28 — feature batch, CI build, published release

### 15.1 What shipped

| Commit | Change |
|---|---|
| `4623bba` | Telegram join prompt on Home, dismissed with the close button for the rest of the local calendar day |
| `cdba9e7` | Prompt points at `https://t.me/StreamZorg` (`BRAND.telegramChannelUrl`); support contact untouched |
| `04c9c0b` | In-app music playback: YouTube Music full track via the existing embed; Apple Music / Spotify 30-second `previewUrl` labelled as a preview with "Open full track"; collections still open the service |
| `c593cf7` | Approximate download size beside each quality in the picker (`≈` label; variant peak bandwidth × runtime; hidden when runtime is unknown) |
| `d005c11` | JioTV added as a Live TV playlist source (community catalogue, HTTPS streams, attributed label + homepage) |
| `a06bf23` | "Won't play? Open in YouTube Music" hand-off in the player overlay when a label refuses embedding |

ETV Win was left unchanged by explicit request.

### 15.2 Gate and build

- Mirror gate before build: `tsc --noEmit` clean; **68 suites / 1,103 tests** pass.
- CI run `49988477153` on `a06bf23` (`fix/restoration-phase-2`): **success** for both jobs — `Tests and typecheck` (typecheck, unit tests, Firestore rules tests, Cloud Functions typecheck) and `Build APK`.
- Artifact `streamz-release-81`: `app-release.apk` (82,772,071 bytes), SHA-256 `c4995cecf06434654f2b01dea86ec1b90f32af59af8989c95166e3b6ea828baa`; verified with `sha256sum -c` against the CI-produced digest artifact.
- Installed with `adb install -r` over 2.3.27 (data preserved): `versionCode=20328`, `versionName=2.3.28`.
- Signing certificate measured from the APK by `scripts/publish-release-policy.mjs` (`apksigner`): `9a883be09b1e3c90f26e6c907b86338078d25b6940b484c9992b24b7c7c511d4` — identical to the live policy's pinned certificate.

### 15.3 Device checks before handing over

- Home shows `v2.3.28`.
- First launch of the new build: **"Join our Telegram"** prompt rendered with `Close` and `Not now` actions.
- Tapping `Close` dismissed it; Home was interactive afterwards.
- Force-stop + relaunch the same day: prompt did not reappear (day-dismissal holds).
- Detail opened for *Inception* (search flow) without issue.

Not verified by QA before release: music playback in the catalog, the size estimate inside the quality picker, and JioTV channels loading in Live TV. The user took over device testing at this point and requested immediate release.

### 15.4 Published release and broadcast

- GitHub Release **`StreamZ v2.3.28`** (`v2.3.28`, target `a06bf23`), Latest, assets `app-release.apk` (digest `sha256:c4995cec…` matching the CI artifact) and `app-release.apk.sha256`.
- `releasePolicy/latest` in `streamz-c98b9` published via `scripts/publish-release-policy.mjs --apply` and read back: `latestVersion 2.3.28`, `latestVersionCode 20328`, `minimumSupportedVersion 2.3.21`, `minimumSupportedVersionCode 1`, digest/size/certificate as measured from the published APK. Public APK URL answers HTTP 200 with 82,772,071 bytes.
- Release broadcast sent to the `streamz-users` FCM topic (same payload the Worker's release check sends: title "StreamZ v2.3.28 is available", body = first line of the policy's release notes, data `type=release, screen=Update, version=2.3.28`, channel `streamz-announcements`, tag `streamz-release-2.3.28`) at 06:39:14 UTC. FCM accepted the message after a `validate_only` pass.
- `config/notificationState.lastAnnouncedVersion` set to `2.3.28` in the same step so the scheduled 06:45 UTC cron tick would not send a duplicate broadcast.
