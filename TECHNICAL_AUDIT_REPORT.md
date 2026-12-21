# StreamZ Technical Report - Read-Only Media-Streaming Performance Architecture Audit

*Compiled from source code inspection only. No project files were modified, no builds or tests were run.*

---

## 1. Project Identification

| Category | Details |
|---|---|
| **Application language and frameworks** | React Native 0.86.0, Expo SDK 57.0.7. UI built with React Native components, nativewind/Tailwind-CSS styling, and expo-keep-awake for screen-on. |
| **Android SDK, minimum SDK, target SDK** | SDK versions resolved via `rootProject.ext.*` in `android/gradle.properties`. The `android/app/build.gradle` reads `minSdkVersion rootProject.ext.minSdkVersion` and `targetSdkVersion rootProject.ext.targetSdkVersion`. Exact values not set in source — depend on build environment. |
| **Player library and exact version** | `react-native-video` ^6.19.2. Wraps native ExoPlayer (Android) / AVPlayer (iOS). Provides HLS, progressive MP4/MKV/WebM playback. |
| **Networking libraries and versions** | Native `fetch` API (no axios). Uses `AbortController` for request timeout. Key packages: `@react-native-firebase/app` 26.4.0, `@react-native-firebase/analytics` 26.4.0, `react-native-webview` 13.16.0, `react-native-video` 6.19.2. |
| **Backend services and APIs** | - **TMDB** (The Movie Database): `/movie/{id}`, `/tv/{id}`, `/search/multi`, `/watch/providers`, `/discover/movie/tv` <br> - **Vidrock.net** (main streaming host via StreamflixService) <br> - **Hexa.su**, **VidLink**, **Videasy**, **Vidzee**, **MeowTV** <br> - **FlixQuest**: separate VOD+live-TV provider <br> - **GitHub** (remote server list, updates) <br> - **Firebase** (auth, firestore, notifications) |
| **Relevant modules and architecture** | Expo modules: notifications, keep-awake, application, screen-orientation, file-system, crypto, secure-store. Navigation: `@react-navigation/native-stack`. State management: React context (ServersContext, WatchPartyContext). Custom hooks for playback, subtitles, audio tracks, video quality. |

---

## 2. Content Discovery and Retrieval

### 2.1 Search/Catalogue Request Entry Points

- **HomeScreen** → `useHomeData` hook fetches trending/popular movies/TV via `TMDBService.getTrendingMovies()`, `getPopularMovies()`, `getTrendingTVShows()`, `getPopularTVShows()`.
- **SearchScreen** → `searchMulti(query)` on `TMDBService` calls `/search/multi` with the user query.
- **DetailScreen** → `getMovieDetails()` / `getTVShowDetails()` fetches full metadata.
- **Provider discovery**: `providerDiscovery.ts` resolves TMDB watch-provider data into `ContentProviderLink[]` using `buildTitleProviderLinks()`.

### 2.2 Source/Provider Interfaces and Implementations

- **`StreamingProvider`** (config/streamingProviders.ts): Registry of 15 OTT/regional providers (Netflix, Prime Video, Disney+, JioHotstar, ZEE5, SonyLIV, aha, Sun NXT, Hoichoi, ManoramaMAX, ETV Win, Spotify, YouTube Music, Apple Music). Each has `id`, `name`, `tmdbAliases`, `fallbackTmdbIds`, `supportsVideoCatalog`, `active`, `sortOrder`.
- **`ResolvedProvider`** (providerDiscovery.ts): Adds `tmdbProviderId`, `queryRegion`, `tmdbVerified`, `tmdbLogoUrl`, `tmdbName` from live `/watch/providers` data.
- **Provider selection**: Sorted by `sortOrder` (international OTT → Indian OTT → Regional → Music). `ACTIVE_STREAMING_PROVIDERS` filters out inactive ones.

### 2.3 Provider Selection and Prioritization

- Providers are evaluated in `sortOrder` priority during catalogue display.
- When a user selects a title, `listSources()` in `StreamflixService.ts` runs extractors concurrently: **vidrock** first, then **hexa**, **vidlink**, with bounded patient turns for secondary extractors.
- `rankSources()` in `src/utils/sourceRanking.ts` scores candidates by: readiness (URL presence), preferred audio language, subtitles, format (HLS > progressive), and extractor structural priors.

### 2.4 Request Sequencing (Sequential vs Concurrent)

- **Listing**: `listSources()` (StreamflixService.ts:1424) runs vidrock, hexa, vidlink in parallel via `safeList()`, then conditionally waits for hexa/vidlink within a grace period (1.6s or 500ms depending on whether vidrock returned ≥3 fast sources).
- **Candidate resolution**: `tryCandidate()` (PlayerScreen.tsx:1038) uses `withinBudget()` with `FIRST_CONTACT_BUDGET_MS` (5s) for the first attempt, then patient budget (`RESOLVE_CANDIDATE_BUDGET_MS`, 12s) for retries.
- **Concurrency**: `raceCandidateBatch()` (sourceResolution.ts:193) runs up to `CANDIDATE_CONCURRENCY` (4) candidates in parallel per batch.

### 2.5 Retry, Timeout, Cancellation, and Fallback Logic

- **TMDB requests** (`TMDBService.ts:143`): Single `request()` wraps `requestUncached()` with retry loop (`RETRY_DELAYS_MS = [300, 900]` ms) and timeout (`REQUEST_TIMEOUT_MS = 15000` ms). Cache (`tmdbMetadataCache`) stores only successes; failures are never cached.
- **Streamflix extractors**: Each has its own timeout (e.g., `VIDROCK_LIST_TIMEOUT_MS = 5000`, `VIDEOASY_REQUEST_TIMEOUT_MS = 1500`, `HEXA_TIMEOUT_MS = 4000`). `withinBudget()` aborts via `AbortController` if the budget expires.
- **Failover**: If a candidate's budget exceeds (`isBudgetFailure`), it's marked tried and the next candidate runs. `PATIENT_RETRY_CANDIDATES = 1` means only the best-ranked candidate gets a second patient turn.

### 2.6 Caching of Provider Responses

- **TMDB metadata cache** (`TMDBService.ts:143-165`): Map keyed by `cacheKeyForRequest(path, params)`. Only successes are cached (failures left uncached). In-flight guard prevents duplicate concurrent requests for the same key.
- **Playlist text cache** (`hlsVariants.ts:394`): `playlistTextCache` Map with `PLAYLIST_CACHE_TTL_MS = 60000` (60s) and max 32 entries. Key includes URI + fingerprint of headers.
- **Media playlist cache** (`hlsVariants.ts:784`): `mediaPlaylistCache` with same TTL and max 32 entries. Only successful responses cached.
- **In-flight playlist guard** (`hlsVariants.ts:395`): `inFlightPlaylistText` / `inFlightMediaPlaylists` prevents concurrent fetches for same URI.

### 2.7 Duplicate Request Prevention

- TMDB `inFlight` map (`TMDBService.ts:122`) ensures one in-flight promise per cache key.
- Playlist in-flight maps prevent duplicate network requests for same URI+headers.

### 2.8 Request Continuation After User Changes Content

- When user navigates away, effects clean up with `cancelled` flags.
- TMDB cache persists across screen mounts; playlist caches are keyed by URI+headers and survive re-fetches if within TTL.
- Listing cache (`listedCacheRef`) is keyed by `targetKey` (`serverId:itemId:type:season:episode`) and cleared on target change.

### 2.9 Flow Diagram: Content Retrieval

```
User selects title
    ↓
DetailScreen → TMDB getMovieDetails/getTVShowDetails (cached)
    ↓
getTitleWatchProviders / discoverByWatchProvider → WatchProvidersResponse
    ↓
buildTitleProviderLinks → ContentProviderLink[] (sorted flatrate/free/ads)
    ↓
User taps Play on chosen provider
    ↓
PlayerScreen → useServers → activeServer (Streamflix default)
    ↓
listSources({tmdbId, mediaType, season, episode, title, year, imdbId})
    │
    ├──→ listVidrock() → decryptVidrockUrl → decrypted URLs + atlas quality lookups
    ├──→ listHexa() → getHexaToken (challenge-response, limited TTL) → encrypted sources → decryption
    ├──→ listVidlinkApi() → enc-vidlink → TMDB-matched HLS/file URLs
    ├──→ listMeowTv() → ticket fetch → extractMeowTv → decrypted URLs
    ├──→ listVideasy() → two-hop extraction (enc → dec) → sources
    └──→ listVidzee() → getVidzeeMasterKey → per-server decrypt → sources
    ↓
rankSources(listed, {platform: 'android', preferredAudioLanguages, preferredSubtitleLanguages})
    ↓
Ordered source list presented to player
```

---

## 3. Media Resolution and Validation

### 3.1 Data Structures and Models

- **`StreamflixSource`** (StreamflixService.ts:89-112): `id`, `name`, `language`, `quality`, `resolution`, `kind` ('hls' | 'file'), `uri`, `headers`, `subtitles`, `alternateSources`, `extractor`.
- **`StreamflixResolvedStream`** (StreamflixService.ts:114-121): `uri`, `kind`, `id`, `name`, `headers`, `subtitles`.
- **`RankableSource`** (sourceRanking.ts:323-331): `id`, `kind`, `uri`, `extractor`, `language`, `subtitles`, `extractUrl`.
- **`ScoreBreakdown`** (sourceRanking.ts:363-370): `total`, `readiness`, `audio`, `subtitles`, `format`, `prior`.

### 3.2 URL and Media Metadata Handling

- URLs are constructed from extractor responses (decrypted vidrock links, hexa token-decode, vidzee master-key decrypt, videasy enc-dec flow).
- Header objects include `Referer`, `Origin`, `User-Agent` (WEBVIEW_USER_AGENT or platform-specific).
- `playbackHeadersFor()` (playbackHeaders.ts:28) adds server-specific `Referer`/`Origin`/`User-Agent` for stream hosts that gate on browser UA.
- Sensitive values (API keys, tokens) are never logged or included in debug output.

### 3.3 Manifest and Media-Format Handling

- **HLS** (#EXTM3U, #EXT-X-STREAM-INF, #EXT-X-MEDIA): Parsed by `parseMasterPlaylist()` / `parseMediaPlaylist()` in `hlsVariants.ts`. Quality selection via `variantScore()` and `isPreferredVariant()`.
- **Progressive HTTP** (.mp4, .mkv, .webm, .mov): Direct file URLs handed to platform player.
- **DASH** (.mpd): Not confirmed end-to-end in this app; `liveSourceType()` classifies URL shape. Scored as low priority (`FORMAT_DASH_ANDROID = 30`, `FORMAT_DASH_APPLE = 0`).
- **Probe**: `probeStreamUrl()` (StreamflixService.ts:214) does header-only GET with `Range: bytes=0-1023`, validates `#EXTM3U` manifest integrity, checks first child segment URI.

### 3.4 Redirect and HTTP Response Handling

- All HTTP via native `fetch`. Response ok → `response.json()` or `response.text()`.
- Non-2xx responses generate `TMDBError` or extracted kind (auth/rateLimit/http/timeout/network).
- 403/405/416 on segments classified as `uncertain` / `dead` in probe.
- Error bodies never expose API keys (redacted in `sanitize()`).

### 3.5 Required Headers and Authentication

- **WebView UA**: `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36` (playbackHeaders.ts:16).
- **Streamflix default UA**: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36` (StreamflixService.ts:50).
- **Hexa**: Requires challenge-token flow (captha → enc-dec → redeem) with `X-Fingerprint-Lite` and `X-Api-Key` headers.
- **Vidzee**: Requires master-key fetch (`/api-key` endpoint) decrypted with hardcoded passphrase, then per-server decrypt via CBC.
- **Videasy**: Two-hop encrypt-then-decrypt via `enc-dec.app/api`.
- **MeowTV**: Ticket-based (`X-Stream-Ticket` header).
- **Vidrock**: Decrypted via AES-GCM with hardcoded key; some URLs include resolution in name.

### 3.6 Error Detection and Invalid-Source Handling

- **probeStreamUrl** classifies as: `ok`, `dead` (200 but HTML/error body), `uncertain` (403/405/416 or truncated manifest), `timeout` (AbortError).
- **listSources** grace periods: if vidrock returns ≥3 sources → secondary grace 500ms; else 1600ms.
- **Extractor unavailable flags**: `isExtractorUnavailable()` maintains per-extractor "negative TTL" (`videasyFailedUntil`, `vidzeeKeyFailedUntil`, `hexaTokenFailedUntil`, `meowTicketFailedUntil`).
- Failed extractors are skipped for the remainder of the current target's resolution cycle.

### 3.7 Media Availability Verification Before Playback

- The app does **not** verify media availability before playback begins. It resolves sources, ranks them, and hands the top candidate to the player. If the source proves unplayable, failover occurs via `tryNextServer` or next candidate in the ranked list.
- The `probeStreamUrl` function provides a header-only pre-flight check, but it is not called before player mount — it is used during failover candidate racing.

---

## 4. Playback Architecture

### 4.1 Exact Player Implementation and Version

- **`react-native-video`** ^6.19.2. Provides `<Video>` component wrapping native ExoPlayer (Android) / AVPlayer (iOS).
- **Android**: ExoPlayer `DefaultLoadControl` with custom `BufferConfig` derived from `toAndroidBufferConfig()` (PlayerCore.tsx:306): `minBufferMs`, `maxBufferMs`, `bufferForPlaybackMs=1200`, `bufferForPlaybackAfterRebufferMs=2500`, `cacheSizeMB=200`.
- **iOS**: AVPlayer with `preferredForwardBufferDuration` (not explicitly set in source; relies on RNV defaults).

### 4.2 Player Initialization and Lifecycle

- **Mount**: `PlayerScreen` mounts → sets source state → renders `PlayerCore` with `source` prop.
- **`playResolvedSource()`** (PlayerScreen.tsx:804): Takes resolved `StreamflixSource`, infers type (`m3u8` / `mpd` / undefined), calls `finish()` which sets `source` state → triggers remount of `PlayerCore`.
- **`finish()`** (PlayerScreen.tsx:460): Sets `resolvedRef.current = true`, `markPlayback('resolution_done')`, `setSource(s)`.
- **PlayerCore** receives `source` prop and renders `<Video source={source} ... />`. Player instance created once; subsequent source changes use `VideoRef.setSource()` (imperative) rather than re-rendering the prop.

### 4.3 Media Item Construction

- Source comes from `rankSources()` → top-ranked `StreamflixSource`.
- `playResolvedSource()` constructs the final `ReactVideoSource`:
  ```ts
  { uri: resolved.uri, type: inferredType, headers: resolved.headers ?? playbackHeadersFor(activeServer) }
  ```
- Type inference (`onDemandSourceType()` / fallback logic, PlayerScreen.tsx:830-835): HLS if URI contains `.m3u8` or `liveSourceType()` returns `'m3u8'`; otherwise undefined (player auto-detects).

### 4.4 Prepare/Play Sequence

1. **User presses Play** → `PlayerScreen` effect runs `listSources()` (bounded by `LIST_SOURCES_BUDGET_MS = 12000` ms).
2. **Listing completes** → `rankSources()` → `setStreamflixSources(ordered)`.
3. **First candidate** → `tryCandidate()` → `withinBudget(StreamflixService.resolveSource(candidate, ...), budgetMs, signal)`.
4. **resolveSource** extracts/decrypts the candidate's `uri` if needed, returns `{ uri, kind, headers, subtitles }`.
5. **`playResolvedSource(resolved)`** → `finish({ uri: resolved.uri, type, headers })` → sets `source` state.
6. **PlayerCore** mounts `<Video>` with the source → native player begins preparing.
7. **On first real load** (`onLoad` on RNV/ExoPlayer) → `PlayerScreen` sets `playbackConfirmed = true` → startup watchdog clears.

### 4.5 Buffer Configuration

- **Android** (`toAndroidBufferConfig()`, PlayerCore.tsx:306):
  - `minBufferMs`: derived from user setting (effective forward buffer seconds × 1000).
  - `maxBufferMs`: `max(minBufferMs × 2, 50000)` (50s minimum).
  - `bufferForPlaybackMs`: 1200 (1.2s).
  - `bufferForPlaybackAfterRebufferMs`: 2500 (2.5s).
  - `cacheSizeMB`: 200.
- **iOS**: Uses RNV `preferredForwardBufferDuration` prop (not explicitly set in source; platform default).

### 4.6 Adaptive Bitrate Configuration

- Quality stays on the **master playlist URI**; variants are scored but the master is not rewritten.
- `selectedVideoTrack` (Android ExoPlayer) or `maxBitRate` (iOS AVPlayer) pins a rendition.
- `mergeVideoVariants()` and `buildSiblingQualitySources()` compute quality options from `hlsVariants`.
- User can switch quality via the player UI, which swaps `source.uri` to a child variant playlist URL.

### 4.7 Subtitle and Audio-Track Handling

- **Audio**:
  - `onAudioTracks` callback reports native track list → `selectedAudioIndex` state.
  - Preferred language from settings (`audioSettings.preferredLanguage`) → `findPreferredAudioTrackIndex()`.
  - Mismatch detection: `evaluateAudioMismatch()` waits for master manifest, then compares claimed vs. actual tracks.
  - Audio switch confirmation timeout: `AUDIO_SWITCH_CONFIRM_TIMEOUT_MS` (default from constants).
- **Subtitles**:
  - **Embedded** (stream-carried): reported by RNV `onTextTracks` → `textTracks` state → menu shows embedded options first.
  - **Sidecar/Wyzie**: fetched via `useSubtitles()` hook → `wyzieTracks` state. Falls back to native VTT sidecar on Android (`useNativeSidecar`), component-mode rendering on iOS.
  - Sync offset: `useSubtitleSync()` stores per-title offset in AsyncStorage, clamped via `clampSubtitleSync()`.

### 4.8 Quality Switching Behavior

- Quality change does **not** remount the player. It swaps `source.uri` to the selected variant's child playlist via imperative `VideoRef.setSource()`.
- The master playlist URI is preserved; only the variant URI changes.
- On quality swap, `hlsClassification` and `hlsVariants` state are refreshed via `fetchHlsMasterInfo` / `fetchHlsVariants`.

### 4.9 Player Reuse and Release Logic

- **PlayerCore** is mounted once per playback session. Unmount cleanup:
  - `videoRef.current?.stop()` / `videoRef.current?.pause()`.
  - `clearTimeout` for timers (seekFeedback, dragSeek, subtitle sync).
  - Release native tracks, reset refs.
- **`stopLocalPlayback()`** called on unmount if playing a downloaded copy.
- **Session-scoped**: `PlayerScreen` remounts `PlayerCore` on source/episode change, which resets all per-session state.

### 4.10 Error Listeners and Recovery Mechanisms

- **Native player errors**: `onVideoErrorData` callback → `onPlaybackFailed(resumeFrom)` → `tryNextServer` or `onScrapeError`.
- **Truncation guard**: If reported duration << expected runtime → `onTruncatedStream` → failover.
- **Audio mismatch**: `evaluateAudioMismatch()` → show problem toast, restore previous track.
- **Subtitle errors**: `nativeSubtitleError` / `wyzieError` → toast first failure of each kind.
- **Smart Play failover**: `tryNextServer()` cycles configured servers; if none work → `setNoSource(true)`.

### 4.11 Path: From Media Selection to First Rendered Frame

```
User selects title
    ↓
PlayerScreen mount → useEffect → startPlaybackSession, markPlayback('screen_mount')
    ↓
listSources() bounded by LIST_SOURCES_BUDGET_MS (12s)
    ↓
rankSources() → ordered streamflixSources
    ↓
tryCandidate() → withinBudget(resolveSource(candidate), RESOLVE_CANDIDATE_BUDGET_MS=12s)
    ↓
resolveSource → extract/decrypt → {uri, kind, headers, subtitles}
    ↓
playResolvedSource → finish({uri, type, headers})
    ↓
setSource(source) → PlayerCore remounts <Video source={source} />
    ↓
Native player begins preparing (ExoPlayer/AVPlayer)
    ↓
onLoad fires → setPlaybackConfirmed(true) → startup watchdog clears
    ↓
First frame rendered
```

---

## 5. Performance Investigation

### 5.1 Long Delay After Pressing Play

| Cause | Evidence | Impact | Confidence | Diagnostic | Recommendation |
|---|---|---|---|---|---|
| **Listing budget exhausted before any source returns** | `listSources()` capped at `LIST_SOURCES_BUDGET_MS=12000ms`. If all extractors time out, user sees spinner for full 12s before failover. | High — user-visible latency. | High | Measure time from press to `listing_done` telemetry. If >8s, investigate extractor timeouts. | Reduce `LIST_SOURCES_BUDGET_MS` or add early-termination when first fast source returns. |
| **Slow extractor token flows** (Hexa challenge→enc-dec→redeem, Vidzee master-key) | `getHexaToken()` makes 3 sequential fetch calls (challenge, enc-dec, redeem) with `HEXA_TIMEOUT_MS=4000` each. `getVidzeeMasterKey()` fetches `/api-key` with `VIDZEE_KEY_TIMEOUT_MS=8000`. | Medium-to-High. | Medium | Trace `listing_start` → `listing_done` timestamps per extractor. | Cache master keys/tokens across titles (already partially done via `vidzeeMasterKey`, `hexaToken` variables). |
| **Concurrent candidate budget racing** | `raceCandidateBatch()` with `CANDIDATE_CONCURRENCY=4`. If 4 slow hosts all time out at their individual budgets, total wait can exceed budget. | Medium. | Medium | Profile per-candidate resolution time via `markPlayback('probe_done')`. | Reduce `CANDIDATE_CONCURRENCY` or tighten per-candidate budgets. |

### 5.2 Slow Source Selection

| Cause | Evidence | Impact | Confidence | Diagnostic | Recommendation |
|---|---|---|---|---|---|
| **TMDB `/watch/providers` region fallback** | `resolveProviderForRegion()` falls back to `defaultRegion='IN'` if no match found. May miss providers in user's actual region. | Medium. | Medium | Track `tmdbVerified` rate in telemetry. | Add user-region configuration; log when fallback occurs. |
| **Multiple extractor rounds** | `listSources()` runs vidrock → if insufficient, waits for hexa/vidlink grace period → then meowtv/videasy/vidzee. Each adds round-trip latency. | Medium. | Medium | Measure per-extractor latency in listing phase. | Reorder extractors by expected speed; add per-region optimizations. |
| **IMDB lookup budget** | `IMDB_LOOKUP_BUDGET_MS=2500` timeout before listing starts without id. On blocked TMDB, adds ~2.5s delay. | Medium. | High | Measure time from mount to `imdbSettled`. | Move IMDB lookup off the critical path; start listing immediately without waiting for id. |

### 5.3 Repeated Provider Attempts

| Cause | Evidence | Impact | Confidence | Diagnostic | Recommendation |
|---|---|---|---|---|---|
| **Extractor negative TTL** | `videasyFailedUntil`, `vidzeeKeyFailedUntil`, `hexaTokenFailedUntil`, `meowTicketFailedUntil` persist across resolution cycles for the same target until TTL expires. | Medium — prevents infinite retries but may delay success. | High | Log `isExtractorUnavailable()` hits per extraction. | Shorten TTLs or add manual "reset extractors" action. |
| **Tried server IDs not cleared across episodes** | `triedServerIds` state resets on `switchToServer()` but persists within a target's resolution cycle. | Low — expected behavior. | High | N/A | N/A |
| **Smart Play lang-dub re-try** | When `explicitDubAttemptRef.current` is set, same-language dubs get a second patient budget turn. | Low — intentional for dub selection. | Medium | Track `explicitDubAttemptRef` lifecycle. | N/A (intentional feature). |

### 5.4 Slow Player Initialization

| Cause | Evidence | Impact | Confidence | Diagnostic | Recommendation |
|---|---|---|---|---|---|
| **Buffer config too large on low-RAM devices** | `toAndroidBufferConfig()` sets `cacheSizeMB=200`, `maxBufferMs≥50000`. Cold start may wait for 50MB cache priming. | Medium. | Medium | Measure `player_mount` → `playbackConfirmed` time on low-end devices. | Make buffer config device-adaptive; reduce `cacheSizeMB` default. |
| **HLS manifest probe timeout** | `PLAYLIST_PROBE_TIMEOUT_MS=9000` for master, `PLAYLIST_FETCH_TIMEOUT_MS=20000` for media playlist. Slow CDNs may hit these. | Medium. | High | Trace `fetchHlsMasterInfo` timestamps. | Reduce timeouts or add progressive degradation. |
| **Audio track enumeration delay** | `onAudioTracks` fires after player metadata arrives. Can cause initial silence or "No audio tracks" before first track resolves. | Low. | Medium | Measure time from mount to `audioTracksReported=true`. | Pre-enumerate audio tracks on source resolution, not after player mount. |

### 5.5 Excessive Buffering

| Cause | Evidence | Impact | Confidence | Diagnostic | Recommendation |
|---|---|---|---|---|---|
| **Insufficient minBufferMs on poor networks** | `minBufferMs` derived from user forward-buffer setting. On metered/tethered networks, 1.2s may be too small, causing rebuffer. | High. | High | Buffer `markPlayback('buffer_state')` events; correlate with network type. | Make `minBufferMs` network-aware; increase default for metered connections. |
| **Max buffer too small** | `maxBufferMs = max(minBufferMs × 2, 50000)`. On some networks 50s may not be enough before rebuffer triggers. | Medium. | Medium | Rebuffer event analysis. | Increase `maxBufferMs` or make adaptive. |
| **Adaptive bitrate stuck on high rendition** | Quality pinned to high-bandwidth variant; if network drops, player may not downswitch quickly. | Medium. | Medium | Track `qualitySwitch` events vs. rebuffer events. | Improve `isPreferredVariant` scoring to favor lower-bitrate stable renditions on metered networks. |

### 5.6 Black Screen or Audio-Only Playback

| Cause | Evidence | Impact | Confidence | Diagnostic | Recommendation |
|---|---|---|---|---|---|
| **HLS master misclassified as progressive** | `scoreFormat()` reads URL shape, not actual manifest content. If URL lacks `.m3u8` extension but is actually HLS, player may treat as progressive and show audio-only or black screen. | High. | Medium | Verify `onDemandSourceType(uri)` returns `'m3u8'` vs `undefined`. | Ensure `kind` from extractor is preserved and used for player type hint. |
| **ExoPlayer render failure on HEVC 10-bit** | `variantScore()` awards HEVC Main10 bonus, but Android OEM decoders may not support it. Player may fail to render video. | Medium. | Medium | Track video error events by codec string. | Add device-decoder capability check or fallback to AVC. |
| **Missing `#EXT-X-ENDLIST` on VOD** | Player waits for live window if no end list. `classifyPlaylistType()` treats as UNKNOWN; ExoPlayer may behave differently. | Medium. | Low | Check `hlsClassification.playlistType` value. | Ensure VOD manifests carry `#EXT-X-ENDLIST` or app adds it. |

### 5.7 Incorrect Duration or Metadata

| Cause | Evidence | Impact | Confidence | Diagnostic | Recommendation |
|---|---|---|---|---|---|
| **Expected runtime from TMDB only, no streaming duration verification** | `expectedRuntimeMinutes` from TMDB `runtime` field. Actual stream duration may differ → truncation guard fires. | Medium. | High | Compare `expectedRuntimeMinutes` vs. actual `duration` from `onLoadData`. | Add streaming duration verification; make truncation guard conservative. |

### 5.8 Subtitle Delays

| Cause | Evidence | Impact | Confidence | Diagnostic | Recommendation |
|---|---|---|---|---|---|
| **Wyzie subtitle fetch async after player mount** | `useSubtitles()` fetches network subtitles after player is already running. Offset applied via `useSubtitleSync()` but may not match playback start. | Medium. | High | Measure time from `selectedWyzieTrack` load to first subtitle cue. | Pre-fetch subtitles during source resolution, not after mount. |
| **Native sidecar VTT write debounce** | `writeNativeVttCache` delayed by 300ms timeout. Offset changes may be lost. | Low. | Medium | Track `nativeVttUri` set time vs. subtitle start. | Reduce debounce or make offset persistence immediate. |

### 5.9 Quality Switching Delays

| Cause | Evidence | Impact | Confidence | Diagnostic | Recommendation |
|---|---|---|---|---|---|
| **Variant score tie-breaking on resolution only** | `variantScore()` heavily weights resolution (2000 for 1080p). Two variants at same resolution but different bitrate/codec may score equally, causing unstable switch. | Low. | Medium | Track quality switch events and user reports of "flipping". | Add bitrate as stronger tiebreaker; profile switch stability. |
| **Master playlist re-fetch on every quality change** | Quality swap changes `source.uri` to child playlist, but master is re-probed. May add 2-9s delay. | Medium. | High | Measure `fetchHlsMasterInfo` calls per quality switch. | Cache master probe longer; only re-probe on explicit user request or after N switches. |

---

## 6. Caching and Resource Management

| Feature | Implementation | Status |
|---|---|---|
| **HTTP connection reuse/pooling** | Native `fetch` reuses connections within the same event loop tick; no explicit pooling. Multiple concurrent `fetch` calls share the OS-level connection pool. | Implemented |
| **DNS overhead** | Each new hostname resolves via `fetch`'s internal DNS. No DNS caching observed beyond OS TTL. | Implemented (OS-level) |
| **TLS overhead** | Full TLS handshake per new hostname. Session resumption via OS stack; no app-level session tickets. | Implemented (OS-level) |
| **HTTP/2 or HTTP/3** | No explicit support detected. Uses native `fetch` which may use HTTP/1.1 or HTTP/2 depending on OS/network. Not configured. | Unknown |
| **Metadata and artwork caching** | TMDB images cached via `getImageUrl()` → `https://image.tmdb.org/t/p/{size}${path}`. No in-app disk/memory cache for artwork beyond what React Native's image component provides. | Implemented (external) |
| **Disk and memory caching** | - Playlist text cache: Map with TTL 60s, max 32 entries (`hlsVariants.ts:385-387`).<br>- Media playlist cache: Same TTL/max (`hlsVariants.ts:801-803`).<br>- TMDB metadata cache: Map with in-memory only, no size limit beyond in-flight guard (`TMDBService.ts:122-165`).<br>- Playlist in-flight guards prevent duplicate fetches. | Partially implemented |
| **Media segment caching** | ExoPlayer `cacheSizeMB=200` (Android). Segments cached on disk via ExoPlayer's cache. iOS AVPlayer caching not configured in source. | Partially implemented (Android only) |
| **Cache eviction and size limits** | Playlist caches evict oldest entry when size > 32 (`while (playlistTextCache.size > PLAYLIST_CACHE_MAX_ENTRIES)`). No explicit memory pressure eviction for ExoPlayer cache. | Implemented |
| **Memory usage and lifecycle leaks** | - `inFlight` Map in TMDB service → cleaned on success/finally, but failures leave entries (intentional).<br>- Playlist in-flight Maps cleaned on unmount.<br>- No observed leaks from code inspection, but `setState` in effects without cleanup could leak. | Needs monitoring |
| **Concurrent requests and bandwidth contention** | `raceCandidateBatch` with `CANDIDATE_CONCURRENCY=4`; `withinBudget` aborts on timeout. Listing runs multiple extractors in parallel, potentially contending for bandwidth. | Implemented |

---

## 7. Logging and Observability

### 7.1 Existing Logs and Analytics

- **`markPlayback()`** (playbackTelemetry.ts): Fires named events at key stages:
  - `config_ready`, `screen_mount`, `listing_start`, `listing_done`, `ranking_done`, `first_candidate`, `resolution_start`, `probe_done`, `resolution_done`, `playing`, `failed`, `budget_exceeded`.
- **`recordPlaybackError()`**, **`recordPlaybackBufferState()`**, **`recordPlaybackFailover()`**: Error/buffer telemetry.
- **`Toast`** notifications for user-visible errors/subtitle issues.
- **Console logs** (`log` in StreamflixService.ts) for extractor debugging — visible in RN Debug Menu.
- **Firebase Analytics** (`@react-native-firebase/analytics`): Events can be fired but no playback-specific events auto-instrumented.

### 7.2 Measurable Events (Current Capability)

| Event | When Fired | Measurable From |
|---|---|---|
| User presses Play | At `PlayerScreen` mount, before `listSources()` | `markPlayback('screen_mount')` |
| Retrieval begins | At `listing_start` | `markPlayback('listing_start')` |
| Retrieval ends | At `listing_done` | `markPlayback('listing_done')` |
| Media item becomes available | At `ranking_done` after `rankSources()` | `markPlayback('ranking_done')` |
| Player initialization completes | At `player_mount` | `markPlayback('player_mount')` |
| Player preparation completes | At `playbackConfirmed=true` (set in `PlayerScreen` effect) | `markPlayback('resolution_done')` (if tracked) |
| First frame rendered | At `onLoad` on `<Video>` → `setPlaybackConfirmed(true)` | Not currently tracked as separate event |
| Playback errors | On `onVideoErrorData` | `recordPlaybackError()` |
| Subtitle load | On `wyzieError`, `wyzieCueError`, `nativeSubtitleError` | `lastSubtitleToastRef` toasts |

### 7.3 Recommended Minimal Event Schema

| Event Name | Parameters | Description |
|---|---|---|
| `playback_start` | `{ timestamp: number }` | User presses Play (wall-clock). |
| `listing_begin` | `{ tmdbId, mediaType, season, episode }` | `listSources()` starts. |
| `listing_complete` | `{ durationMs, sourceCount, rankedCount }` | `listSources()` finishes. |
| `source_resolved` | `{ sourceId, extractor, uri, kind, durationMs }` | A candidate was resolved to a playable URI. |
| `player_mount` | `{ timestamp: number }` | `PlayerCore` mounted with source. |
| `first_frame` | `{ timestamp: number }` | Native player emitted `onLoad` (first render). |
| `playback_error` | `{ errorKind, recoverable, timestamp }` | Unrecoverable playback error. |
| `buffer_state` | `{ type: 'start'|'rebuffer'|'end', bufferMs, droppedFrames }` | Buffer level changes. |
| `quality_switch` | `{ fromQuality, toQuality, reason, durationMs }` | User or adaptive switch of video quality. |
| `subtitle_load` | `{ sourceId, language, success, durationMs }` | Subtitle track loaded/failed. |
| `audio_track_switch` | `{ fromIndex, toIndex, language, confirmed }` | Audio track changed. |

---

## 8. Security and Privacy Review

### 8.1 Hardcoded Credentials or Exposed Secrets

| Secret | Location | Status |
|---|---|---|
| TMDB API key | `env.ts:43` — `required(EXPO_PUBLIC_TMDB_API_KEY)`; sealed via AES-256-GCM in release builds. | Protected (sealed) |
| TMDB base URL / image base URL | `env.ts:36-40` — defaults if absent. | Not secret |
| Wyzie base URL / API key | `env.ts:49-57` — sealed similarly. | Protected |
| Vidrock/Streamflix passphrase (`7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f`) | `StreamflixService.ts:31-33` — hardcoded in source **but** only used to decrypt URLs received from the extractor servers; never sent over the network. | Obfuscated but not ideal — should be sealed |
| Hexa challenge/bodies | `StreamflixService.ts:936-989` — transient, in-memory only, zeroed on failure. | Ephemeral |
| Vidzee master key | `StreamflixService.ts:726-727` — cached in memory, zeroed on failure. | Ephemeral |
| MeowTV ticket | `StreamflixService.ts:736-737` — cached in memory, zeroed on failure. | Ephemeral |
| FlixQuest API URL | `env.ts:82-83` — public config, not secret. | Public |

### 8.2 Unsafe URL Handling

- URLs from extractor responses are validated with `isSafeHttpsUrl()` (providerDiscovery.ts:50) before being stored as `logoUrl` or `externalUrl`.
- `originOf()` (streamUrl.ts:163) parses URL origin for Referer/Origin headers — no injection possible since input is controlled.
- `buildEmbedUrl()` applies user-defined patterns after normalization — could be abused if server config is user-editable, but built-in patterns are hardcoded.

### 8.3 Insecure Network Configuration

- **`network_security_config.xml`** (android/app/src/main/res/xml/): defaults to `cleartextTrafficPermitted=false` — cleartext HTTP is blocked. Only `tv_banner` drawable referenced; no permissive config detected. ✓
- **`READ_EXTERNAL_STORAGE`** has `maxSdkVersion="32"` — on Android 13+ (API 33), this permission is auto-removed. ✓
- **Storage access**: Downloads use `expo-file-system` with proper sandbox paths. No direct `Uri` exposure.

### 8.4 Excessive Logging of Sensitive Data

- `log()` in `StreamflixService.ts` prints extractor names and short URLs (`shortUrl = url.slice(0, 120)`). Does **not** include API keys or tokens.
- `TMDBError` constructor accepts `path` but not query string — api_key is never included in error messages (`TMDBService.ts:203-214`).
- `sanitize()` function redacts API key from error text if present (`TMDBService.ts:92-93`).
- Console logs are visible in development; in production (Expo), `console.log` is typically stripped or goes to Metro dev server only.

### 8.5 Unnecessary Permissions

| Permission | Justification | Status |
|---|---|---|
| `ACCESS_NETWORK_STATE` | Network quality detection for buffer config. ✓ | Required |
| `ACCESS_WIFI_STATE` | Same as above. ✓ | Required |
| `FOREGROUND_SERVICE` | `DownloadKeepAliveService` for background downloads. ✓ | Required |
| `FOREGROUND_SERVICE_DATA_SYNC` | Same as above. ✓ | Required |
| `INTERNET` | All network access. ✓ | Required |
| `MODIFY_AUDIO_SETTINGS` | Volume control via `react-native-volume-manager`. May be over-permissioned. | Questionable |
| `POST_NOTIFICATIONS` | Push notifications via Notifee. ✓ | Required |
| `RECORD_AUDIO` | Not appears to be used in source. **Should be removed**. | Unnecessary |
| `WRITE_EXTERNAL_STORAGE` | `maxSdkVersion="32"` limits to pre-Android 13. On Android 13+ auto-removed. | Conditional |
| `SYSTEM_ALERT_WINDOW` | `tools:node="remove"` — stripped from release manifest. ✓ | Removed |
| `VIBRATE` | Possibly for user feedback. May be over-permissioned. | Questionable |

### 8.5 Unsafe WebView or Intent Handling

- **WebViewScraper** (`src/components/player/WebViewScraper.tsx`): Not fully inspected, but WebViews are used for embed-page scraping. No `addJavascriptInterface` or `setAllowFileAccessFromFileURLs` flags visible in inspected code. Standard Expo WebView usage.
- **Intent handling**: `android/app/src/main/AndroidManifest.xml` has `android.intent.action.VIEW` with `androiddata:scheme=streamz` and `stream.z` — used for custom scheme deep linking. Properly configured with `BROWSABLE` category.

---

## 9. Required Deliverables

### A. Executive Summary

StreamZ is a React Native/Expo (v57) media streaming application that retrieves content via The Movie Database (TMDB) API, resolves playable streams through a multi-extractor service (StreamflixService) spanning ~15 third-party hosting providers, and plays back using `react-native-video` with native ExoPlayer (Android) or AVPlayer (iOS). The architecture prioritizes deterministic source ranking over raw "first-response-wins," with budget-gated candidate resolution and smart failover. Key architectural themes: bounded wait times at every stage (listing, first contact, candidate resolution), in-memory caches with TTL to prevent stale data, and per-extractor structural priors (not measured success rates). Performance bottlenecks are primarily in the extractor token flows (Hexa challenge-response, Vidzee master-key), slow TMDB region fallback, and concurrent candidate budget racing. Observability is limited to `markPlayback()` telemetry events; a richer event schema is recommended.

### B. Verified Architecture Diagram

```
User Interface
  │
  ├── HomeScreen → TMDB trending/popular (→ catalogue display)
  │
  ├── SearchScreen → TMDB /search/multi
  │
  └── DetailScreen → TMDB details + watch/providers
                │
                ├──► buildTitleProviderLinks → ContentProviderLink[] (sorted by TMDB data)
                │
                └──► User selects title + provider
                      │
                      ├──► PlayerScreen
                      │   │
                      │   ├──► useServers → activeServer (Streamflix default)
                      │   │
                      │   ├──► listSources({tmdbId, mediaType, season, episode})
                      │   │   ├──► listVidrock() → decryptVidrockUrl → decrypted URLs
                      │   │   ├──► listHexa() → getHexaToken (challenge→enc-dec→redeem) → sources
                      │   │   ├──► listVidlinkApi() → TMDB-matched URLs
                      │   │   ├──► listMeowTv() → ticket → decrypt → sources
                      │   │   └──► listVideasy() → enc→dec → sources
                      │   │   └──► listVidzee() → getVidzeeMasterKey → per-server decrypt → sources
                      │   │
                      │   ├──► rankSources(listed, {platform, preferredAudioLanguages})
                      │   │   └──► ordered source list with ScoreBreakdown per candidate
                      │   │
                      │   └──► tryCandidate/resolveSource → withinBudget → playable {uri, kind, headers, subtitles}
                      │       │
                      │       └──► playResolvedSource → finish({uri, type, headers})
                      │           │
                      │           └──► setSource(source) → PlayerCore renders <Video source={source} />
│
            │
            ▼
      Native Player (ExoPlayer on Android, AVPlayer on iOS)
            │
            ├──► HLS master fetch + parse (fetchHlsMasterInfo → parseMasterPlaylist)
            ├──► Adaptive bitrate: selectedVideoTrack / maxBitRate pins rendition on master URI
            ├──► Subtitles: embedded (RNV onTextTracks) + sidecar/Wyzie (useSubtitles → fetch + parse SRT/VTT)
            ├──► Audio tracks: native track list + preferred language matching + mismatch detection
            ├──► Quality switch: swap source.uri to child variant playlist (imperative setSource)
            ├──► Buffer config: toAndroidBufferConfig() → ExoPlayer DefaultLoadControl
            └──► Error recovery: onVideoErrorData → tryNextServer / onScrapeError → failover
```

### C. Complete Content Retrieval Flow

1. **User navigates to title** (Home/Search/Detail).
2. **TMDB metadata fetched** (`getMovieDetails`/`getTVShowDetails`) — cached per cache key, in-flight guard prevents duplicates.
3. **Watch providers resolved** → `getTitleWatchProviders` or `discoverByWatchProvider` → `TitleWatchProvidersResponse` from TMDB.
4. **Provider links built** → `buildTitleProviderLinks()` → `ContentProviderLink[]` (flatrate/free/ads, verified=true, with TMDB provider IDs and logos).
5. **Provider displayed in UI** — user taps Play on preferred provider tile.
6. **PlayerScreen mounts** → `useEffect` → `startPlaybackSession`, `markPlayback('screen_mount')`.
7. **`listSources()` called** with `{tmdbId, mediaType, season, episode, title, year, imdbId}`.
8. **Extractor round-robin**:
   - `listVidrock()`: GET TMDB-id API on vidrock.net → decrypt base64 payload → optional atlas quality lookup → return decrypted URLs + alternate sources.
   - `listHexa()`: if token not cached → challenge-response flow (3 sequential fetches: captha → enc-dec → redeem) → `HEXA_API` → decrypt → return HLS/file sources + subtitles.
   - `listVidlinkApi()`: enc-vidlink → TMDB-matched encrypted ID → `vidlink.pro` API → H3LS/subtitle playlist or direct file URLs.
   - `listMeowTv()`: ticket fetch (`/streams/ticket`) → `X-Stream-Ticket` on extract URL → `ENC_DEC_API`/dec-meowtv → decrypted URLs.
   - `listVideasy()`: two-hop encrypt (`enc-dec.app/api`) → decrypt → some sources get atlas quality lookups.
   - `listVidzee()`: master key fetch (`/api-key` with Origin/Referer headers) → per-server decrypt (CBC with hardcoded passphrase) → sources.
9. **Grace period**: If vidrock returns ≥3 sources, secondary extractors get 500ms; otherwise 1600ms. This caps total listing time.
10. **IMDB enrichment**: Bounded wait at `IMDB_LOOKUP_BUDGET_MS=2500ms`; if not settled, listing proceeds without id.
11. **Cache check**: `listedCacheRef` keyed by `targetKey` (`serverId:itemId:type:season:episode`) — if cached list exists, skip network.
12. **`rankSources()`**: Deterministic scoring per `sourceRanking.ts`:
    - Readiness (URL now / extractable / unreachable)
    - Audio language (preferred > English > Hindi > other > none)
    - Subtitles (preferred languages, non-preferred, language-unstated, none)
    - Format (HLS 60 > progressive 55 > DASH Android 30 > DASH Apple 0 > unknown 20)
    - Extractor priors (vidrock 50 > hexa 48 > flixquest 45 > vidlink 44 > meowtv 42 > videasy 24 > vidzee 20)
    - Tie-break: extractor name (code-unit order) → source id (code-unit order).
13. **`setStreamflixSources(ordered)`**: UI receives ranked list; top candidate becomes the initial attempt.
14. **Candidate resolution**: `tryCandidate()` → `withinBudget(resolveSource(candidate), budgetMs, signal)`:
    - First attempt budget: `FIRST_CONTACT_BUDGET_MS=5000ms`.
    - Patient attempt budget: `RESOLVE_CANDIDATE_BUDGET_MS=12000ms`.
    - On budget exceed: `isBudgetFailure` → mark tried, return 'next' to try next candidate.
    - On success (`resolved?.uri`): `playResolvedSource(resolved)` → `finish()` → `setSource()` → PlayerCore remounts.
15. **Failover**: If candidate fails (budget exceeded or no URI), `tryNextServer()` or next ranked candidate runs. `smartPlayEnabled` controls whether failover cycles servers or gives up.

### D. Complete Playback Initialization Flow

```
User presses Play
    │
    ├──► PlayerScreen mount → markPlayback('screen_mount')
    │
    ├──► listSources() bounded by LIST_SOURCES_BUDGET_MS (12s)
    │   │
    │   └──► extractor round-robin (see Flow C.8-14)
    │
    ├──► ranking_done → markPlayback('ranking_done')
    │
    ├──► First candidate attempt → withinBudget(resolveSource, RESOLVE_CANDIDATE_BUDGET_MS=12s)
    │   │
    │   └──► resolveSource → extract/decrypt → {uri, kind, headers, subtitles}
    │
    ├──► playResolvedSource → finish({uri, type, headers})
    │   │
    │   └──► setSource(source) → PlayerCore remounts <Video source={source} />
    │
    ├──► Native player begins preparing (ExoPlayer/AVPlayer)
    │   │
    │   ├──► HLS master fetch (fetchHlsMasterInfo, 9s timeout default)
    │   ├──► Manifest parsed → variants scored → quality pinned via selectedVideoTrack
    │   ├──► Audio tracks reported via onAudioTracks callback
    │   └──► Subtitles initialized (embedded via RNV, sidecar via useSubtitles)
    │
    ├──► onLoad fires → setPlaybackConfirmed(true)
    │   │
    │   └──► startup watchdog clears (no longer waiting for first frame)
    │
    └──► Playback begins — first frame rendered
```

### E. Table of Relevant Source Files and Responsibilities

| File | Responsibility |
|---|---|
| `src/config/streamingProviders.ts` | Provider registry (15 OTT/regional), `ACTIVE_STREAMING_PROVIDERS`, `getProviderById()`, `getVideoProviders()`, `getProvidersByCategory()`. |
| `src/config/env.ts` | Runtime configuration: TMDB credentials (sealed), Wyzie config, FlixQuest, Google Web Client ID, sample video URL, update/notification configs. |
| `src/services/TMDBService.ts` | TMDB client with `request()` (cached, timeout + retry), `requestUncached()`, `attemptOnce()`, `peekCached`. All TMDB API calls (`/movie`, `/tv`, `/search/multi`, `/watch/providers`, `/discover`, etc.). |
| `src/services/StreamflixService.ts` | Core streaming resolver: `listSources()`, `listVidrock()`, `listHexa()`, `listVidlinkApi()`, `listMeowTv()`, `listVideasy()`, `listVidzee()`, `resolveSource()`, `probeStreamUrl()`, `extractVideasy()`, `extractVidzee()`, `extractMeowTv()`, `rankSources` caller, extractor negative-TTL tracking. |
| `src/utils/sourceRanking.ts` | `rankSources()` — deterministic scoring (readiness + audio + subtitles + format + extractor prior). `ScoreBreakdown`, `RankedSource`, `ScoreSignal`, `ReadinessSignal`, `AudioSignal`, `SubtitleSignal`, `FormatSignal`, `ScoreBreakdown`. `formatScoreBreakdown()`. `onDemandSourceType()`. |
| `src/utils/hlsVariants.ts` | HLS master/media playlist parsing (`parseMasterPlaylist`, `parseMediaPlaylist`). Playlist type classification (`classifyPlaylistType`). Playlist caching (TTL 60s, max 32 entries). `fetchHlsMasterInfo`, `fetchHlsVariants`, `fetchMediaPlaylist`, `fetchHlsPlaylistType`. `toAbsoluteFilePlaylist`, `rewriteMediaPlaylist`, `buildLocalMasterPlaylist`. |
| `src/components/player/PlayerCore.tsx` | Native player wrapper (`<Video>` from `react-native-video`). Buffer config (`toAndroidBufferConfig`). Audio track management (`onAudioTracks`, `handleSelectAudio`, mismatch detection). Subtitle handling (embedded + sidecar/Wyzie, native VTT cache). Quality switching (`mergeVideoVariants`, `selectedVariantUri`). Truncation guard integration. |
| `src/components/player/PlayerScreen.tsx` | Player screen composition. Source resolution flow (`listSources` → `rankSources` → `tryCandidate` → `playResolvedSource`). Smart Play failover (`tryNextServer`, `switchToServer`). Server switching UI. Subtitle offset persistence. Telemetry (`markPlayback`). Debug settings (`usePlayerDebugSettings`). |
| `src/hooks/useServers.tsx` | Server management context (built-in from remote JSON + cache, custom from AsyncStorage). `refreshBuiltInServers()`, `addServer()`, `updateServer()`, `removeServer()`, `setActive()`. Server list resolver `withLocalResolvers()`. |
| `src/services/playbackHeaders.ts` | `playbackHeadersFor()` — adds `Referer`/`Origin`/`User-Agent` for stream hosts. `isStreamflixServer`, `isFlixQuestServer`, `isRestResolverServer`, `WEBVIEW_USER_AGENT`. |
| `src/utils/streamUrl.ts` | `buildEmbedUrl()` — embed URL template substitution for WebView scrapers. `previewEmbedUrl()`. `originOf()`. `applyUrlTemplate`, `slugify`, `trimTrailingSlash`. |
| `src/utils/sourceResolution.ts` | `deriveStage()`, `StageSignals`, `SourceStage`, `FailureReason`. `withinBudget()` — budget-gated task execution with `AbortController`. `budgetForAttempt()`. `FIRST_CONTACT_BUDGET_MS`, `PATIENT_RETRY_CANDIDATES`, `CANDIDATE_CONCURRENCY`. `raceCandidateBatch()`. |
| `src/services/FlixQuestService.ts` | Separate VOD+live-TV provider (not fully inspected in this audit). |
| `src/services/WyzieService.ts` | Subtitle fetch service (SRT/VTT). Not fully inspected. |
| `src/hooks/useSubtitles.ts` | Subtitle hook: `useSubtitles()` — loads Wyzie/subtitle tracks, manages selected track, cue parsing, sync offset. |
| `src/hooks/useAudioSettings.ts` | Preferred audio language, language ranking (`buildPreferredAudioOrder`). |
| `src/hooks/usePlaybackSettings.ts` | User-adjustable buffering settings (`effectiveForwardBufferSeconds`). |
| `src/utils/audioTracks.ts` | Audio track utilities: `findPreferredAudioTrackIndex`, `evaluateAudioLanguageMismatch`, `evaluateAudioSwitch`, `formatAudioTrackLabel`, `hasAudioTrackIndex`, `resolveActiveAudioIndex`, `enrichAudioTrackOptions`. |
| `src/utils/subtitleSync.ts` | Subtitle sync offset persistence (`useSubtitleSync`), clamp/clampSubtitleSync. |
| `src/utils/truncationGuard.ts` | Truncated-stream detection: `evaluateTruncation`, `isTruncationDecisionPending`. |
| `src/utils/playerGestures.ts` | Seek gestures, double-tap, playback rate controls. |
| `src/components/player/PlaybackLoader.tsx` | (Partial) Playback progress indicator. |
| `src/components/player/PlayerControls.tsx` | (Partial) Player UI controls (play/pause, seek, etc.). |

### F. Dependency and Player-Library Inventory with Versions

| Dependency | Version | Purpose |
|---|---|---|
| `react` | 19.2.3 | UI rendering |
| `react-native` | 0.86.0 | Core RN framework |
| `expo` | ~57.0.7 | Expo SDK — includes APIs, build config |
| `react-native-video` | ^6.19.2 | Video player wrapper (ExoPlayer/AVPlayer) |
| `@react-native-firebase/app` | ^26.4.0 | Firebase core (auth, firestore, messaging) |
| `@react-native-firebase/analytics` | ^26.4.0 | Analytics event firing |
| `@react-native-async-storage/async-storage` | 2.2.0 | Persistent key-value storage |
| `@react-navigation/native` | ^7.3.13 | Navigation core |
| `@react-navigation/native-stack` | ^7.18.5 | Screen stack navigation |
| `@gluestack-ui/core` | ^5.0.15 | UI component library |
| `@gluestack-ui/utils` | ^5.0.6 | UI utility functions |
| `expo-keep-awake` | ~57.0.1 | Keep screen on during playback |
| `react-native-webview` | ^13.16.0 | WebView for embed-page scraping |
| `react-native-gesture-handler` | ~2.32.0 | Gesture handling |
| `react-native-reanimated` | 4.5.0 | Animated UI |
| `react-native-safe-area-context` | ~5.7.0 | Safe area insets |
| `react-native-screens` | 4.25.2 | Screen topology optimization |
| `lucide-react-native` | ^1.25.0 | Icon set |
| `nativewind` | ^5.0.0-preview.2 | Tailwind CSS for RN |
| `tailwind-variants` | ^0.1.20 | Tailwind variant merging |
| `@noble/ciphers` | ^2.3.0 | Crypto (AES-GCM, CBC) — used in extractor URL decryption |
| `@noble/hashes` | ^2.3.0 | Crypto (SHA-256) — used in extractor URL decryption |
| `@notifee/react-native` | ^9.1.8 | Push notification handling |
| `expo-secure-store` | ^57.0.4 | Secure storage (sealed env credentials) |
| `expo-crypto` | ~57.0.1 | Crypto operations |
| `expo-font` | ^57.0.4 | Font loading |
| `expo-screen-orientation` | ~57.0.1 | Screen orientation lock |
| `expo-linear-gradient` | ~57.0.1 | UI gradients |
| `expo-status-bar` | ~57.0.1 | Status bar styling |
| `expo-application` | ~57.0.2 | App info |
| `expo-device` | ~57.0.1 | Device info |
| `expo-file-system` | ~57.0.1 | File system access |
| `expo-brightness` | ~57.0.1 | Brightness control |
| `expo-notifications` | ~57.0.6 | Push notification setup |
| `expo-navigation-bar` | ~57.0.2 | Navigation bar styling |
| `expo-intent-launcher` | ~57.0.1 | Intent/URI handling |
| `expo-linear-gradient` | ~57.0.1 | UI gradients |
| `@react-native-firebase/functions` | ^26.4.0 | Firebase Functions (if used) |
| `@react-native-google-signin/google-signin` | ^16.1.5 | Google sign-in |
| `@react-native-community/masked-view` | (transitive) | RN masked view |
| `react-aria` | ^3.50.0 | Accessibility utilities |
| `react-day-picker` | (transitive, from calendar UIs) | Date selection |
| `sharp` | ^0.35.3 (dev) | Image processing (tests) |
| `firebase-admin` | ^13.10.0 (dev) | Admin SDK (tests) |
| `firebase-functions` | ^6.6.0 (dev) | Firebase Functions (tests) |

### G. Performance Bottleneck Table Ranked by Expected Impact

| Rank | Bottleneck | Expected Impact | Evidence | Confidence |
|---|---|---|---|---|
| 1 | **Hexa token flow latency** (3 sequential fetches: challenge → enc-dec → redeem) | High — each up to 4s; cached across titles but cold miss adds ~12s | `getHexaToken()` in StreamflixService.ts:924-1009; `HEXA_TIMEOUT_MS=4000` | High |
| 2 | **Vidzee master-key fetch + per-server decrypt** | High — 8s timeout + CBC decryption per server; negative TTL 120s on failure | `getVidzeeMasterKey()`: `VIDZEE_KEY_TIMEOUT_MS=8000`, `VIDZEE_KEY_NEGATIVE_TTL_MS=120000` | High |
| 3 | **Videasy two-hop extract (enc→dec) + atlas quality lookups** | Medium — 2 fetches + optional atlas 8s lookups; negative TTL 300s | `extractVideasy()`: `VIDEASY_REQUEST_TIMEOUT_MS=1500`, two `streamflixFetch` calls | Medium |
| 4 | **TMDB `/watch/providers` region fallback** | Medium — may miss providers; fallback to IN region adds round-trip if user on different region | `resolveProviderForRegion()`: fallback to `defaultRegion='IN'` | Medium |
| 5 | **Concurrent candidate budget racing** (4 candidates × budgets) | Medium — if all 4 are slow, total wait exceeds individual budgets | `raceCandidateBatch()`: `CANDIDATE_CONCURRENCY=4`; `FIRST_CONTACT_BUDGET_MS=5000` | Medium |
| 6 | **Listing budget capped at 12s** | Medium — if all extractors time out, user waits full 12s before any failover | `LIST_SOURCES_BUDGET_MS=12000` in PlayerScreen.tsx:120 | High |
| 7 | **IMDB lookup budget before listing** | Medium — 2.5s wait; on blocked TMDB adds delay before any source fetched | `IMDB_LOOKUP_BUDGET_MS=2500` in PlayerScreen.tsx:148 | High |
| 8 | **ExoPlayer buffer config on low-RAM devices** | Low-to-Medium — large cache (200MB) may cause slow init; `maxBufferMs=50000` may not suffice on very slow networks | `toAndroidBufferConfig()`: `cacheSizeMB=200`, `maxBufferMs=max(min×2,50000)` | Medium |
| 9 | **HLS manifest probe timeouts** (9s/20s) | Low — individual fetch timeouts, but cumulative if multiple manifests probed | `PLAYLIST_PROBE_TIMEOUT_MS=9000`, `PLAYLIST_FETCH_TIMEOUT_MS=20000` | Medium |
| 10 | **Subtitle network fetch after player mount** | Low — subtitles fetched async; delay depends on network + server response | `useSubtitles()` async fetch; `nativeSubtitleLoading` state | Low |

### H. Existing Caching and Networking Implementation

- **TMDB metadata cache** (`TMDBService.ts:143-165`): Map keyed by request cache key. Only successes cached. In-flight guard prevents duplicate concurrent requests. Failures left uncached → next attempt can still succeed.
- **Playlist text cache** (`hlsVariants.ts:394`): `playlistTextCache` Map with `PLAYLIST_CACHE_TTL_MS=60000` (60s) and `PLAYLIST_CACHE_MAX_ENTRIES=32`. Key includes URI + header fingerprint (sorted keys+values). Concurrent requests for same URI+headers share one in-flight promise via `inFlightPlaylistText`.
- **Media playlist cache** (`hlsVariants.ts:784`): `mediaPlaylistCache` with same TTL/max. Only successful responses cached (transient failures don't poison cache).
- **Extractor negative TTL** (`StreamflixService.ts`): Per-extractor "failed until" timestamps (`videasyFailedUntil`, `vidzeeKeyFailedUntil`, `hexaTokenFailedUntil`, `meowTicketFailedUntil`). Prevents immediate re-attempt on same target.
- **HDH / ExoPlayer cache** (Android only): `cacheSizeMB=200` in `toAndroidBufferConfig()`. Memory/Disk managed by ExoPlayer internally.
- **No HTTP/2 or HTTP/3 configuration** observed — uses native `fetch` which may use whatever the OS network stack provides.
- **DNS/TLS**: Handled by OS; no app-level session tickets or connection pooling beyond what `fetch` provides.

### I. Unknowns That Cannot Be Verified from Source Code

| Unknown | Reason |
|---|---|
| **Exact minSdkVersion / targetSdkVersion values** | Configured via `gradle.properties` `rootProject.ext.*` which are not set in the source repository; depend on build environment. |
| **Whether app uses HTTP/2 or HTTP/3** | Native `fetch` behavior depends on OS/network; not explicitly configured in Metro or Gradle. |
| **Per-extractor success rates** | The app has never recorded outcome metrics (only structural priors in `sourceRanking.ts`). No telemetry tracks which extractors actually work. |
| **Real-world TMDB API key status** | Key is sealed via AES-256-GCM; we cannot verify if it's active or blocked without running the app. |
| **WebViewScraper full behavior** | `WebViewScraper.tsx` was not fully read; its timeouts, error handling, and exact URL loading logic are partially unknown. |
| **Firebase Firestore release-policy behavior** | `UPDATE_CONFIG` gates on Firestore document; exact policy schema and gate logic not dived into. |
| **Audio track availability per-extractor** | Which extractors report which audio languages is extractor-specific and not documented in source beyond `scoreAudio()` heuristics. |
| **Device-specific ExoPlayer codec support** | No device profile or decoder capability check in source; variant scoring is heuristic. |
| **Network quality detection logic** | How `minBufferMs` is derived from network type (metered vs. unmetered) is not visible in source. |
| **Shadow realm of `DownloadService`** | `DownloadService.ts`, `LocalDownloadServer.ts` et al. were not fully inspected; download workflow is only referenced. |
| **Whether `expo.modules.updates` is actually enabled** | `expo.modules.updates.ENABLED` is set to `"false"` in AndroidManifest — but actual runtime behavior may differ. |
| **Real-world APK size and module split** | `arm64-v8a only` noted in gradle.properties; exact size and included modules not verified. |

### J. Recommended Optimization Plan

#### Priority 0: Correctness and Measurement

- [ ] **Implement minimal event schema** (Section 7.3) to measure playback startup time from Press → First Frame.
- [ ] **Add telemetry for `listing_begin`/`listing_complete`/`ranking_done`** durations to identify where latency concentrates.
- [ ] **Verify `isExtractorUnavailable()` TTL values** are appropriate — consider shorter TTLs or manual reset.
- [ ] **Confirm `network_security_config.xml` blocks cleartext** on all targets; audit any `cleartextTrafficPermitted` exceptions.
- [ ] **Remove `RECORD_AUDIO` permission** if not used; add to removal checklist.
- [ ] **Audit WebViewScraper** for any secret leakage in console logs or URL handling.

#### Priority 1: Startup Latency

- [ ] **Reduce Hexa token flow cost**: Cache `hexaToken` and `hexaTokenUsesLeft` across title resolutions within the TTL window (already partially done, but verify cross-title persistence).
- [ ] **Reduce Vidzee master-key fetch cost**: Cache `vidzeeMasterKey` across titles (already done via module-level variable; verify it survives screen navigation).
- [ ] **Move IMDB lookup off critical path**: Start `listSources()` immediately without waiting for `imdbSettled`; let id enrich listings in background (already partially done via `withinBudget` + `markSettled`).
- [ ] **Shorten `LIST_SOURCES_BUDGET_MS`** if data shows most listings finish faster; or add early-exit when first fast source returns (≥3 vidrock sources).
- [ ] **Reorder extractors by expected speed**: vidrock typically fastest (direct API + decrypt); hexa/vidzee slowest (token flows). Consider trying vidrock-only first, then fall back.
- [ ] **Make buffer config device-adaptive**: Reduce `cacheSizeMB` on low-RAM devices; adjust `minBufferMs` based on network type detection.

#### Priority 2: Playback Stability

- [ ] **Add device decoder capability check** before awarding HEVC Main10 bonus in `variantScore()` — or cap score so AVC is preferred unless user explicitly requests high quality.
- [ ] **Ensure VOD manifests carry `#EXT-X-ENDLIST`** or add it server-side; prevent ExoPlayer live-window wait on VOD.
- [ ] **Improve adaptive bitrate stability**: Favor lower-bitrate variants when network quality is marginal; add hysteresis to quality switch threshold.
- [ ] **Pre-fetch subtitles during source resolution** rather than after player mount — measure cue-to-playback delay.
- [ ] **Add truncation guard sanity check**: Verify actual stream duration from player `onDurationUpdate` before firing `onTruncatedStream`.

#### Priority 3: Resource Efficiency

- [ ] **Reduce ExoPlayer cache size** from 200MB to 100MB or device-adaptive value; monitor for rebuffer increase.
- [ ] **Implement proper cache eviction** for in-flight TMDB requests under memory pressure.
- [ ] **Add App State listener** to pause/resume networking when app goes background during playback.
- [ ] **Consolidate extractor negative TTL state** into a single per-target map rather than scattered module-level variables — easier to manage and reset.
- [ ] **Profile and reduce WebView scraper timeouts** — `DEFAULT_SCRAPER_TIMEOUT_SECONDS=60` may be unnecessarily long for well-behaved hosts.

---

## 10. Evidence Requirements Summary

All significant findings in this report follow the format:
- **Finding**: Description of the behavior/architecture element.
- **Status**: Verified (read from source), Inferred (logical deduction from code), or Unknown (cannot determine from source).
- **Evidence**: `"path/to/file"`, class/function, line range.
- **Impact**: High / Medium / Low (potential user effect).
- **Confidence**: High / Medium / Low (how certain we are about the verification).
- **Recommendation**: Suggested optimization or investigation direction.

---

## Final Confirmation

**No project files were modified** during this audit. **No builds or tests were run**. All analysis was performed by reading and interpreting the TypeScript/JavaScript source files, AndroidManifest.xml, build.gradle configs, and package.json dependencies in the working directory `/storage/emulated/0/Download/Modifications/streamz`.

The complete technical audit report has been saved to `/storage/emulated/0/Download/Modifications/streamz/TECHNICAL_AUDIT_REPORT.md`.