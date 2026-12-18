# Playback Performance Baseline & Instrumentation — Phase 3

Branch: `fix/restoration-phase-2`  
Audit baseline: `0f11507`  
Date: 2026-12-18

## 1. What exists now (instrumentation contract)

`src/utils/playbackTelemetry.ts` is a dependency-free, secret-free timing recorder.
A session is started per playback target (`PlayerScreen` effect on
`item.id`/`type`/`season`/`episode`) and ended on target change/unmount. The session
id is `pb_<base36 time>_<random>`; each mark logs once with milliseconds relative to
session start. Nothing in this module accepts URLs, headers, or keys; error text
is stripped of URL/credential shapes as a second line of defence.

| Mark | Emitted from | Meaning |
|---|---|---|
| `screen_mount` | `PlayerScreen` session effect | Player screen mounted / target began |
| `config_ready` | `PlayerScreen` effect on `gateAuthorized` | Session config gate passed |
| `listing_start` | resolver before list/cache lookup | Source listing began |
| `listing_done` | resolver after listing/cache | Listing returned |
| `first_candidate` | resolver after ranking when non-empty | First candidate available |
| `ranking_done` | resolver after `rankSources` | Ranking complete |
| `resolution_start` | resolver before candidate loop | Candidate resolution started |
| `probe_done` | resolver after first `probeStreamUrl` | First probe answered |
| `resolution_done` | `finish` when a source is chosen | Source ready to hand to player |
| `player_mount` | `PlayerCore` mount effect | Native player component mounted |
| `manifest` | `PlayerCore` HLS effect when `info.ok` | Master playlist fetched/parsed |
| `native_load_start` | `<Video onLoadStart>` | Native player began loading |
| `native_load` | `<Video onLoad>` | Native player reported a load |
| `ready` | `<Video onReadyForDisplay>` | Native player ready |
| `first_frame` | `<Video onReadyForDisplay>` | First frame available (same Android callback as ready) |
| `first_progress` | first `onProgress` with `currentTime > 0` | Playback is advancing; closest JS-observable proxy for first segment progress |
| `ended` | session end | Target change/unmount summary |

Counters in every summary line: `failovers` (`handlePlaybackFailed`,
`onAudioLanguageMismatch`), `rebuffers` / `rebuffer_ms` (mid-playback
`onBuffer(true/false)` only after `first_progress`; startup buffering is not a
rebuffer), `errors` / `last_error` (`recordPlaybackError` from native `onError`
and resolver catch; final `errorCodes` keep the last five sanitized codes).

Summary format:

```
[playback] id=pb_… stage=playing total_ms=… config=… listing=… first_candidate=…
ranking=… resolution=… probe=… player_mount=… manifest=… native_load=…
ready=… first_frame=… first_progress=… failovers=… rebuffers=…
rebuffer_ms=… errors=… [last_error=…] [ended=…]
```

Missing marks print `-`; the formatter never invents a zero for an unobserved
stage. Unusable/unknown inputs become `unknown`, and URL/token-shaped values are
replaced before logging.

### Limitations of the instrumentation

- Android RNV surfaces `onReadyForDisplay` at ExoPlayer `STATE_READY`, not a
  distinct decoded-frame callback, so `ready` and `first_frame` share a timestamp
  on Android. `first_progress` is the observable playback-advance marker; there is
  no separate per-segment event exposed to JS.
- Gaps between `screen_mount` and `listing_start` include any bounded IMDb wait
  and scheduling, so the IMDb contribution can be inferred from that gap, not from
  a dedicated mark.
- `native_load` uses RNV's `onLoad`; `playing` state in the summary is only reached
  after `first_progress`.

## 2. Automated measurements (run in the verification mirror)

| Check | Before Phase 3 (2.3.28 gate) | After Phase 3 changes |
|---|---|---|
| Full Jest | 68 suites / 1,103 tests | **71 suites / 1,166 tests, all pass** |
| Playback-focused selection | 8 suites / 134 tests (audit baseline, different selection) | **9 suites / 147 tests, all pass** |
| `tsc --noEmit` | clean | **clean** |
| Telemetry tests | none (no instrumentation) | **17 tests** in `playback-phase3.test.ts` (deterministic fake clock) |
| Audio tests | 18 (`audio-tracks`) | 18 + **28** (`audio-phase3`) |
| Subtitle Phase 3 tests | none | **18** (`subtitles-phase3`) |

Selected deterministic timing checks from `__tests__/playback-phase3.test.ts`
(fake clock advances 10 ms per call, so these verify formatting/spans, not device
performance): listing span formats as `listing=10`, ranking span `ranking=20`, and
`total_ms`/missing fields render correctly. They are not device latency numbers.

## 3. Structural before/after (evidence from code and tests)

| Item | Before | After |
|---|---|---|
| IMDb enrichment before listing | Resolver ran immediately with `imdbIdForListingRef.current === null`; late IMDb answer never re-ran listing | Resolver awaits `imdbReadyPromiseRef` before first `listSources`; bounded by existing `IMDB_LOOKUP_BUDGET_MS = 2_500`; resolver effect deps still exclude `imdbId`/`imdbSettled` so a late answer cannot cancel listing |
| `probeStreamUrl` partial 206 manifest with no complete child URI | returned `ok` | returns `uncertain` |
| `probeStreamUrl` HLS body not starting `#EXTM3U` | returned `ok` | returns `dead` |
| `probeStreamUrl` child 403/404/5xx | 403/405/416 returned `ok` (403/405) | 403/404/5xx `dead`; 416 `uncertain` |
| `probeStreamUrl` child HTML/JSON error page | accepted | `dead` |
| `probeStreamUrl` 204 or JSON/HTML 200 (non-HLS) | `ok` for 204/JSON | `dead` |
| Lifecycle observability | none (no session id or stage timestamps) | 17 marks + failover/rebuffer/error counters in `[playback]` lines |
| Subtitle search state observability | only a boolean loading / one error string | `status` (`idle/searching/ready/empty/error`), provider warning, cue downloading/loading, cue error distinct from search error |

## 4. Buffer and cache configuration (not changed)

`toAndroidBufferConfig` in `src/components/player/PlayerCore.tsx` remains:

- `minBufferMs` = recommended forward buffer (seconds → ms), `maxBufferMs` = max(2×min, 50 000)
- `bufferForPlaybackMs: 1200`
- `bufferForPlaybackAfterRebufferMs: 2500`
- `cacheSizeMB: 200`

Reference note from common ExoPlayer/Media3 `DefaultLoadControl` documentation:
the stock defaults are higher (commonly `bufferForPlaybackMs = 2500`,
`bufferForPlaybackAfterRebufferMs = 5000`, with a large `minBufferMs`). The app's
lower 1200/2500 values favour faster initial playback at the cost of less cushion;
whether that trade-off is correct on the target Infinix device cannot be decided
from source alone. **No constants were changed without device measurements.**

WebView scraper caps (16s per server in Smart Play, up to 3 concurrent, hidden
WebViews not interactive, timers/cleanup present) and the resolver's concurrency
(`CANDIDATE_CONCURRENCY = 4`, listing budget 12s, first-contact budget, one patient
retry, 6s startup watchdog) also remain unchanged.

**Known residual opportunity (not changed):** `probeStreamUrl` (resolution probe),
`probeLanguageDubs` (background discovery) and `PlayerCore`'s
`fetchHlsMasterInfo` can still fetch the same master playlist more than once per
source on a slow CDN. Reusing one fetched manifest safely needs an explicit
request-key/cache-lifetime design; it was left out of this change to avoid
architecture churn without measurements proving it dominates startup.

## 5. Device measurement procedure (pending)

On a build containing these changes, capture with:

```
adb logcat -s ReactNativeJS | grep '\[playback\]'
```

Run (1) movie cold start on Wi-Fi, (2) same movie on mobile data, (3) TV episode
switch, (4) EN↔HI manual audio switch, (5) explicit Hindi dub switch, (6) one
known-dead dub pick. Record per-session: `config`, `listing`, `ranking`,
`resolution`, `probe`, `player_mount→manifest`, `manifest→native_load`,
`native_load→ready`, `ready→first_progress`, `total_ms`, `failovers`, `rebuffers`,
`errors`.

**Status: no device measurement was taken for the new code.** `adb -s
emulator-5554` is connected, but only release 2.3.28 is installed and the changed
tree has not been built/installed as an APK in this environment. Therefore no
before/after device latency or rebuffer numbers are claimed in this document.
