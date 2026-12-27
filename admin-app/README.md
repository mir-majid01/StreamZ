# StreamZ Admin

A standalone, static operator console for the StreamZ Cloudflare Worker admin API. No build step, no dependencies, and no secrets embedded in the files.

Open `index.html` through a same-origin server/proxy (see below), unlock with `WORKER_ADMIN_SECRET`, and operate the Worker from the sidebar. The **Maintenance** panel is the flagship view; every route the Worker exposes to admins has a matching panel.

## Run locally

`serve.mjs` serves this folder and forwards the Worker admin API paths to your Worker, so the browser stays same-origin and the Worker's no-CORS admin policy stays intact.

```bash
WORKER_ORIGIN="https://streamz-notifications.<your-subdomain>.workers.dev" \
  node admin-app/serve.mjs
# open http://127.0.0.1:8787
```

Or with positional arguments:

```bash
node admin-app/serve.mjs 8787 https://streamz-notifications.<your-subdomain>.workers.dev
```

On the unlock screen:

- **Worker Base URL**: leave empty (same origin). It is remembered in `localStorage`; relative paths such as `/api` and full `https://…` bases also work.
- **Admin Secret**: your `WORKER_ADMIN_SECRET`; kept in `sessionStorage` only and cleared when the tab closes or you press **Lock**.

## Deploy

The Worker deliberately sends no `Access-Control-Allow-Origin` on admin routes, so a browser can only call them from the Worker's own origin. Host this app in one of these ways:

1. **Same-origin reverse proxy (recommended)** — serve `admin-app/` as static files on a host that forwards the Worker admin API paths to the Worker, e.g.:

   ```
   /                                 -> admin-app/ static files
   /health, /admin/status, /broadcast, /cron/run, /ai/config,
   /maintenance/admin, /release-policy/admin*, /free-key/admin/*,
   /vip/*, /integrity/admin/*, /telegram/*   -> Worker origin
   ```

   Leave **Worker Base URL** empty. If the proxy mounts the Worker under a prefix (for example `/api`), enter `/api` as the base URL.

2. **Serve the files from the Worker origin** — any static-file mechanism attached to the same hostname works (leave the base URL empty).

Do not expose this app on a public origin without protecting the Worker admin secret: anyone with the secret has full operator access. Prefer running `serve.mjs` on `127.0.0.1` or putting the deployed app behind your own access control.

## Panels and Worker endpoints

| Panel | Worker endpoints |
| --- | --- |
| Overview | `GET /admin/status`, `GET /health` |
| Maintenance | `GET /maintenance/admin`, `POST /maintenance/admin` |
| Broadcast | `POST /broadcast` |
| Checks & Cron | `POST /cron/run` (dry run / real / force) |
| Release Policy | `GET /release-policy/admin`, `POST /release-policy/admin/sync` |
| Free Key | `GET /free-key/admin/overview`, `PUT /free-key/admin/config`, `POST /free-key/admin/revoke` |
| VIP | `GET /vip/overview`, `PUT /vip/catalog`, `POST /vip/keys/generate`, `POST /vip/keys/revoke` |
| Play Integrity | `GET /integrity/admin/overview`, `PUT /integrity/admin/config` |
| Telegram | `GET /telegram/overview`, `PUT /telegram/config`, `POST /telegram/posts`, `/posts/cancel`, `/posts/publish`, `/webhook/setup`, `/commands`, `/test`, `/run` |
| AI Config | `GET /ai/config`, `PUT /ai/config` |

## Maintenance Mode

Enabling publishes `maintenancePolicy/latest` with:

- `enabled`: boolean switch
- `message`: required, at most 500 characters, shown on every blocked device
- `startsAt` / `endsAt`: optional epoch ms (the form converts to/from your local time; `endsAt` must be after `startsAt`)

On enable, the Worker also sends an FCM notification on `streamz-users` (`channelId: 'maintenance'`, data `{ type: 'maintenance', screen: 'Maintenance', enabled: 'true' }`). The app shows whether the broadcast succeeded. Disabling writes the document but does **not** broadcast; devices recover on their next read or when the user taps **Check again** on the maintenance screen.

**Enable Now** / **Disable Now** reuse the message in the form (falling back to the default notice) and clear any start/end window.

## Security notes

- Admin secret is sent only in the `X-Admin-Secret` header, stored in `sessionStorage`, and cleared on Lock or tab close.
- All dynamic text is rendered with `textContent` / DOM nodes; no `innerHTML`, `eval`, or third-party scripts.
- Secrets (API keys) are write-only in the UI: masked values come from the Worker; blank key fields keep the existing value.
- `serve.mjs` only proxies the specific Worker admin API path prefixes, not arbitrary URLs.

## Test

```bash
node --test admin-app/test/*.test.mjs
```

The tests syntax-check the scripts, verify every DOM id referenced by `app.js` exists in `index.html`, check for unsafe DOM APIs, and confirm every Worker endpoint the app calls exists in the Worker source.
