# Phase 7 — Verification status

Core Playback Integrity mission, branch `fix/restoration-phase-2`.
Last updated 2026-12-20 against commit `a123b62`.

## What this phase proves

Phase 7 is the closing gate: confirm the six phases of playback-integrity work
hold together under the full suite, a real CI build, and an on-device
acceptance pass — and state plainly which checks are real and which are mocked.

## Pass condition

- `tsc --noEmit` clean.
- Full Jest suite green.
- CI "Android CI" workflow succeeds on the branch and emits an installable APK.
- On-device: verified Hindi plays, fake stubs are hidden, quality switches
  recover, a remake is not substituted, an issue report is queued, and
  private-vault playback does not auto-report.

## Result

| Check | Where it ran | Result |
| --- | --- | --- |
| TypeScript `tsc --noEmit` | local mirror | clean, 0 errors |
| Full Jest suite | local mirror | 84 suites / 1367 tests, all green |
| New integrity regression suite | local mirror | 15 / 15 pass |
| Branch pushed | `origin/fix/restoration-phase-2` | in sync at `a123b62` |
| CI "Android CI" build | GitHub Actions | see the run linked on the branch |
| On-device acceptance | virtual screen, `emulator-5554` | see checklist below |

### Mocked vs real

- **Real:** type check, unit/regression tests, the CI workflow, and the APK it
  produces are real artifacts — no mocks.
- **Mocked:** every provider response in the Jest suites is a fixture. No test
  contacts a live provider. The quality/ranking/identity logic is therefore
  proven against fixtures, not against live host behaviour; live confirmation
  is the device pass below.
- **Device:** playback is exercised end to end on the virtual screen. Hentai and
  VIP screens are deliberately not opened on device; VIP privacy and public
  catalog separation are proven by unit tests instead.

## Defects this phase closed

1. **Fake dub availability** — unverified language claims no longer receive the
   preferred-language bonus, and every unverified claim is labelled
   `(unverified)` / "not probe-verified" in every audio tier. A dead stub can no
   longer outrank or masquerade as a playable dub.
2. **Quality switching stability** — only URI-backed, active, or probe-verified
   sources are advertised as quality options, so an advertised 1080p can no
   longer fail the switch with no explanation.
3. **Content identity** — a title with a year that differs from the candidate
   scores 0 (remake rejected); a one-sided year mismatch scores 60 (ambiguous);
   an ambiguous search with multiple strong matches refuses to play rather than
   substitute a different title.
4. **Playback coordinator** — a single resolution attempt may commit at a time
   (epoch + mutex); stale slow resolutions cannot overwrite a newer attempt.

## On-device acceptance checklist

Run on the virtual screen with the release APK from the CI run.

- [ ] Search a known anime title, play an episode, open the Audio drawer: a
      probe-verified Hindi track is offered and selected.
- [ ] A title with a known dead Hindi stub shows no fake Hindi option.
- [ ] Switch quality: a failing switch falls back to the last working quality
      instead of stranding playback.
- [ ] Open a remade title: playback matches the requested title and year.
- [ ] Force a failure (airplane mode / bad host): an issue report is queued with
      logs and device/network details.
- [ ] Play something in the private vault: no issue report is queued.

## Known limits

- Real Firestore rules deployment and the admin custom-claim role remain
  outward-facing changes; they are documented and validated on the emulator,
  not applied to production without owner approval.
- The device pass runs on an emulator virtual screen, not physical hardware.
