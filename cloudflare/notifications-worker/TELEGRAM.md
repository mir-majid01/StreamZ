# StreamZ Telegram growth bot

The Telegram bot turns channel posts and paid promotion into a measurable funnel:

```
Telegram post / ad
  → t.me/<bot>?start=<campaign>
  → bot welcome + official download button
  → StreamZ APK install
  → Firebase Analytics sign_in / key_activation
```

It runs inside the existing `streamz-notifications-worker` Cloudflare Worker, so there is no new server or hosting bill. The existing 15-minute cron publishes due posts and the same Worker receives Telegram webhook updates.

Configured channel: [@StreamZorg](https://t.me/StreamZorg) (`TELEGRAM_CHANNEL_ID` in `wrangler.jsonc`).

## What the bot does

- Publishes scheduled channel posts with a **Get StreamZ on Android** button that carries a campaign tag.
- Runs a weekly content plan (Monday, Wednesday, Friday at 14:00 UTC) when enabled.
- Announces a new signed release when `releasePolicy/latest` changes on GitHub.
- Answers **only** people who message it or press its buttons:
  - `/start [campaign]` — welcome and tracked links
  - `/download` — official download page
  - `/latest` — current signed GitHub release
  - `/support` — support contact
  - `/privacy` — what is and is not stored
  - `/help` — command list
- Records aggregate campaign starts and button taps in Firestore.

It does **not** scrape members, auto-invite, mass-DM, or message anyone who has not contacted it. Those behaviours violate Telegram's spam rules and would get the bot and channel limited or banned.

## Before you start

You need:

1. The existing Telegram channel's public `@username` (or its numeric `-100…` ID for a private channel).
2. Admin rights in that channel.
3. A Cloudflare account with access to the `streamz-notifications-worker` Worker.
4. The Worker's `WORKER_ADMIN_SECRET` (used by the admin console).

## 1. Create the bot (one time)

1. Open [@BotFather](https://t.me/BotFather) in Telegram and send `/newbot`.
2. Display name: `StreamZ`.
3. Username: something ending in `bot`, for example `StreamZOfficialBot`.
4. BotFather replies with a token like `123456789:AA...`.

Treat that token like a password:

- Do not paste it into chat, GitHub, screenshots, or a commit.
- If it ever leaks, send `/revoke` to BotFather and set the new token.

Optional polish in BotFather:

- `/setdescription` — “Official StreamZ Android downloads, release notes and support.”
- `/setabouttext` — short one-line description.
- `/setuserpic` — StreamZ icon.

Commands are registered by the Worker, so `/setcommands` is optional.

## 2. Give the bot channel access

1. Open the channel → **Administrators** → **Add Administrator**.
2. Select the new bot.
3. Enable at least **Post Messages**. Enabling **Edit Messages** and **Delete Messages** is useful for corrections.
4. Save.

The bot cannot publish until it is an administrator with posting rights. It deliberately cannot read the member list.

To use the channel's `@username`, the channel must be public. For a private channel, use its numeric ID:

- Add the bot as admin, post any message in the channel, then call
  `https://api.telegram.org/bot<TOKEN>/getUpdates` and read `channel_post.chat.id`.
- Or forward a channel message to [@userinfobot](https://t.me/userinfobot).

Never share the token while doing this. Run the call locally or use the admin console's status panel instead.

## 3. Store Worker secrets

Run these from `cloudflare/notifications-worker`. Each command prompts for the value, so nothing is written to shell history.

```bash
cd cloudflare/notifications-worker

# BotFather token
npx wrangler secret put TELEGRAM_BOT_TOKEN

# Random value Telegram sends back on every webhook request.
# Generate one with: openssl rand -hex 24
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET

# Random value used to hash Telegram user IDs for campaign deduplication.
# Generate a different one with: openssl rand -hex 24
npx wrangler secret put TELEGRAM_METRICS_SALT
```

Rules for `TELEGRAM_WEBHOOK_SECRET`: 1–256 characters, only `A-Z a-z 0-9 _ -`.

`wrangler.jsonc` already contains the non-secret defaults:

| Variable | Purpose | Default |
| --- | --- | --- |
| `TELEGRAM_PUBLISHING_ENABLED` | Master safety switch | `false` |
| `TELEGRAM_WEBSITE_URL` | Official website | `https://streamz-launchpad.vercel.app` |
| `TELEGRAM_APK_URL` | Latest signed APK | GitHub `releases/latest/download/app-release.apk` |
| `TELEGRAM_SUPPORT_URL` | Support contact | `https://t.me/Mirmajid01` |
| `TELEGRAM_PRIVACY_URL` | Privacy page | `/privacy` on the official site |
| `TELEGRAM_CHANNEL_ID` | Fallback channel | `@StreamZorg` |

The channel can also be configured in the admin console, which stores it in `notificationState/telegramAutomationConfig`. The console value wins over the environment variable.

## 4. Deploy the Worker

The GitHub Actions workflow deploys only from `main` or `fix/restoration-phase-2`. Either merge this branch there, or deploy manually:

```bash
cd cloudflare/notifications-worker
npx wrangler deploy
```

Then open the Worker URL and unlock the console with `WORKER_ADMIN_SECRET`.

## 5. Configure the bot in the console

In **7. Telegram Growth Bot**:

1. Enter the channel `@username` or `-100…` ID and press **Save Telegram Config**.
2. Press **Configure Webhook & Commands**. This calls Telegram's `setWebhook` with the Worker's own URL and registers the command list. It derives the URL from the request origin, so use the production Worker URL, not a local dev URL.
3. Press **Refresh Telegram Status**. Confirm:
   - Bot shows `@your_bot`
   - Channel shows the configured value
   - Subscribers is a number (proves `getChatMemberCount` works)
   - Webhook says **Set**
4. Press **Send Test Post**. Check the channel; delete the test post from Telegram afterwards if you do not want it public.

If the test post fails, the bot is not an administrator with posting rights, the channel ID is wrong, or the token is invalid. The status panel shows the last webhook error.

## 6. Turn on publishing

Publishing needs **both** switches on:

1. Worker variable `TELEGRAM_PUBLISHING_ENABLED=true`.
   - Edit `wrangler.jsonc` and redeploy, or add it in the Cloudflare dashboard under **Settings → Variables**.
2. Console switch **Publishing Switch → Enabled**.

This two-key design means a deploy alone cannot post, and an accidental console toggle alone cannot post.

Keep the console switch paused while you prepare content. The cron will log a skip and do nothing.

## 7. Create and measure campaigns

Use one campaign tag per traffic source. Tags are lowercased and limited to letters, digits, `_` and `-` (max 48 characters).

Tracked link format:

```
https://t.me/<bot_username>?start=<campaign>
```

Examples:

| Source | Campaign tag | Link |
| --- | --- | --- |
| Instagram bio / story | `instagram_bio` | `https://t.me/YourBot?start=instagram_bio` |
| YouTube description | `youtube_desc` | `https://t.me/YourBot?start=youtube_desc` |
| X / Twitter post | `x_launch` | `https://t.me/YourBot?start=x_launch` |
| Telegram channel post | `channel_weekly` | generated automatically per post |
| Paid Telegram ad | `tg_ads_dec` | `https://t.me/YourBot?start=tg_ads_dec` |
| QR code / flyer | `qr_flyer` | `https://t.me/YourBot?start=qr_flyer` |

The **Campaign Performance** panel shows, per tag:

- total starts and unique starts (unique = one hashed user per campaign),
- taps on Download, Website, Latest release and Support.

Unique counts use an HMAC of the Telegram user ID with `TELEGRAM_METRICS_SALT`. Raw Telegram IDs and usernames are not stored by the bot.

### Reading the funnel honestly

The bot measures **intent**: how many people opened the bot and pressed download. It cannot see installs or Firebase events inside the app. Compare campaign launch dates with Firebase Analytics (`sign_in`, `key_activation`) to estimate conversion, or add a separate landing-page parameter later if you need install-level attribution.

## 8. Content plan

The built-in weekly plan posts at 14:00 UTC and tolerates up to 6 hours of cron lateness:

| Day | Post |
| --- | --- |
| Monday | Feature spotlight |
| Wednesday | Install guide |
| Friday | Watch party |

Custom posts are scheduled from the console. Limits:

- Maximum 3 posts per day by default (configurable 1–10).
- Minimum 4 hours between posts by default (configurable 0–72).
- Posts are plain text, maximum 3900 characters.

Suggested first month:

1. **Launch** — “StreamZ is now on Telegram” with the download button.
2. **Install guide** — three steps, signed APK warning.
3. **Feature spotlight** — offline downloads.
4. **Feature spotlight** — subtitles and playback controls.
5. **Watch party** — weekend use case.
6. **Release note** — every new signed version.
7. **Support** — how to report a problem.

Avoid posting the same download message every day. Mix utility (install, update, support) with use cases (watch party, offline, library).

## 9. Paid promotion without getting banned

Telegram Ads require a `t.me` destination and public channels with 1,000+ subscribers. You cannot put an external APK URL in the ad itself. The correct pattern is:

```
Ad → t.me/YourBot?start=tg_ads_<month> → bot welcome → download button
```

Also acceptable:

- Buy a sponsored post in a relevant public channel and link the tracked bot URL.
- Share the tracked link in your own Instagram/YouTube/X profiles.
- Use QR codes at events.

Not acceptable:

- Buying member lists or using “growth” services that add users.
- Scraping channel members and DMing them.
- Auto-forwarding ads in other people's groups.
- Fake engagement or multiple accounts.

Those tactics violate Telegram's Terms and usually destroy the channel's reach before they produce users.

## 10. Operations and troubleshooting

| Symptom | Check |
| --- | --- |
| Test post returns “not enough rights” | Bot is not a channel admin, or **Post Messages** is off |
| `chat not found` | Wrong `@username`/ID, or bot was removed from the channel |
| Webhook 401 in Telegram | `TELEGRAM_WEBHOOK_SECRET` differs from the one used at setup; re-run setup after changing it |
| Webhook says “Set” but commands do nothing | Webhook points at a preview/dev URL; re-run setup from the production Worker URL |
| Cron never publishes | `TELEGRAM_PUBLISHING_ENABLED` is false, console switch is paused, daily limit reached, or minimum gap not elapsed |
| Duplicate weekly post | Check `lastWeeklySlots` in Firestore; a slot is recorded only after a successful publish |
| Release not announced | `lastReleaseAnnouncedVersion` is already current, or **Announce Current Release On Next Run** is off |

To pause everything immediately:

1. Set the console **Publishing Switch** to Paused, or
2. Set `TELEGRAM_PUBLISHING_ENABLED=false` and redeploy.

Scheduled posts remain stored and can be cancelled individually. Published posts must be deleted in Telegram.

## 11. Data and privacy

Firestore collections (internal, default-deny in `firestore.rules`; the Worker uses a service account):

- `notificationState/telegramAutomationConfig` — switches, channel, post queue, release baseline.
- `telegramCampaigns/<sha256(campaign)>` — aggregate counters per tag.
- `telegramCampaignUsers/<hmac(campaign,user)>` — dedupe marker for unique starts.
- `telegramCampaignClicks/<hmac(campaign,kind,user)>` — dedupe marker for unique clicks.

No message text from users is stored. Updates are processed and discarded. The bot only handles private messages and callback queries; channel posts are outbound only.

## 12. Files

| File | Role |
| --- | --- |
| `src/telegram.ts` | Bot API client, publishing, scheduling, commands, campaign metrics |
| `src/index.ts` | `/telegram/webhook` and admin routes, cron hook |
| `src/types.ts` | Telegram environment variables |
| `src/consoleHtml.ts` | Admin panel |
| `test/telegram.test.mjs` | Unit tests with a fake Telegram/Firestore |
| `wrangler.jsonc` | Cron and non-secret defaults |

Run checks:

```bash
cd cloudflare/notifications-worker
npm test
```

On this phone, `/sdcard` rejects npm symlinks, so run the build/tests from a copy under `~/projects` (for example `~/projects/streamz-verify/cloudflare/notifications-worker`) and use a TypeScript 5.9 install if the bundled TypeScript 7 preview lacks the Android native package.
