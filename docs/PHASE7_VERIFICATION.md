# Phase 7 — Verification status

Core Playback Integrity mission, branch `fix/restoration-phase-2`.
Last updated 2026-12-20 against commit `a123b62`.

## Pass condition

- `tsc --noEmit` clean.
- Full Jest suite green.
- CI "Android CI" workflow succeeds on the branch and emits an installable APK.
- On-device: verified Hindi plays, fake stubs are hidden, quality switches
  recover, a remake is not substituted, an issue report is queued, and
  private-vault playback does not auto-report.

## Result

### Code and CI — passed

| Check | Result |
| --- | --- |
| TypeScript `tsc --noEmit` | clean, 0 errors |
| Full Jest suite | 84 suites / 1367 tests, all green |
| Integrity regression suite (`playback-integrity.test.ts`) | 15 / 15 pass |
| CI run 50655523685 — Tests and typecheck | success |
| CI run 50655523685 — Build APK | success |
| CI-built APK installed on device | size 60,785,830 B, matches the CI artifact |

### On-device — partially passed, two real blockers found

Run on the virtual screen (display 21, 918x2040) with the CI-built APK.

| Check | Outcome |
| --- | --- |
| Never silently substitutes a different title | **PASS** — when no source could start, the player showed an explicit "No video available — some sources were found, but none of them started playing", and did not fall back to a sample or an unrelated title |
| Playback of the Hindi source actually starts | **FAIL (upstream)** — every source failed to start (ExoPlayer error 23001 / 22004); see blocker 1 |
| Quality switch recovers to last working | not exercised — no source started, so there was nothing to switch from |
| Issue report is queued on failure | **PASS (after deploy)** — originally `PERMISSION_DENIED`; after the rules deploy a real `long_buffering` document landed in the live `issueReports` collection; see blocker 2 |
| Private-vault playback does not auto-report | covered by unit tests; not re-run on device this pass |

Note on the earlier "Hindi dub is offered" result: at that point the Tooniboy
source carried a declared Hindi label on a stub that could not resolve. The
fallback added below removes that claim whenever it cannot be proven, so the
current build does not offer Naruto as a Hindi dub at all.

## Blockers found by the device pass

### 1. Tooniboy embed flow changed upstream (not a regression here) — fallback added

The provider no longer serves the master manifest the extractor expects:

- Tooniboy search for "Naruto" returns Naruto Shippūden, not the original
  series; the original resolves only through the direct `/episode/naruto-1x1/`
  URL fallback (HTTP 200).
- The episode page now embeds `rubystm.com/e/<code>.html`, and `POST
  https://rubystm.com/dl` returns a 96 KB share/registration interstitial
  (`sr-earn-mode`, `streamruby.com/?op=registration`) with **no**
  `sources:[{file:…}]` block and no `.m3u8`.
- `extractTooniboy` therefore matches no master URL and resolves nothing for
  this title. This is provider drift; the fix belongs in the extractor (a new
  path to the player source), not in the ranking/quality/identity work.

### 2. ~~Live Firestore does not have the `issueReports` rules~~ — RESOLVED

Originally the deployed ruleset rejected a correctly signed-in client write with
`PERMISSION_DENIED`, i.e. the live project was on an earlier ruleset that
predated `issueReports`.

`firebase deploy --only firestore:rules --project streamz-c98b9` was run with
owner approval and released the repo ruleset. Verified end-to-end afterwards:
playing Naruto to a failover exhaustion produced a real document in the live
`issueReports` collection —

```
kind=long_buffering | title=Naruto | appVersion=2.3.30 | status=open
message="Playback did not start within 15s"
```

Automatic issue reporting now works in production, not just in the emulator.

## Tooniboy fallback added after the device pass

The episode page still embeds Vidmoly next to the dead StreamRuby chain, and
Vidmoly still serves a working master. `extractTooniboy` now follows it after
the StreamRuby chain fails.

Vidmoly cannot prove Hindi, and the code says so rather than pretending
otherwise: its masters mux a **single untagged AAC track into each segment**
and publish **no `EXT-X-MEDIA` audio group**, so `tooniboyManifestHasHindiDefault`
can never match. Sampled live across four anime episodes (Naruto,
Naruto Shippūden, Jujutsu Kaisen and Skibidi): **0 audio groups** in every one.
The muxed track carries no `language` tag either (checked with ffprobe on a
downloaded segment).

So an unproven Vidmoly master is returned as a playable stream with **both the
Hindi language and the "Hindi" in its name stripped** (`Tooniboy (unverified
audio)`). The ranker and the Audio drawer therefore cannot sell it as a dub it
never verified. A master that does prove a default Hindi track keeps the full
dub identity.

Consequence, stated plainly: **Naruto has no verified Hindi dub today.** The
app now plays it from an honestly-labelled source instead of claiming a dub,
which is the mission's rule applied literally.

## Defects this phase closed in code

1. **Fake dub availability** — unverified language claims get no
   preferred-language bonus, and every unverified claim is labelled
   `(unverified)` / "not probe-verified" in every audio tier.
2. **Quality switching stability** — only URI-backed, active, or probe-verified
   sources are advertised as quality options.
3. **Content identity** — a differing year scores 0 (remake rejected); a
   one-sided year mismatch scores 60 (ambiguous); an ambiguous search refuses to
   play rather than substitute.
4. **Playback coordinator** — one resolution may commit at a time (epoch +
   mutex); stale results cannot overwrite a newer attempt.

## Real vs mocked

- **Real:** typecheck, unit/regression tests, the CI workflow, the APK it
  produced, and the on-device run above.
- **Mocked:** every provider response in Jest is a fixture; no test contacts a
  live provider. Live confirmation is the device pass, which is why blocker 1
  was only visible there.
- **Device:** exercised on the virtual screen. Hentai and VIP screens are not
  opened on device by policy.

## Phase 1.3 — the "server silently changed to ScreenScape" report

**Classification: physical-device test (virtual screen), plus static inspection.**

### What was claimed

That automatic failover was persisting a fallback server over the user's saved
preference, so Settings began reporting ScreenScape after a session in which the
user had chosen Streamflix.

### Static inspection — the claim is not reproducible in code

`useServers().setActive` is the only writer of the persisted preference, and it
is called from exactly one place in the player: `switchToServer(id, …)` when the
caller passes `{ persist: true }`. Only `handleSelectServer` (an explicit user
tap on a server row) passes it. `tryNextServer` — the automatic failover path —
calls `switchToServer(next.id, …)` with no `persist`, and sets the session-only
`sessionServerId` instead.

### Device experiment — the persisted preference survives a full failover cycle

Run on the installed 2.3.30 build, virtual screen:

1. **Baseline.** Settings → Playback server read `Streamflix`.
2. **Explicit user switch.** Tapped the `ScreenScape` row. Settings then read
   `ScreenScape` — the one path that is supposed to persist, and it did.
3. **Failover stress.** Force-stopped the app, relaunched (to prove the value
   came from storage), opened the hero title, and let it play through a complete
   failure: listing succeeded (25 candidates), every REST resolver failed
   (`meowtv: http 410`, four WebView scrapers cancelled on the first-contact
   deadline), the last WebView timed out after 16 s, and the app reached
   "No video available".
4. **Re-read Settings after the failure.** It still read `ScreenScape` — the
   value the user set in step 2, not any of the servers failover tried.

So the report was a misreading of a real symptom: the user pressed Play on
Streamflix, the app failed over through other servers, and the *Settings screen*
kept showing the last server they had explicitly chosen. No preference was
written by failover.

### What was actually wrong (and is now fixed)

The failure was not preference corruption; it was that **nothing in the product
could state which server was preferred, which was being attempted, which was
playing, and why a fallback was happening.** With only "the active server" on
screen, an automatic failover and a deliberate switch were indistinguishable —
which is exactly why the report concluded the preference had been rewritten.

- `src/utils/playbackHandoff.ts` now models preferred / attempting / playing as
  separate values with an explicit `reason`, and `describePlaybackStatus`
  renders them. `playing` requires an observed first frame; a resolved URL alone
  prints `not playing`.
- The developer rail (`ServerLoadingSideNav`) shows the four rows while
  resolving, so the next investigation does not have to infer them from logs.
- 5 tests in `__tests__/playback-handoff.test.ts` pin the surface, including
  that a fallback is labelled with its reason rather than appearing as a silent
  difference.

### Not yet done

The controlled public HLS harness (test assets behind a hook) has not been
built, so audio/subtitle/quality verification against known-good streams is
still outstanding. The failover experiment above reached failure on live
providers, which proves the preference path but not playback integrity.

