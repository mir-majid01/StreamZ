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
| Verified Hindi dub is offered | **PASS** — log `list: ok 2 'Nova (Vidrock), Hindi (Tooniboy)'`; the Audio list carries a real Hindi entry, not a fake stub |
| Never silently substitutes a different title | **PASS** — when no source could start, the player showed an explicit "No video available — some sources were found, but none of them started playing", and did not fall back to a sample or an unrelated title |
| Playback of the Hindi source actually starts | **FAIL (upstream)** — every source failed to start (ExoPlayer error 23001 / 22004); see blocker 1 |
| Quality switch recovers to last working | not exercised — no source started, so there was nothing to switch from |
| Issue report is queued on failure | **FAIL (deployment)** — the client attempted the write and Firestore returned `PERMISSION_DENIED` at `issueReports/…`; see blocker 2 |
| Private-vault playback does not auto-report | covered by unit tests; not re-run on device this pass |

## Blockers found by the device pass

### 1. Tooniboy embed flow changed upstream (not a regression here)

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

### 2. Live Firestore does not have the `issueReports` rules

The repo's `firestore.rules` define `match /issueReports/{reportId}` with a
create rule (`signedIn() && userNotSuspended() && isValidIssueReport(...)`), and
the emulator suite passes 110/110. But the deployed ruleset rejects a correctly
signed-in client write, which means the live project is still on an earlier
ruleset that predates `issueReports`. The fix is `firebase deploy --only
firestore:rules` to project `streamz-c98b9`, which is outward-facing and is left
for owner approval.

Until blocker 2 is cleared, automatic issue reports cannot land in production
even though the client code, emulator tests, and admin viewer are all complete.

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
