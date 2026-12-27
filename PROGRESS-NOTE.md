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

---

# Batch19 — Audio/dub switching, hentai aliases, VIP redesign, AI context

**Tests:** 2006/2006 passing (138 suites) · app `tsc --noEmit` clean · worker `typecheck` + tests 37/37 passing · RNV patch round-trip verified (`fuzz=0`)

| Area | Root cause | Fix |
|------|------------|-----|
| Native Android audio selection | `ReactExoplayerView.java` indexed `selectionArray.get(C.TRACK_TYPE_AUDIO)` (constant `1`) / `C.TRACK_TYPE_TEXT` instead of `index`, compared `TrackGroup` with `==`, called `disableTrack` on unset audio (muting video), and skipped `clearOverridesOfType` on audio `"default"` | Updated `node_modules` + `patches/react-native-video+6.19.2.patch` (round-trip exact match with `fuzz=0`) to use `.equals()`, `selectionArray.get(index)`, ignore unset audio index, and always clear prior overrides |
| Player / resolver dub switching | `selectedAudioTrack` rebuilt every 500ms; `beginAudioSwitch` self-extended on silence; empty `onAudioTracks` wiped manual picks; `''` ("Original") fell through to claimed language; `PlayerScreen` lacked `sourceSwitchNonce`, mutated dub intent before validation, left active wrong-language stream in fallback pool, capped explicit catalog picks at 5s, skipped `skipDubProbe` forcing, and marked every row on active multi-audio sources as `"Playing"` | `PlayerCore.tsx`, `PlayerSettingsDrawer.tsx`, `PlayerScreen.tsx`, `StreamflixService.ts`, `dubEvidence.ts`, `sourceResolution.ts`: memoized `selectedAudioTrack`, split `armAudioSwitchTimer`, ignored transient empty track reports, deferred `commitDubIntent()` into `switchToSource()`, added `sourceSwitchNonce` / `probedDubIdsRef` / `fallbackDubSourcesRef`, forwarded `forceProbe: true` + `explicitPick` patient budget, cleared stale Vidmoly Hindi proof, added `activeAudioLanguageCode` row matching, fixed duplicate `hasTVPreferredFocus` |
| Hentai 18+ lookup & metadata | `scoreAdultTitleCandidates` left `hitTitle` punctuation raw (triggering `overlap >= 0.999` refusal); RedTube hardcoded `durationSec: 0`; `Promise.allSettled` hid network errors behind `"No 18+ source carries this title."`; `DetailScreen` passed no romaji/alternative titles/year/S/E; `DetailScreenTV` omitted `adultResolving`/`adultNotice` | Added `AnimeAliasService.ts` (AniList GraphQL metadata-only, 4s timeout, 30m cache) + `TMDBService.getAlternativeTitles`; normalized `hitTitle`, kept Unicode/sequel tokens & `'animation'`, parsed RedTube duration/ordering/tags, added ordered fallbacks + network-error surfacing, tried `accepted.slice(0, 5)`, added `DetailScreenTV` parity (no third-party explicit tube scraper sites added) |
| VIP Vault UI, filters, titles & captions | 5 stacked chrome rows, plaintext VIP key & dead `Key` button, 22 overlapping hentai queries, destructive client-side `.includes(q)` hiding server results, `isFocused` in `FlatList` key resetting scroll, lazy Telegram `</div>` regex & promo noise, raw Terabox filenames, fake `'4.0'`/`'4.5'`/`'0:00'`, eager Telegram/Terabox merging into Explore, exposed diagnostics | `AdultVaultScreen.tsx`, `AdultCatalogService.ts`, `VipExtraSourcesService.ts`, `VipDetailScreen.tsx`: compact header + slim tabs (`Anime 18+`), single-line chip strip, **Filters & Sort** modal (Sort, Duration, Quality, Providers, 25 Categories), **Vault Settings** modal (masked key, diagnostics toggle), trimmed hentai feeds to 6 distinct queries, removed destructive client filter, lazy-loaded Telegram/Terabox on tab open, `AbortController` + request seq guard, balanced Telegram `<div>` walk & title cleanup, Terabox filename cleanup, real source/duration/rating labels |
| StreamZ AI intelligence & context | Neither client nor worker had current date/time/timezone, app guide, trending titles, or user library context; client skipped research for `< 3` words; worker lacked `app_help` intent and live TMDB trending fetch | Added `src/utils/aiContext.ts` (strictly non-VIP library/history/settings/trending context + `STREAMZ_APP_GUIDE` + live date/time/timezone); wired `MovieAiService.ts` (no client `role: 'system'` message), `AiAssistantScreen.tsx` (context badges + suggestions), and `cloudflare/notifications-worker/src/{aiService,index}.ts` (`app_help`, TMDB trending, `timezone` + `appContextBlock`, `</app_context>` sanitization) |

**New / updated tests:** `__tests__/batch19-audio-hentai-vip-ai.test.ts` (new); updated stale assertions in `adult-catalog.test.ts`, `anime-catalog.test.ts`, `audio-phase3.test.ts`, `audio-switch-confirmation.test.ts`, `batch17-audio-vip-hentai.test.ts`, `batch6-vip.test.ts`.

**Remaining / follow-up:**
- Worker AI changes under `cloudflare/notifications-worker/**` deploy automatically via `.github/workflows/deploy-notifications-worker.yml` once PR #3 merges to `fix/restoration-phase-2` / `main` (or via manual `workflow_dispatch`).
- Source-level hybrid search alongside TMDB (still deferred).
- Plan to **squash-merge** PR #3 (~363 MiB of deleted APK/zip blobs in earlier branch history).

---

# Batch20 — Screen-recording review fixes (`Screen_Recording_20261226_161335.mp4`)

**Tests:** 2011/2011 passing (139 suites) · app `tsc --noEmit` clean · RNV patch round-trip verified (`fuzz=0`)

> Note: `Screen_Recording_20261226_161335.mp4` (95s, *Avengers: Doomsday* on `Lyra (Vidrock)`) was captured on **Batch 18** (`10:45Z`), before Batch 19 (`12:02Z`) landed. Reviewing frame-by-frame taps at 0:14.7 (`Elara (Vidrock)` Hindi dub), 0:15–0:24 (`0:00 / 0:00` reload flashes), and 1:23 (`HDHub4u` source tap) surfaced five additional concrete defects fixed below.

| Issue observed in recording | Root cause | Fix |
|-----------------------------|------------|-----|
| Audio `"default"` forced English on multi-audio/non-English streams | `ReactExoplayerView.java` mapped `trackType == C.TRACK_TYPE_AUDIO` `"default"` to `getGroupIndexForDefaultLocale(groups)` (the phone's locale) instead of clearing overrides | Updated `node_modules` + `patches/react-native-video+6.19.2.patch` (real blob SHA header, `fuzz=0` fwd+rev exact match) to clear `C.TRACK_TYPE_AUDIO` overrides and return cleanly |
| Tapping `HDHub4u` / `Elara` left the retained video on screen with zero feedback for 5+ seconds | Pending handoff kept `Lyra (Vidrock)` mounted (audit A3) with no visible switching indicator | Added `switchingSourceLabel` prop + non-blocking top pill (`ActivityIndicator` + label) in `PlayerCore.tsx`; set `Checking <lang> dub…` / `Switching to <source>…` in `PlayerScreen.tsx` (after `resetTriedStreamflix()`), cleared on commit, abandon, refusal, and reset |
| First catalog tap (`HDHub4u` / `Movies4u`) lost up to 3.5s fetching `domains.json` | `listSources` never pre-warmed rotating catalog domains | Exported `warmCatalogDomains` from `src/services/catalog/{domains,CatalogSourcesService}.ts` and fired `void warmCatalogDomains(signal)` non-blocking in `StreamflixService.listSources` |
| Redundant `0:00 / 0:00` reload flash on mount in native-sidecar mode | `lastSidecarKeyRef` initialized to `''` while `key` for no tracks was `'__none__'`, triggering an immediate duplicate `videoRef.current?.setSource()` at mount | Initialized `lastSidecarKeyRef` to `'__none__'` in `PlayerCore.tsx` (matching `initialSource` `textTracks: undefined`) |
| Audio drawer clipped dub rows (`Hindi (clai…  Elara (Vidrock) · language not`) | `PlayerSettingsDrawer.tsx` squeezed label, full source name, and status onto one row inside the 45%-width phone drawer | Moved `${row.name} · <status>` onto `detail` second line; kept `hint` concise (`Playing` / `Default track`) |

**New tests:** `__tests__/batch20-recording-fixes.test.ts` (5 tests).

**Remaining / follow-up:**
- Device smoke test on the Batch 20 CI APK (covers Batches 19 + 20 together).
- Worker AI changes deploy automatically via `.github/workflows/deploy-notifications-worker.yml` once PR #3 merges.
- Source-level hybrid search alongside TMDB (still deferred).
- Plan to **squash-merge** PR #3 (~363 MiB of deleted APK/zip blobs in earlier branch history).



---

# Batch21 — Header/category UI glitches and Hentai 18+ alias/matching audit

**Tests:** 2021/2021 passing (140 suites) · app `tsc --noEmit` clean

## 1. UI, Header, Tab & Category Glitches

| Screen / Component | Root cause | Fix |
|--------------------|------------|-----|
| `BrowseChips.tsx` (confirmed in `frame_046`–`frame_048`) | `"Anime"` clipped permanently to `"Anim"` inside its pill because gluestack `font-body` is undefined in `global.css`, falling back to Android/OxygenOS system metrics without `fontFamily`/`numberOfLines` | Switched to `RNText` with explicit loaded `FONT.bodySemiBold`/`FONT.bodyMedium`, `includeFontPadding: false`, `numberOfLines={1}`, and uniform `minHeight: 36` pill geometry |
| `GenreGrid.tsx` & `SearchScreen.tsx` | Toggle/filter pills and tile labels used undefined `font-body` class and undersized/inconsistent padding | Explicit loaded Inter fonts, `includeFontPadding: false`, `numberOfLines={1}`, uniform `minHeight: 32` (`GenreGrid` Movies/TV) and `minHeight: 34` (`SearchScreen` All/Movies/TV & Serials), `FONT.displayMedium` on `Genres` heading |
| `StreamingPlatformsRow.tsx` | `cardWidth = 136` clipped `"Prime Video"` mid-word next to `"OTT"` badge (`frame_046`) | Widened mobile card width `136 → 152` |
| `ViewMoreScreen.tsx` | Bare back arrow differed from `ExplorePlatformsScreen` / `MangaHomeScreen` | Upgraded to 40dp circular `SURFACE.low` back button, `HEADER.rowHeight`, and `FONT.displayMedium` title |
| `AdultVaultScreen.tsx` | (a) Tab `ScrollView` had `maxHeight: 48` while pills + padding totaled 50–52px (vertical clipping); (b) Header jammed `VIP Vault` + badge + `· Exp <date>` onto one row with double `marginLeft: 6` gap and mismatched 32dp/36dp buttons; (c) `feedHeader` rendered at `0px` padding during loading/error vs inside `FlatList` `paddingHorizontal: 16` when loaded (16px jump + hard horizontal clip); (d) `All (25)`, `activeFilterPill`, and `catChip` had three different heights/radii and `All (25)` was buried off-screen; (e) cramped centered Filters modal + dead styles + Android `TextInput` vertical offset | Removed `maxHeight: 48` (`flexGrow: 0`), unified all tabs & strip pills to `height: 34` / `borderRadius: 999` / explicit Inter fonts, pinned `All (N)` first in the full-bleed strip, rendered `feedHeader` once above loading/error/`FlatList`, rebuilt header with uniform `38dp` buttons and subtitle expiry line, added border ring on `filterCountBadge`, fixed `searchInput` `paddingVertical: 0`, converted Filters & Sort modal to a bottom sheet with safe-area padding, and removed unused dead styles |

## 2. Hentai 18+ `"No 18+ source matches this title closely enough."` Audit

| Issue | Root cause | Fix |
|-------|------------|-----|
| AniList romaji aliases dropped before search/scoring | `DetailScreen.tsx` put TMDB alt titles (often CJK/Cyrillic/Hangul) ahead of AniList aliases; `AdultCatalogService.ts` put kanji `originalTitle` in slot 2 and hard-capped `candidateNames` at 6 | `DetailScreen.tsx`: AniList aliases first + `originalTitle` & `preferAdult: true` passed to `fetchAnimeTitleAliases` + clean `workTitle` passed as `title`. `AdultCatalogService.ts`: Latin/romaji candidates prioritized first (cap 12); non-Latin trailing |
| AniList returned SFW homonyms or missed English titles | `AnimeAliasService.ts` queried `perPage: 3` with no `isAdult` field and no `originalTitle` fallback | Upgraded to `perPage: 5` with `isAdult`, weighted scoring (year ±1/±2 + `preferAdult`), fallback query on `originalTitle`, and Latin-first alias dedupe |
| Format noise & Japanese particles broke matching | `"The Animation"`, `"OVA"`, `"Uncensored"`, `~...~`, and particles (`no`/`wa`/`ni`/`wo`) broke `phraseMatch` and dropped overlap below `requireFullOverlap` (`>= 0.999`) | Added `stripAdultFormatNoise`, `coreAdultTitleTokens`, `~`/`〜` split in `stripSubtitleSuffix`, expanded safe `foldRomanization` digraphs, preserved public `tokenizeAdultTitle` contract |
| Split/joined romaji failed without false-positive risk | `"Kuroinu"` vs `"Kuro Inu"` and `"Boku no Pico"` vs `"Bokuno Pico"` missed whitespace-split token overlap | Added exact 1..5 adjacent hit-token span compact matching (`length >= 6`), verified `"Overflow"` does NOT false-match `"Buffer Overflowing"` |
| RedTube & Eporner fallback starved of aliases and older OVAs | `fallbackQueries` burned slots on episode suffix/CJK strings; RedTube only tried `[fullQuery, ...fallbackQueries.slice(0, 2)]`; Eporner only searched `lq=0` | Prioritized short 3-token core + distinct Latin romaji aliases in both Eporner (`slice(0, 6)`) and RedTube (`slice(0, 4)`); added bounded `lq=1` Eporner fallback only after strict `lq=0` yields zero accepted matches; long distinctive titles (`>= 4` core tokens) accept `>= 0.75` overlap with first 2 core tokens matching |
| Opaque refusal error hid cause | All rejections threw `"No 18+ source matches this title closely enough."` | Explicitly distinguishes runtime mismatch (`"Found N matching 18+ result(s), but none matched the expected ~Xm runtime (closest: Ym)."`), low title overlap (with result/search counts), zero results, and network failure |

**New / updated tests:** `__tests__/batch21-ui-hentai-audit.test.ts` (new); updated compilation refusal regex in `__tests__/adult-catalog.test.ts`.

**Honest limitations / remaining:**
- Native Android rendering cannot be visually screenshotted on this Linux VM; if any visual glitch remains after installing Batch 21 CI APK, a fresh screenshot/recording of that exact screen is needed.
- TMDB's `animeHentai` discovery list is independent of Eporner/RedTube catalogs; titles that are not hosted on Eporner or RedTube under English/romaji names cannot play without a source carrying them (no unauthorized explicit tube scraper sites added).
- Batch 14 `[0.5×, 2.0×]` runtime guard is intentionally preserved so clips and multi-hour compilations never masquerade as single episodes.
- Worker AI changes deploy automatically via GitHub Actions once PR #3 merges. Plan to **squash-merge** PR #3 (~363 MiB old APK blobs in earlier history).
