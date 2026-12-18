# Playback Regression Matrix — Phase 3

Branch: `fix/restoration-phase-2`  
Date: 2026-12-18  
Environment: Node 24.22.3 + Jest mirror (`/data/user/0/ai.antigem/files/home/projects/streamz-verify`), TypeScript 5.9.  
Device: emulator-5554 (Infinix X6876, Android 16/API 36) connected; **only release 2.3.28 installed — Phase 3 code not on device**.

Legend: **Automated pass** = executed green in Jest/tsc; **Source-pinned** =
regression test asserts wiring in the real component/service source, not runtime
rendering; **Unverified on device** = requires a build/device run that was not
performed in this phase.

## Audio and dub switching

| # | Scenario | Expected behavior | Evidence | Status |
|---|---|---|---|---|
| A1 | EN↔HI manual switch | Pending until native report marks target `selected`; confirmed when selected; switching back works | `audio-phase3.test.ts` (`evaluateAudioSwitch` pending/confirmed/failed/unconfirmed, both directions), `audio-tracks.test.ts` | Automated pass (logic); device Unverified |
| A2 | Missing track (index not in report) | Rejected on pick; stale selection cleared with "Audio track unavailable"; pending target vanishing restores previous | `audio-phase3.test.ts` stale index + PlayerCore source-pins `hasAudioTrackIndex(tracks, selected)`, restore, toast strings | Automated pass / Source-pinned |
| A3 | Stale index after track-list change | `resolveActiveAudioIndex` ignores dead pick, falls back to reported selected or `null`; `defaultAudioIndexRef` recomputed when missing | `audio-phase3.test.ts` stale/sparse index cases, `audio-tracks.test.ts` | Automated pass |
| A4 | Delayed native discovery | Auto preferred-language selection re-runs on every fresh `onAudioTracks`, not only mount; mismatch waits for HLS settle | `audio-phase3.test.ts` `evaluateAudioLanguageMismatch` unsettled case; PlayerCore callback slice pins auto-select/findPreferred/setState | Automated pass / Source-pinned |
| A5 | HLS rendition switch / demanded language only in manifest | No false mismatch while unsettled; no mismatch when claimed language in rendition list; fires after settled when absent and tracks expose only another language | `audio-phase3.test.ts` (renditions present, English-only settled, untagged non-HLS) | Automated pass (logic); device Unverified |
| A6 | Mismatch failover gating | Exactly once per mount; fires only after HLS settled; alternative same-language source chosen; toast names actual claimed language not "English-only" | `audio-phase3.test.ts` helper tests + source-pins `evaluateAudioLanguageMismatch`, `hlsRenditionsSettledRef`, copy | Automated pass / Source-pinned |
| A7 | Source switch position (paused or playing) | Live `currentTimeRef` captured by PlayerCore and passed as `resumeFromSeconds`; PlayerScreen stores `effectiveResumeFrom` for the remounted player | `audio-phase3.test.ts` pins `const resumeAt = currentTimeRef.current;`, `onSelectStreamflixSource?.(id, resumeAt);`, `setEffectiveResumeFrom(resumeFromSeconds)` | Automated pass / Source-pinned; paused-state carry-over not implemented |
| A8 | Explicit dub not yet verified | Probe runs before `switchToSource`/`setSource(null)`; current playback stays alive on failure with "Kept the current audio." toast; verified result merged and switched | `audio-phase3.test.ts` probe order + failure copy; `probeLanguageDubs` 502/HTML/valid cases | Automated pass / Source-pinned |
| A9 | Failed dub resolution / missing selected dub | Explicit fallback, direct fallback, exhausted same-language chain and dub-vanished-from-listing all show "Selected audio dub unavailable"; no silent fall-through; failed active id evicted from verified set | `audio-phase3.test.ts` copy + failover wiring pins | Source-pinned |
| A10 | Playback failover (native error / 6s watchdog / Smart Play) | `handlePlaybackFailed` records failover, evicts verified id, marks tried, tries next Smart Play source (`{failover:true}`) or next server; explicit intent is not revalidated as a fresh user pick | `audio-phase3.test.ts` pins `failover: true`, `explicitDubAttemptRef` clearing/scoping; existing `source-resolution` failover assertions | Existing + Source-pinned |
| A11 | Explicit choice vs Smart Play | Explicit `preferredStreamflixSourceId` leads ranked order; Smart Play off uses only leading candidate; failover bypasses explicit prevalidation and does not overwrite explicit intent | `audio-phase3.test.ts` pins `isExplicitDub && candidate && !verifiedDubIds.has(id)`, `!opts?.failover`, `!smartPlayEnabled`, `explicitDubAttemptRef.current = id` | Source-pinned |
| A12 | Drawer dub "Ready" hint | Only probe/playback-confirmed ids show Ready; resolved-with-URI is not proof | `audio-phase3.test.ts` pins `verified: Boolean(verifiedDubIds?.has(s.id))` and absence of old `Boolean(s.uri)` composite; PlayerScreen no URI-based add | Automated pass / Source-pinned |
| A13 | Choose "Default" (`null`) | Validated default index or clear; manual preference sticky against automatic preferred-language selection | `audio-phase3.test.ts` PlayerCore wiring + stale/default helper cases | Automated pass / Source-pinned |
| A14 | Native caption/sidecar reload on audio? | Audio switch must not unmount PlayerCore; no full-screen loader for audio track changes | `PlayerCore.handleSelectAudio` only updates state/prop (no `setSource(null)`) | Source-inspected; device Unverified |

## Subtitles

| # | Scenario | Expected behavior | Evidence | Status |
|---|---|---|---|---|
| S1 | Movie and TV subtitle identity | Key includes `mediaType:tmdbId:season:episode`; movie key differs from TV and across episodes; PlayerCore movie key includes item id | `subtitles-phase3.test.ts` `subtitleMediaKey` tests; PlayerScreen key change source | Automated pass |
| S2 | Stale async search result / media change | Late prior-identity result cannot populate current state; selection/cue/auto-select keyed per identity | `useSubtitles.ts` keyed state + cancellation; PlayerCore keyed remount | Source-inspected; device Unverified |
| S3 | Stale selected subtitle id | Id only active while present in current list; vanished selection cleared; cues/cue loading/error follow selected source | `subtitles-phase3.test.ts` `resolveSubtitleSelection` cases + hook usage | Automated pass / Source-pinned |
| S4 | Multi-provider merge | Dedupe, sort default language first, preserve tracks from one provider when the other fails, record partial warning | `subtitles-phase3.test.ts` merge tests, source/provider tests | Automated pass |
| S5 | Empty vs failed provider | Zero tracks + provider error → error; zero tracks + no errors → empty; tracks + error → warning; Wyzie invalid shape not silent `[]`; VDRK detailed errors for HTTP/JSON/network/timeout/invalid URL | `subtitles-phase3.test.ts`, `VdrkSubtitleService`/`WyzieService` tests in same file | Automated pass |
| S6 | Bad URL / HTML / challenge / JSON error body | Rejected at fetch/classify time with readable error, not zero cues or empty list | `subtitles-phase3.test.ts` classify + fetch rejection tests (leading comment HTML, challenge, JSON, empty/whitespace, non-array response) | Automated pass |
| S7 | Expired URL / redirects | Non-OK or expired JSON/HTML body is reported as failure; real redirects still handled by `fetch` | Body classification + fetch tests; no live expired-URL redirect capture | Automated pass for classified responses; live redirect Unverified |
| S8 | SRT / WebVTT parsing | Both parse with existing flexible timestamps; VTT round-trips | `subtitles-phase3.test.ts`, `subtitles-timing.test.ts`, `subtitle-fetch-states.test.ts` | Automated pass |
| S9 | ASS/SSA parsing and conversion | `[Events] Dialogue` parsed (centiseconds, Format fields, override tag stripping, `\N`), converted to valid WebVTT | `subtitles-phase3.test.ts` parsing + VTT round-trip | Automated pass; ExoPlayer render Unverified |
| S10 | UTF-8 BOM / UTF-16 LE/BE | Bytes decoded properly before parsing; Wyzie uses byte decode with text fallback | `subtitles-phase3.test.ts` `decodeSubtitleBytes` + `fetchSubtitleText` | Automated pass |
| S11 | Language change / default language | Default selection matches normalized code/name (`en`/`eng`/`English`); non-default tracks sort deterministically | `subtitles-phase3.test.ts` language sorting + auto-select hook usage | Automated pass |
| S12 | Rapid episode switch | New identity gets fresh search/selection/auto-select; old cues cleared; movie key includes item id | Keyed state + cancellation; `subtitles-phase3.test.ts` identity key | Automated pass (keys) / Source-inspected; device Unverified |
| S13 | Search vs download vs parse vs zero cues vs empty | UI distinguishes searching, loading more, downloading selected subtitle, download/parse error, zero readable cues, empty file, genuinely none | `useSubtitles.ts` status/cueError + PlayerCore error combination (`combineSubtitleErrors`) + PlayerSettingsDrawer states | Source-pinned (drawer/hook); device Unverified |
| S14 | Native sidecar path | Downloaded text parsed before cache write; zero cues/empty file surfaces `nativeSubtitleError`, clears raw/VTT ids, no empty sidecar handed to player | PlayerCore native effect source; `subtitles-phase3.test.ts` parse/convert | Source-inspected; ExoPlayer Unverified |
| S15 | Component overlay rendering | `cueAt` uses parsed cues with timing offset semantics unchanged | `subtitles-timing.test.ts`, `subtitle-fetch-states.test.ts` | Automated pass |
| S16 | Extractor subtitle metadata | Language normalized by full label (not first 2 chars); format detected from URL | `subtitles-phase3.test.ts` detect helpers; PlayerCore source | Automated pass / Source-pinned |

## Performance and preparation

| # | Scenario | Expected behavior | Evidence | Status |
|---|---|---|---|---|
| P1 | Secret-free lifecycle telemetry | Unique session id; marks log once relative to start; summary prints `-` for unobserved; failover/rebuffer/error counts; no URLs/tokens in logs | `playback-phase3.test.ts` 17 tests | Automated pass |
| P2 | IMDb enrichment used for listing without stalling or cancelling | Resolver awaits bounded `imdbReadyPromiseRef` (≤2500 ms) before first `listSources`; effect deps do not include `imdbId`/`imdbSettled` | `playback-phase3.test.ts` wiring test + existing `source-resolution` IMDb budget test | Automated pass; device latency Unverified |
| P3 | Probe false positives (`ok` without evidence) | Truncated/partial 206 manifest → uncertain; non-`#EXTM3U` body → dead; 204/JSON/HTML → dead; child 403/404/HTML → dead; child 416 → uncertain; child playlist body validated | `playback-phase3.test.ts` probe tests + `source-resolution.test.ts` | Automated pass |
| P4 | Resolver concurrency/ranking/watchdog architecture | Preserved: 4-way candidate batches, bounded listing, first-contact budget, patient retry, ranking, Smart Play concurrent WebViews, 6s startup watchdog | Existing suites `source-resolution`, `source-ranking`, full Jest | Automated pass (unchanged) |
| P5 | Duplicate HLS master fetch | Reduced: `PlayerCore` and `fetchHlsMasterInfo` now share a 60 s, header-scoped cache with in-flight request sharing for the master and its child playlists. `DownloadService` deliberately stays uncached (fresh manifest). Native-player fetches are unaffected. | `hlsVariants.ts` playlist cache; `stream-quality.test.ts` dedup tests | Automated pass; residual cross-service duplication unmeasured |
| P6 | ExoPlayer buffer/cache 1200/2500/200MB | Unchanged pending measurement | `PlayerCore.toAndroidBufferConfig` unchanged | Unverified on device |
| P7 | WebView scraper concurrency/cleanup | Unchanged; hidden WebViews, caps and cleanup exist | Existing tests/source | Automated pass (unchanged); device Unverified |
| P8 | Buffer config tuning, Media3/VLC/Jellyfin comparison | No constant changed without measured evidence; reference note recorded in baseline doc | `PLAYBACK_PERFORMANCE_BASELINE.md` | Not changed / Unverified |

## Gate summary

- Full Jest: **72/72 suites, 1,223/1,223 tests pass**.
- New/expanded coverage: `stream-quality.test.ts` (30 tests, incl. 14
  `fetchHlsMasterInfo` integration tests that mock `fetch` end to end) and
  `truncation-guard.test.ts` (31 tests).
- `tsc --noEmit`: **clean**.
- `git diff --check`: **clean**.
- ESLint: not configured in repository (no run).
- Android build / install: **not run** (no `node_modules` in the repository checkout;
  verification used the pre-populated mirror; no Phase 2 APK installed).
- Device verification: **none for the new code**. Installed release remains 2.3.28.
- CI: not run for this Phase 2 work at the time this matrix was written.

---

## Truncated-stream detection (Phase 2)

| # | Scenario | Expected behavior | Evidence | Status |
|---|---|---|---|---|
| T1 | Full-length movie (duration ≈ expected runtime) | No truncated detection; `valid-duration` reason reported | `evaluateTruncation` → `valid-duration` | Automated pass (`truncation-guard.test.ts`); device Unverified |
| T2 | Truncated stream (duration < 50% of expected, >20 min short) | `onTruncatedStream` fires once; diagnostics report `truncated` reason | `evaluateTruncation` → `truncated`; PlayerCore wiring | Automated pass (`truncation-guard.test.ts`); device Unverified |
| T3 | Short legitimate cut (duration ≥ 50% of expected) | No truncated detection; `short-cut` reason reported | `evaluateTruncation` → `short-cut`; conservative threshold | Automated pass (`truncation-guard.test.ts`); device Unverified |
| T4 | Missing runtime after the lookup settled | Check skipped; `missing-expected` reason reported | `evaluateTruncation` settled branch | Automated pass; device Unverified |
| T5 | Runtime lookup still in flight | Guard **waits**; the one-shot decision is not consumed | `evaluateTruncation` → `pending` when unsettled | Automated pass; device Unverified |
| T6 | Player has not reported a duration yet | Guard **waits**; no `invalid-actual` on first render | `evaluateTruncation` → `pending` for 0/null | Automated pass; device Unverified |
| T7 | Broken duration (NaN / Infinite) | Check skipped; `invalid-actual` reason | `evaluateTruncation` non-finite branch | Automated pass; device Unverified |
| T8 | Live stream (growing playlist) | Not compared against TMDB runtime; `live-stream` reason | `classifyPlaylistType` EVENT-without-endlist → `LIVE`; `evaluateTruncation` LIVE branch | Automated pass; device Unverified |
| T9 | Playlist could not be classified | Not compared; `unknown-playlist` reason | `classifyPlaylistType` UNKNOWN; `evaluateTruncation` UNKNOWN branch | Automated pass; device Unverified |
| T10 | Per-target failover limit (limit = 2) | After 2 truncated failovers, "All sources truncated" toast; no more switching | `TRUNCATED_FAILOVER_LIMIT`; `truncatedFailoverCount` state | Source-inspected; device Unverified |
| T15 | Failover cap after switching episodes / servers / retrying | Cap resets with the other per-target state, so a new target gets a fresh cycle | `setTruncatedFailoverCount(0)` at all 5 reset sites | Automated pass (`truncation-guard.test.ts`); device Unverified |
| T11 | Playback position preserved during failover | `effectiveResumeFrom` passed to next source | `handleSelectStreamflixSource(next.id, resumeFrom, ...)` | Source-inspected; device Unverified |
| T12 | Guest user | No truncated failover (guest follows host) | `roleRef.current === 'guest'` guard | Source-inspected; device Unverified |
| T13 | Source / title / episode / session changes | Previous classification and verdict are discarded; a fresh decision is owed | `buildPlaybackIdentityKey` + `isTruncationDecisionPending` | Automated pass; device Unverified |
| T14 | Same master URL reused by another title | Identity changes → fresh decision (a `masterUri`-only reset would miss this) | `buildPlaybackIdentityKey` item/title/episode fields | Automated pass; device Unverified |

### Playlist classification (Phase 2)

| # | Scenario | Expected behavior | Evidence | Status |
|---|---|---|---|---|
| C1 | Child media playlist with `EXT-X-ENDLIST` | Classified `VOD` | `fetchHlsMasterInfo` integration test | Automated pass; device Unverified |
| C2 | Child with `PLAYLIST-TYPE:EVENT`, no end list | Classified `LIVE`, never VOD | `classifyPlaylistType` + integration test | Automated pass; device Unverified |
| C3 | Child with `PLAYLIST-TYPE:EVENT` **and** an end list | Classified `VOD` (completed) | `classifyPlaylistType` + integration test | Automated pass; device Unverified |
| C4 | Child with `PLAYLIST-TYPE:VOD`, no end list | Classified `VOD` | `classifyPlaylistType` | Automated pass; device Unverified |
| C5 | Child with neither marker | `UNKNOWN` | `classifyPlaylistType` + integration test | Automated pass; device Unverified |
| C6 | Child fetch fails (HTTP error / network error) | `UNKNOWN`; master metadata is never substituted | integration tests | Automated pass; device Unverified |
| C7 | Child fetch times out | `UNKNOWN` | integration test (aborting mock) | Automated pass; device Unverified |
| C8 | Variants with different playlist responses | `UNKNOWN`; the first variant is not trusted | integration test | Automated pass; device Unverified |
| C9 | Variants with identical responses | Classified from that consensus | integration test | Automated pass; device Unverified |
| C10 | Pinned playback variant | That rendition's child is authoritative | `preferredVariantUri` integration tests | Automated pass; device Unverified |
| C11 | Master playlist served directly (no variants) | Classified from its own markers | integration test | Automated pass; device Unverified |
| C12 | Master playlist text | Never classified from the master's own text | integration test | Automated pass; device Unverified |
| C13 | Duplicate child-playlist requests | Each child fetched once; concurrent probes share one request | integration tests | Automated pass; device Unverified |
| C14 | Pinned-variant classification after the probe | Served from cache; no new request | integration test | Automated pass; device Unverified |

---

## Quality switching (Phase 2)

| # | Scenario | Expected behavior | Evidence | Status |
|---|---|---|---|---|
| Q1 | Successful quality switch (480→1080p) | `selectedVariantUri` set to 1080p variant URI; native track pinned | `onSelectQuality` → `setSelectedVariantUri`; `selectedVideoTrack` RESOLUTION type | Source-inspected; device Unverified |
| Q2 | Failed pinned rendition | `onPinnedQualityFailed` fires; adaptive retry toast shown | `onError` pins `selectedVariantUri != null` → `onPinnedQualityFailed` | Source-inspected; device Unverified |
| Q3 | Adaptive fallback after pin failure | Same source remounted with `skipInitialQualityPin=true`; ABR on master URI | `qualityRetryNonce` + `skipQualityPinForSourceId`; initial quality effect skips pin | Source-inspected; device Unverified |
| Q4 | Final source failover | Second failure → `handlePlaybackFailed` → next source/server | `onError` falls through to `onPlaybackFailed` when no `onPinnedQualityFailed` | Source-inspected; device Unverified |
| Q5 | No infinite retry loop | `qualityRetryNonce` increments once; remounted mount skips re-pin | `skipInitialQualityPin` in initial quality effect | Source-inspected; device Unverified |
| Q6 | Codec matching — no AVC assumption | HEVC 1080p can be preferred over AVC 480p based on score | `variantScore` resolution-dominant scoring; no codec-family ordering | Source-inspected; device Unverified |
| Q7 | Codec matching — HDR/Dolby Vision | Dolby Vision variant gets score bonus | `variantScore` +200 for DV codecs | Source-inspected; device Unverified |
| Q8 | Codec matching — profile hints | HEVC Main10 (profile 2) scored higher than Main (profile 1) | `variantScore` +75 for profile >= 2 | Source-inspected; device Unverified |

---

## Subtitle reliability (Phase 2)

| # | Scenario | Expected behavior | Evidence | Status |
|---|---|---|---|---|
| SB1 | SRT timestamp accuracy | Milliseconds preserved (e.g. 00:00:01,250 → 1.25s) | `subtitles-timing.test.ts` | Automated pass |
| SB2 | ASS timestamp accuracy | Centiseconds parsed as decimal seconds | `parseAssTimestamp`; `Number("10.50")` = 10.5 | Source-inspected; device Unverified |
| SB3 | Subtitle offset consistency | Component mode (`currentTime - offset`) matches native mode (`+offset`) | `subtitles-timing.test.ts` offset semantics | Automated pass |
| SB4 | Missing subtitle file | Toast: "Subtitles unavailable — [reason]" | PlayerCore subtitle error toast | Source-inspected; device Unverified |
| SB5 | Empty subtitle file | Distinct error: "That subtitle file is empty." | `useSubtitles` cueError + PlayerCore toast | Source-inspected; device Unverified |
| SB6 | No readable cues | Distinct error: "That subtitle file downloaded but contains no readable cues." | `parseSubtitleText` returns [] with non-empty text | Source-inspected; device Unverified |
| SB7 | Auto sync NOT claimed | No automatic sync; manual offset remains the fix | Documentation states manual offset is the supported control | Documented; not implemented |

---

## APK optimization (Phase 2)

| # | Scenario | Expected behavior | Evidence | Status |
|---|---|---|---|---|
| APK1 | CI android-ci.yml | `reactNativeArchitectures=arm64-v8a` only | Workflow source | Code-inspected; build Unverified |
| APK2 | CI build.yml | `ORG_GRADLE_PROJECT_reactNativeArchitectures=arm64-v8a` | Workflow source | Code-inspected; build Unverified |
| APK3 | Local gradle.properties | `reactNativeArchitectures=arm64-v8a` only | Gradle properties source | Code-inspected; build Unverified |
| APK4 | 32-bit device compatibility | Lost — armeabi-v7a devices cannot install | Comment in gradle.properties; workflow comments | Documented; build Unverified |
| APK5 | `expo.useLegacyPackaging` | Unchanged (`false`); no measurement taken | gradle.properties; implementation report §8.2 | Documented; not evaluated |

---

## Documentation set

- `docs/playback/PLAYBACK_ROOT_CAUSE_AUDIT.md` — pre-change audit (commit `0f11507`).
- `docs/playback/PLAYBACK_IMPLEMENTATION_REPORT.md` — changes, rationale, verification, limitations (includes Phase 2 sections 5–8).
- `docs/playback/PLAYBACK_PERFORMANCE_BASELINE.md` — telemetry contract, measurements, tuning status.
- `docs/playback/PLAYBACK_REGRESSION_MATRIX.md` — this scenario/evidence matrix (includes Phase 2 tables).
