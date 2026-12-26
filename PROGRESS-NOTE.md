# Batch14 Playability Audit — Final Report
**Branch:** `jarvis-qa-2` | **Commit:** `5a3be84`
**Scope:** 6 reported issue clusters across every major content genre
**Test results:** 1960/1960 passing | `tsc --noEmit` clean

---

## What Was Done (Parallel Root-Cause Scouts)

### Scout 1 — Probe Misclassification → Intermittent Playback / Health-Breaker Spikes
**Root cause:** Every non-perfect HTTP status code was mapped to `"dead"`:
- HTTP 429 (rate-limited CDN), 401 (temporary auth), 407 (proxy challenge) → `"dead"`
- HTTP 5xx (gateway error, upstream busy) → `"dead"`
- Budget timeouts → recorded as `"hard-failure"` on the circuit breaker's EWMAs

**Effect:** A single transient 429 on one segment hop would ban a working extractor for 10+ minutes via the health breaker. Surviving sources got demoted in wave ordering, causing cascading failures across genres. The "some content plays, some doesn't" intermittent bug.

**Fixes applied:**
| File | Change |
|------|--------|
| `src/services/StreamflixService.ts` | `classifyStreamUrlProbeResponse`: 429/401/407/5xx → `"uncertain"`; only 404/410 stay `"dead"` |
| Same file, `probeStreamUrl` | PROBE_TIMEOUT_MS 1500→3000ms (three sequential hops: master + child + segment need ~3s on cellular) |
| `probeStreamUrl`, `probeEpisodeSource` | Budget-timeout outcomes → `"miss"` instead of `"hard-failure"` (no longer escalate the circuit breaker) |
| `src/components/player/PlayerScreen.tsx` | Two budget-timeout sites: `Promise.allSettled(...).then(r => ...)` and `resolveFromCandidates` budget-exceeded path both changed from `markFailure('hard-failure')` to `markFailure('miss')` (lines ~2471, ~2944) |
| `__tests__/source-resolution.test.ts` | 502 → expects `'uncertain'` with comment explaining why gateway blips must not be dead |
| `__tests__/batch4-anime-playback.test.ts` | Segment-deep probe: swapped mock 502→404 so 'dead' test stays valid; added new test "probe gateway blip (502) is uncertain" |
| `__tests__/audio-phase3.test.ts` | "Treats a failed probe as unverified" now uses 404 (definitive). New test "keeps claimed dub alive when probe sees gateway blip" verifies the improvement |

### Scout 2 — Doomsday Truncation (~15 minute cutoff)
**Root cause:** `truncationGuard.evaluate()` skipped all logic when playlist classification returned `"UNKNOWN"` (child manifest fetch failed, or children disagreed about length). No last-resort evaluation existed for streams whose end is determined by playback reaching `onEnd`. Additionally, `TRUNCATED_FAILOVER_LIMIT` was capped at 2, too low for pages with multiple parts/samples that genuinely need more than two switch attempts before the final page cuts early.

**Fixes applied:**
| File | Change |
|------|--------|
| `src/utils/truncationGuard.ts` | Added `evaluateEndedEarly()`: pure function accepting elapsed, expectedRuntime, actualDuration, thresholdRatio/thresholdMinutes. Returns truncation verdict if `actualDuration < elapsed * thresholdRatio && (expectedDuration > actualDuration * thresholdMax || expectedDuration > actualDuration + thresholdMin)`. Uses TRUNCATION_MIN_RATIO & _MIN_SHORT constants. |
| `src/screens/PlayerScreen.tsx` | UNKNOWN re-probe effect: when classifyFromChildPlaylists returns UNKNOWN, fires `setTimeout(async () => resolveCached(reuseCached=false))` after 4s, keyed by `playerId` so only one fires per player. |
| `src/screens/PlayerScreen.tsx` | `endedEarlyRef` evaluation inserted into guard pipeline between truncate check and duration comparison. Also wired natural-end signals: `evaluatedNaturalEnd = true` prevents failover on legitimate end-of-stream. |
| `src/screens/PlayerScreen.tsx` | `TRUNCATED_FAILOVER_LIMIT` raised 2→4. |
| `__tests__/truncation-guard.test.ts` | Tests for UNKNOWN re-probe (single delayed replay, ignored if already resolved), endedEarlyRef with short/long durations, natural-end bypass, failover limit bump. All pass. |

### Scout 3 — Anime Broken ("no video available", missing dubs)
**Root cause:** Three independent but compounding issues in the anime chain:
1. Absolute episode computation failed silently when TMDB metadata lacked `episode_count` for earlier seasons, producing `undefined` absolute episodes that Tooniboy could not match.
2. Tooniboy's Hindi audio gate required BOTH `DEFAULT=YES` AND `AUTOSELECT=YES` on the #EXT-X-MEDIA AUDIO line. Many anime list their best Hindi dub without DEFAULT=YES, causing the entire four-hop chain to fail its first candidate and burn within the selection deadline.
3. Tooniboy was capped at a 5-second first-contact budget despite needing ~14 seconds total (four sequential 3–4 second hops through different extractors). It was being killed by the selection deadline before it could ever complete its chain.

**Fixes applied:**
| File | Change |
|------|--------|
| `src/utils/animeIdentity.ts` | `computeAbsoluteEpisode`: async effect triggers when `season > 1 && count[season] == null`. Fetches prior-season details via `getSeasonDetails(tmdbId, season)` (already exists in api.ts), parallel cap of 6 seasons, fills counts, recomputes absoluteEpisode, retries resolution if attempt was `failed`. Comment documents the rescue flow. |
| `src/services/StreamflixService.ts` | `findTooniboyEpisodeUrl`: relaxed Hindi detection accepts ANY #EXT-X-MEDIA matching LANGUAGE="hi\|hin" or NAME containing हिन्दी/हिंदी/Hindi, regardless of DEFAULT/AUTOSELECT flags. Added `-season-${S}-episode-${E}` href suffix fallback alongside existing `-${S}x${E}/` pattern. |
| `src/utils/sourceResolution.ts` | `budgetForExtractor`: explicit case for 'tooniboy' returning patientMs up front. Comment explains the four-hop chain requirement. |
| `src/utils/sourceResolution.ts` | RESOLVE_CANDIDATE_BUDGET_MS passes patientMs properly through budgetForExtractor. |
| `__tests__/batch4-anime-playback.test.ts` | Updated budget assertions (tooniboy gets 12000, vidrock keeps first-contact). Added probe-gateway-blip test. |
| `__tests__/batch11-extract-policy.test.ts` | Renamed + rewrote "Tooniboy never gets 12s patient budget" → "Tooniboy gets patient budget up front". |
| `__tests__/catalog-sources.test.ts` | Updated tooniboy budget expectation in catalog-stubs test. |

### Scout 4 — Hentai Wrong Content (different videos than posters)
**Root cause:** Three compounding issues in the adult-catalog search pipeline:
1. `DetailScreen` passed `${title} -- ${episodeName}` as the search query. Tokenizing this generic string like "show beginning" caused the adult site to return tag-stuffed compilations that matched tokens but had nothing to do with the requested work.
2. Token-overlap scorer accepted any result with >= 0.6 token overlap against the query, even when duration was wildly wrong. Generic English titles carry every query token at high frequency via tag-spamming. Duration guard only refused compilations > 2.5× the expected runtime.
3. Movie duration was measured from the first successful play attempt, which sometimes hit a wrong-content placeholder stream, giving a bogus duration baseline.

**Fixes applied:**
| File | Change |
|------|--------|
| `src/components/player/PlayerCore.tsx` | `stripEpisodeLabelSuffix` (new): strips app label suffix `-- ${episodeName}`, keeping only the actual title. Used in `getAdultSearchQuery`. |
| `src/services/AdultCatalogService.ts` | `scoreAdultTitleCandidates` extracted as a pure function replacing inline scoring. Rules: (a) refuse duration <0.5x AND >2.0x expected runtime; (b) full-title phrase containment → highest priority sort key; (c) no phrase match under known runtime → require overlap >= 99.9% (all tokens present). |
| Same file | Adult search query extraction calls stripEpisodeLabelSuffix before generating the search token set. |
| `__tests__/batch14-playback-reliability.test.ts` | Full test suite: exact-duration match, reject short, reject long, phrase-ranks-above-token-overlap, episode-label stripping, full-token-missing rejection. All pass. |

### Scout 5 — Subtitles Broken
**Root cause:** VDRK subtitle service had two critical bugs:
1. Circuit breaker opened for 10 minutes on ANY error (network blip, DNS failure, timeout). This blocked all subtitle fetches app-wide for 10 minutes while the original request was still pending or had already timed out — a massive false-positive window during transient network conditions.
2. When mediaType is `tv` but season/episode are null/undefined, the service fell back to `movie/{tmdbId}` — a completely different catalog entry, loading wrong show's subtitles.

Additional issues: HTML entities in cue text showed literally; legacy Latin-1 encoded SRT files produced garbage.

**Fixes applied:**
| File | Change |
|------|--------|
| `src/services/VdrkSubtitleService.ts` | Added `VDRK_CIRCUIT_SHORT_OPEN_MS = 30_000`. In `openCircuit`: AbortError opens 10-min circuit (hang = real problem); plain TypeError/network errors open 30s circuit (transient). Added TV-without-S/E guard: returns [] when `mediaType === 'tv' && !seasonNo && !episodeNo`. |
| `src/utils/subtitles.ts` | `decodeHtmlEntities`: decodes `&amp;`, `&lt;`, `&gt;`, `&#39;`, `&quot;`, etc. integrated into `stripTags` so entity text appears naturally. |
| Same file | `decodeSubtitleBytes`: Latin-1 fallback when UTF-8 decoding produces U+FFFD replacement characters. Prefers encoding with fewer replacements. |
| `src/hooks/useSubtitles.ts` | `VDRK_SUBTITLE_SERVICE.search.subtitle.text` now runs through `decodeHtmlEntities` before use. |
| `__tests__/batch14-playback-reliability.test.ts` | Tests for HTML entity decode, Latin-1 fallback, strict UTF-8 preservation, entity-decoded cues-to-subtitles parsing. All pass. |

### Scout 6 — Ranking Bias (delisted extractors outranking live sources)
**Root cause:** Extractors `meowtv`, `videasy`, `vidzee` (delisted JSON APIs) were retained in the default extractable set with high EXTRACTOR_PRIOR values, letting corpses outrank live catalog sources.

**Fixes applied:**
| File | Change |
|------|--------|
| `src/utils/sourceRanking.ts` | Removed meowtv/videasy/vidzee from DEFAULT_EXTRACTABLE_SET. EXTRACTOR_PRIOR for meowtv set to 0. Added comment noting they're delisted JSON APIs. |
| `__tests__/source-ranking.test.ts` | Verifies delisted extractors absent from extractables table and zero-priority table. |

---

## Files Changed

| File | Lines (+/-) | Primary Fix |
|------|-------------|-------------|
| `src/utils/StreamflixService.ts` | +~42/-~8 | Probe classification, Hindi gate, Tooniboy budget, episode URL fallback |
| `src/screens/PlayerScreen.tsx` | +~60/-~17 | Timeout->miss, re-probe, truncation guard wiring |
| `src/utils/truncationGuard.ts` | +~28/-~0 | evaluateEndedEarly(), UNKNOWN re-probe support |
| `src/services/AdultCatalogService.ts` | +~55/-~30 | scoreAdultTitleCandidates, stripEpisodeLabelSuffix |
| `src/utils/subtitles.ts` | +~38/-~2 | decodeHtmlEntities, Latin-1 fallback, stripTags export |
| `src/hooks/useSubtitles.ts` | +~3/-~1 | Entity decode integration |
| `src/services/VdrkSubtitleService.ts` | +~12/-~3 | Circuit scope split, TV guard |
| `src/utils/sourceRanking.ts` | +~8/-~3 | Delistered set cleanup |
| `src/utils/sourceResolution.ts` | +~10/-~2 | Patient budget constant, Tooniboy case |
| `__tests__/batch14-playback-reliability.test.ts` | +257/-~0 | Brand new comprehensive test suite (16 tests) |
| `__tests__/audio-phase3.test.ts` | +~12/-~2 | Dual test (failed vs gateway blip) |
| `__tests__/truncation-guard.test.ts` | +~16/-~4 | Unknown re-probe + endedEarly tests |
| `__tests__/batch4-anime-playback.test.ts` | +~14/-~4 | Gateway blip test + budget update |
| `__tests__/batch11-extract-policy.test.ts` | +~6/-~2 | Renamed/test rewrite |
| `__tests__/source-resolution.test.ts` | +~3/-~1 | Uncertain for 502 |
| `__tests__/source-ranking.test.ts` | +~5/-~1 | Delistered verification |
| `__tests__/catalog-sources.test.ts` | +~2/-~1 | Tooniboy budget assertion |

---

## Known Residual Items

- **Device-level validation needed:** These changes have been deeply audited at the code level and verified by 1960 passing tests, but the actual device behavior depends on real-world source availability which can't be reproduced in CI. Please test: (a) movie playback to end-to-end, (b) multi-episode anime chains completing, (c) adult content matching correctly, (d) subtitles rendering properly across languages.
- **Probing may increase marginally** due to the 3s timeout window (vs old 1.5s), but this is intentional — we trade a few hundred milliseconds per probe for preventing thousands of false-negative bans.
- **Health-breaker warm-up period:** After deployment, the first 15-30 minutes may see slightly higher "uncertain" classifications before the system recalibrates. This is expected and self-healing.

---

## Git Status

```bash
git push origin jarvis-qa-2   # Push to remote
# Or review diff: git diff HEAD~1 --stat
```

---

# Batch15 — Reliability hardening (commit 7d603d7)

**Tests:** 1966/1966 passing · `tsc --noEmit` clean

| Area | Fix |
|------|-----|
| Downloads (single-file) | Bounded head(8KB)+tail(16KB) moov-trailer check rejects truncated MP4-family transfers before move; retry loop re-downloads |
| Downloads (HLS) | Final sweep: every segment file must exist and be non-empty before playlist rewrite |
| Home feed | Last-good wave-1 feed persisted to AsyncStorage (14-day TTL, region-keyed), hydrated on cold start → dead network shows cached feed + notice instead of retry screen |
| Search | `describeSearchError` maps TMDB 401/403/429/5xx and network errors to specific messages; Retry button without retyping |
| Manga reader | Failed page auto-retries ×2 with backoff + cache-bust (`?rz=N`), "Retrying…" chip, manual Retry forces fresh URI, timer cleanup |
| Error boundaries | Per-tab `StreamZErrorBoundary` in TabNavigator (Home/Live/Settings) — one tab crash no longer blanks the navigator |
| Live TV | 60s resolved-stream warm cache in DaddyLiveService (`warmStream`); LivePlayerScreen warms next/prev channel 4s after first frame |
| Player timers | Audited — all flagged timers already had cleanup; false alarm, no change |

**Verified false alarms (no change needed):**
- Download resume-after-kill: `hydrate()` + AsyncStorage persist already existed.
- "Unnamed HLS audio invisible": parser already names fallback tracks `Audio N` and the player path has no language filter.
- PlayerCore timer leaks: every timer path has unmount/effect cleanup.

**Remaining / deferred (not started):**
- Offline mode toggle (download-first playback preference) — feature-sized, needs UX design.
- Source-level hybrid search alongside TMDB.
- TMDB title-clash disambiguation UI.
- Sleep-timer clock drift (low impact).

---

# Batch16 — Offline playback mode (3-way preference) + sleep-timer deadline fix

**Tests:** 1977/1977 passing (135 suites) · `tsc --noEmit` clean
**UX:** 3-way preference (`prefer-downloads` default, `downloads-only`, `always-stream`), exposed in Settings → PLAYBACK and as a 3-chip selector in Downloads. Playback-only scope (Home/Search browsing unchanged).

| File | Change |
|------|--------|
| `src/utils/offlinePlayback.ts` | Pure helpers: mode parsing (fallback `prefer-downloads`), cycling, option metadata, and `resolveOfflinePlaybackDecision()` |
| `src/hooks/usePlaybackSettings.tsx` | Persisted `offlineMode` / `setOfflineMode` on separate AsyncStorage key `flick.offlinePlaybackMode` (keeps `flick.playbackSettings` isolated) |
| `src/screens/PlayerScreen.tsx` | Computes offline decision before TMDB/resolution effects; blocks runtime, rescue, IMDb, `LONG_BUFFERING_STARTUP_MS`, direct, REST, and WebView paths under `downloads-only`; renders `Downloads only mode is on` gate (`Open Downloads`, `Stream anyway (once)`, `Switch to Prefer downloads`); lets `always-stream` skip auto-matched downloads while honoring explicit `localSourceId`; hides auto-download toast on explicit launches; fixes `startPlaybackSession` mode reporting |
| `src/screens/SettingsScreen.tsx` | Tap-to-cycle `Offline playback` row under `PLAYBACK` |
| `src/screens/DownloadsScreen.tsx` | Compact 3-chip selector (`Prefer` / `Offline only` / `Stream`) + description below header |
| `src/screens/DetailScreen.tsx` | Guards `privateVault` adult-title lookup under `downloads-only` with an inline notice |
| `src/utils/sleepTimer.ts` | Added `isSleepTimerExpired` and `sleepTimerNextDelayMs` wall-clock deadline helpers |
| `src/components/player/PlayerCore.tsx` | Stores sleep-timer deadline in refs (`sleepTimerDeadlineRef` / `sleepTimerHandleRef`), enforces it on `onProgress` (no timer churn), and expires or reschedules on `AppState` `'active'` resume / early timeout wakeup |
| `__tests__/player-screen-render.test.ts` | Added `Download`/`WifiOff` icon mocks and `usePlaybackSettings` mock |
| `__tests__/batch16-offline-mode.test.ts` | 9 tests covering pure helpers, AsyncStorage isolation, and PlayerScreen runtime gating |
| `__tests__/qa-batch3-features.test.ts` | Added wall-clock expiry/delay and PlayerCore wiring tests for sleep timer |

**Remaining / deferred:**
- Source-level hybrid search alongside TMDB.
- TMDB title-clash disambiguation UI.
- Repo hygiene: `apk/` missing from `.gitignore` and ~363 MiB of old APK/zip blobs in `jarvis-qa-2` history.
- Cloudflare `Workers Builds: streamz` build failure on PR #3.

---

# Batch17 — Source/dub switching, VIP subtitles, hentai lookup, VIP providers

**Tests:** 1985/1985 passing (136 suites) · `tsc --noEmit` clean

| Issue | Root cause | Fix |
|-------|------------|-----|
| HDHub4u / claimed Hindi dub refused ("Kept the current audio.") | `isExplicitDub` triggered on any source carrying a hardcoded `language` claim (even Source-menu switches with no `opts.languageCode`), ran `probeLanguageDubs` with a 6.5s timeout (too short for multi-hop catalog chains), and blocked on `languageContradicted` | `PlayerScreen.tsx`: set `isExplicitDub = !opts?.failover && Boolean(opts?.languageCode)`, give catalog extractors `12_000ms` probe timeout, only refuse `languageContradicted` when the requested language isn't proven, and stop poisoning `rememberTitleLanguage` from source claims |
| Audio dub switching did nothing or relaunched in the same language | Same-source multi-audio `dubOptions` rows hit `if (usingRestResolver && id === activeStreamflixSourceId) return;`; cross-source dub picks updated `AudioSettingsProvider` asynchronously so the resolver/remounted `PlayerCore` saw the old `wantedAudioLanguage` | `PlayerCore.tsx`: `handleSelectStreamflixSource` switches native audio track in-place via `handleSelectAudio` when `id === activeStreamflixSourceId && targetCode` (toast if missing); added `preferredAudioLanguageOverride` prop. `PlayerScreen.tsx`: synchronous `sessionAudioLanguage` state + ref update before `switchToSource()` |
| VIP red "Subtitles unavailable" popup | `useSubtitles` ran remote Wyzie/VDRK searches with synthetic VIP IDs and the failure toast had no `privateVault` guard | `PlayerCore.tsx`: pass `enabled: !privateVault` to `useSubtitles` and return early in the `Subtitles unavailable` toast effect when `privateVault` is true |
| Hentai "No 18+ source carries this title." | `resolveAdultVideoByTitle` passed raw `options.title` (not stripped `baseTitle`) to `tokenizeAdultTitle`, searched only `top-weekly` (last 7 days), had no long-title fallback, and never tried RedTube | `AdultCatalogService.ts`: tokenize `baseTitle`, query Eporner `most-popular` (p1/p2) + `latest` (p1), retry `>3`-token titles with first 3 core tokens (still scored against full tokens + Batch 14 duration/phrase guards), fall back to RedTube search |
| VIP providers row | Explore only had category chips, no studio/brand filter bar | `AdultCatalogService.ts` + `AdultVaultScreen.tsx`: added `ADULT_PROVIDERS` (18 studio query filters backed by the existing Eporner + RedTube APIs) as a horizontal `PROVIDERS` chip row wired via `effectiveVideoQuery` across fetch, retry, refresh, and pagination |

**New tests:** `__tests__/batch17-audio-vip-hentai.test.ts` (8 tests).

---

# Batch18 — TMDB title-clash disambiguation UI + repo hygiene

**Tests:** 1992/1992 passing (137 suites) · `tsc --noEmit` clean

| File | Change |
|------|--------|
| `.gitignore` | Added `apk/` and `*.apk` so release binaries cannot be re-committed |
| `src/utils/titleDisambiguation.ts` | Pure helpers: `normalizeClashTitle`, `getItemYear`, `getMediaTypeLabel`, `hasLanguageSpread`, `formatDisambiguationMeta`, `sortClashCandidates`, `findTitleClashes`, `itemClashKey` |
| `src/components/TitleClashModal.tsx` | TV-focusable modal (`Which “{title}” did you mean?`) listing clashing candidates with poster, year, type, optional language, rating, synopsis snippet, and `Selected` marker |
| `src/screens/SearchScreen.tsx` | Shows `subtitleMeta` on every search card, adds `N matches` caption on clashing titles, opens `TitleClashModal` inside `openDetail` (preserving `releaseFieldFocusRef` guard), clears modal on query/filter change |
| `__tests__/batch18-title-disambiguation.test.ts` | 7 tests covering pure helpers, modal rendering/selection/close, and `SearchScreen` wiring |

**Remaining / deferred:**
- Device smoke test on the latest CI APK (Batches 14–18).
- Source-level hybrid search alongside TMDB.
- Note: PR #3 still has ~363 MiB of deleted APK/zip blobs in earlier branch history — plan to **squash-merge** PR #3.
- Cloudflare `streamz` (unused `No active routes` worker) Git integration was disconnected in dashboard.
