---
name: api-network-debugging
description: Debug StreamZ network/API behavior across TMDB, streaming providers, subtitles, AI/NVIDIA streaming, notifications, downloads and live TV - timeouts, abort/cancellation, HTTP status handling, malformed JSON, duplicate races, retries, CORS/headers, offline/error UX and key leakage.
---

# API and Network Debugging (StreamZ)

## Network surface map

- **TMDB**: `src/services/TMDBService.ts`, `tmdbCache.ts` (LRU/TTL + in-flight dedupe), `src/services/homeFeedFetch.ts`, `src/config/env.ts` (`TMDB_CONFIG`), `src/utils/imageHealth.ts`.
- **Streaming providers/scrapers**: `src/services/StreamflixService.ts`, `FlixQuestService.ts`, `DaddyLiveService.ts` + `src/services/liveTv/*` (playlist catalog, stream probe, playback failure), `providerDiscovery.ts`, `playbackHeaders.ts`, `src/components/player/WebViewScraper.tsx`, `src/utils/sourceResolution.ts`, `sourceRanking.ts`.
- **Subtitles**: `src/services/WyzieService.ts`, `VdrkSubtitleService.ts`, `src/utils/subtitles.ts`.
- **AI**: `src/services/MovieAiService.ts` (streaming SSE/NDJSON parsing, image URL fetch with MIME/size guard, NVIDIA key handling), `AiConversationStore.ts`, `src/config/env.ts` (sealed credentials).
- **Downloads**: `DownloadService.ts`, `VipDownloadService.ts`, `DownloadResolverHost`, `LocalDownloadServer.ts`, `src/utils/streamUrl.ts`, `hlsVariants.ts`.
- **Updates**: `UpdateService.ts`, `src/utils/updateCheckStorage.ts`, `apkIntegrity.ts`.
- **Auth/subscription/functions**: `src/firebase/subscriptions/api.ts`, `accountDeletion.ts`, Firebase SDK calls.
- **Push/worker**: `cloudflare/notifications-worker/` (Firestore REST + FCM), `PushNotificationService.ts`.
- **Manga/music/adult**: `MangaService.ts`, `MusicCatalogService.ts`, `AdultCatalogService.ts`.
- **Unknown env/build state**: `src/config/env.ts` falls back or returns `''` for missing keys (`required()` warns and returns empty). Missing TMDB key should produce a clear config error, never an endless spinner; `TMDBError`/`missingKeyError` exist in `TMDBService.ts`.

## Debugging workflow

1. **Reproduce and classify**: which endpoint/provider, online/offline, cold/warm cache, logged-in state, does UI show loading forever / wrong empty / raw error / crash? Capture logcat (`ReactNativeJS`) and UI state via device tools.
2. **Read the fetch path end-to-end**: request construction (URL, query, headers, API key placement), timeout (`AbortController` + timer), cancellation on unmount/newer request, HTTP status check (`response.ok` before `.json()`), content-type/JSON parse guard, shape validation (`results` array, null fields), error mapping, retry logic, cache read/write, state commit in hooks/screens.
3. **Check for common defects**:
   - No timeout → hangs indefinitely on stalled connections; no abort on screen unmount or parameter change → stale response overwrites newer state.
   - `Promise.all` over independent sections → one failure blanks everything (Home wave1 already guards this via `homeFeedFetch.ts`; check other screens for the same pattern).
   - Missing `response.ok` check → parse HTML error pages as JSON, misleading errors.
   - Unescaped query params / path traversal in dynamic IDs (`encodeURIComponent`), keys in URLs logged or surfaced in error text (must not quote request URLs with API keys).
   - Duplicate concurrent requests: N renders/focus events fire identical fetches (use in-flight dedupe like `tmdbCache.ts`).
   - Retry storms/loops: retry on 4xx, no backoff, effect depends on unstable object causing infinite fetch loop.
   - Stream parsing (AI SSE): partial chunks split across reads, trailing buffer never flushed, `[DONE]`/error frame handling, abort mid-stream leaves `sending` stuck true, state updates after switch conversation, tool/stage callbacks on unmounted screen.
   - Image fetch/upload: protocol allow-list (`https:` only), content-type whitelist, size cap (MovieAiService caps 1.5 MB), base64 memory, redirect handling; reject oversized/HTML responses.
   - Playback URLs: signed/expiring URL refresh, headers (Referer/User-Agent/Cookie) correctness, 403/404/410 classification, HLS master variant selection, cleartext refusal (see `live-tv-cleartext-refusal.test.ts`, `android-network-policy.test.ts`).
   - Download resolver/local server: range requests, concurrency limits, resume/ETag, partial file cleanup, storage full error, network switch WiFi→cellular.
   - Offline behavior: `Airplane mode` check on device; explicit error/retry UI vs infinite spinner; cached last-known-good where intended (Live TV playlist, sealed subscription cache).
4. **Prove with a test**: services are designed to be testable by mocking `globalThis.fetch` (see `__tests__/home-resilience.test.ts`, `anr-performance-regressions.test.ts`). Cover non-2xx, timeout/abort, malformed JSON, empty results, duplicate call dedupe, stale response ordering with deferred promises.
5. **Live device verification**: toggle airplane mode or use an unreachable/malformed scenario only through non-destructive means; do not modify real user data. Compare UI logs before/after. Remember installed app version may lag HEAD; rebuild is unavailable locally.

## Device network inspection

- `android_adb_shell`: `dumpsys connectivity` / `settings get global airplane_mode_on` to confirm network state; reading full logcat may be restricted by shell permission — if so, rely on UI evidence and say logcat was unavailable.
- No HTTP proxy/mitm tooling is guaranteed here. Do not claim you captured production traffic; rely on code + mocked tests + observable UI states. Never use real user credentials or production mutation endpoints in manual tests.
- Existing tests to preserve/extend: `tmdb-cache.test.ts`, `home-resilience.test.ts`, `live-tv-*.test.ts`, `streamz-ai.test.ts`, `subtitles-timing.test.ts`, `release-policy*.test.ts`, worker `test/*.test.mjs`.

## Reporting

Include endpoint/service, request conditions, actual vs expected UI/state, whether failure is network/server/client-handling, exact file:line of the faulty handling, minimal fix, and test evidence. Distinguish "confirmed via Jest simulation" from "confirmed live on device" from "suspected from code". Never expose real API keys/tokens in report snippets — redact them.
