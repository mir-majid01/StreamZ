# Playback Root-Cause Audit — Phase 3

Branch: `fix/restoration-phase-2`
Baseline commit: `15f766ad982bb15dfffa6fb8c5139ce48bff2f42` (`15f766a`)
Audit date: 2026-12-18

Scope: evidence-based investigation of (1) audio/dub track switching, (2) subtitle
discovery/download/rendering, and (3) playback startup/preparation latency. No
playback code was changed before this audit was recorded. Every finding below
points at the code that proves it; anything that needs a device or a live
provider response is marked **unverified**.

---

## 1. Audio and dub track switching

### What is correct

- **Native audio list is not fabricated.** `toAudioTrackOptions` in
  `src/utils/audioTracks.ts` names a track only from `track.title` /
  `track.language` the player reported, otherwise falls back to `Track N`.
- **No guessed active track.** `resolveActiveAudioIndex` returns `null` when no
  user pick exists and the player reported no `selected` flag.
- **Index semantics match Android native.** RNV's `ReactExoplayerView.java`
  reports one `AudioTrack` per audio `TrackGroup` with `index = groupIndex` and
  `selected` at group level; `setSelectedTrack(... "index")` interprets the
  value as the group index. Passing `SelectedTrackType.INDEX` with the reported
  `track.index` is therefore the correct native contract.
- **Dub switch preserves position on the normal path.**
  `PlayerSettingsDrawer`/`PlayerCore.handleSelectStreamflixSource` passes the
  live `currentTimeRef` to `PlayerScreen`, which stores it in
  `effectiveResumeFrom`; the remounted `PlayerCore` seeks to it in `onLoad`.
- **Mismatch failover exists and is once-per-mount** (`audioMismatchFiredRef`),
  and it excludes the failing source, so it cannot loop forever on one mount.
- **Dubs are probed in the background** after a source starts
  (`PlayerScreen` discovery effect → `StreamflixService.probeLanguageDubs` at
  line ~1282), and dead Vidzee stubs are pruned once probing completes.

### Confirmed defects

1. **Unverified dubs are shown as "Ready".**
   `PlayerCore.tsx` (~line 523) builds drawer options with
   `verified: Boolean(s.uri) || Boolean(verifiedDubIds?.has(s.id))`.
   Any declared dub that merely carries a URL (or was merely resolved) is
   labelled `Ready`, with no availability probe. Tapping one triggers a
   full-screen teardown and resolution. This is the mechanism behind
   "Hindi is offered but reports unavailable".

2. **Stale audio indices are never validated.**
   `selectedAudioIndex` is stored as a raw index; `resolveActiveAudioIndex`
   (`src/utils/audioTracks.ts`) returns the stored pick without checking that
   the current `audioTracks` still contains it. `onAudioTracks` overwrites
   auto-selection on every callback when `!manualAudioPickRef.current`, but the
   manual pick and `defaultAudioIndexRef` (captured only once) are never
   re-validated when the track list changes (HLS rendition change, delayed
   report, source remount). `selectedAudioTrack` can therefore point at a
   non-existent index with no feedback.

3. **No native confirmation of an audio switch.**
   `handleSelectAudio` only sets React state. Nothing checks that a subsequent
   `onAudioTracks` report actually marks the requested track `selected`, and
   there is no timeout, restore, or user-visible failure.

4. **Mismatch can fire before HLS audio renditions are known.**
   `onAudioTracks` checks `hasClaimedInHls` against `hlsAudioRenditions`, which
   is populated asynchronously by the separate `fetchHlsMasterInfo` effect in
   `PlayerCore` (~line 1125). If the native track callback fires first, a
   claimed-language stream whose HLS master does carry the claimed rendition
   can be falsely declared mismatched/failed over. Once
   `audioMismatchFiredRef` flips, the correct verdict can never replace it.

5. **Manual dub selection always tears the player down.**
   `handleSelectStreamflixSource` (`PlayerScreen.tsx` ~line 1198) sets
   `source` to `null` immediately, which unmounts `PlayerCore` and renders the
   full-screen `PlaybackLoader` while re-listing/resolving. Availability is not
   validated before the current playback is destroyed.

6. **Failed explicit dub pick can silently fall back.**
   In the resolver, `explicitDubAttemptRef` sets `preferredStreamflixSourceId`.
   If the picked id is not present in the ranked `ordered` list, the resolver
   leads with `ordered[0]` without telling the user their pick was not found;
   the "Selected audio dub unavailable" toast only fires after a same-language
   candidate exhausts the chain.

7. **Failover mismatch copy is wrong.**
   `PlayerScreen.tsx` (~line 1830) shows
   `The provider returned an English-only stream for this episode.` regardless
   of the claimed language or media type, and it does not use the capture
   `resumeFrom` consistently when no alternative exists.

8. **Auto-selection can clobber itself / user intent is not distinguished
   cleanly.** An auto-pick is stored in the same `selectedAudioIndex` state as a
   manual pick; choosing "Default" (`null`) still forces
   `{ type: INDEX, value: defaultAudioIndexRef.current }` in the `<Video>` prop
   when `manualAudioPickRef` is true, based on an index captured at first
   report and never revalidated.

### Suspected / unverified (needs device evidence)

- Actual ExoPlayer rendition switching for demuxed HLS audio groups on the
  Infinix device (EN↔HI) and whether `onAudioTracks` re-fires reliably enough
  to confirm a selection.
- Behaviour of `setSelectedTrack` when the same `selectedAudioTrack` index is
  re-applied after a manifest reload (prop unchanged → React may not resend).
- Paused-state preservation across a manual dub switch: new `PlayerCore` always
  starts playing (`paused` initial state ignores the previous screen's paused
  state).

---

## 2. Subtitles

### What is correct

- **SRT and WebVTT parsing exists and handles common forms**:
  `parseSubtitleText` (`src/utils/subtitles.ts`) strips BOM, normalises line
  endings, accepts `hh:mm:ss,mmm` / `hh:mm:ss.mmm` / `mm:ss.mmm`, ignores VTT
  cue settings, strips HTML-like and `{...}` tags, and sorts cues.
- **Timing offset semantics are consistent** between component mode
  (`cueAt(currentTime - offset)`) and native sidecars
  (`shiftSubtitleCues`/`cuesToWebVtt`), covered by `subtitles-timing.test.ts`.
- **Stale async writes from a previous effect run are cancelled** via the
  `cancelled` flag in each effect in `useSubtitles.ts` and the native sidecar
  effect in `PlayerCore.tsx`.
- **VDRK (no key) and Wyzie (sealed key)** providers are both wired; VDRK URLs
  are path-encoded, and Wyzie has a test-pinned refusal message when the key is
  absent.
- **Native sidecar path writes a local VTT cache** and handles sync-offset
  rewrites with a new filename so ExoPlayer reparses.

### Confirmed defects

1. **No media-identity reset in `useSubtitles`.**
   `useSubtitles` keys its search effect on `[tmdbId, season, episode, ...]`,
   but `selectedId`, `didAutoSelectRef`, `cues`, `error`, `cueError` are not
   tagged with or reset on media identity (`TMDB id + media type + season +
   episode`). On a rapid episode/title/prop change:
   - the old `selectedId` persists; the new `tracks` usually lacks it, so it
     silently becomes `null` and cues are cleared;
   - `didAutoSelectRef.current === true` prevents auto-selection for the new
     media forever;
   - a late provider result for the old identity is only guarded by
     `cancelled` per effect — state is not tagged with identity.
   The hook also does not receive `mediaType` at all.

2. **Stale `selectedTextIndex` is not validated.**
   In `PlayerCore.tsx`, `onTextTracks` only stores `data.textTracks`; a
   previously chosen embedded track index survives a track-list change and is
   still passed as `selectedTextTrack: { type: INDEX, value: selectedTextIndex }`
   even when the new list no longer has that index.

3. **Movie `PlayerCore` key omits item identity.**
   `PlayerScreen.tsx` key is
   `${type === 'tv' ? season-episode : 'movie'}-${activeServer.id}-${activeStreamflixSourceId ?? ''}`.
   If an in-place movie item change reuses the same route state/server id, it
   can keep the same `PlayerCore` instance and subtitle/audio state.

4. **Provider failure vs empty result is conflated, and failures are silently
   swallowed.**
   - `VdrkSubtitleService.searchSubtitles` has `catch { return []; }` and
     returns `[]` for non-OK HTTP responses. A VDRK outage is indistinguishable
     from "no subtitles".
   - `useSubtitles` only sets `error` for `Wyzie rejected && VDRK empty`. Both
     providers returning `[]` looks like "No subtitles found for this title."
     (both actually succeeded → empty, that part is fine), but Wyzie succeeds
     with `[]` while VDRK failed looks empty, and Wyzie failed while VDRK
     returned tracks shows no partial-failure notice.
   - `WyzieService.searchSubtitles` treats any non-array object without `url`
     as `[]`, masking unexpected API/error bodies as "empty".

5. **HTML/challenge/error-body detection is narrow.**
   `WyzieService.fetchSubtitleText` only rejects bodies starting with
   `<!DOCTYPE html` or `<html`. A Cloudflare/JS challenge or login page that
   begins with whitespace/comment/other markup, or an HTML body with a leading
   XML/comment, reaches the parser and surfaces only later as zero cues, if at
   all. Empty/whitespace bodies are not rejected explicitly; JSON error bodies
   are not rejected at fetch time.

6. **ASS/SSA subtitles do not parse and cannot be converted.**
   `parseSubtitleText` only understands `-->` timing lines. It yields zero cues
   for ASS/SSA `[Events] Dialogue: ...` files. `toWebVtt` passes any text
   starting with `WEBVTT` through and only replaces SRT comma milliseconds;
   anything else (including ASS) is wrapped in a `WEBVTT` header with
   non-VTT timing lines, which native players cannot render.

7. **Character encoding is limited to UTF-8 BOM stripping.**
   UTF-16 LE/BE files (with BOM) are not decoded; `response.text()` will
   produce null-byte-laden text and the parser yields zero cues.

8. **Extractor subtitle metadata is guessed.**
   `PlayerCore.tsx` (~line 535) builds `extraSubtitleTracks` with
   `language: t.label.slice(0, 2).toLowerCase()` and `format: 'srt'`.
   Labels like `"Hindi"` produce `"hi"` by accident, but `"Spanish"` → `"es"`,
   `"Tamil"` → `"ta"`, `"English (CC)"` → `"en"`, while e.g. `"Portuguese (BR)"`
   → `"po"` (wrong) and labels starting with `"CC English"` → `"cc"` (wrong).
   `format` is hard-coded even when the URL is a `.vtt` or `.ass` resource.

9. **Cue download/parse failures are partially hidden.**
   - `PlayerCore` passes `subtitlesLoading={loadingWyzieTracks}`; cue
     downloading (`loadingCues`) is never shown.
   - A zero-cue parse with non-empty text sets `cueError`, but an empty file
     sets nothing (in component mode); in native mode
     `PlayerCore` writes the cache without checking that cues parsed.
   - `subtitlesError={wyzieError ?? wyzieCueError ?? nativeSubtitleError}`
     prioritises list error over cue error; a partial provider failure is not
     surfaced at all.

### Suspected / unverified (needs device evidence)

- Whether Wyzie's current live API accepts/returns tracks for a given title
  with the sealed key inside the installed APK (the env key is sealed and
  unreadable in tests; no live authenticated call was made in this audit).
- Whether VDRK's encoded URL path and VTT body render correctly in ExoPlayer's
  `MergingMediaSource` sidecar path on the Infinix device.
- Whether redirects from subtitle hosts to HTML challenge pages occur in
  practice on the tester's network (handled defensively now, not observed).

---

## 3. Startup / preparation latency

### What is correct

- **Resolver is concurrent and bounded**: `PlayerScreen` races up to
  `CANDIDATE_CONCURRENCY = 4` candidates, caps the listing at 12s, gives a
  short first-contact budget then one patient retry, and the startup watchdog
  fails over if the native player never reports a load in 6s.
- **TMDB IMDb lookup is bounded at 2.5s** with a budget timer, previously fixed
  so a black-holed TMDB can't hold playback for ~27s.
- **WebView scraping is capped** (16s per server, 3 concurrent in Smart Play),
  hidden WebViews are not visible/interactive, and timers/cleanup exist.
- **HLS probe rejects obvious HTML and non-HLS bodies**, and checks that the
  first child URI of a valid manifest is reachable.
- **No dependency on a paid key for VDRK; Ad blocking is limited to known ad
  hosts in the scraper request interceptor.**

### Confirmed defects

1. **IMDb lookup is still never used for the listing.**
   The resolver effect (`PlayerScreen.tsx` ~line 722) runs immediately on
   mount and calls `listSources` with `imdbIdForListingRef.current` still
   `null`; `imdbSettled`/`webviewReady` only gate `<WebViewScraper>`. `imdbId`
   and `imdbSettled` are deliberately not dependencies of the resolver effect
   (to avoid cancelling in-flight work), so a late IMDb answer never reselects
   the listing either. The comment says the resolver "waits for this", but the
   code does not await anything. Cost: Vidrock queries without the IMDb id and
   WebView servers using `{imdbId}` wait separately.

2. **`probeStreamUrl` can declare a URL playable with no playback evidence.**
   - A 206 partial HLS manifest whose first child URI line is beyond the
     partial range yields `firstEntry === null`, and the function returns
     `'ok'` without checking any segment.
   - Child probe treats HTTP `403`, `405`, and `416` as success (`ok`).
     A 403 (expired token/geo-block) is a dead stream; 405/416 are at best
     `uncertain`, not proven.
   - Child response content type is never inspected (an HTML/JSON error page at
     a segment URL is accepted).
   - Non-HLS probe returns `ok` based on headers alone after checking only
     HTML content type; an expired-XML/JSON/empty body with a 2xx is still
     treated as ok (acceptable for a header-only probe, but must be documented
     and not treated as proof of playability on its own).

3. **Duplicate manifest fetches on the same playback attempt.**
   `probeStreamUrl` (resolution probe), `probeLanguageDubs` (background dub
   discovery, which additionally runs a fresh `listSources` when streamflix
   candidates are not in state), and `PlayerCore`'s mount effect all fetch the
   same master playlist via `fetch`/`fetchHlsMasterInfo`. On a slow CDN this
   doubles/triples the largest playlist latency before variants/renditions are
   known.

4. **No playback lifecycle instrumentation exists.**
   There is no session ID, no timestamps for screen mount → config → listing →
   first candidate → ranking → resolution → probe → player mount → manifest →
   native load → first frame → first progress, and no counters for rebuffers,
   failovers, or error codes. Consequently no performance claim can be backed
   by device measurements yet.

5. **Buffer/cache tuning is fixed starting values, not measured tuning.**
   `toAndroidBufferConfig` uses `bufferForPlaybackMs = 1200`,
   `bufferForPlaybackAfterRebufferMs = 2500`, `cacheSizeMB = 200`, and the
   forward buffer defaults to `getRecommendedForwardBufferSeconds(RAM)`
   (15–300s). These are plausible starting points, but there is no measured
   evidence on the target device for first-frame latency, rebuffers, or memory
   pressure; changing them without measurement would be guessing.

### Suspected / unverified (needs device evidence)

- Actual device startup split (network vs WebView vs ExoPlayer) — needs the
  new secret-free session instrumentation captured from logcat on device.
- Whether the 6s startup watchdog fires spuriously on slow 5G/CDN responses.
- Memory/ANR behaviour of up to 3 hidden WebViews + ExoPlayer on a low-RAM
  device (code has cleanup/timeouts; no profiler evidence here).
- ExoPlayer Media3 defaults vs the configured buffer values under real network
  conditions; docs review completed in the implementation report, empirical
  tuning deliberately not applied without measurements.

---

## 4. Missing evidence summary

| Area | Missing evidence | How to collect |
|---|---|---|
| Audio switch EN↔HI | Native `onAudioTracks` timing, confirmation, failure on missing track | Session instrumentation + `adb logcat -s ReactNativeJS` on device |
| HLS demuxed audio | Manifest rendition switch & track list update | Play a known multi-audio HLS on device |
| Subtitles | Live Wyzie response with sealed key; VDRK VTT rendering in ExoPlayer | Device playback with component and native render modes |
| Subtitle search failure | Challenge/redirect behaviour on real network | Device/network logs (URLs redacted) |
| Startup latency | Per-stage timings, rebuffer/error counts | New playback telemetry summary log on device |
| Performance tuning | Before/after first-frame and rebuffer numbers | Device measurements with telemetry; only tune if evidence shows a win |

Baseline automated gate (Phase 0): 8 playback-related suites, 134/134 tests
pass; `tsc --noEmit` clean. Full-suite baseline is re-run in the implementation
report.
