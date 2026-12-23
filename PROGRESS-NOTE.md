# StreamZ — session handoff (2026-12-23, build 122 cycle)

## User reports after build 121 (all device-verified via logcat)
1. **Doomsday = 20 minutes** — catalog multi-file pages ranked a sample/part first.
2. **Anime (Ninja Boy Rantaro S1E1) unplayable** — 15 WebView attempts, 45s total
   deadline; the anime-capable Streamflix chain (Tooniboy) was never reached
   because the session started on the remembered WebView server.
3. **Dubs**: most titles show "language not confirmed" or a single dub; explicit
   source switch died behind a red "dub unavailable" toast.
4. **Three hentai cards played unrelated movies/episodes.**
5. **Buffering** still stop-start (18 rebuffers in 30s logged).

## Root causes found
- Hentai catalog = **TMDB** anime titles played through the general stream chain,
  which has no hentai sources → wrong content guaranteed. Fixed: privateVault
  titles resolve via `resolveAdultVideoByTitle` (eporner search, ≥60% token
  overlap, 2.5x runtime refusal, identity-guarded embed/xhr). No match =
  notice on Detail, never wrong content.
- Dub pre-switch validation treated probe *timeout* as "dub absent" → refused.
  Fixed: refuse only on positive evidence (dead / contradicted); timeout switches
  anyway with "Dub unverified" toast.
- WebView scrape burned full 22s on 403/429 Cloudflare walls. Fixed: 3–6s
  challenge grace, restored to full budget if a 200 follows.
- Rebuffer threshold 2500→4000ms.
- `rankMediaCandidates` now demotes sample/trailer/teaser labels and files
  <25% of the largest sibling (Doomsday fix at the ranking layer).
- Anime sessions starting on a WebView server now hand to the Streamflix chain
  first (session-only override, explicit user picks respected).

## Commits on jarvis-qa-2
- `fd6f454` truncation guard covers progressive files (Doomsday playback layer)
- `39c2192` hentai/dub/403/rebuffer/sample batch (+ tests, 1936/1936)
- `ab583a5` anime-first server routing

## Known open items
- "language not confirmed" label on WebView servers is inherent (no proof
  available); catalog sources carry real multi-audio and now rank fairly.
- Cloudflare Workers deploy still red (pre-existing; needs user to read the
  dashboard log: dash.cloudflare.com → Workers Builds → streamz).
- Doomsday verification pending on-device (needs the truncation guard + sample
  demotion from these commits — install build 122).

## Probe scripts
- `probes/hentai-probe.mjs` — eporner search→embed→xhr identity chain (verified
  vid+duration match the card). `probes/hentai-edge.mjs` — garbage id, cross-hash,
  old-id edge cases (anti-bot wall "Authorization failed" after ~4 requests/IP).
