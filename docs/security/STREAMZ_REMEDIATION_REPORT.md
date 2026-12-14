# StreamZ — Security Remediation Report (Phase 6)

**Date:** 2026-12-14  
**Repository:** `mir-majid01/StreamZ` (`/storage/emulated/0/Download/Modifications/streamz`, branch `fix/restoration-phase-2`)  
**Baseline Reference:** [STREAMZ_SECURITY_AUDIT.md](./STREAMZ_SECURITY_AUDIT.md)  
**Deployment Status:** **NOT DEPLOYED** — All changes remain staged locally in git pending explicit review, credential rotation, CI release build, and Firebase/Worker deployment approval.

---

## 1. Remediated Findings Summary

| Audit ID | Severity | Vulnerability / Weakness | Files Changed | Verification |
|---|---|---|---|---|
| **HIGH-F1** | High | Suspended/disabled users could self-reactivate or claim `UNUSED` keys | `firestore.rules` | Firestore Emulator (`98/98` pass) |
| **HIGH-F3** | High | `validate()` & `validateVipAccess()` omitted `installationId` binding checks | `src/firebase/subscriptions/api.ts`, `src/firebase/vip/api.ts` | Jest (`__tests__/phase1a-api.test.ts`, `955/955` total) |
| **HIGH-B1** | High | Any signed-in user could subscribe to admin FCM topics via `/devices/register` | `cloudflare/notifications-worker/src/index.ts` | Worker tests (`12/12` pass) |
| **HIGH-B2** | High | `/ai-chat` accepted caller `system` prompts, arbitrary `role`/`model`, unbounded input & lacked timeouts | `cloudflare/notifications-worker/src/index.ts`, `src/aiService.ts`, `src/services/MovieAiService.ts` | Worker tests + Jest (`streamz-ai.test.ts`) |
| **HIGH-B3** | High | `/ai-chat` lacked rate limiting & active subscription verification | `cloudflare/notifications-worker/src/index.ts`, `src/aiService.ts` | Worker tests (`12/12` pass) |
| **HIGH-B4** | High | `/ai-chat` read Firestore/OAuth before auth check; `GET /ai/config` was uncached | `cloudflare/notifications-worker/src/index.ts`, `src/aiService.ts` | Worker tests (`12/12` pass) |
| **HIGH-B5** | High | `manager` role could invoke admin-only VIP mint/revoke/catalog & AI config endpoints | `cloudflare/notifications-worker/src/googleAuth.ts`, `src/index.ts` | Worker `tsc` + unit inspection |
| **HIGH-B6** | High | `config/notificationState` & arbitrary `config/*` docs readable by any signed-in user | `firestore.rules` | Firestore Emulator (`98/98` pass) |
| **HIGH-B7** | High | `party-server` SSRF filter bypassable (`[::1]`, `[::ffff:*]`, CGNAT, redirects, HLS/subtitles) | `party-server/server.mjs` | Node syntax check + 20-host filter check |
| **HIGH-A1** | High | `WebViewScraper` allowed `originWhitelist={['*']}`, arbitrary URL schemes & file access | `src/components/player/WebViewScraper.tsx` | Jest (`__tests__/security-hardening.test.ts`) |
| **HIGH-A2** | High | Worker, NVIDIA NIM, TVMaze & Wikipedia domains lacked HTTPS pinning; `safeHttpsUrl` permitted HTTP | `android/app/src/main/res/xml/network_security_config.xml`, `src/services/AdultCatalogService.ts` | XML validation + Jest (`vip-vault.test.ts`) |
| **HIGH-A3** | High | Personal NVIDIA API key stored in plaintext `AsyncStorage` | `src/services/MovieAiService.ts` | Jest (`streamz-ai.test.ts` migration test) |
| **MED-F1** | Medium | `vipKeys/{keyId}` `allow get` leaked keys to any signed-in user (including suspended) | `firestore.rules` | Firestore Emulator (`98/98` pass) |
| **MED-F2** | Medium | `SessionProvider.refresh()` loop, account-switch race & fail-open on revoked tokens | `src/firebase/auth/SessionProvider.tsx` | TypeScript + Jest suite |
| **MED-F3** | Medium | Unsigned VIP session cache in `AsyncStorage` & negative clock delta acceptance | `src/firebase/vip/api.ts` | TypeScript + Jest suite |
| **MED-F4** | Medium | `users/{uid}` `create` omitted `hasOnly` & bounds, allowing `role`/`vip*` injection | `firestore.rules` | Firestore Emulator (`98/98` pass) |
| **MED-F5** | Medium | Missing field allowlists, size bounds & immutability on keys, `devices`, `watchSessions`, `userDailyStats` | `firestore.rules` | Firestore Emulator (`98/98` pass) |
| **MED-F6** | Medium | `signOut()` leaked `user-${uid}` FCM subscriptions, VIP cache & personal NVIDIA key | `src/firebase/auth/googleAuth.ts`, `src/services/PushNotificationService.ts`, `cloudflare/notifications-worker/src/fcm.ts`, `index.ts` | Jest (`security-hardening.test.ts`) + Worker `tsc` |
| **MED-F8** | Medium | `manager` could disable staff accounts or extend `expiresAt` arbitrarily | `firestore.rules`, `cloudflare/notifications-worker/src/vipAdmin.ts` | Firestore Emulator (`98/98` pass) |
| **MED-F9** | Medium | `validate()` treated missing `subscriptionKeys/{id}` on unexpired accounts softly | `src/firebase/subscriptions/api.ts` | Jest (`phase1a-api.test.ts`) |
| **MED-B2** | Medium | `party-server` WebSocket lacked `maxPayload` cap (`128 KB` added) | `party-server/server.mjs` | Node syntax check |
| **MED-B3** | Medium | Party web `<iframe>` lacked `sandbox`, `referrerPolicy`, and HTTPS validation | `party-server/web/src/components/WatchPlayer.tsx`, `party-server/server.mjs` | Inspection + `server.mjs` syntax check |
| **MED-B4** | Medium | Worker leaked up to 350 chars of upstream error bodies to HTTP clients | `cloudflare/notifications-worker/src/index.ts` | Worker tests (`12/12` pass) |
| **MED-B5** | Medium | Worker console lacked CSP/anti-framing headers, HTML-escaping & strict admin CORS | `cloudflare/notifications-worker/src/index.ts`, `consoleHtml.ts` | Worker tests (`12/12` pass) |
| **MED-A2** | Medium | `ChangelogMarkdown` & `UpdateService` passed unvalidated URLs to `Linking.openURL` / `downloadApk` | `src/components/ChangelogMarkdown.tsx`, `src/services/UpdateService.ts` | Jest (`security-hardening.test.ts`) |
| **MED-A5** | Medium *(partial)* | `DohDns.kt` & `googleAuth.ts` logged errors unconditionally in release builds | `android/app/src/main/java/stream/z/DohDns.kt`, `src/firebase/auth/googleAuth.ts` | Code inspection (`BuildConfig.DEBUG` / `__DEV__`) |
| **LOW-3** | Low | `AdultCatalogService` accepted HTTP & unencoded video IDs in embeds | `src/services/AdultCatalogService.ts` | Jest (`vip-vault.test.ts`, `adult-catalog.test.ts`) |
| **LOW-5** | Low *(partial)* | `revokeVipKey()` cleared newer bound VIP key on `users/{uid}` without equality check | `cloudflare/notifications-worker/src/vipAdmin.ts` | Worker tests (`12/12` pass) |
| **LOW-6** | Low | `publish-release-policy.mjs` preferred `--token` CLI arg & used unsafe quoting | `scripts/publish-release-policy.mjs` | Inspection + TypeScript/repo scripts |
| **LOW-7** | Low *(partial)* | VIP key input unmasked (`secureTextEntry` added); background VIP fetch cancellation popped system alerts over Home | `src/components/VipUnlockModal.tsx`, `src/screens/AdultVaultScreen.tsx` | Jest (`security-hardening.test.ts`) |
| **LOW-8** | Low | `DohDns.kt` interpolated raw hostnames directly into DoH query URL | `android/app/src/main/java/stream/z/DohDns.kt` | Code inspection (`HttpUrl.Builder.addQueryParameter`) |
| **LOW-11** | Low | `ApkIntegrityModule` accepted multi-signer APKs; `retryInstall` skipped APK verification | `modules/apk-integrity/android/src/main/java/expo/modules/apkintegrity/ApkIntegrityModule.kt`, `src/components/UpdateModal.tsx` | Jest (`security-hardening.test.ts`) |

---

## 2. Detailed Notes on Key Fixes

### A. Firestore Security Rules (`firestore.rules` + `__tests__/rules/firestore.rules.test.ts`)
Authored cleanly via the specialized `firestore-rules-author` subagent and verified against the local Firebase Firestore Emulator (`98/98` tests passing):
- **`config/{docId}` allowlist (`HIGH-B6`):** Replaced `docId != 'notificationState' && signedIn()` with an explicit allowlist: `allow get: if (docId == 'app' && signedIn()) || (docId == 'notificationState' && isStaff());`, denying list/delete and denying `config/ai`, `config/secrets`, etc. to all clients including staff.
- **Anti-escalation & `banned` locks (`HIGH-F1`, `MED-F4`, `MED-F8`):** `userDocIsActive(u)` rejects suspended, disabled, and `banned == true` accounts across heartbeats, key activations, VIP validation, and AI history. `users/{uid}` `create` pins `uid`, `email`, `status == 'active'`, `installationRotations == 0`, and blocks `role`/`isAdmin`/`vipKeyId`/`vipExpiresAt`. `managers` are prevented from modifying staff/admin user docs or extending `expiresAt` past 10 years.
- **AI Conversation Isolation & Expression Budget (`isValidAiMessage`):** `users/{uid}/aiConversations/{convId}` and `/messages/{msgId}` enforce strict owner-only access (`isOwner(uid) && userNotSuspended()`), immutable `createdAt`/`role`, HTTPS-only source URLs (`<= 8` items), valid TMDB matches (`<= 5` items), parent existence on message create (`existsAfter`), and compact CEL AST checks verified in the emulator at full 8-source + 5-match message capacity under Firestore's 1,000-expression cap.
- **Internal collections locked down:** Explicit `allow read, write: if false;` rules for `admins/{docId}`, `notificationState/{docId}`, `watchParties/{docId}`, `telemetry/{docId}`, and unused per-user subcollections (`users/{uid}/{devices,watchHistory,favorites}`).

### B. Cloudflare Worker & Shared AI Gateway
- **Auth-first & RBAC split (`googleAuth.ts`, `index.ts`):** `POST /ai-chat` verifies the caller's Firebase ID Token **before** any Firestore or OAuth lookup, enforces per-UID (`20/min`) and per-IP (`40/min`) rate limits, and verifies an active non-suspended subscription in Firestore (60s cache) for non-staff callers. `authorizeAdminRequest` now accepts `{ requireAdminRole: true }` to keep `manager` accounts out of `/vip/keys/generate`, `/vip/keys/revoke`, `/vip/catalog`, and `PUT /ai/config`.
- **FCM Topic Hardening (`fcm.ts`, `index.ts`):** Restricted `keys-stock`, `expirations`, and `abuse-signals` registration in `/devices/register` strictly to `admin`/`manager`; prevented custom notification `data` payloads from overwriting `title`, `body`, `topic`, or `tag`; added `/devices/unregister` used during client sign-out.
- **Admin Console Security (`consoleHtml.ts`, `index.ts`):** HTML-escaped `projectId`, replaced wildcard CORS on admin JSON responses with `no-store` + `nosniff`, and added `Content-Security-Policy`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer` headers on console HTML.

### C. Watch Party Server (`party-server/server.mjs` & `WatchPlayer.tsx`)
- Expanded `isBlockedPrivateHost` to catch IPv6 loopback (`::1`), IPv4-mapped IPv6 in both dotted and hex notation (`[::ffff:127.0.0.1]`, `[::ffff:7f00:1]`), CGNAT (`100.64.0.0/10`), ULA (`fc/fd`), link-local (`fe80::`), `0.*`, `127.*`, and trailing dots.
- Changed `serveMedia` fetches to `redirect: 'manual'` checking each redirect location host against `isBlockedPrivateHost`.
- Added `isBlockedPrivateHost` checks to `seedSourceHosts`, `rewriteHlsPlaylist`, WebSocket `source` (`https://` required), and WebSocket `subtitles` (`http(s)` required); set WebSocket `maxPayload: 128 * 1024`; added `sandbox` + `referrerPolicy="no-referrer"` + `^https://` guard on the embed `<iframe>`.

### D. Android & Mobile Client Hardening
- **`network_security_config.xml` & `AdultCatalogService.ts`:** Pinned `workers.dev`, `nvidia.com`, `tvmaze.com`, and `wikipedia.org` to `cleartextTrafficPermitted="false"`; forced HTTPS-only URLs in `safeHttpsUrl` and private VIP stream resolution + `encodeURIComponent(cleanId)`.
- **`DohDns.kt` & `ApkIntegrityModule.kt`:** Constructed DoH URLs cleanly with `HttpUrl.Builder.addQueryParameter`, gated `Log.w` behind `BuildConfig.DEBUG`, and refused multi-signer APKs (`signingInfo.hasMultipleSigners()`).
- **`AdultVaultScreen.tsx` & `VipUnlockModal.tsx`:** Masked VIP key input (`secureTextEntry`); eliminated raw system `Alert.alert` dialogs on VIP stream/download errors and ignored aborted/backgrounded fetch cancellations so backgrounding the app in VIP never leaks an ugly `"Playback unavailable: fetch failed: Fetch request has been canceled"` popup onto the Home screen.

---

## 3. Open / Deferred Risks & Operational Actions Required

1. **Credential Rotation (CRITICAL Operational Step):** Before releasing, rotate the **NVIDIA API key**, **Cloudflare API token**, and **Firebase Service Account key** shared in prior troubleshooting sessions, then bind the new NVIDIA key via Cloudflare Worker Secret (`wrangler secret put NVIDIA_API_KEY`) and delete `notificationState/aiConfig` from Firestore (`MED-B1`).
2. **Watch Party (`party-server`):** Currently disabled in the mobile app (`FEATURES.watchParty = false`). Before ever re-enabling it, add per-room/play authentication tokens, async DNS-rebinding IP checks prior to `fetch`, and global `rooms` / streaming byte-budget limits (`MED-B2`).
3. **Spark-Plan Client Boundaries (`HIGH-F4`, `HIGH-F6`, `MED-F7`, `LOW-1`):** Because Firestore Spark plan has no Cloud Functions and third-party media scrapers execute on-device, APK integrity/attestation relies on client-side checks (Play Integrity / Firebase App Check is recommended if upgrading beyond Spark). Legacy `functions/` in `firebase.json` remains undeployed.
4. **Local Caches & R8/Babel (`MED-A3`, `MED-A4`, `MED-A5`, `LOW-9`):** Non-credential local caches (`watchHistory`, `VipFavoritesService`, `VipDownloadService`, `partyHostKeys`) are not yet UID-namespaced on shared devices; R8 minification and Babel `console.*` stripping remain disabled pending full release-APK QA.
5. **Transitive `npm audit` Vulnerabilities:** `npm audit` still reports `83` vulnerabilities in the full tree (`4 critical, 28 high, 51 moderate`) and `35` in `--omit=dev` (`3 critical, 20 high, 12 moderate`), primarily inside transitive build/Firebase-gRPC tooling (`cross-spawn`, `shell-quote`, `websocket-driver`, `tar`, `@grpc/grpc-js`). Address via targeted Expo SDK / `react-native-firebase` upgrades cleanly.
6. **Firestore Emulator Edge Note (`users/{uid}` fallback AST):** All `98/98` emulator tests passed cleanly; `39` intentionally denied adversarial `assertFails` writes targeting `/users/{uid}` `update` fell through all 5 `||` branches and hit Firestore's 1,000-expression cap on denial. Every authorized `assertSucceeds` update path (`heartbeat`, `activation`, `VIP bind`, `staff reset`, `admin role`) completed cleanly well within budget.
