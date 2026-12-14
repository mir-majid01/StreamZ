# StreamZ AI — Test & Verification Report

**Date:** 2026-12-14  
**Primary Model Preserved:** `minimaxai/minimax-m3.1-flash` via NVIDIA NIM (`https://integrate.api.nvidia.com/v1/chat/completions`)  
**Scope:** Automated unit, backend worker, Firestore security rules, and live NVIDIA API capability verification for Phases 2–5.

---

## 1. Live NVIDIA Provider Capability Verification

Prior to implementation, live HTTP probes were executed against `https://integrate.api.nvidia.com/v1/chat/completions` using `minimaxai/minimax-m3.1-flash`:

| Capability Probe | Observed Result | Verified Request Format |
|---|---|---|
| Standard text completion | HTTP `200`, `finish_reason: "stop"` | `{ model: "minimaxai/minimax-m3.1-flash", messages: [...] }` |
| SSE token & reasoning streaming | HTTP `200`, `text/event-stream` deltas received | `{ ..., stream: true }` |
| Native multimodal image input (`image_url`) | HTTP `200`, accurately identified red test PNG as `"Red"` | `content: [{ type: "text", text }, { type: "image_url", image_url: { url: "data:image/png;base64,..." } }]` |
| Native tool calling | HTTP `200`, `finish_reason: "tool_calls"` | `{ ..., tools: [...], tool_choice: "auto" }` |
| Reasoning effort configuration | HTTP `200`, reasoning active & configurable | `{ ..., reasoning_effort: "low" \| "medium" \| "high" \| "xhigh" \| "max" }` |
| Disabling thinking budget | HTTP `200`, `has_reasoning: false`, content returned directly | `{ ..., chat_template_kwargs: { thinking: false } }` |

### Verified Limitations
- Because Android's React Native Hermes engine can omit `ReadableStream.prototype.getReader` depending on response buffering/Polyfills, `MovieAiService.ts` uses an explicit streaming reader path with an automatic NDJSON `res.text()` line-split fallback.
- Image attachment in `AiAssistantScreen.tsx` validates `https://` image URLs or `data:image/(jpeg|png|webp);base64,...` strings (`<= 1.5 MB`) without adding new native image-picker packages (`package.json` kept stable).
- Local `Share.share` + `selectable` text handles are used for copying code/replies without adding `expo-clipboard`.

---

## 2. Automated Test Suites Executed

### A. TypeScript & Expo / React Native Jest Suite (`~/projects/streamz-verify`)
- **Command:** `npx tsc --noEmit && npx jest --ci --runInBand`
- **TypeScript (`tsc --noEmit`):** Exit code `0` (0 errors).
- **Jest Unit & Integration Tests:** **52 / 52 test suites passed**, **955 / 955 tests passed**, **0 skipped**, **0 failed** (`29.773 s`).

Key verified test files created/expanded for the AI overhaul & security fixes:
1. **`__tests__/streamz-ai.test.ts` (10 tests passing):**
   - Preserves `minimaxai/minimax-m3.1-flash` as `DEFAULT_NVIDIA_MODEL` and `DEFAULT_AI_PREFS.model`.
   - Verifies UID-scoped `expo-secure-store` storage and automatic deletion of legacy plaintext `AsyncStorage` keys.
   - Validates `nvapi-` key regex and `data:image/*` base64 constraints.
   - Extracts & strips `[[Title|movie]]` / `[[Title|tv]]` recommendation tags into deduplicated catalog items.
   - Verifies NDJSON streaming parser on the shared worker path (`stage`, `sources`, `delta`, `done`), confirming `system` role prompts are never sent from the client and real `thinkingEnabled`/`reasoningEffort` flags are forwarded.
   - Confirms explicit `TRUNCATED_THINKING` error surface (instead of silent empty success) when `message.content` is `null` with `finish_reason: "length"`.
   - Verifies `AbortSignal` request cancellation throws `AiServiceError` cleanly.
   - Verifies full `AiConversationStore` CRUD (`createAiConversation`, `listAiConversations`, `upsertAiMessage` filtering out `http://` source URLs, `loadAiMessages`, `renameAiConversation`, `truncateAiMessagesFrom`, `deleteAiConversation`).
   - Verifies `fetchImageAsDataUrl` rejects `http://` URLs and `text/html` MIME types while converting `image/png` binary responses to valid base64 data URLs.
   - Verifies `AiAssistantScreen.tsx` configures Android edge-to-edge `Keyboard.addListener('keyboardDidShow' / 'keyboardDidHide')`, `keyboardShouldPersistTaps="handled"`, `multiline`, `textAlignVertical="top"`, `scrollEnabled`, `stopGeneration`, `handleEditMessage`, and `handleRegenerate`.
2. **`__tests__/phase1a-api.test.ts`:** Verified `validate()` missing-key fail-closed (`'revoked'` when unexpired, `'expired'` when past expiry) and `installationId` binding mismatch (`'installationCeiling'`).
3. **`__tests__/security-hardening.test.ts`:** Verified clock-rollback protection, HMAC offline sealing, runtime integrity gate blocking, `WebViewScraper` file-access restrictions, HTTPS enforcement in `UpdateService` / `UpdateModal`, `VipUnlockModal` masking, `AdultVaultScreen` cancellation suppression, and `googleAuth.ts` sign-out cleanup.

### B. Cloudflare Worker Suite (`~/projects/streamz-notify-worker`)
- **Command:** `~/projects/streamz-verify/node_modules/.bin/tsc -p tsconfig.json && node --test test/worker.test.mjs`
- **Result:** **12 / 12 tests passed**, **0 failed**, **0 skipped** (`1229.6 ms`).
- Verified AI worker behaviors:
  - `minimaxai/minimax-m3.1-flash` default & model allowlist enforcement (`unlisted/model` resets to default).
  - Stripping client `system` / `tool` roles (`sanitizeMessages`).
  - `chat_template_kwargs: { thinking: false }` when `thinkingEnabled: false`; `reasoning_effort` when enabled.
  - Per-UID (`20/min`) & per-IP (`40/min`) sliding-window rate limiting.
  - Intent classification (`release_date`, `image_ocr`, `person`, etc.), HTML/prompt-injection sanitization, `<untrusted_source>` fencing, and multi-provider cross-checking (`tvmaze` + `wikipedia` corroborated matches).
  - Security headers (`X-Frame-Options: DENY`, `nosniff`, `CSP`), HTML escaping in console, unauthenticated `POST /ai-chat` `401` rejection, FCM reserved key protection, and `revokeVipKey` UID check.

### C. Firebase Firestore Security Rules Emulator Suite (`~/projects/streamz-verify`)
- **Command:** `timeout 180 firebase emulators:exec --only firestore "npx jest -c jest.emulator.config.js --ci --forceExit"`
- **Result:** **1 / 1 suite passed**, **98 / 98 tests passed**, **0 failed**, **0 skipped** (`83.638 s`).
- Verified AI persistence security & constraints:
  - Unauthenticated, cross-user, staff, and suspended/banned user reads, writes, and deletes on `users/{uid}/aiConversations` and `messages` are denied.
  - Owner ordered queries (`orderBy('updatedAt', 'desc'), limit(25)` and `orderBy('createdAt', 'asc'), limit(60)`) succeed.
  - Creating and updating messages up to the full capacity (`8` sources + `5` matches simultaneously) succeeds cleanly without exceeding Firestore's 1,000-expression limit.
  - Orphaned message creation (without parent conversation), `9+` sources, `6+` matches, `role: 'system'`, `javascript:` URLs, invalid providers, negative match IDs, oversized strings, and `createdAt`/`role` mutations are all denied.

### D. Checks Not Applicable or Requiring Device / CI
- **ESLint:** Not configured in the repository (no ESLint config file or `lint` script exists).
- **Android Release APK Build (`assembleRelease`) & Live On-Device Soft-Keyboard Interactive QA:** Local phone environment has JDK 21 without Android SDK (`ANDROID_HOME` unset), so Kotlin compilation (`DohDns.kt`, `ApkIntegrityModule.kt`) and interactive Android IME keyboard testing must run on CI / Android device once approved for build & deployment.
- **Live `/ai-chat` Worker Proxy Round-Trip:** Worker unit tests use mocked `fetch`; live end-to-end Worker deployment check should run after deploying the updated Worker (`wrangler deploy`) with rotated secrets.
