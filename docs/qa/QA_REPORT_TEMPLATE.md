# StreamZ QA Report — Template

Copy this structure for each QA pass. Delete placeholder guidance before publishing.

## 1. Scope and environment

- Commit/branch: `<sha>` (`<branch>`)
- App version tested on device: `<versionName (versionCode)>`; mismatch with HEAD: `<yes/no/details>`
- Date/time and operator:
- Environment:
  - TypeScript: PASS/FAIL `<command, summary>`
  - Jest: PASS/FAIL `<suites/tests>`
  - Rules/functions emulator: PASS/FAIL/NOT RUN `<reason>`
  - Worker tests: PASS/FAIL/NOT RUN `<reason>`
  - Android Gradle build/emulator: BLOCKED `<reason>`
  - Maestro CLI: NOT INSTALLED `<equivalent MCP execution performed: yes/no>`
- Device: model, Android version/API, resolution; virtual vs main screen.
- Areas excluded or not verifiable in this environment:

## 2. Executive summary

- Total confirmed defects: Critical X / High X / Medium X / Low X
- Fixed and verified: X | Open: X | Suspected risks: X
- Top user-impacting findings:
- Verification constraints affecting confidence:

## 3. Confirmed defects

Group by severity: **Critical**, **High**, **Medium**, **Low**. For each:

### QA-<ID> [Severity] Title

- **Area / component:** e.g. Home / `src/hooks/useHomeData.tsx:123`
- **Status:** Open / Fixed & verified / Fixed, awaiting device rebuild
- **Repro steps:**
  1. ...
- **Expected:** ...
- **Actual (evidence):** test name/output, logcat line, UI tree text/bounds, screenshot observation
- **Root cause:** exact code path and why it fails
- **Fix applied:** files changed and summary (or recommended fix if open)
- **Verification:** failing-before evidence; passing-after test/command; tsc/Jest totals; device re-check

## 4. Suspected risks (not reproduced)

| ID | Severity (est.) | Area / file:line | Risk description | Why suspected | Suggested validation |
| --- | --- | --- | --- | --- | --- |
| R-1 | Medium | `path:line` | ... | ... | ... |

## 5. Area-by-area audit results

Summarize findings/health for each required area, noting confirmed issues by ID, checks performed, and residual risk:

| Area | Checks performed | Confirmed issues | Suspected risks | Notes |
| --- | --- | --- | --- | --- |
| Auth / account | | | | |
| Home / bottom nav | | | | |
| Provider discovery | | | | |
| Search / discovery | | | | |
| Movie / TV detail | | | | |
| Playback / controls | | | | |
| Continue Watching / My List | | | | |
| AI finder / NVIDIA | | | | |
| Image uploads / chat history | | | | |
| Firebase Auth/Firestore/FCM | | | | |
| Cloudflare Worker | | | | |
| Network / error handling | | | | |
| Android permissions / native modules | | | | |
| Back button | | | | |
| Keyboard interactions | | | | |
| Loading / empty / offline states | | | | |
| Android TV / D-pad | | | | |

## 6. Test execution record

### 6.1 Automated checks

| Command | Result | Output summary |
| --- | --- | --- |
| `tsc --noEmit` (mirror) | | |
| `jest --runInBand` (mirror) | | |
| New/updated regression tests | | |
| Rules emulator tests | | |
| Worker tests | | |
| Functions typecheck | | |

### 6.2 Device / E2E flows

| Flow | How executed | Result | Evidence |
| --- | --- | --- | --- |
| Launch/Home | MCP virtual screen / Maestro | PASS/FAIL/BLOCKED | version, UI tree/screenshot |
| Search | | | |
| Tabs | | | |
| Detail | | | |
| Player/back | | | |
| AI finder | | | |
| Settings | | | |
| Offline/resume | | | |
| TV/D-pad | | | |

## 7. Changes made

- Commits/files changed:
- New tests added:
- New QA artifacts (skills, e2e flows, docs):
- Confirmation that existing behavior/test invariants were preserved:

## 8. Remaining work / recommended next steps

- Device rebuild verification queue (items fixed in source but not installable here)
- CI adoption (ESLint/RNTL/Maestro/Crashlytics/Profiler per `docs/qa/QA_TOOLING.md`)
- Open defects and suspected risks to validate
