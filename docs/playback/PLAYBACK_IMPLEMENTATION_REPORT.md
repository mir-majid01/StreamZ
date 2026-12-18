# Playback Implementation Report — Phase 3

Branch: `fix/restoration-phase-2`  
Audit baseline: `0f11507` (on top of `15f766a`, release 2.3.28)  
Date: 2026-12-18

This report records what was changed after `PLAYBACK_ROOT_CAUSE_AUDIT.md`, why each
change was necessary, and what was **not** proven. No new dependency was added, no
paid service or key was introduced, no secret, signed media URL, or API key is
logged, and the existing resolver/ranking/bounded-attempt/native-track architecture
was preserved. Console telemetry emits stage names, counts, and sanitized codes only.

---

## 1. Audio and dub track switching

### 1.1 Verified state is evidence-based, not “has a URI”

- **Files:** `src/screens/PlayerScreen.tsx`, `src/components/player/PlayerCore.tsx`
- **Change:** `playResolvedSource` no longer inserts every resolved/unpacked
  alternate into `verifiedDubIds` just because it has a `uri`. The drawer now maps
  `verified: Boolean(verifiedDubIds?.has(s.id))`. An id enters `verifiedDubIds` only
  after `probeLanguageDubs` probes it successfully or `handlePlaybackConfirmed`
  reports a real native `onLoad` for the active source. `handlePlaybackFailed`
  removes the failing active id so its next pick is re-validated.
- **Why:** the audit found `verified: Boolean(s.uri) || Boolean(verifiedDubIds…​)`
  caused the settings drawer to label unprobed dubs "Ready". A URL from an extractor
  is not proof of a playable media stream.
- **Drawer hint:** `PlayerSettingsDrawer` already rendered `· Ready` only from this
  flag; unverified dubs now keep only their name.

### 1.2 Stale indices are validated; Default cannot point at a dead track

- **Files:** `src/utils/audioTracks.ts`, `src/components/player/PlayerCore.tsx`
- **Change:**
  - `hasAudioTrackIndex(tracks, index)` checks presence by native `index`.
  - `resolveActiveAudioIndex` now falls back to the player's reported `selected`
    track (or `null`) when a stored pick is no longer in the report.
  - `defaultAudioIndexRef` is recomputed whenever it is `null` or no longer
    present in the fresh track list.
  - `onAudioTracks` validates `selectedAudioIndexRef.current` on every report; a
    vanished manual selection is cleared with a user-visible message, and a
    vanished pending switch restores the previous selection with a failure toast.
  - `handleSelectAudio` rejects an index that is not in the current list and
    still routes "Default" through a validated default index (or clears).
- **Why:** a stale index passed as `selectedAudioTrack: { type: 'index' }` is not
  applied by RNV (or applies to a different group) while the UI still highlighted it.

### 1.3 Native switch confirmation, timeout and restore

- **Files:** `src/utils/audioTracks.ts` (`evaluateAudioSwitch`,
  `AUDIO_SWITCH_CONFIRM_TIMEOUT_MS = 3000`), `src/components/player/PlayerCore.tsx`
  (`beginAudioSwitch`, `pendingAudioSwitchRef`, `onAudioTracks`)
- **Change:** selecting a track that the last native report did not already mark
  `selected` records a pending switch. A later `onAudioTracks` report confirms it
  when the target is reported `selected`. A 3s timeout or a report that drops the
  target restores the previous selection and shows an "Audio track unavailable"
  toast. A report with no boolean `selected` flags is classified `unconfirmed` and
  is not treated as a confirmed switch.
- **Manual vs automatic:** `manualAudioPickRef` keeps an explicit pick (including
  "Default") from being overwritten by automatic preferred-language selection on
  later reports. Automatic preference still runs on every fresh report while the
  pick is automatic, covering delayed discovery.

### 1.4 Mismatch failover waits for the HLS rendition list

- **Files:** `src/utils/audioTracks.ts` (`evaluateAudioLanguageMismatch`),
  `src/components/player/PlayerCore.tsx`
- **Change:** the decision moved into a pure helper taking the claimed language,
  native tracks, `hlsAudioRenditions`, and `hlsSettled`. The PlayerCore effect
  sets `hlsRenditionsSettledRef` for non-HLS/offline sources immediately and for
  HLS only after `fetchHlsMasterInfo` settles, then re-evaluates. The helper
  refuses to fire before settle, when the claimed language is in native tracks or
  HLS renditions, or when untagged non-HLS tracks are the only evidence. Firing is
  still once per mount.
- **Toast copy:** the old hard-coded "English-only stream" line is replaced by a
  message naming the actual claimed language; it is fired only when no alternative
  same-language source remains.
- **Why:** native callbacks can arrive before the master playlist fetch; firing on
  that incomplete state marked good multi-audio streams as mismatched forever.

### 1.5 Explicit dub switch is probed before current playback is torn down

- **Files:** `src/screens/PlayerScreen.tsx` (`handleSelectStreamflixSource`,
  `notifySelectedDubUnavailable`, `dubValidationRef`/`dubValidationTokenRef`,
  `listedCacheRef`), `src/components/player/PlayerCore.tsx`
- **Change:**
  - Selecting an unverified, declared-language dub first runs
    `StreamflixService.probeLanguageDubs([candidate], { timeoutMs: 6500 })` while
    the current player stays mounted and playing. On failure the current playback
    is kept and a "Selected audio dub unavailable" toast explains it
    (`Kept the current audio.`). On success verified metadata is merged and the
    switch proceeds, preserving `resumeFromSeconds` via `setEffectiveResumeFrom`.
  - Rapid repeated taps use a token so a stale validation result cannot apply;
    duplicate taps for the same id are ignored while one is in flight.
  - Unpacked alternates from a resolved source and background-verified dubs are
    merged into `listedCacheRef` as well as state, so an explicit pick of that id
    is not reported as "no longer listed" on the next cached resolve.
  - A selected id missing from the ranked listing, an unverified fallback, or an
    exhausted same-language chain now all produce a meaningful toast instead of
    falling through silently. Failover requests (`opts.failover`) bypass explicit
    prevalidation and do not replace the user's explicit intent mid-failover.
  - `preferredStreamflixSourceId` still wins over ranking when present; Smart Play
    off still attempts only the leading candidate (`!smartPlayEnabled ? lead : ...`).
- **Not changed:** `PlayerCore` still does not carry the paused state across a dub
  switch; position does resume. Paused-state preservation remains a suspected
  device-level issue noted in the audit.

---

## 2. Subtitles

### 2.1 Media identity and stale async results

- **Files:** `src/utils/subtitleSearch.ts` (`subtitleMediaKey`,
  `resolveSubtitleSelection`), `src/hooks/useSubtitles.ts`,
  `src/components/player/PlayerCore.tsx`, `src/screens/PlayerScreen.tsx`
- **Change:**
  - Hook argument `mediaType` added; `mediaKey = mediaType:tmdbId:season:episode`.
  - Remote search state, selection state, cue state and the auto-select flag are
    keyed by identity (cue state by identity + selected source URI). Results from a
    superseded request are dropped by the existing cancellation flag **and** cannot
    match the current key at render time.
  - A selected id is active only while present in the current list
    (`resolveSubtitleSelection`); when a refreshed list drops it, the ghost state
    is cleared and cues unsubscribe instead of remaining highlighted.
  - Auto-selection is once per identity (re-keyed on episode/title changes) and
    matches `defaultLanguage` by normalized language code, including ISO 639-2 and
    names.
  - The movie `PlayerCore` key includes `movie-${item.id}` and the show key
    includes season/episode, so an identity change remounts subtitle/audio state.
  - The embedded `selectedTextIndex` is cleared when the reported native text
    track list no longer contains it.

### 2.2 Subtitle format and encoding support

- **Files:** `src/utils/subtitles.ts`
- **Change:**
  - `detectSubtitleFormat` detects WebVTT, SRT, and ASS/SSA; `parseSubtitleText`
    parses ASS/SSA `[Events]` `Dialogue:` lines (Format mapping, `\N`/`\n`,
    stripping `{...}` override tags) and converts through shared cue timing.
  - SRT and VTT remain supported, including BOM stripping and flexible
    timestamps; `parseSubtitleText` routes by detected format.
  - `decodeSubtitleBytes` handles UTF-8 with/without BOM, UTF-16 LE/BE BOMs, and
    nested-ass JSON/body sniffing; `WyzieService.fetchSubtitleText` uses
    `arrayBuffer` + decode when available with a text fallback.
  - `toWebVtt` converts parsed cues (including ASS) into a valid WebVTT file and
    passes already-valid WebVTT through.
  - `detectSubtitleFormatFromUri` selects sidecar format from `.vtt`/`.ass`/`.ssa`
    or falls back to SRT; `nativeSubtitleCache` still writes WebVTT for native
    playback.

### 2.3 Provider failures are distinguished from empty results

- **Files:** `src/services/VdrkSubtitleService.ts`, `src/services/WyzieService.ts`,
  `src/utils/subtitleSearch.ts`, `src/hooks/useSubtitles.ts`
- **Change:**
  - VDRK adds `searchSubtitlesDetailed` returning `{ tracks, error }` for non-OK
    HTTP, unreadable/invalid JSON, unexpected payload shapes, timeouts, network
    failures and invalid track URLs; `searchSubtitles` remains a compatible wrapper.
    Path encoding is preserved.
  - Wyzie's `searchSubtitles` validates response array/track shape instead of
    turning an error object into `[]`. `classifySubtitleErrorBody` distinguishes
    HTML, challenge pages, JSON error objects (including leading comments /
    mid-document HTML) and rejects them; `fetchSubtitleText` rejects empty or
    whitespace-only bodies, JSON errors and HTML/challenge bodies, decodes bytes via
    `decodeSubtitleBytes`, and reports a failure.
  - `mergeSubtitleSearchResults` dedupes, reports `error` only when no tracks exist
    and at least one provider failed, and reports a non-fatal `warning` when tracks
    exist alongside a failed provider.
  - `useSubtitles` exposes `status` (`idle | searching | ready | empty | error`),
    `warning`, `loadingCues` and `cueError`. Cue loading is separate from list
    loading; empty files and non-empty files with zero readable cues have distinct
    error messages.
  - `PlayerSettingsDrawer` and `PlayerCore` show searching vs loading-more vs
    downloading the selected subtitle, surface provider warnings separately from
    errors, and avoid claiming "No subtitles" while loading or errored.
  - Extractor subtitle metadata uses `normalizeAudioLanguageCode(label)` instead
    of slicing the first two characters, and detects format from the subtitle URL.
  - Native sidecar mode parses the downloaded text before writing the local VTT;
    zero readable cues or an empty file sets `nativeSubtitleError` and clears the
    raw/VTT ids so ExoPlayer is not handed an empty sidecar.

---

## 3. Startup and preparation latency

1. **IMDb enrichment is now awaited with a bounded promise, not ignored.**
   `src/screens/PlayerScreen.tsx` creates `imdbReadyPromiseRef` in the existing
   2.5s-budget effect; the resolver awaits it before the first `listSources` (and
   checks cancellation). The resolver effect still does not depend on `imdbId` or
   `imdbSettled`, so a late IMDb answer cannot cancel an in-flight listing.
2. **Probe hardening without changing architecture.**
   `StreamflixService.probeStreamUrl` now reads an HLS manifest body when
   available (rejecting non-`#EXTM3U`/empty bodies), treats a 206/partial manifest
   with no complete child URI as `uncertain` (not `ok`), rejects 204 and
   HTML/JSON/XML error documents, validates the first child's content type and
   playlist body, treats child 416 as `uncertain` and other failed child statuses
   (403/404/5xx) as `dead`.
3. **Secret-free lifecycle telemetry added.**
   New `src/utils/playbackTelemetry.ts` (`PlaybackTelemetry`, singleton wrappers)
   emits `[playback]` log lines with a unique `pb_…` session id, first-occurrence
   relative timestamps, totals, failover/rebuffer/error counters and sanitized
   error codes. Wired into PlayerScreen (session start/end per media target,
   config, listing, first candidate, ranking, resolution, probe, failover,
   resolver errors) and PlayerCore (player mount, HLS manifest, native load
   start/load, ready/first frame, first progress, buffer state, native errors).
   URLs and credential-like fields are stripped defensively and never passed at
   call sites.
4. **Deliberately not tuned without device evidence.**
   ExoPlayer `bufferForPlaybackMs=1200`, `bufferForPlaybackAfterRebufferMs=2500`,
   `cacheSizeMB=200` and WebView concurrency/timeouts are unchanged; duplicate
   manifest fetches between probe/dub probing/PlayerCore were identified but not
   merged into a shared cache (no evidence yet that it dominates startup; requires
   device timing first). See `PLAYBACK_PERFORMANCE_BASELINE.md`.

---

## 4. Verification performed

- **Full Jest suite (mirror with installed deps):** 71 suites passed, **1,166
  tests passed** (up from the 2.3.28 gate of 68 suites / 1,103 tests).
- **Playback-focused selection:** 9 suites / 147 tests passed (`audio-tracks`,
  `audio-phase3`, `hls-audio-master`, `source-resolution`, `source-ranking`,
  `subtitles-phase3`, `subtitles-timing`, `subtitle-fetch-states`,
  `playback-phase3`).
- **New regression files:** `__tests__/audio-phase3.test.ts` (28 tests:
  stale index/Default, EN↔HI confirmation, missing/unconfirmed tracks, delayed
  HLS mismatch gating, HLS rendition present, dub probe fail/HTML/valid, wiring
  for explicit validation order/position/failover/copy), `__tests__/playback-phase3.test.ts`
  (17 tests: telemetry marks/summary/sanitization/rebuffers/errors, probe manifest
  and child cases, IMDb-wait/telemetry wiring), `__tests__/subtitles-phase3.test.ts`
  (18 tests: ASS/SRT/VTT/UTF-16 parsing and VTT round-trip, body classification and
  fetch rejection, VDRK detailed errors/path encoding, merge/identity/stale
  selection/language normalization).
- **TypeScript:** `tsc --noEmit` clean in the verification mirror.
- **ESLint:** no ESLint configuration/script in this repository, so no lint run.

### Not performed / limitations

- **No new Android build installed on device.** The repository checkout in this
  environment has no `node_modules`; tests/tsc ran in the pre-existing mirror
  with dependencies. Android debug/release build was not attempted here.
- **No device-level verification of the fixed code.** `adb -s emulator-5554` is
  connected and the installed app is still release 2.3.28, so no EN↔HI switch,
  subtitle sidecar render, or first-frame telemetry capture on the new code has
  been observed. All runtime claims above are code/test-level only.
- **No live Wyzie call with the sealed key** was made, and no full signed media
  URL/key was logged.
- **Paused-state carry-over across a manual dub switch** is still not
  implemented; only position is preserved.
