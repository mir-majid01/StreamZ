---
name: firebase-security-audit
description: Audit StreamZ's Firebase Auth, Firestore rules/indexes, Cloud Functions, FCM, sealed credentials and Cloudflare Worker auth for authorization bypasses, IDOR, secret leakage, abuse/rate-limit gaps and rules-vs-client mismatches. Includes emulator-backed rules tests.
---

# Firebase Security Audit (StreamZ)

## Surfaces

- **Rules**: `firestore.rules` (~70 KB) + `firestore.indexes.json`. Every collection path and field predicate matters.
- **Functions**: `functions/src/` (activation keys, validation, VIP, account deletion, admin, watch sessions, notifications). Built separately with its own `tsconfig.json`; CI typechecks it separately.
- **Client auth/session**: `src/firebase/auth/SessionProvider.tsx`, `googleAuth.ts`, `accountDeletion.ts`, `src/firebase/subscriptions/` (API, offline cache, saved key, gate), `src/firebase/vip/`.
- **AI secrets & keys**: `src/services/MovieAiService.ts`, `src/services/AiConversationStore.ts`, `src/screens/AiAssistantScreen.tsx`, `src/config/env.ts`, `src/utils/apkIntegrity.ts`. NVIDIA/personal keys and sealed env credentials must never be logged or sent to untrusted endpoints.
- **FCM/push**: `src/services/PushNotificationService.ts`, `src/components/PushNotificationHandler.tsx`, `cloudflare/notifications-worker/`.
- **Cloudflare Worker**: `cloudflare/notifications-worker/src/` + `test/` + `wrangler.jsonc` (Node test runner: `tsc && node --test test/*.test.mjs` — check whether `node_modules`/`wrangler` exist in this environment before claiming tests ran; `dist/` exists prebuilt).
- **Android/Google config**: `android/app/google-services.json` is intentionally committed/public-by-design (per repo docs) — verify no private server keys (`*firebase-adminsdk*.json`, `.env`, service account JSON, keystores) are tracked. `.gitignore` lists them; still check `git ls-files`.
- **Prior audits**: `docs/security/STREAMZ_SECURITY_AUDIT.md`, `docs/security/STREAMZ_REMEDIATION_REPORT.md` describe earlier findings; verify whether fixes are actually present and regressions covered by tests (`security-hardening.test.ts`, `phase1a-*.test.ts`, `account-deletion.test.ts`, `vip-vault.test.ts`, `free-key.test.ts`, `__tests__/rules/firestore.rules.test.ts`).

## Audit method

1. **Map trust boundaries**: client (untrusted, can call Firestore REST/SDK directly with its ID token; rules are the only enforcement) → Cloud Functions callable/HTTP (verify App Check / auth / custom claims / rate limits per function) → Firestore Admin (bypasses rules; validate inputs) → Worker (shared secret / HMAC / JWT / CORS / method checks).
2. **Rules review**: for every `match /collection/{doc}` check:
   - `allow read/write` split properly; no blanket `allow read, write: if request.auth != null` on user data or admin collections.
   - Ownership checks compare `request.auth.uid` to a field the client cannot forge on create AND cannot change on update (diff via `request.resource.data` vs `resource.data`). Watch for mass-assignment of privilege fields (`role`, `status`, `vip`, `banned`, `subscription`, `expiresAt`, `credits`, `quota`).
   - Validation of every field type/range (`is int`, size limits) so clients cannot write huge docs or malformed data that crashes readers/functions.
   - Read/write surfaces exposed to other users (profiles, party rooms, watch sessions, usernames, invite codes) — can one user read/modify/delete another's doc (IDOR)?
   - Rules matching client/worker/function writes: compare actual document shapes in `src/` and `functions/src/` against rule predicates; mismatches cause production `permission-denied` even when code looks right, or force over-permissive rules.
   - Queries: rules requiring `resource.data.uid == request.auth.uid` must be paired with client `.where('uid','==', uid)` (and indexes) or queries fail; conversely verify a client query cannot read other users' docs.
   - Admin-only collections (keys, activation, config, notifications, deletions) must deny direct client access even to "active" users unless explicitly read-only and sanitized.
3. **Callable/function review**: authorization before action; IDOR on parameters (uid/email/key ids from request); server-side entitlement checks (subscription/VIP must be checked server-side, not trusted from client); input validation; replay/idempotency for key redemption/account deletion; rate limiting/abuse (key guessing, AI proxy credit abuse, notification spam); error messages must not leak secrets/stack traces; secrets from env/runtime config, never hardcoded.
4. **Deletion & revocation**: account deletion request/confirm flow consistent across functions + Firestore + Auth + Storage; token revocation after ban/subscription revocation (rules check `users/{uid}` status but cached tokens persist — evaluate whether client gate + token refresh + rules `userDocIsActive` cover it); offline cache sealed to signing cert cannot be replayed after logout/revocation (inspect `src/firebase/subscriptions/offlineCache.ts`, `gate.ts`).
5. **Secrets & logging**: grep for `console.log` of tokens/keys/emails, URLs with API keys (`api_key=`), keys in `EXPO_PUBLIC_*` that are meant to be secret (client bundles are extractable; APK sealing is obfuscation, not cryptographic secrecy against a determined owner — evaluate threat model and claim honestly). Verify `.env.example` contains no live secrets and `git ls-files` excludes real env/service-account files.
6. **FCM/worker**: verify worker authenticates callers (Firebase ID token verification / shared secret), validates payloads, limits recipients, does not expose admin console without auth (there is a large `consoleHtml.js` — check auth/CORS/CSRF/XSS), no open proxy/SSRF, no secrets in URLs/HTML.
7. **Tests**: run `node node_modules/typescript/bin/tsc --noEmit` and Jest in mirror. Rules tests: `__tests__/rules/firestore.rules.test.ts` uses `@firebase/rules-unit-testing` against the Firestore emulator (needs `firebase-tools` emulators, Java; may be unavailable offline — attempt in mirror if reasonably possible, otherwise report NOT RUN with reason and rely on static rule reasoning). `npm run test:rules` / `npm run test:emulator` (note `test:emulator` pattern expects `__tests__/functions` which does not exist currently — verify before citing). Functions build: `functions/node_modules` may be absent; use mirror `tsc -p functions/tsconfig.json` only if deps resolve.
8. **Minimal fixes + regression evidence**: rules changes need rules tests that fail before and pass after. Client changes need Jest tests. Never weaken rules to fix a client error without proving the operation is legitimate and scoped.

## Severity guidance

- Critical: unauthenticated/any-user access to keys, other users' data, admin actions; entitlement bypass; secret disclosure enabling backend compromise; account takeover.
- High: missing ownership check on a write, privilege field mass-assignment, server-trusted client entitlement, abuse-enabling unauthenticated endpoint, Open redirect/SSRF/XSS in worker console, deletion flow leaving data behind.
- Medium: missing field/size validation, weak rate limiting, token/log leakage of low-value identifiers, rules drift risk, offline-cache replay under realistic attacker.
- Low: defense-in-depth hardening, verbose errors, missing App Check, informational.

Every finding: file:line, exact rule/function branch, concrete attack/repro (request/response or test), prerequisites, confirmed vs suspected, impact, recommended minimal fix, status (fixed/verified/open/needs rebuild). State what could not be runtime-verified against live Firebase (never test against production data; use emulator/static analysis).
