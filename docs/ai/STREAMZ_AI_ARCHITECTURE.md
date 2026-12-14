# StreamZ AI — Architecture & Design Specification

**Version:** 2.0 (Phase 2–5 Overhaul)  
**Primary Provider:** NVIDIA NIM (`https://integrate.api.nvidia.com/v1/chat/completions`)  
**Default Model:** `minimaxai/minimax-m3.1-flash` (MiniMax M3.1 Flash — verified live on 2026-12-14)

---

## 1. Verified Capabilities of `minimaxai/minimax-m3.1-flash`

Live capability probes against NVIDIA NIM confirmed:

| Capability | Verified Status | Exact Request Schema |
|---|---|---|
| **Standard Chat Completion** | HTTP 200 (`finish_reason: "stop"`) | `model: "minimaxai/minimax-m3.1-flash"` |
| **SSE Streaming** | HTTP 200 (`text/event-stream`) | `stream: true` |
| **Native Multimodal Vision / OCR** | HTTP 200 (accurately identified test PNG) | `messages[].content: [{ type: "text", text }, { type: "image_url", image_url: { url: "data:image/...;base64,..." } }]` |
| **Native Tool Calling** | HTTP 200 (`finish_reason: "tool_calls"`) | `tools: [...]`, `tool_choice: "auto"` |
| **Tunable Thinking / Reasoning Effort** | HTTP 200 | `reasoning_effort: "low" \| "medium" \| "high" \| "xhigh" \| "max"` |
| **Disable Thinking** | HTTP 200 (`has_reasoning: false`) | `chat_template_kwargs: { thinking: false }` |

### Root Cause of Earlier Empty Responses & Stuck Loading
Previously, `MovieAiService.ts` had switched off `minimaxai/minimax-m3.1-flash`, had **no request timeout or `AbortController`**, **no thinking-budget control**, **no streaming**, **no retry/backoff**, and **no `EMPTY_RESPONSE` / `TRUNCATED_THINKING` detection**. When reasoning consumed the `max_tokens` budget, NVIDIA returned `message.content: null` with `finish_reason: "length"` and unfinished `reasoning_content`, leaving the UI either failing silently or displaying cryptic raw errors.

---

## 2. End-to-End Request Lifecycle

```
User Input (+ optional validated image)
   │
   ▼
AiAssistantScreen.tsx
   • Edge-to-edge Android keyboard offset (Keyboard height listener)
   • Duplicate request lock + AbortController (Stop button)
   • Persists user & streaming assistant messages in Firestore
   │
   ▼
MovieAiService.ts (streamMovieAi)
   ├── [Shared Key Path — Default]
   │     POST https://<worker>/ai-chat (Authorization: Bearer <Firebase ID Token>)
   │     • Never sends client-side system prompt
   │     • Sends user/assistant history + prefs + stream: true
   │     ▼
   │   cloudflare/notifications-worker/src/index.ts + aiService.ts
   │     1. Verify Firebase ID Token (AUTH FIRST — before any Firestore/OAuth read)
   │     2. Enforce per-UID (20/min) & per-IP (40/min) sliding-window rate limits
   │     3. Verify active, non-suspended account & subscription (60s TTL cache)
   │     4. Validate body size (<= 2.4 MB), message roles ('user'|'assistant'),
   │        image MIME/base64 (jpeg/png/webp, <= 1.5 MB), and ALLOWED_AI_MODELS
   │     5. Inject SERVER_SYSTEM_PROMPT strictly server-side
   │     6. Intent classification + Live Entertainment Research (when enabled):
   │          - TVMaze API (api.tvmaze.com)
   │          - Wikipedia Search & REST Summary API (en.wikipedia.org)
   │          - TMDB Search Multi API (api.themoviedb.org, when TMDB_API_KEY set)
   │          - Host allowlist + redirect: 'manual' + 4.5s timeout + byte cap
   │          - Prompt-injection neutralization inside <untrusted_source> fences
   │          - Multi-source cross-checking (verified when >= 2 providers agree)
   │     7. Stream NDJSON events back to client:
   │          stage -> sources -> matches -> reasoning -> delta -> done | error
   │     8. Explicit EMPTY_RESPONSE / TRUNCATED_THINKING / RATE_LIMITED codes
   │     9. Exponential backoff retry on 429/502/503/504 (2 retries)
   │
   └── [Personal Key Path — Optional Override]
         • Key stored encrypted in expo-secure-store (UID-scoped)
         • Automatic one-time migration wiping legacy plaintext AsyncStorage key
         • Runs lightweight client-side TMDB/TVMaze/Wikipedia research emitting
           the exact same real stage events
         • Direct HTTPS POST to integrate.api.nvidia.com with timeout & backoff
   │
   ▼
Post-Processing & Rendering
   • Extract up to 5 [[Title|movie]] / [[Title|tv]] tags
   • Resolve to real TMDB catalogue cards (never fictional posters/titles)
   • Render via AiMarkdown (headings, bold, bullets, inline code, fenced code
     blocks with Share/Copy, selectable text, https:// links only)
   • Display real collapsible AiResearchIndicator (Reanimated, reduced-motion aware)
   • Persist final message, sources, matches, model & requestId to Firestore
```

---

## 3. Data Schema — Firestore Conversation History

```
users/{uid}/aiConversations/{convId}
  - title: string (1..120)
  - createdAt: int (epoch ms)
  - updatedAt: int (epoch ms)
  - model: string (<=120)
  - messageCount: int (0..500)
  - lastMessagePreview: string (<=300)

users/{uid}/aiConversations/{convId}/messages/{msgId}
  - role: "user" | "assistant"
  - content: string (<=40000)
  - createdAt: int
  - updatedAt: int
  - status: "complete" | "streaming" | "error" | "cancelled"
  - model?: string
  - reasoningSummary?: string
  - sources?: Array<{ title, url, provider, snippet, verified }>
  - matches?: Array<{ id, media_type, title, name, poster_path, ... }>
  - hasImage?: boolean
  - imageLabel?: string
  - errorCode?: string
  - requestId?: string
  - edited?: boolean
```

Security: Strictly isolated by `isOwner(uid) && userNotSuspended()` in `firestore.rules`. Unauthenticated, suspended, and cross-user reads/writes/deletes are denied.

---

## 4. Scraping & Safety Safeguards

- Uses **free, legal, open-access public APIs** (`api.tvmaze.com`, `en.wikipedia.org`, `api.themoviedb.org`).
- Zero bypassing of paywalls, login walls, CAPTCHAs, or anti-bot protections.
- Strict HTTPS-only host allowlist (`ALLOWED_RESEARCH_HOSTS`) with `redirect: 'manual'`, 4.5s timeout, and 256 KB max response cap.
- Scraped text is stripped of HTML tags, prompt-injection directives (`ignore previous instructions`, `system:`), and fenced inside `<untrusted_source>` blocks treated strictly as reference data.

---

## 5. Android Keyboard & Composer Architecture

Because `android/gradle.properties` sets `edgeToEdgeEnabled=true`, Android's `windowSoftInputMode="adjustResize"` does **not** shrink the window when the soft keyboard opens. `AiAssistantScreen.tsx` fixes this cleanly:
- Tracks real keyboard height via `Keyboard.addListener('keyboardDidShow' / 'keyboardDidHide')` on Android and applies `paddingBottom: keyboardHeight` (preserving `KeyboardAvoidingView behavior="padding"` on iOS).
- Drops unconditional `insets.bottom` gap while the keyboard is open (`keyboardHeight > 0 ? 10 : Math.max(insets.bottom, 10)`).
- Sets `keyboardShouldPersistTaps="handled"`, `keyboardDismissMode="interactive"`, `textAlignVertical="top"`, `scrollEnabled`, `minHeight: 42`, `maxHeight: 132`.
- Auto-scrolls intelligently only when the user is near the bottom (`nearBottomRef`) or sends/focuses input.

---

## 6. Known Optional Native Enhancements (Not Installed Yet)

To avoid unverified native dependency churn during this upgrade, zero new native packages were added:
- **Image attachment** currently accepts validated `https://` URLs and `data:image/(jpeg|png|webp);base64,...` inputs (max 1.5 MB). Adding a native Android photo-library picker (`expo-image-picker`) is a straightforward follow-up if approved.
- **Copy/Share** uses Android native `selectable` text handles plus `Share.share(...)` sheet. Adding one-tap clipboard copy (`expo-clipboard`) is likewise an optional follow-up.
