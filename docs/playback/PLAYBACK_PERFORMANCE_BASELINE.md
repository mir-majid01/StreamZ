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
| Full Jest | 68 suites / 1,103 tests | **71 suites / 1,166 tests, all pass** (Phase 3 gate; the Phase 1 + Phase 2 tree now stands at 72 suites / 1,229 tests) |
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

---

## 6. APK size optimization (Phase 2 audit)

### 6.1 Configuration audit

| Configuration | Before | After |
|---|---|---|
| `android-ci.yml` | `armeabi-v7a,arm64-v8a` | `arm64-v8a` |
| `build.yml` | `armeabi-v7a,arm64-v8a` | `arm64-v8a` |
| `gradle.properties` | `armeabi-v7a,arm64-v8a,x86,x86_64` | `arm64-v8a` |

All three release-build configuration points now target `arm64-v8a` only.

### 6.2 Expected size impact

Each extra ABI duplicates all native libraries. `libwebrtc.so` alone is
~15–20 MB per ABI. Dropping `armeabi-v7a` (and `x86`/`x86_64` from local
builds) is expected to reduce the release APK by roughly 40 MB, from ~85 MB
to ~45–50 MB.

### 6.3 Compatibility loss

32-bit-only devices (roughly pre-2017 phones) can no longer install the
release APK. All 64-bit devices are unaffected. Emulator x86_64 testing
requires a `-PreactNativeArchitectures=x86_64` Gradle override.

### 6.4 Not evaluated

- `expo.useLegacyPackaging=true` would compress `.so` files inside the APK
  for another ~8–12 MB download savings at the cost of slower install. No
  before/after measurement was taken, so it was deliberately left at `false`.
- No APK build was performed in this environment (no `node_modules`, no
  Android SDK). Actual APK size and installed size are not measured.
- No ABI inspection of a built artifact was performed.

## 7. HLS manifest classification — measured (Phase 2)

Measured against a real local HTTP server (`node:http`) driving the real
`fetchHlsMasterInfo` path. The jest-expo environment replaces `global.fetch`
with a stub that never opens a socket, so the harness substituted a
socket-backed transport; the classification logic under test is unchanged.
These are loopback numbers — they characterise request counts, parallelism and
cache behaviour, **not** real-world CDN latency.

### 7.1 Child requests per classification probe

| Variants | Master requests | Child requests | Latency (0 ms server delay) |
|---|---|---|---|
| 1 | 1 | 1 | 58 ms |
| 3 | 1 | 3 | 31 ms |
| 5 | 1 | 5 | 29 ms |
| 8 | 1 | 8 | 32 ms |
| 12 | 1 | 12 | 40 ms |
| 20 | 1 | 20 | 65 ms |

Child requests scale 1:1 with the variant count. This is the cost of
*not* assuming `variants[0]` represents the manifest: every variant's child
playlist is fetched and all must agree.

### 7.2 Children are fetched in parallel

5 variants, 120 ms artificial delay per child:

- measured **141 ms**
- a sequential implementation would take ≈ **600 ms**
- speedup **4.26×**

Latency stays close to a single child's delay as the variant count grows
(5 variants: 25 ms → 47 ms, 75 ms → 95 ms, 150 ms → 172 ms), confirming the
fan-out is concurrent rather than additive.

### 7.3 Timeout behaviour

One child hung for 10 s with `timeoutMs = 400`:

- measured **439 ms**, classification `UNKNOWN`

The result is bounded by the timeout, not by the hung child, and a failed
child never promotes the stream to `VOD`.

### 7.4 Cache hit rate and request sharing

5-variant manifest, then 5 repeated probes:

- cold call: 5 child + 1 master request, 56 ms
- 5 warm calls: **0** new requests, median **2 ms** → 100 % cache hit rate
- 4 concurrent probes: **0** new requests (in-flight request sharing)
- pinned-variant refinement after a probe: **0** new requests, **1 ms**

### 7.5 Default probe path (detail screen, dub probing, downloads)

- **0** child requests, 1 master request, 6 ms

These callers never needed the classification, so they no longer download a
child playlist at all.

### 7.6 Not measured

- Real-world CDN latency (no network access to a live provider here).
- Device-level startup impact; the extra child requests happen off the
  critical render path but have not been timed on hardware.
- The native player's own manifest fetches are **not** deduplicated by this
  cache — ExoPlayer/AVFoundation fetch their own child and segment playlists.
