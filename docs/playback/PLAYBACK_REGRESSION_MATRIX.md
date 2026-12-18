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
| P5 | Duplicate HLS master fetch | Still possible across `probeStreamUrl`/`probeLanguageDubs`/`PlayerCore`; not merged | Audit §3.3; no change | Known residual, unmeasured |
| P6 | ExoPlayer buffer/cache 1200/2500/200MB | Unchanged pending measurement | `PlayerCore.toAndroidBufferConfig` unchanged | Unverified on device |
| P7 | WebView scraper concurrency/cleanup | Unchanged; hidden WebViews, caps and cleanup exist | Existing tests/source | Automated pass (unchanged); device Unverified |
| P8 | Buffer config tuning, Media3/VLC/Jellyfin comparison | No constant changed without measured evidence; reference note recorded in baseline doc | `PLAYBACK_PERFORMANCE_BASELINE.md` | Not changed / Unverified |

## Gate summary

- Full Jest: **71/71 suites, 1,166/1,166 tests pass**.
- Playback-focused selection: **9/9 suites, 147/147 tests pass**.
- `tsc --noEmit`: **clean**.
- ESLint: not configured in repository (no run).
- Android build / install: **not run** (no `node_modules` in the repository checkout;
  verification used the pre-populated mirror; no Phase 3 APK installed).
- Device verification: **none for the new code**. Installed release remains 2.3.28.
- CI: not run for this Phase 3 work at the time this matrix was written.

## Documentation set

- `docs/playback/PLAYBACK_ROOT_CAUSE_AUDIT.md` — pre-change audit (commit `0f11507`).
- `docs/playback/PLAYBACK_IMPLEMENTATION_REPORT.md` — changes, rationale, verification, limitations.
- `docs/playback/PLAYBACK_PERFORMANCE_BASELINE.md` — telemetry contract, measurements, tuning status.
- `docs/playback/PLAYBACK_REGRESSION_MATRIX.md` — this scenario/evidence matrix.
