# StreamZ — Comprehensive Security Audit Report (Phase 1, Read-Only)

**Audit Date:** 2026-12-14  
**Target Repository:** `mir-majid01/StreamZ` (`/storage/emulated/0/Download/Modifications/streamz`, branch `fix/restoration-phase-2`)  
**Standards Referenced:** OWASP ASVS 5.0, OWASP MASVS / MASTG, OWASP API Security Top 10  
**Scope Mode:** **Strict Read-Only** — no production code modified, no deployments executed, no Firebase rules altered, no credentials rotated, no account configurations changed. Zero secret values are printed in this report.

---

## 1. Executive Summary

StreamZ is a production-oriented Android streaming application built on **React Native `0.86.0`**, **Expo `~57.0.7`**, **React `19.2.3`**, and **Hermes** (note: earlier project assumptions referenced React Native `0.82.1`, which is outdated relative to `package.json:63`). It uses **Firebase Authentication (Google Sign-In only)**, **Cloud Firestore** (`firestore.rules` as the sole Spark-plan database gatekeeper), **Firebase Cloud Messaging**, a **Cloudflare Worker** (`streamz-notifications-worker`) holding a Firebase service account + shared `NVIDIA_API_KEY` proxy, and an optional **Watch Party Node.js server** (`party-server/server.mjs`).

### Findings Summary

| Severity | Confirmed | Potential / Hardening |
|---|---:|---:|
| **Critical** | 0 *(3 transitive dev/prod npm CVEs)* | 0 |
| **High** | 12 | 0 |
| **Medium** | 16 | 4 |
| **Low** | 12 | 5 |
| **Informational** | 0 | 7 |

### Top Immediate Priorities
1. **Account ban bypass (`HIGH-F1`):** Suspended/disabled users can self-reactivate by updating `users/{uid}.status = 'active'` or claiming an `UNUSED` subscription key.
2. **Admin FCM topic hijack (`HIGH-B1`):** Any authenticated user can subscribe to admin alert topics (`keys-stock`, `expirations`, `abuse-signals`) via `POST /devices/register`.
3. **Unrestricted AI proxy & quota drain (`HIGH-B2`, `HIGH-B3`, `HIGH-B4`):** `POST /ai-chat` forwards client-supplied `system` prompts, arbitrary `role`s, arbitrary `model`s, and unbounded `messages`, checks Firestore **before** auth, and enforces no rate limit or active-subscription check.
4. **RBAC privilege escalation (`HIGH-B5`):** `manager` tokens can bypass Firestore rules through the Cloudflare Worker to mint/revoke VIP keys, overwrite `vipConfig/catalog`, and overwrite/wipe the global `NVIDIA_API_KEY`.
5. **Cross-user ops/expiry leak (`HIGH-B6`):** `config/notificationState` is readable by any signed-in user via `firestore.rules:682`.
6. **`party-server` SSRF / open proxy (`HIGH-B7`):** Bypassable private-host filter (`[::1]`, `[::ffff:127.0.0.1]`, `127.0.0.2`), unchecked redirects, and unauthenticated `/play/*` session/source/subtitle registration.
7. **Device-binding bypass during validation (`HIGH-F3`)**, **client-side-only playback/VIP gating (`HIGH-F4`)**, **insecure `WebViewScraper` (`HIGH-A1`)**, **global cleartext traffic permitted (`HIGH-A2`)**, and **plaintext personal NVIDIA key in `AsyncStorage` (`HIGH-A3`)**.

---

## 2. Actual Architecture & Attack Surface

- **Mobile App (`stream.z`):** React Native `0.86.0` + Expo `~57.0.7` + Hermes (`package.json`). Entry `App.tsx`, navigation `src/navigation/AppNavigator.tsx`.
- **Authentication:** Google Sign-In only (`src/firebase/auth/googleAuth.ts`). No email/password auth, password reset, account linking, or in-app account deletion.
- **Database Authority:** Cloud Firestore (`firestore.rules`, Spark plan). No `storage.rules` or Firebase App Check configured.
- **Legacy Cloud Functions:** `functions/src/*` (documented undeployed, yet still listed in `firebase.json:6-12`).
- **Cloudflare Worker (`cloudflare/notifications-worker/`):**
  - Holds Firebase service account (`datastore` + `firebase.messaging` scopes) + shared `NVIDIA_API_KEY` (stored in `notificationState/aiConfig` Firestore doc or Worker secret `env.NVIDIA_API_KEY`).
  - Routes: `GET /`, `GET /console`, `GET /health`, `POST /devices/register`, `POST /broadcast`, `POST /cron/run`, `GET /vip/overview`, `POST /vip/keys/generate`, `POST /vip/keys/revoke`, `PUT /vip/catalog`, `GET /ai/config`, `PUT /ai/config`, `POST /ai-chat`.
- **Watch Party Server (`party-server/server.mjs`):** Optional Node.js HTTP/WebSocket server (`FEATURES.watchParty === false` currently in app).
- **WebViews:** `src/components/player/WebViewScraper.tsx` (untrusted third-party embed pages) and `src/components/TrailerWebView.tsx` (`react-native-youtube-iframe`).
- **Native Android Module:** `modules/apk-integrity/android/src/main/java/expo/modules/apkintegrity/ApkIntegrityModule.kt`.

---

## 3. Security Tools Execution & Coverage Notes

| Tool | Status | Result / Notes |
|---|---|---|
| `firebase` (`15.38.1`) + Firestore Emulator (`v1.19.8`) | **Executed** | `82/82` existing rules tests passed (`__tests__/rules/firestore.rules.test.ts`), though Jest hung on an open handle post-run. Key gaps documented in Section 7. |
| `npm audit` (in `~/projects/streamz-verify`) | **Executed** | Full: `83` vulns (`4 critical`, `28 high`, `51 moderate`). Prod (`--omit=dev`): `35` vulns (`3 critical`, `20 high`, `12 moderate`). |
| Redacted Python Secret & Git History Scanner | **Executed** | Scanned all tracked files + last 200 commits without printing values. Results in Section 5. |
| `gitleaks`, `semgrep`, `trivy`, `CodeQL`, `MobSF` | **Not installed** | Unavailable in this Android/Termux environment; mitigated via targeted manual OWASP ASVS 5.0 / MASVS / MASTG / API Top 10 source audit and custom static scanners. Do **not** claim scanner-zero equals vulnerability-free. |

---

## 4. Confirmed Vulnerabilities

### 4.1 Authentication, Account Security & Firestore Rules

| ID | Severity | Vulnerability | File & Lines | Evidence & Impact | Recommended Remediation |
|---|---|---|---|---|---|
| **HIGH-F1** | **High** | Suspended/disabled users can self-reactivate | `firestore.rules:284-314`, `firestore.rules:396-420` | Owner `users/{uid}` update allows `'status'` in `affectedKeys().hasOnly(...)` without checking `resource.data.status == 'active'`; `subscriptionKeys` activation omits `userNotSuspended()`. Banned users can flip `status` back to `'active'`. | Require `!('status' in resource.data) || resource.data.status == 'active'` (disallow owner modifying existing `status`); add `userNotSuspended()` to `subscriptionKeys` activation. |
| **HIGH-F3** | **High** | Device binding & rotation ceiling bypassed on validate | `src/firebase/subscriptions/api.ts:149-215`, `src/firebase/vip/api.ts:192-274` | `validate()` never compares `installationId`; `validateVipAccess()` reads `installationId` only for cache key, never matching `key.installationId`. Unlimited devices signed into one Google account share a single key. | Verify `installationId` matches `user.installationId` / `key.installationId` on both validations; long-term move binding enforcement server-side with Play Integrity. |
| **HIGH-F4** | **High** | Client-side-only playback & built-in private VIP gating | `src/navigation/AppNavigator.tsx:64-77`, `src/screens/PlayerScreen.tsx:198-200`, `src/screens/AdultVaultScreen.tsx:170-189`, `src/services/AdultCatalogService.ts:132-635`, `modules/apk-integrity/src/index.ts:100-111` | Playback, subscription, and private VIP catalog (direct third-party VOD provider calls) are gated purely in client JS; non-Android returns `null` (fail-open). Patched APK/hooks bypass gating. | Gate sensitive catalog/stream endpoints behind authenticated backend checks + App Check / Play Integrity. |
| **HIGH-F6** | **High** | Undeployed legacy `functions/` has severe bugs & remains in `firebase.json` | `firebase.json:6-12`, `functions/src/activateKey.ts:36-88`, `functions/src/manageKeys.ts:21-71`, `functions/src/admin.ts:119` | `activateKey` resets suspended users to `'active'`, ignores rotation ceiling & `durationMs`; `generateKeys` reuses committed `WriteBatch` (>400 crashes) & writes random doc IDs; `revokeKey` unconditionally disables users; `admin.ts:119` returns `existing.data` function ref. | Remove `functions/` from `firebase.json` (if staying on Spark) or rewrite/test to match `firestore.rules` schema. |
| **MED-F1** | **Medium** | `vipKeys/{keyId}` open `allow get: if signedIn()` (leak + oracle) | `firestore.rules:434-438`, `__tests__/rules/firestore.rules.test.ts:1069-1073` | Any signed-in (even suspended) user can read any VIP key doc or probe existence (unlike `subscriptionKeys`). Leaks owner `uid`, `installationId`, `status`, timestamps. | Match `subscriptionKeys`: `isStaff() || (signedIn() && userNotSuspended() && (resource.data.status == 'UNUSED' || resource.data.uid == request.auth.uid))`. |
| **MED-F2** | **Medium** | `SessionProvider.refresh()` loop, account-switch race & fail-open token error | `src/firebase/auth/SessionProvider.tsx:166-236, 266-287` | `sealedCache` in `useCallback` deps triggers continuous refresh & listener churn on authorized state; `inFlight.current` ignores UID switch; `getIdTokenResult(true)` ignores `user-token-revoked` / `invalid-user-token` (fails open). | Keep `sealedCache` in a `useRef`; key `inFlight` by UID/generation; handle `user-token-revoked` & `invalid-user-token` and fail closed on non-transport errors. |
| **MED-F3** | **Medium** | Unsigned VIP cache in `AsyncStorage` & unenforced `requireKeyEachTime` | `src/firebase/vip/api.ts:15-17, 78-103, 263-271`, `src/screens/SettingsScreen.tsx:157-164`, `src/screens/AdultVaultScreen.tsx:174-184` | Forged `streamz.vipSession.v1` in `RKStorage` bypasses VIP offline; `vipRequireKeyEachTime` is non-UID-scoped and not enforced inside `AdultVaultScreen`. | Reuse `SecureStore` + HMAC-SHA256 + monotonic clock sealing from `offlineCache.ts`; scope `vipRequireKeyEachTime` by UID and enforce on `AdultVaultScreen` entry. |
| **MED-F4** | **Medium** | `users/{uid}` `create` lacks `hasOnly` & field bounds | `firestore.rules:251-283` | New user can write `role: 'admin'`, fake `vipKeyId`/`vipExpiresAt`, `createdAt: 0`, or ~1 MiB fields on `create` (and unbounded strings on heartbeat `update`). | Add `hasOnly(...)` excluding `role`/`vipKeyId`/`vipExpiresAt`; pin `activatedAt`/`createdAt`; enforce type + max length limits. |
| **MED-F5** | **Medium** | Missing type/size/immutability checks on `subscriptionKeys`, `devices`, `watchSessions`, `userDailyStats` | `firestore.rules:411-418, 546-560, 577-598, 616-629` | Lists pass `.size() >= 8`; `lastValidatedAt` unvalidated; owners can clear `devices.rotatedAt` (evading abuse alerts) and inflate `watchSessions.durationMs`. | Enforce `is string` + length bounds + `is int` + `±5m` time bounds + `hasOnly(...)`; make `durationMs`/`content*` immutable on update; append-only rotation log. |
| **MED-F6** | **Medium** | Cross-account local data & FCM topic leak on sign-out | `src/firebase/auth/googleAuth.ts:54-61`, `src/services/PushNotificationService.ts:155-199`, `src/services/MovieAiService.ts:7`, `src/services/VipDownloadService.ts:4`, `src/services/VipFavoritesService.ts:4`, `src/hooks/useWatchHistory.tsx:56` | `signOut()` never unsubscribes `user-${prevUid}` FCM topic, never clears VIP cache, personal NVIDIA key, VIP favorites/downloads, watch history, continue watching, or downloads. | Add `POST /devices/unregister` called before sign-out; namespace user data by `uid` (or wipe on sign-out); clear VIP cache and personal API key on sign-out. |
| **MED-F7** | **Medium** | Missing token revocation / `disabled` checks in Worker & role demotion | `cloudflare/notifications-worker/src/googleAuth.ts:165-226`, `functions/src/manageKeys.ts:84` | Revoked/disabled tokens remain valid for up to 1 hour; `setAdminRole` omits `revokeRefreshTokens`. | Check revocation/disabled via Identity Toolkit `accounts:lookup` on privileged/AI routes (with short caching); revoke refresh tokens on demotion/ban. |
| **MED-F8** | **Medium** | `manager` can disable admins & arbitrarily extend key expiry; missing `createdBy` / audit coupling | `firestore.rules:332-335, 370-395, 441-448, 695-700` | `isKeyStaff()` lets `manager` set `expiresAt` to 100 yrs/`null` or disable `admin` docs; `createdBy` not pinned; `vipAdmin.ts` writes no `adminAudit`. | Restrict `expiresAt` ceiling and admin doc edits to `isAdmin()`; pin `createdBy`; add `hasOnly` on `subscriptionKeys` create; write `adminAudit` in `vipAdmin.ts`. |
| **MED-F9** | **Medium** | `validate()` fails open on missing `subscriptionKeys/{id}` | `src/firebase/subscriptions/api.ts:186-193` | Missing key doc falls back to `users/{uid}.expiresAt` returning `'authorized'`. | Return `verdict('revoked', null, 'unknown', nowMs)` when `!keySnap.exists()`. |

### 4.2 Backend, Cloudflare Worker & `party-server`

| ID | Severity | Vulnerability | File & Lines | Evidence & Impact | Recommended Remediation |
|---|---|---|---|---|---|
| **HIGH-B1** | **High** | Non-admin users can subscribe to admin FCM topics | `cloudflare/notifications-worker/src/index.ts:139-186` | `POST /devices/register` only calls `verifyFirebaseIdToken`, allowing any user to subscribe to `keys-stock`, `expirations`, or `abuse-signals`. | Require `role === 'admin' || role === 'manager'` for admin topics (403 otherwise); force regular users to `streamz-users`. |
| **HIGH-B2** | **High** | `/ai-chat` forwards client `system` prompt, arbitrary `role`s, `model`, and unbounded `messages` | `cloudflare/notifications-worker/src/index.ts:77-95, 397-428`, `src/services/MovieAiService.ts:241-244, 279-286` | Open proxy to NVIDIA API with caller-controlled system prompt, arbitrary models, no message/byte limits, no timeout, and up to 4 fallback retries (5x amplification). | Keep `SYSTEM_PROMPT` strictly server-side; allow only `user`/`assistant` roles; cap body/messages/lengths; enforce model allowlist; add timeouts. |
| **HIGH-B3** | **High** | `/ai-chat` lacks rate limit, quota & account/subscription check | `cloudflare/notifications-worker/src/index.ts:397-428` | Any signed-in (even unsubscribed/suspended) user can drain the shared `NVIDIA_API_KEY` quota indefinitely. | Add per-UID & per-IP rate limits/daily quotas and verify active non-suspended account/subscription. |
| **HIGH-B4** | **High** | Unauthenticated Firestore/OAuth amplification on `POST /ai-chat` & `GET /ai/config` | `cloudflare/notifications-worker/src/index.ts:346-361, 398-406` | `POST /ai-chat` calls `readStoredAiConfig(env)` **before** auth check; `GET /ai/config` is unauthenticated and hits Firestore+OAuth on every request with no cache. | Authenticate and rate-limit **before** any Firestore/OAuth call; cache config in memory (60s TTL) and prefer Worker secret `env.NVIDIA_API_KEY`. |
| **HIGH-B5** | **High** | RBAC escalation: `manager` can invoke admin-only Worker routes | `cloudflare/notifications-worker/src/googleAuth.ts:276`, `index.ts:266-344, 363-395` | `authorizeAdminRequest` treats `manager` equal to `admin`, bypassing Firestore `isAdmin()` rules to mint/revoke VIP keys, edit `vipConfig/catalog`, and overwrite global `NVIDIA_API_KEY`. | Split `requireAdmin` (`admin` / `worker-secret`) from `requireStaff` (`admin` / `manager`). |
| **HIGH-B6** | **High** | `config/notificationState` readable by any signed-in user | `firestore.rules:681-691`, `cloudflare/notifications-worker/src/checks.ts:51, 377-440` | `allow read: if signedIn()` on `/config/{docId}` leaks `userExpiryNotified` UIDs and internal alert metrics. | Move `notificationState` to default-denied collection (e.g., `serverState/notificationState`) or restrict `/config/{docId}` read for `notificationState` to `isStaff()`. |
| **HIGH-B7** | **High** | Unauthenticated SSRF / open proxy in `party-server` | `party-server/server.mjs:314-327, 378-401, 449-513, 729-736, 796-855, 893-984, 1594-1679, 2243-2306` | `isBlockedPrivateHost` misses `[::1]`, `[::ffff:127.0.0.1]`, `127.0.0.2`, `localhost.`, ULA/link-local/CGNAT, DNS rebinding; `redirect: 'follow'` auto-allowlists redirect targets; `/play/*` unauthenticated; subtitle/HLS/WS hosts skip filter. | Authenticate `/play/:code/*`; resolve DNS & block all non-public IPv4/IPv6 ranges; `redirect: 'manual'` with per-hop validation; validate all subtitle/HLS/WS hosts. |
| **MED-B1** | **Medium** | Plaintext shared `NVIDIA_API_KEY` in Firestore (`notificationState/aiConfig`) | `cloudflare/notifications-worker/src/index.ts:36, 67-75, 379-385` | Default-denied from clients, but readable by IAM principals/exports/backups. | Prefer encrypted Cloudflare Worker Secret (`env.NVIDIA_API_KEY`); avoid persisting plaintext keys in Firestore docs. |
| **MED-B2** | **Medium** | Unauthenticated proxy DoS / OOM / WS `maxPayload` in `party-server` | `party-server/server.mjs:841, 1522, 1664, 1736, 2009` | Unbounded `arrayBuffer()` calls, uncapped `rooms` Map, no WS `maxPayload` (100 MiB default) or `Origin` check, exposes `TMDB_API_KEY`/`WYZIE_API_KEY` quotas. | Streaming byte caps, rate limits, global `rooms` cap, WS `maxPayload`, connection limits, and `Origin` check. |
| **MED-B3** | **Medium** | Unsandboxed `<iframe>` with unvalidated `embedUrl` (party web client) | `party-server/server.mjs:2273-2275`, `party-server/web/src/components/WatchPlayer.tsx:503-509, 1775-1780` | Host can push arbitrary URLs (`data:`, phishing) into an unsandboxed iframe. | Enforce `https://` allowlist and restrictive `sandbox` attribute. |
| **MED-B4** | **Medium** | Unhandled non-JSON upstream errors & raw error body leakage in Worker | `cloudflare/notifications-worker/src/index.ts:181-183, 236, 385, 426-427`, `fcm.ts:82,108`, `firestoreRest.ts:65,94,118,143` | Unconditional `res.json()` causes 500 on HTML 429/502/504; `err.message` leaks up to 350 chars of upstream error bodies. | Defensively parse JSON (`text()` -> safe parse); log raw upstream errors server-side; return sanitized client errors. |
| **MED-B5** | **Medium** | Permissive CORS `*` & missing HTML security headers on Worker Console / party-server | `cloudflare/notifications-worker/src/index.ts:97-101, 121-129`, `consoleHtml.ts:91, 208`, `party-server/server.mjs:1997-2003` | No CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` on HTML; `sz_notify_secret` stored in `sessionStorage`; CORS `*` on admin routes. | Restrict CORS on admin routes; add CSP/`X-Frame-Options: DENY`/`nosniff`/`no-referrer`; escape `${projectId}` in `consoleHtml.ts`. |

### 4.3 Android Security (OWASP MASVS / MASTG)

| ID | Severity | Vulnerability | File & Lines | Evidence & Impact | Recommended Remediation |
|---|---|---|---|---|---|
| **HIGH-A1** | **High** | Insecure `WebViewScraper` & active iframe `sandbox` stripping | `src/components/player/WebViewScraper.tsx:417-426, 665-672, 693-724, 986-1007, 1075-1104`, `src/utils/streamUrl.ts:107-134` | Strips `sandbox` from iframes; injects JS bridge into all subframes (`*ForMainFrameOnly={false}`); `originWhitelist={['*']}`; `onShouldStartLoadWithRequest` allows arbitrary schemes; `handleMessage` lacks origin & `responseURL` scheme check. | Enforce `https://` (or opt-in `http://`) in `streamUrl.ts`, `onShouldStartLoadWithRequest`, and `handleMessage`; replace `originWhitelist={['*']}` with `['https://*', 'http://*']`; explicitly set `allowFileAccess={false}` and `allowUniversalAccessFromFileURLs={false}`; validate `event.nativeEvent.url`. |
| **HIGH-A2** | **High** | Global cleartext traffic permitted in `network_security_config.xml` | `android/app/src/main/res/xml/network_security_config.xml:12, 15-34`, `app.json:31`, `src/services/AdultCatalogService.ts:32-36` | `<base-config cleartextTrafficPermitted="true" />` only denylists Google/TMDB/Wyzie/GitHub; `workers.dev` and `integrate.api.nvidia.com` are **not** pinned to HTTPS; `safeHttpsUrl` permits `http://`. | Flip to HTTPS-only for all API/token/worker/NVIDIA domains (ideally `<base-config cleartextTrafficPermitted="false" />` with explicit opt-in only where Live TV requires it); enforce `^https://` in `safeHttpsUrl` and API calls. |
| **HIGH-A3** | **High** | Personal NVIDIA API key stored in plaintext `AsyncStorage` | `src/services/MovieAiService.ts:1, 7, 72-87` | Stored unencrypted in `RKStorage` SQLite DB instead of `expo-secure-store`. | Migrate to `expo-secure-store` (scoped by `uid`), deleting legacy `AsyncStorage` key after one-time migration. |
| **MED-A1** | **Medium** | `sealCredentialsForKeystore` derives AES key from public APK metadata | `android/app/build.gradle:53-110, 272-288`, `ApkIntegrityModule.kt:243-301` | Key is `SHA-256(certSha:pkg:nonceHex:streamz-env-seal-v1)` with all inputs shipped in APK — obfuscation only, zero confidentiality. | Document honestly as anti-repackaging obfuscation; proxy sensitive keys server-side rather than embedding secrets in APK. |
| **MED-A2** | **Medium** | Unvalidated `Linking.openURL()` in release-note Markdown & updater | `src/components/ChangelogMarkdown.tsx:149-163`, `src/services/UpdateService.ts:233-244` | Arbitrary schemes (`tel:`, `sms:`, `intent:`, `file:`, `http://`) launched from remote markdown / update links. | Allowlist `https://` URLs via `new URL()` before calling `Linking.openURL`. |
| **MED-A3** | **Medium** | R8 minification & resource shrinking disabled in release builds | `android/app/build.gradle:220, 289-292`, `android/gradle.properties`, `.github/workflows/android-ci.yml:170-174` | Full Java/Kotlin class & method names (`ApkIntegrityModule`, `DohDns`) remain readable in release DEX. | Enable `enableMinifyInReleaseBuilds=true` and `enableShrinkResourcesInReleaseBuilds=true` with verified ProGuard keep rules and `proguard-android-optimize.txt`. |
| **MED-A4** | **Medium** | Runtime trust in mutable external GitHub branch (`Flickv4`) | `src/hooks/useServers.tsx:95-96, 338-350` | Loads WebView embed URLs from third-party `raw.githubusercontent.com/sheeshcake/Flickv4/refs/heads/v2.x.x/servers/list.json` with no signature or scheme validation. | Move to StreamZ-controlled repo/Firestore doc (or pinned signed manifest) and validate all URLs strictly to `https://`. |
| **MED-A5** | **Medium** | Release logging not stripped (`console.*` + `DohDns.kt` `Log.w`) | `babel.config.js:1-21`, `WebViewScraper.tsx:86,940,970,1086`, `DaddyLiveService.ts:19,241`, `FlixQuestService.ts:6,90`, `DownloadService.ts:186,1285`, `googleAuth.ts:46`, `DohDns.kt:101` | Logs signed stream URLs, embed URLs, queried DNS hostnames, and raw errors to `logcat` in release builds. | Gate debug logs behind `__DEV__` / `BuildConfig.DEBUG` and strip `console.log`/`console.debug` in release Babel config. |

### 4.4 Low-Severity & Notable Potential Weaknesses

- **LOW-1:** No in-app account deletion flow (`SettingsScreen.tsx:274-303`, `firestore.rules:340`).
- **LOW-2:** Plaintext subscription key retained in `SecureStore` indefinitely without biometric/PIN gate on reveal (`savedKey.ts:16-47`).
- **LOW-3:** `safeHttpsUrl` and `firestore.rules:229` accept `http://` for VIP playlists; `AdultCatalogService.ts:500, 557` omits URL validation and `encodeURIComponent(cleanId)`.
- **LOW-4:** `offlineCache.ts:90-106` offline clock rollback window after device reboot.
- **LOW-5:** `vipAdmin.ts:168-176` `revokeVipKey()` blindly wipes `users/{uid}.vipKeyId` without checking equality; `generateVipKeys()` does up to 51 sequential subrequests (exceeding CF Free tier 50 limit).
- **LOW-6:** `scripts/publish-release-policy.mjs:65, 100-106, 187` passes OAuth token on CLI `--token` and uses `shell: true` with incomplete Windows quoting.
- **LOW-7:** Missing `FLAG_SECURE` on sensitive key modals (`VipUnlockModal.tsx:127-139` also lacks `secureTextEntry`) and `AdultVaultScreen`.
- **LOW-8:** Unencoded hostname interpolation in `android/app/src/main/java/stream/z/DohDns.kt:80-83`.
- **LOW-9:** `partyHostKeys`, VIP favorites/downloads metadata, FCM token, and unsigned `releasePolicy` cached in plaintext `AsyncStorage`.
- **LOW-10:** Broad custom URL schemes `streamz://` / `stream.z://` with no host/path filters (`AndroidManifest.xml:53-59`, `src/party/protocol.ts:197-200`).
- **LOW-11:** `UpdateModal.tsx:260-262` `retryInstall` skips re-verifying cached APK; `ApkIntegrityModule.kt:372-382` does not reject `hasMultipleSigners()`.
- **LOW-12:** `DownloadKeepAliveService.kt:34,154,170` holds 6h `PARTIAL_WAKE_LOCK` and unbounded `WifiLock`; `app.json` drifts from manual manifest removals (`CAMERA`, `RECORD_AUDIO`, `cleartextTrafficPermitted`).

### 4.5 Dependency Vulnerabilities (`npm audit`)
- **Full tree:** `83` packages (`4 critical`, `28 high`, `51 moderate`).
- **Production tree (`--omit=dev`):** `35` packages (`3 critical`, `20 high`, `12 moderate`).
  - Critical: `cross-spawn` (Windows cmd injection, transitive), `shell-quote` (command injection via line terminator, transitive), `websocket-driver` (DoS/message corruption, transitive), `tar` (dev/build tree, arbitrary file overwrite via hardlink/symlink).
  - Direct High: `@react-native-firebase/app` (via `firebase`/`@grpc/grpc-js`), `firebase-tools`, `sharp`.
  - Most vulnerabilities are transitive in build/tooling or gRPC/Node stacks; note `cross-spawn`/`shell-quote`/`tar` affect developer/CI build environments rather than Android runtime JS, while `websocket-driver`/`@grpc/grpc-js`/`query-string`/`decode-uri-component` should be patched via targeted upgrades/overrides where compatible with Expo 57.

---

## 5. Secret & Credential Exposure Scan (Redacted)

| Location | Pattern / Type | Classification | False-Positive Assessment |
|---|---|---|---|
| `android/app/google-services.json:39, 76` | `GOOGLE_API_KEY` (2 client entries) | Public-by-design Firebase Android client config | **Not a leaked private secret**, but confirm Google Cloud Console restricts both keys to package `stream.z` + release/debug SHA-1 certs. |
| `cloudflare/notifications-worker/src/googleAuth.ts:70` | `PRIVATE_KEY_HEADER` | PEM header parsing helper string (strips header in code) | **False positive** — no private key material is present in the repo. |
| `src/services/StreamflixService.ts:31-33, 63` & `party-server/server.mjs:611-614, 621` | Third-party symmetric keys (`STREAM_KEY`, `VIDZEE_PASS`) | Upstream scraper decryption constants in source/bundle | Documented as non-secret third-party protocol constants (still avoid labeling client constants "secrets"). |
| `src/config/env.ts:115` | Google OAuth Web Client ID | Public-by-design OAuth identifier | **Not a secret.** |
| `cloudflare/notifications-worker/test/worker.test.mjs:22, 24, 221` | Test fixtures | Synthetic unit-test values | **False positive.** |

No `nvapi-*`, `cfat_*`, `sk-*`, `AKIA*`, GitHub/Slack tokens, or PEM private keys exist in tracked files or the last 200 git commits.  
**Note on operational key rotation:** Because an NVIDIA API key (`nvapi-...`) and Cloudflare API token (`cfat_...`) and Firebase service account JSON were shared in chat history during prior troubleshooting turns, **rotate all three credentials** once upgrades are finalized and store the new `NVIDIA_API_KEY` strictly as an encrypted Cloudflare Worker Secret (`wrangler secret put` / API secret binding) rather than in Firestore or chat.

---

## 6. Root Causes Identified for Phase 2–5

1. **StreamZ AI Empty Responses & Stuck Thinking:**
   - Default model was switched off `minimaxai/minimax-m3.1-flash` to `mistralai/mistral-large-4-1t-a52b`.
   - `minimaxai/minimax-m3.1-flash` is a **428B/23B active MoE multimodal reasoning model** (1M context window, accepts text/image/video, supports tool calling and configurable `reasoning_effort`: `low | medium | high | xhigh | max`).
   - When `max_tokens` is too small (or reasoning consumes the entire budget), `message.content` returns `null` while `reasoning_content` holds the unfinished trace (`finish_reason: "length"`). `MovieAiService.ts` had **no timeout**, **no AbortController/cancellation**, **no streaming**, **no `reasoning_content` handling**, **no retry/backoff**, **no empty-response/finish_reason diagnostics**, and **no Firestore persistence**.
2. **Android Keyboard Overlap (`AiAssistantScreen.tsx`):**
   - `android/gradle.properties` enables `edgeToEdgeEnabled=true`.
   - `AndroidManifest.xml:44` sets `android:windowSoftInputMode="adjustResize"`, which **does not resize the window** in Android edge-to-edge mode.
   - `AiAssistantScreen.tsx:171` sets `<KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>`, leaving Android with **zero** keyboard offset!
   - `FlatList` lacks `keyboardShouldPersistTaps="handled"` and keyboard-aware scroll; `TextInput` lacks `textAlignVertical="top"`; bottom `insets.bottom` padding was unconditionally applied.

---

## 7. Test Coverage & Remaining Risks

- **Executed Emulator Suite:** `firebase-tools emulators:exec --only firestore "jest -c jest.emulator.config.js --ci"` → `1/1 suite, 82/82 tests passed` (process hung after completion due to unclosed handle, killed cleanly).
- **Missing Emulator Coverage (to add in Phase 6):**
  - Suspended user attempting `users/{uid}.status = 'active'` or claiming an `UNUSED` `subscriptionKeys` doc.
  - Non-owner/suspended user reading `vipKeys/{keyId}` (currently test at `:1069-1073` *asserts* the leak!).
  - `users/{uid}` `create` with spoofed `role: 'admin'`, `vipExpiresAt`, or oversized strings.
  - Owner clearing `devices.rotatedAt` or inflating `watchSessions.durationMs`.
  - `manager` extending `expiresAt` beyond max ceiling or disabling an `admin`.
  - Non-admin JWT calling `POST /devices/register` for admin topics or abusing `POST /ai-chat`.
- **Remaining Structural Risks:** Spark-plan architecture lacks server-side API attestation (Play Integrity / Firebase App Check) and cannot hide third-party stream-extraction logic shipped inside the client APK. Any client-side anti-tamper check raises the bar but cannot guarantee absolute immunity against a determined reverse engineer.
