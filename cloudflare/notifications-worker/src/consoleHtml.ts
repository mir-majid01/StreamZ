export function renderConsoleHtml(projectId: string): string {
  const safeProjectId = String(projectId).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c),
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>StreamZ Admin Console</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #050505;
      --card: #111114;
      --border: #232329;
      --text: #f4f4f6;
      --muted: #9898a6;
      --accent: #e50914;
      --ok: #22c55e;
      --warn: #f59e0b;
      --err: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top, rgba(229,9,20,0.12), transparent 55%), var(--bg);
      color: var(--text);
      padding: 20px 16px 56px;
    }
    .wrap { max-width: 720px; margin: 0 auto; display: grid; gap: 16px; }
    .head { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
    h1 { margin: 0; font-size: 20px; letter-spacing: -0.02em; }
    .head-right { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .badge {
      font-size: 12px;
      color: var(--muted);
      border: 1px solid var(--border);
      padding: 4px 10px;
      border-radius: 999px;
    }
    .badge.locked { border-color: rgba(245,158,11,0.45); color: #fcd34d; background: rgba(245,158,11,0.08); }
    .badge.unlocked { border-color: rgba(34,197,94,0.5); color: #86efac; background: rgba(34,197,94,0.1); }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 16px;
      display: grid;
      gap: 12px;
    }
    h2 { margin: 0; font-size: 15px; font-weight: 600; }
    h3 { margin: 4px 0 0; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
    label { display: grid; gap: 6px; font-size: 13px; color: var(--muted); }
    .hint { font-size: 12px; line-height: 1.45; color: var(--muted); margin: 0; }
    .readonly-box {
      background: #0a0a0d;
      border: 1px dashed var(--border);
      border-radius: 12px;
      padding: 12px;
      display: grid;
      gap: 8px;
    }
    .readonly-url {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12.5px;
      color: #d4d4d8;
      word-break: break-all;
      -webkit-user-select: all;
      user-select: all;
    }
    input, textarea, select {
      width: 100%;
      background: #0a0a0d;
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 11px 12px;
      font: inherit;
      -webkit-user-select: text;
      user-select: text;
    }
    input:focus, textarea:focus, select:focus {
      outline: none;
      border-color: rgba(229,9,20,0.7);
      box-shadow: 0 0 0 3px rgba(229,9,20,0.18);
    }
    textarea { min-height: 78px; resize: vertical; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .input-row { display: flex; gap: 8px; align-items: stretch; }
    .input-row input { flex: 1; min-width: 0; }
    @media (max-width: 520px) { .row { grid-template-columns: 1fr; } }
    button {
      border: 0;
      border-radius: 10px;
      padding: 11px 14px;
      font: inherit;
      font-weight: 600;
      cursor: pointer;
      background: var(--accent);
      color: #fff;
      white-space: nowrap;
    }
    button.secondary { background: #1d1d24; border: 1px solid var(--border); color: var(--text); }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .status {
      font-size: 13px;
      line-height: 1.45;
      white-space: pre-wrap;
      word-break: break-word;
      padding: 10px 12px;
      border-radius: 10px;
      background: #0a0a0d;
      border: 1px solid var(--border);
      display: none;
    }
    .status.show { display: block; }
    .status.ok { border-color: rgba(34,197,94,0.45); color: #bbf7d0; }
    .status.err { border-color: rgba(239,68,68,0.45); color: #fecaca; }
    .grid-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: 10px; }
    .stat { background: #0a0a0d; border: 1px solid var(--border); border-radius: 12px; padding: 10px 12px; }
    .stat small { color: var(--muted); display: block; font-size: 11px; line-height: 1.35; word-break: break-word; }
    .stat strong { font-size: 18px; display: block; margin-top: 2px; word-break: break-word; }
    .empty-note { font-size: 12px; color: var(--muted); }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="head">
      <h1>StreamZ Notifications</h1>
      <div class="head-right">
        <span id="lockBadge" class="badge locked">Locked</span>
        <span class="badge">${safeProjectId} · Cloudflare</span>
      </div>
    </div>

    <div class="card">
      <h2>1. Admin Key</h2>
      <label>
        Worker Admin Secret
        <div class="input-row">
          <input id="secret" type="password" placeholder="Paste WORKER_ADMIN_SECRET" autocomplete="current-password" />
          <button id="toggleSecretBtn" type="button" class="secondary">Show</button>
        </div>
      </label>
      <p class="hint">
        Forgot it? Set or reset <strong>WORKER_ADMIN_SECRET</strong> in Cloudflare Dashboard → Workers &amp; Pages → <strong>streamz-notifications-worker</strong> → Settings → Variables and Secrets.
      </p>
      <div class="actions">
        <button id="connectBtn" type="button">Unlock &amp; Load All Panels</button>
        <button id="cronBtn" type="button" class="secondary">Run Admin Checks Now</button>
      </div>
      <div id="stats" class="grid-stats"></div>
      <div id="authOut" class="status"></div>
    </div>

    <div class="card">
      <h2>2. Free 24h Key (Link$terr) &amp; User Monitor</h2>
      <label>
        Link$terr Short URL (paste your https://linksterr.com/r/... link here)
        <input id="fkShortenerUrl" type="url" inputmode="url" placeholder="https://linksterr.com/r/0axpte/" autocomplete="off" />
      </label>
      <div class="row">
        <label>
          Free Key System Status
          <select id="fkEnabled">
            <option value="true">Enabled</option>
            <option value="false">Paused</option>
          </select>
        </label>
        <label>
          Key Duration (hours, 1–24)
          <input id="fkDurationHours" type="number" min="1" max="24" value="24" />
        </label>
      </div>
      <div class="row">
        <label>
          Cooldown per User/IP (hours, 0–168)
          <input id="fkCooldownHours" type="number" min="0" max="168" value="20" />
        </label>
        <label>
          Min Wait Check (seconds, 0–300)
          <input id="fkMinWaitSec" type="number" min="0" max="300" value="10" />
        </label>
      </div>
      <label>
        Optional Link$terr API Template (leave empty for static URL mode)
        <input id="fkApiTemplate" type="text" placeholder="https://linksterr.com/api?api={apiKey}&amp;url={url}" autocomplete="off" />
      </label>
      <label>
        Optional Link$terr API Key <span id="fkApiStatus"></span>
        <input id="fkApiKey" type="password" placeholder="Leave blank to keep existing API key" autocomplete="off" />
      </label>
      <div class="actions">
        <button id="fkSaveBtn" type="button">Save Link$terr Config</button>
        <button id="fkRefreshBtn" type="button" class="secondary">Load Free Key Stats</button>
        <button id="fkClearApiBtn" type="button" class="secondary">Clear API Key</button>
      </div>
      <div id="fkOut" class="status"></div>

      <div class="readonly-box">
        <h3>Destination URL (Copy-Only — Put This Inside Link$terr, Not Above)</h3>
        <div class="readonly-url" id="fkDestUrlText"></div>
        <div class="actions">
          <button id="fkCopyDestBtn" type="button" class="secondary">Copy Destination URL</button>
        </div>
      </div>

      <h3>Live Free Key &amp; User Metrics</h3>
      <div id="fkStats" class="grid-stats"></div>
      <h3>Recent Free Keys</h3>
      <div id="fkKeysList" class="grid-stats"></div>
      <h3>Recent Link$terr Sessions</h3>
      <div id="fkSessionsList" class="grid-stats"></div>
    </div>

    <div class="card">
      <h2>3. Send Push Notification</h2>
      <label>
        Target Audience
        <select id="target">
          <option value="streamz-users">StreamZ Users (All App Devices)</option>
          <option value="keys-stock">Admin-Z: Key Stock Alert</option>
          <option value="expirations">Admin-Z: Expirations Alert</option>
          <option value="abuse-signals">Admin-Z: Abuse Signals Alert</option>
          <option value="all-admin">Admin-Z: All 3 Alert Topics</option>
        </select>
      </label>
      <label>
        Title
        <input id="title" type="text" placeholder="e.g. New Hindi &amp; English Releases Added" maxlength="100" />
      </label>
      <label>
        Message
        <textarea id="body" placeholder="Tap to open StreamZ and start watching." maxlength="280"></textarea>
      </label>
      <div class="row">
        <label>
          On Tap Action (StreamZ users)
          <select id="screen">
            <option value="Home">Open Home</option>
            <option value="Update">Open App Update Check</option>
            <option value="LiveTv">Open Live TV</option>
            <option value="Downloads">Open Downloads</option>
            <option value="Detail">Open Specific Movie / Series</option>
          </select>
        </label>
        <label>
          TMDB ID &amp; Media Type (only if Open Movie/Series)
          <div class="row">
            <input id="tmdbId" type="number" placeholder="TMDB ID" />
            <select id="mediaType">
              <option value="movie">movie</option>
              <option value="tv">tv</option>
            </select>
          </div>
        </label>
      </div>
      <div class="actions">
        <button id="sendBtn" type="button">Send Notification</button>
        <button id="dryBtn" type="button" class="secondary">Validate Payload (Dry Run)</button>
      </div>
      <div id="sendOut" class="status"></div>
    </div>

    <div class="card">
      <h2>4. 18+ VIP Keys &amp; Adult Playlist</h2>
      <div class="row">
        <label>
          Count (1–50)
          <input id="vipCount" type="number" min="1" max="50" value="5" />
        </label>
        <label>
          Validity (days)
          <input id="vipDays" type="number" min="1" max="3650" value="30" />
        </label>
      </div>
      <label>
        Batch Label (optional)
        <input id="vipBatch" type="text" placeholder="e.g. Dec VIP Drop" maxlength="60" />
      </label>
      <div class="actions">
        <button id="mintVipBtn" type="button">Generate VIP Keys</button>
        <button id="refreshVipBtn" type="button" class="secondary">Refresh VIP List</button>
      </div>
      <div id="vipOut" class="status"></div>

      <label>
        Custom Adult M3U / JSON Playlist URL (optional HTTPS)
        <input id="vipPlaylistUrl" type="url" placeholder="https://example.com/vip-adult.m3u" />
      </label>
      <div class="row">
        <label>
          Playlist Tab Title
          <input id="vipPlaylistTitle" type="text" value="VIP Streams" maxlength="60" />
        </label>
        <label>
          Playlist Enabled
          <select id="vipPlaylistEnabled">
            <option value="true">Enabled</option>
            <option value="false">Disabled</option>
          </select>
        </label>
      </div>
      <label>
        Telegram Public Channels (optional, one per line or comma-separated)
        <textarea id="vipTelegramChannels" rows="2" placeholder="@channel_one&#10;@channel_two"></textarea>
      </label>
      <label>
        Terabox Share Links (optional, one per line or comma-separated)
        <textarea id="vipTeraboxLinks" rows="2" placeholder="https://terabox.com/s/..."></textarea>
      </label>
      <div class="actions">
        <button id="saveCatalogBtn" type="button" class="secondary">Save Adult Playlist Config</button>
      </div>
      <div id="vipKeysList" class="grid-stats"></div>
    </div>

    <div class="card">
      <h2>5. Play Integrity (Free · 10k req/day)</h2>
      <p class="hint">
        Keep on <strong>Monitor Only</strong> first so real sideloaded devices are logged without blocking anyone. Switch to <strong>Enforce</strong> only after checking recent verdicts below (and setting your release cert SHA-256).
      </p>
      <div class="row">
        <label>
          Verification Mode
          <select id="piMode">
            <option value="monitor">Monitor Only (log, never block)</option>
            <option value="enforce">Enforce (block failed/missing)</option>
            <option value="off">Off (0 quota used)</option>
          </select>
        </label>
        <label>
          Google Cloud Project Number
          <input id="piProjectNumber" type="text" inputmode="numeric" value="283831382421" />
        </label>
      </div>
      <div class="row">
        <label>
          Expected Package Name
          <input id="piPackage" type="text" value="stream.z" />
        </label>
        <label>
          Device Integrity Level
          <select id="piStrictDevice">
            <option value="false">Basic or Device (recommended for sideload)</option>
            <option value="true">Strict (MEETS_DEVICE_INTEGRITY+)</option>
          </select>
        </label>
      </div>
      <label>
        Allowed Release Signing SHA-256 Hex (optional, comma-separated)
        <input id="piCerts" type="text" placeholder="e.g. AA:BB:CC:... (leave blank during initial monitor)" autocomplete="off" />
      </label>
      <div class="actions">
        <button id="piSaveBtn" type="button">Save Play Integrity Config</button>
        <button id="piRefreshBtn" type="button" class="secondary">Refresh Integrity Stats</button>
      </div>
      <div id="piOut" class="status"></div>
      <div id="piStats" class="grid-stats"></div>
      <h3>Recent Verdicts</h3>
      <div id="piEventsList" class="grid-stats"></div>
    </div>

    <div class="card">
      <h2>6. App Release Policy (Sync from GitHub)</h2>
      <p class="hint">
        Keeps Firestore <strong>releasePolicy/latest</strong> (used by the console badge and in-app updater) synced with the latest signed GitHub Release.
      </p>
      <div class="row">
        <label>
          Update Enforcement
          <select id="rpMandatory">
            <option value="false">Optional (keep current minimum version)</option>
            <option value="true">Mandatory (force update to latest)</option>
          </select>
        </label>
        <label>
          Auto-Broadcast Safeguard
          <select id="rpMarkAnnounced">
            <option value="true">Mark as announced (prevent duplicate push)</option>
            <option value="false">Allow cron push broadcast</option>
          </select>
        </label>
      </div>
      <div class="actions">
        <button id="rpSyncBtn" type="button">Sync Latest from GitHub</button>
        <button id="rpRefreshBtn" type="button" class="secondary">Refresh Policy</button>
      </div>
      <div id="rpOut" class="status"></div>
      <div id="rpStats" class="grid-stats"></div>
    </div>

    <div class="card">
      <h2>8. Maintenance Mode</h2>
      <p class="hint">
        Publishes to Firestore <strong>maintenancePolicy/latest</strong>, which every device —
        signed in or not — reads before it may open. When <strong>Enabled</strong>, every route
        is blocked and devices are pushed to the maintenance screen. Only an admin can write it,
        and enabling it also broadcasts to <strong>streamz-users</strong> so the block lands
        immediately.
      </p>
      <div class="row">
        <label>
          Maintenance Switch
          <select id="mpEnabled">
            <option value="false">Disabled (app open)</option>
            <option value="true">Enabled (all devices blocked)</option>
          </select>
        </label>
      </div>
      <div class="row">
        <label>
          Message to Users
          <textarea id="mpMessage" rows="4" placeholder="StreamZ is being updated and will be back shortly. Thanks for your patience."></textarea>
        </label>
      </div>
      <div class="row">
        <label>
          Starts At (epoch ms, optional)
          <input id="mpStartsAt" type="number" placeholder="Leave empty for immediate" autocomplete="off" />
        </label>
        <label>
          Ends At (epoch ms, optional)
          <input id="mpEndsAt" type="number" placeholder="Leave empty for open-ended" autocomplete="off" />
        </label>
      </div>
      <div class="actions">
        <button id="mpSaveBtn" type="button">Save Maintenance Policy</button>
        <button id="mpRefreshBtn" type="button" class="secondary">Refresh Policy</button>
      </div>
      <div id="mpOut" class="status"></div>
      <div id="mpStats" class="grid-stats"></div>
    </div>

    <div class="card">
      <h2>7. Telegram Growth Bot</h2>
      <p class="hint">
        Schedules channel posts, answers opt-in <strong>/start</strong> messages with official download links, and tracks campaign attribution. Publishing stays off until <strong>TELEGRAM_PUBLISHING_ENABLED</strong> is true in the Worker and the switch below is on. The bot never sends unsolicited DMs.
      </p>
      <div id="tgStats" class="grid-stats"></div>
      <div id="tgOut" class="status"></div>
      <div class="row">
        <label>
          Channel (@username or -100… ID)
          <input id="tgChannelId" type="text" placeholder="@YourChannel" autocomplete="off" />
        </label>
        <label>
          Publishing Switch
          <select id="tgEnabled">
            <option value="false">Paused (safe)</option>
            <option value="true">Enabled (cron may publish)</option>
          </select>
        </label>
      </div>
      <div class="row">
        <label>
          Weekly Content Plan
          <select id="tgWeekly">
            <option value="true">On (Mon/Wed/Fri feature posts)</option>
            <option value="false">Off</option>
          </select>
        </label>
        <label>
          Max Posts Per Day
          <input id="tgMaxPerDay" type="number" min="1" max="10" value="3" />
        </label>
      </div>
      <div class="row">
        <label>
          Minimum Gap (hours)
          <input id="tgMinGap" type="number" min="0" max="72" value="4" />
        </label>
        <label>
          Announce Current Release On Next Run
          <select id="tgAnnounceFirst">
            <option value="false">No (seed baseline silently)</option>
            <option value="true">Yes (post latest release if none announced)</option>
          </select>
        </label>
      </div>
      <div class="actions">
        <button id="tgRefreshBtn" type="button" class="secondary">Refresh Telegram Status</button>
        <button id="tgSaveConfigBtn" type="button">Save Telegram Config</button>
      </div>
      <div class="actions">
        <button id="tgWebhookBtn" type="button" class="secondary">Configure Webhook &amp; Commands</button>
        <button id="tgTestBtn" type="button" class="secondary">Send Test Post</button>
        <button id="tgDryRunBtn" type="button" class="secondary">Dry Run Automation</button>
        <button id="tgRunBtn" type="button" class="secondary">Publish Due Post Now</button>
      </div>

      <h3>Schedule Custom Post</h3>
      <label>
        Post Text (plain text, up to 3900 characters)
        <textarea id="tgPostText" placeholder="What's new on StreamZ?"></textarea>
      </label>
      <div class="row">
        <label>
          Campaign Tag (letters, digits, _ or -)
          <input id="tgPostCampaign" type="text" placeholder="e.g. weekend_watch_party" autocomplete="off" />
        </label>
        <label>
          Publish At (your local time, optional)
          <input id="tgPostAt" type="datetime-local" />
        </label>
      </div>
      <div class="actions">
        <button id="tgAddPostBtn" type="button">Schedule Post</button>
      </div>

      <h3>Posts</h3>
      <div id="tgPostsList" class="grid-stats"></div>

      <h3>Campaign Performance</h3>
      <p class="hint">
        Share a tracked link to the bot. Each <strong>/start</strong> and button tap is counted per campaign with a keyed hash instead of a raw Telegram user ID.
      </p>
      <div id="tgCampaignsList" class="grid-stats"></div>
    </div>
  </div>

  <script>
    (function () {
      const secretEl = document.getElementById('secret');
      const toggleSecretBtn = document.getElementById('toggleSecretBtn');
      const lockBadge = document.getElementById('lockBadge');
      const authOut = document.getElementById('authOut');
      const sendOut = document.getElementById('sendOut');
      const statsEl = document.getElementById('stats');
      const vipOut = document.getElementById('vipOut');
      const vipKeysList = document.getElementById('vipKeysList');
      const fkOut = document.getElementById('fkOut');
      const fkStats = document.getElementById('fkStats');
      const fkKeysList = document.getElementById('fkKeysList');
      const fkSessionsList = document.getElementById('fkSessionsList');
      const fkDestUrlText = document.getElementById('fkDestUrlText');
      const fkApiStatus = document.getElementById('fkApiStatus');
      const piOut = document.getElementById('piOut');
      const piStats = document.getElementById('piStats');
      const piEventsList = document.getElementById('piEventsList');
      const rpOut = document.getElementById('rpOut');
      const rpStats = document.getElementById('rpStats');
      const tgOut = document.getElementById('tgOut');
      const tgStats = document.getElementById('tgStats');
      const tgPostsList = document.getElementById('tgPostsList');
      const tgCampaignsList = document.getElementById('tgCampaignsList');

      const defaultDestUrl = location.origin + '/free-key/claim';
      fkDestUrlText.textContent = defaultDestUrl;

      try {
        const saved = sessionStorage.getItem('sz_notify_secret');
        if (saved) secretEl.value = saved;
      } catch (e) {
        /* ignore restricted storage */
      }

      function setLockedState(unlocked, label) {
        lockBadge.className = 'badge ' + (unlocked ? 'unlocked' : 'locked');
        lockBadge.textContent = label || (unlocked ? 'Unlocked' : 'Locked');
      }

      function show(el, ok, msg) {
        el.className = 'status show ' + (ok ? 'ok' : 'err');
        el.textContent = typeof msg === 'string' ? msg : JSON.stringify(msg, null, 2);
      }

      async function withBusy(btn, busyLabel, fn) {
        const prev = btn.textContent;
        btn.disabled = true;
        btn.textContent = busyLabel;
        try {
          await fn();
        } finally {
          btn.disabled = false;
          btn.textContent = prev;
        }
      }

      function copyText(text, outEl, okMsg) {
        function fallback() {
          const ta = document.createElement('textarea');
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          try {
            document.execCommand('copy');
            show(outEl, true, okMsg);
          } catch (e) {
            show(outEl, false, 'Could not auto-copy. Select and copy manually: ' + text);
          }
          document.body.removeChild(ta);
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () {
            show(outEl, true, okMsg);
          }).catch(fallback);
        } else {
          fallback();
        }
      }

      function requireSecret() {
        const s = secretEl.value.trim();
        if (!s) {
          setLockedState(false, 'Locked');
          throw new Error('Enter your WORKER_ADMIN_SECRET in Section 1 first.');
        }
        try {
          sessionStorage.setItem('sz_notify_secret', s);
        } catch (e) {
          /* ignore restricted storage */
        }
        return s;
      }

      async function callApi(path, method, body) {
        const s = requireSecret();
        const res = await fetch(path, {
          method: method || 'GET',
          headers: {
            'Content-Type': 'application/json',
            'X-Admin-Secret': s,
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        let data;
        try {
          data = text ? JSON.parse(text) : {};
        } catch (e) {
          data = { raw: text };
        }
        if (res.status === 401 || res.status === 403) {
          setLockedState(false, 'Invalid Secret');
          throw new Error(data.error || 'Invalid WORKER_ADMIN_SECRET (HTTP ' + res.status + ').');
        }
        if (!res.ok) {
          throw new Error(data.error || text || ('HTTP ' + res.status));
        }
        return data;
      }

      function renderStatCards(container, items) {
        container.replaceChildren();
        for (const pair of items) {
          const box = document.createElement('div');
          box.className = 'stat';
          const small = document.createElement('small');
          small.textContent = String(pair[0]);
          const strong = document.createElement('strong');
          strong.textContent = String(pair[1]);
          box.append(small, strong);
          container.append(box);
        }
      }

      function renderStats(data) {
        const m = (data && data.metrics) || data || {};
        renderStatCards(statsEl, [
          ['Manual Unused Keys', m.unusedKeys ?? '—'],
          ['Free Unused Keys', m.freeUnusedKeys ?? 0],
          ['Expiring Today', m.expiringToday ?? '—'],
          ['Refusals (window)', m.abuseRefusals ?? '—'],
          ['Latest Release', m.latestReleaseVersion ?? '—'],
        ]);
      }

      function renderFkStats(metrics) {
        const m = metrics || {};
        renderStatCards(fkStats, [
          ['Total Free Keys', m.totalFreeKeys ?? 0],
          ['Unused (Pending)', m.unusedFreeKeys ?? 0],
          ['Active Free Keys', m.activeFreeKeys ?? 0],
          ['Expired / Revoked', m.expiredOrRevokedFreeKeys ?? 0],
          ['Minted (24h)', m.mintedLast24h ?? 0],
          ['Activated (24h)', m.activatedLast24h ?? 0],
          ['Link Starts (24h)', m.startedSessionsLast24h ?? 0],
          ['Conversion (24h)', (m.conversionRatePct ?? 0) + '%'],
          ['New Free Users (24h)', m.newFreeUsersLast24h ?? 0],
          ['Active Free Users', m.activeFreeUsers ?? 0],
        ]);
      }

      function renderFkKeys(keys) {
        fkKeysList.replaceChildren();
        const list = (keys || []).slice(0, 12);
        if (!list.length) {
          const note = document.createElement('p');
          note.className = 'empty-note';
          note.textContent = 'No free 24h keys minted yet.';
          fkKeysList.append(note);
          return;
        }
        for (const k of list) {
          const box = document.createElement('div');
          box.className = 'stat';
          const top = document.createElement('small');
          top.textContent = (k.status || 'UNUSED') + ' · ' + (k.email || (k.uid ? k.uid.slice(0, 10) : 'unbound'));
          const idEl = document.createElement('strong');
          idEl.style.fontSize = '12px';
          idEl.textContent = (k.keyId || '').slice(0, 14) + '…';
          box.append(top, idEl);
          if (k.expiresAt) {
            const exp = document.createElement('small');
            exp.style.marginTop = '4px';
            exp.textContent = 'Exp: ' + new Date(k.expiresAt).toLocaleString();
            box.append(exp);
          }
          if (k.status !== 'REVOKED') {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'secondary';
            btn.style.marginTop = '8px';
            btn.style.padding = '5px 8px';
            btn.style.fontSize = '11px';
            btn.textContent = 'Revoke';
            btn.onclick = function () {
              withBusy(btn, 'Revoking…', async function () {
                try {
                  await callApi('/free-key/admin/revoke', 'POST', { keyId: k.keyId });
                  await loadFreeKeyOverview();
                  show(fkOut, true, 'Key revoked and logged to adminAudit.');
                } catch (err) {
                  show(fkOut, false, err.message);
                }
              });
            };
            box.append(btn);
          }
          fkKeysList.append(box);
        }
      }

      function renderFkSessions(sessions) {
        fkSessionsList.replaceChildren();
        const list = (sessions || []).slice(0, 12);
        if (!list.length) {
          const note = document.createElement('p');
          note.className = 'empty-note';
          note.textContent = 'No Link$terr sessions yet.';
          fkSessionsList.append(note);
          return;
        }
        for (const s of list) {
          const box = document.createElement('div');
          box.className = 'stat';
          const top = document.createElement('small');
          top.textContent = (s.status || 'PENDING') + ' · ' + (s.mode || 'static');
          const who = document.createElement('strong');
          who.style.fontSize = '12px';
          who.textContent = s.email || (s.uid ? s.uid.slice(0, 14) : 'unknown');
          box.append(top, who);
          if (s.createdAt) {
            const when = document.createElement('small');
            when.style.marginTop = '4px';
            when.textContent = new Date(s.createdAt).toLocaleString();
            box.append(when);
          }
          fkSessionsList.append(box);
        }
      }

      async function loadFreeKeyOverview() {
        const res = await callApi('/free-key/admin/overview', 'GET');
        fkDestUrlText.textContent = res.destinationUrl || defaultDestUrl;
        if (res.config) {
          document.getElementById('fkEnabled').value = res.config.enabled ? 'true' : 'false';
          document.getElementById('fkShortenerUrl').value = res.config.shortenerUrl || '';
          document.getElementById('fkApiTemplate').value = res.config.apiEndpointTemplate || '';
          document.getElementById('fkDurationHours').value = String(res.config.durationHours ?? 24);
          document.getElementById('fkCooldownHours').value = String(res.config.cooldownHours ?? 20);
          document.getElementById('fkMinWaitSec').value = String(res.config.minWaitSeconds ?? 10);
          fkApiStatus.textContent = res.config.apiKeyConfigured
            ? '(configured: ' + (res.config.maskedApiKey || 'hidden') + ')'
            : '(not set — using static URL)';
        }
        renderFkStats(res.metrics || {});
        renderFkKeys(res.recentKeys || []);
        renderFkSessions(res.recentSessions || []);
      }

      async function loadPlayIntegrityOverview() {
        const res = await callApi('/integrity/admin/overview', 'GET');
        if (res.config) {
          document.getElementById('piMode').value = res.config.mode || 'monitor';
          document.getElementById('piProjectNumber').value = res.config.cloudProjectNumber || '283831382421';
          document.getElementById('piPackage').value = res.config.expectedPackageName || 'stream.z';
          document.getElementById('piStrictDevice').value = res.config.requireDeviceIntegrity ? 'true' : 'false';
          document.getElementById('piCerts').value = res.config.allowedCertSha256Hex || '';
        }
        const st = res.stats || {};
        renderStatCards(piStats, [
          ['Checked', st.totalChecked ?? 0],
          ['Passed', st.passed ?? 0],
          ['Failed', st.failed ?? 0],
          ['Missing Token', st.missingToken ?? 0],
          ['Last Reason', st.lastReason || 'none'],
        ]);
        piEventsList.replaceChildren();
        const events = (st.recentEvents || []).slice(0, 12);
        if (!events.length) {
          const note = document.createElement('p');
          note.className = 'empty-note';
          note.textContent = 'No Play Integrity checks recorded yet.';
          piEventsList.append(note);
          return;
        }
        for (const ev of events) {
          const box = document.createElement('div');
          box.className = 'stat';
          const top = document.createElement('small');
          top.textContent = (ev.ok ? 'PASS' : 'FAIL') + ' · ' + (ev.mode || 'monitor') + ' · ' + (ev.purpose || '');
          const reason = document.createElement('strong');
          reason.style.fontSize = '12px';
          reason.textContent = ev.reason || 'UNKNOWN';
          const detail = document.createElement('small');
          detail.style.marginTop = '4px';
          const verdicts = Array.isArray(ev.deviceVerdict) && ev.deviceVerdict.length ? ev.deviceVerdict.join(', ') : 'none';
          detail.textContent = 'Device: ' + verdicts;
          box.append(top, reason, detail);
          piEventsList.append(box);
        }
      }

      async function loadVipOverview() {
        const res = await callApi('/vip/overview', 'GET');
        if (res.catalog) {
          document.getElementById('vipPlaylistUrl').value = res.catalog.playlistUrl || '';
          document.getElementById('vipPlaylistTitle').value = res.catalog.title || 'VIP Streams';
          document.getElementById('vipPlaylistEnabled').value = res.catalog.enabled ? 'true' : 'false';
          document.getElementById('vipTelegramChannels').value = (res.catalog.telegramChannels || []).join('\\n');
          document.getElementById('vipTeraboxLinks').value = (res.catalog.teraboxLinks || []).join('\\n');
        }
        vipKeysList.replaceChildren();
        for (const k of (res.keys || []).slice(0, 12)) {
          const box = document.createElement('div');
          box.className = 'stat';
          const top = document.createElement('small');
          top.textContent = (k.status || 'UNUSED') + ' · ' + (k.durationDays || 30) + 'd';
          const idEl = document.createElement('strong');
          idEl.style.fontSize = '12px';
          idEl.textContent = (k.keyId || '').slice(0, 14) + '…';
          box.append(top, idEl);
          if (k.status !== 'REVOKED') {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'secondary';
            btn.style.marginTop = '8px';
            btn.style.padding = '5px 8px';
            btn.style.fontSize = '11px';
            btn.textContent = 'Revoke';
            btn.onclick = function () {
              withBusy(btn, 'Revoking…', async function () {
                try {
                  await callApi('/vip/keys/revoke', 'POST', { keyId: k.keyId });
                  await loadVipOverview();
                } catch (err) {
                  show(vipOut, false, err.message);
                }
              });
            };
            box.append(btn);
          }
          vipKeysList.append(box);
        }
      }

      let tgBotUsername = null;

      function formatTgTime(ms) {
        if (!ms) return '—';
        try {
          return new Date(ms).toLocaleString();
        } catch (e) {
          return String(ms);
        }
      }

      function toDateTimeLocalValue(ms) {
        const d = new Date(ms || Date.now());
        const pad = function (n) { return String(n).padStart(2, '0'); };
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
          'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
      }

      function tgCampaignLink(campaign) {
        if (!tgBotUsername) return '';
        return 'https://t.me/' + encodeURIComponent(tgBotUsername) + '?start=' + encodeURIComponent(campaign);
      }

      function renderTgPosts(posts) {
        tgPostsList.replaceChildren();
        const list = (posts || []).slice(0, 15);
        if (!list.length) {
          const note = document.createElement('p');
          note.className = 'empty-note';
          note.textContent = 'No posts scheduled yet.';
          tgPostsList.append(note);
          return;
        }
        for (const post of list) {
          const box = document.createElement('div');
          box.className = 'stat';
          const top = document.createElement('small');
          top.textContent = (post.status || 'scheduled').toUpperCase() + ' · ' + (post.kind || 'custom') + ' · ' + (post.campaign || '');
          const when = document.createElement('small');
          when.textContent = post.status === 'published'
            ? 'Published: ' + formatTgTime(post.publishedAt)
            : 'Scheduled: ' + formatTgTime(post.publishAt);
          const preview = document.createElement('strong');
          preview.style.fontSize = '12px';
          preview.style.fontWeight = '500';
          preview.textContent = (post.text || '').slice(0, 140);
          box.append(top, preview, when);
          if (post.error) {
            const err = document.createElement('small');
            err.style.color = '#fecaca';
            err.textContent = 'Error: ' + post.error;
            box.append(err);
          }
          if (post.status === 'scheduled' || post.status === 'failed') {
            const publishBtn = document.createElement('button');
            publishBtn.type = 'button';
            publishBtn.className = 'secondary';
            publishBtn.style.marginTop = '8px';
            publishBtn.style.padding = '5px 8px';
            publishBtn.style.fontSize = '11px';
            publishBtn.textContent = 'Publish now';
            publishBtn.onclick = function () {
              withBusy(publishBtn, 'Publishing…', async function () {
                try {
                  const res = await callApi('/telegram/posts/publish', 'POST', { postId: post.id });
                  show(tgOut, true, 'Published to the channel (message ' + res.messageId + ').');
                  await loadTelegramOverview();
                } catch (e) {
                  show(tgOut, false, e.message);
                }
              });
            };
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'secondary';
            cancelBtn.style.marginTop = '8px';
            cancelBtn.style.marginLeft = '6px';
            cancelBtn.style.padding = '5px 8px';
            cancelBtn.style.fontSize = '11px';
            cancelBtn.textContent = 'Cancel';
            cancelBtn.onclick = function () {
              withBusy(cancelBtn, 'Cancelling…', async function () {
                try {
                  await callApi('/telegram/posts/cancel', 'POST', { postId: post.id });
                  show(tgOut, true, 'Post cancelled.');
                  await loadTelegramOverview();
                } catch (e) {
                  show(tgOut, false, e.message);
                }
              });
            };
            box.append(publishBtn, cancelBtn);
          }
          tgPostsList.append(box);
        }
      }

      function renderTgCampaigns(campaigns) {
        tgCampaignsList.replaceChildren();
        const list = (campaigns || []).slice(0, 20);
        if (!list.length) {
          const note = document.createElement('p');
          note.className = 'empty-note';
          note.textContent = 'No campaign activity yet. Share a tracked bot link to start measuring.';
          tgCampaignsList.append(note);
          return;
        }
        for (const c of list) {
          const box = document.createElement('div');
          box.className = 'stat';
          const top = document.createElement('small');
          top.textContent = c.campaign || 'unknown';
          const starts = document.createElement('strong');
          starts.textContent = String(c.uniqueStarts || 0) + ' unique / ' + String(c.starts || 0) + ' starts';
          const clicks = document.createElement('small');
          clicks.style.marginTop = '4px';
          clicks.textContent = 'Downloads ' + (c.downloadClicks || 0) + ' · Website ' + (c.websiteClicks || 0) +
            ' · Latest ' + (c.latestClicks || 0) + ' · Support ' + (c.supportClicks || 0);
          box.append(top, starts, clicks);
          const link = tgCampaignLink(c.campaign);
          if (link) {
            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'secondary';
            copyBtn.style.marginTop = '8px';
            copyBtn.style.padding = '5px 8px';
            copyBtn.style.fontSize = '11px';
            copyBtn.textContent = 'Copy tracked link';
            copyBtn.onclick = function () {
              copyText(link, tgOut, 'Copied campaign link: ' + link);
            };
            box.append(copyBtn);
          }
          tgCampaignsList.append(box);
        }
      }

      async function loadTelegramOverview() {
        const res = await callApi('/telegram/overview', 'GET');
        const cfg = res.config || {};
        tgBotUsername = res.botUsername || null;
        document.getElementById('tgChannelId').value = res.channelId || cfg.channelId || '';
        document.getElementById('tgEnabled').value = cfg.enabled ? 'true' : 'false';
        document.getElementById('tgWeekly').value = cfg.weeklyPlanEnabled ? 'true' : 'false';
        document.getElementById('tgMaxPerDay').value = String(cfg.maxPostsPerDay ?? 3);
        document.getElementById('tgMinGap').value = String(cfg.minGapHours ?? 4);
        document.getElementById('tgAnnounceFirst').value = cfg.announceCurrentReleaseOnFirstRun ? 'true' : 'false';
        if (!document.getElementById('tgPostAt').value) {
          document.getElementById('tgPostAt').value = toDateTimeLocalValue(Date.now() + 3600000);
        }
        renderStatCards(tgStats, [
          ['Bot', res.botUsername ? '@' + res.botUsername : '—'],
          ['Channel', res.channelId || 'not set'],
          ['Subscribers', res.memberCount == null ? '—' : res.memberCount],
          ['Publishing', res.publishingGloballyEnabled ? (cfg.enabled ? 'On' : 'Globally on, switch paused') : 'Off (env)'],
          ['Webhook', res.webhookUrl ? 'Set' : 'Not set'],
          ['Pending Updates', res.pendingUpdateCount == null ? '—' : res.pendingUpdateCount],
        ]);
        if (res.lastError) {
          const err = document.createElement('p');
          err.className = 'empty-note';
          err.style.color = '#fecaca';
          err.textContent = 'Last webhook error: ' + res.lastError;
          tgStats.append(err);
        }
        renderTgPosts(res.posts || cfg.posts || []);
        renderTgCampaigns(res.campaigns || []);
        return res;
      }

      function parseIntField(id, label, min, max) {
        const raw = document.getElementById(id).value.trim();
        if (raw === '') throw new Error(label + ' cannot be empty (' + min + '–' + max + ').');
        const num = Number(raw);
        if (!Number.isFinite(num) || !Number.isInteger(num) || num < min || num > max) {
          throw new Error(label + ' must be a whole number between ' + min + ' and ' + max + '.');
        }
        return num;
      }

      toggleSecretBtn.onclick = function () {
        const hidden = secretEl.type === 'password';
        secretEl.type = hidden ? 'text' : 'password';
        toggleSecretBtn.textContent = hidden ? 'Hide' : 'Show';
      };

      const connectBtn = document.getElementById('connectBtn');
      connectBtn.onclick = function () {
        withBusy(connectBtn, 'Unlocking…', async function () {
          try {
            const status = await callApi('/admin/status', 'GET');
            setLockedState(true, 'Unlocked (' + (status.role || 'admin') + ')');
            show(authOut, true, 'Admin secret verified. Loading live status and panels…');

            const results = await Promise.allSettled([
              loadFreeKeyOverview(),
              loadVipOverview(),
              loadPlayIntegrityOverview(),
              loadReleasePolicyOverview(),
              loadTelegramOverview(),
              callApi('/cron/run', 'POST', { dryRun: true }).then(renderStats),
            ]);
            const errors = results
              .filter(function (r) { return r.status === 'rejected'; })
              .map(function (r) { return r.reason && r.reason.message ? r.reason.message : String(r.reason); });
            if (errors.length) {
              show(authOut, false, 'Unlocked, but some panel reads failed:\\n' + errors.join('\\n'));
            } else {
              show(authOut, true, 'Unlocked and ready! All live panels loaded.');
            }
          } catch (e) {
            show(authOut, false, e.message);
          }
        });
      };

      secretEl.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          connectBtn.click();
        }
      });

      const cronBtn = document.getElementById('cronBtn');
      cronBtn.onclick = function () {
        withBusy(cronBtn, 'Running…', async function () {
          try {
            const res = await callApi('/cron/run', 'POST', { force: false, dryRun: false });
            setLockedState(true, 'Unlocked');
            renderStats(res);
            show(authOut, true, res);
          } catch (e) {
            show(authOut, false, e.message);
          }
        });
      };

      document.getElementById('fkCopyDestBtn').onclick = function () {
        const val = fkDestUrlText.textContent.trim() || defaultDestUrl;
        copyText(val, fkOut, 'Copied Destination URL: ' + val);
      };

      const fkRefreshBtn = document.getElementById('fkRefreshBtn');
      fkRefreshBtn.onclick = function () {
        withBusy(fkRefreshBtn, 'Loading…', async function () {
          try {
            await loadFreeKeyOverview();
            setLockedState(true, 'Unlocked');
            show(fkOut, true, 'Loaded Link$terr config, keys, and live session stats.');
          } catch (e) {
            show(fkOut, false, e.message);
          }
        });
      };

      const fkSaveBtn = document.getElementById('fkSaveBtn');
      fkSaveBtn.onclick = function () {
        withBusy(fkSaveBtn, 'Saving…', async function () {
          try {
            const shortenerUrl = document.getElementById('fkShortenerUrl').value.trim();
            if (shortenerUrl && shortenerUrl.indexOf('https://') !== 0) {
              throw new Error('Link$terr Short URL must start with https://');
            }
            const apiEndpointTemplate = document.getElementById('fkApiTemplate').value.trim();
            if (apiEndpointTemplate && apiEndpointTemplate.indexOf('https://') !== 0) {
              throw new Error('API endpoint template must start with https://');
            }
            const payload = {
              enabled: document.getElementById('fkEnabled').value === 'true',
              shortenerUrl: shortenerUrl,
              apiEndpointTemplate: apiEndpointTemplate,
              durationHours: parseIntField('fkDurationHours', 'Key Duration', 1, 24),
              cooldownHours: parseIntField('fkCooldownHours', 'Cooldown', 0, 168),
              minWaitSeconds: parseIntField('fkMinWaitSec', 'Min Wait Check', 0, 300),
            };
            const apiKeyVal = document.getElementById('fkApiKey').value.trim();
            if (apiKeyVal) payload.apiKey = apiKeyVal;
            const res = await callApi('/free-key/admin/config', 'PUT', payload);
            document.getElementById('fkApiKey').value = '';
            setLockedState(true, 'Unlocked');
            show(fkOut, true, 'Saved Link$terr config!\\nActive shortener URL: ' + (shortenerUrl || '(not set)'));
            await loadFreeKeyOverview();
          } catch (e) {
            show(fkOut, false, e.message);
          }
        });
      };

      const fkClearApiBtn = document.getElementById('fkClearApiBtn');
      fkClearApiBtn.onclick = function () {
        withBusy(fkClearApiBtn, 'Clearing…', async function () {
          try {
            await callApi('/free-key/admin/config', 'PUT', { clearApiKey: true });
            document.getElementById('fkApiKey').value = '';
            show(fkOut, true, 'Cleared Link$terr API key (switched to static URL mode).');
            await loadFreeKeyOverview();
          } catch (e) {
            show(fkOut, false, e.message);
          }
        });
      };

      function sendNotification(btn, dryRun) {
        withBusy(btn, dryRun ? 'Checking…' : 'Sending…', async function () {
          const target = document.getElementById('target').value;
          const title = document.getElementById('title').value.trim();
          const body = document.getElementById('body').value.trim();
          const screen = document.getElementById('screen').value;
          const tmdbId = document.getElementById('tmdbId').value.trim();
          const mediaType = document.getElementById('mediaType').value;
          if (!title || !body) {
            show(sendOut, false, 'Title and Message are required.');
            return;
          }
          const data = target === 'streamz-users' ? { screen: screen } : {};
          if (target === 'streamz-users' && screen === 'Detail' && tmdbId) {
            data.tmdbId = tmdbId;
            data.mediaType = mediaType;
          }
          try {
            const res = await callApi('/broadcast', 'POST', { target: target, title: title, body: body, data: data, dryRun: dryRun });
            setLockedState(true, 'Unlocked');
            show(sendOut, true, res);
          } catch (e) {
            show(sendOut, false, e.message);
          }
        });
      }

      const sendBtn = document.getElementById('sendBtn');
      const dryBtn = document.getElementById('dryBtn');
      sendBtn.onclick = function () { sendNotification(sendBtn, false); };
      dryBtn.onclick = function () { sendNotification(dryBtn, true); };

      const refreshVipBtn = document.getElementById('refreshVipBtn');
      refreshVipBtn.onclick = function () {
        withBusy(refreshVipBtn, 'Loading…', async function () {
          try {
            await loadVipOverview();
            setLockedState(true, 'Unlocked');
            show(vipOut, true, 'Loaded VIP keys and catalog config.');
          } catch (e) {
            show(vipOut, false, e.message);
          }
        });
      };

      const mintVipBtn = document.getElementById('mintVipBtn');
      mintVipBtn.onclick = function () {
        withBusy(mintVipBtn, 'Generating…', async function () {
          try {
            const count = parseIntField('vipCount', 'Count', 1, 50);
            const durationDays = parseIntField('vipDays', 'Validity', 1, 3650);
            const batchLabel = document.getElementById('vipBatch').value.trim();
            const res = await callApi('/vip/keys/generate', 'POST', { count: count, durationDays: durationDays, batchLabel: batchLabel });
            show(vipOut, true, 'Save these one-time VIP keys now:\\n\\n' + (res.keys || []).join('\\n'));
            await loadVipOverview();
          } catch (e) {
            show(vipOut, false, e.message);
          }
        });
      };

      const saveCatalogBtn = document.getElementById('saveCatalogBtn');
      saveCatalogBtn.onclick = function () {
        withBusy(saveCatalogBtn, 'Saving…', async function () {
          try {
            const playlistUrl = document.getElementById('vipPlaylistUrl').value.trim();
            const title = document.getElementById('vipPlaylistTitle').value.trim();
            const enabled = document.getElementById('vipPlaylistEnabled').value === 'true';
            const telegramChannels = document.getElementById('vipTelegramChannels').value
              .split(/[\\n,]+/).map(function (v) { return v.trim(); }).filter(Boolean);
            const teraboxLinks = document.getElementById('vipTeraboxLinks').value
              .split(/[\\n,]+/).map(function (v) { return v.trim(); }).filter(Boolean);
            const res = await callApi('/vip/catalog', 'PUT', {
              enabled: enabled,
              playlistUrl: playlistUrl,
              title: title,
              telegramChannels: telegramChannels,
              teraboxLinks: teraboxLinks,
            });
            show(vipOut, true, res);
            await loadVipOverview();
          } catch (e) {
            show(vipOut, false, e.message);
          }
        });
      };

      const piRefreshBtn = document.getElementById('piRefreshBtn');
      piRefreshBtn.onclick = function () {
        withBusy(piRefreshBtn, 'Loading…', async function () {
          try {
            await loadPlayIntegrityOverview();
            setLockedState(true, 'Unlocked');
            show(piOut, true, 'Loaded Play Integrity config and recent verdicts.');
          } catch (e) {
            show(piOut, false, e.message);
          }
        });
      };

      const piSaveBtn = document.getElementById('piSaveBtn');
      piSaveBtn.onclick = function () {
        withBusy(piSaveBtn, 'Saving…', async function () {
          try {
            const mode = document.getElementById('piMode').value;
            const cloudProjectNumber = document.getElementById('piProjectNumber').value.trim();
            const expectedPackageName = document.getElementById('piPackage').value.trim();
            const requireDeviceIntegrity = document.getElementById('piStrictDevice').value === 'true';
            const allowedCertSha256Hex = document.getElementById('piCerts').value.trim();
            await callApi('/integrity/admin/config', 'PUT', {
              mode: mode,
              cloudProjectNumber: cloudProjectNumber,
              expectedPackageName: expectedPackageName,
              requireDeviceIntegrity: requireDeviceIntegrity,
              allowedCertSha256Hex: allowedCertSha256Hex,
            });
            setLockedState(true, 'Unlocked');
            show(piOut, true, 'Saved Play Integrity config (mode: ' + mode + ').');
            await loadPlayIntegrityOverview();
          } catch (e) {
            show(piOut, false, e.message);
          }
        });
      };
      async function loadReleasePolicyOverview() {
        const res = await callApi('/release-policy/admin', 'GET');
        const p = res.policy || {};
        renderStatCards(rpStats, [
          ['Latest Version', p.latestVersion || '—'],
          ['Version Code', p.latestVersionCode || '—'],
          ['Minimum Supported', p.minimumSupportedVersion || '—'],
          ['Last Announced', res.lastAnnouncedVersion || '—'],
          ['APK Size', p.apkSizeBytes ? (Math.round((p.apkSizeBytes / 1048576) * 10) / 10) + ' MB' : '—'],
        ]);
      }

      const rpRefreshBtn = document.getElementById('rpRefreshBtn');
      rpRefreshBtn.onclick = function () {
        withBusy(rpRefreshBtn, 'Loading…', async function () {
          try {
            await loadReleasePolicyOverview();
            setLockedState(true, 'Unlocked');
            show(rpOut, true, 'Loaded current releasePolicy/latest.');
          } catch (e) {
            show(rpOut, false, e.message);
          }
        });
      };

      async function loadMaintenancePolicyOverview() {
        const res = await callApi('/maintenance/admin', 'GET');
        const p = res.policy || {};
        renderStatCards(mpStats, [
          ['Enabled', String(p.enabled === true)],
          ['Message', p.message || '—'],
          ['Starts At', p.startsAt ? new Date(p.startsAt).toISOString() : 'immediate'],
          ['Ends At', p.endsAt ? new Date(p.endsAt).toISOString() : 'open-ended'],
          ['Updated', p.updatedAt ? new Date(p.updatedAt).toISOString() : 'never'],
        ]);
      }

      const mpRefreshBtn = document.getElementById('mpRefreshBtn');
      mpRefreshBtn.onclick = function () {
        withBusy(mpRefreshBtn, 'Loading…', async function () {
          try {
            await loadMaintenancePolicyOverview();
            setLockedState(true, 'Unlocked');
            show(mpOut, true, 'Loaded current maintenancePolicy/latest.');
          } catch (e) {
            show(mpOut, false, e.message);
          }
        });
      };

      const mpSaveBtn = document.getElementById('mpSaveBtn');
      mpSaveBtn.onclick = function () {
        withBusy(mpSaveBtn, 'Saving…', async function () {
          try {
            const startsAtRaw = document.getElementById('mpStartsAt').value.trim();
            const endsAtRaw = document.getElementById('mpEndsAt').value.trim();
            await callApi('/maintenance/admin', 'POST', {
              enabled: document.getElementById('mpEnabled').value === 'true',
              message: document.getElementById('mpMessage').value.trim(),
              startsAt: startsAtRaw ? parseInt(startsAtRaw, 10) : null,
              endsAt: endsAtRaw ? parseInt(endsAtRaw, 10) : null,
            });
            await loadMaintenancePolicyOverview();
            show(mpOut, true, 'Maintenance policy saved.');
          } catch (e) {
            show(mpOut, false, e.message);
          }
        });
      };

      const tgRefreshBtn = document.getElementById('tgRefreshBtn');
      tgRefreshBtn.onclick = function () {
        withBusy(tgRefreshBtn, 'Loading…', async function () {
          try {
            await loadTelegramOverview();
            setLockedState(true, 'Unlocked');
            show(tgOut, true, 'Loaded Telegram bot status, posts and campaigns.');
          } catch (e) {
            show(tgOut, false, e.message);
          }
        });
      };

      const tgSaveConfigBtn = document.getElementById('tgSaveConfigBtn');
      tgSaveConfigBtn.onclick = function () {
        withBusy(tgSaveConfigBtn, 'Saving…', async function () {
          try {
            const channelId = document.getElementById('tgChannelId').value.trim();
            const maxPostsPerDay = parseIntField('tgMaxPerDay', 'Max posts per day', 1, 10);
            const minGapHours = parseIntField('tgMinGap', 'Minimum gap', 0, 72);
            await callApi('/telegram/config', 'PUT', {
              channelId: channelId,
              enabled: document.getElementById('tgEnabled').value === 'true',
              weeklyPlanEnabled: document.getElementById('tgWeekly').value === 'true',
              announceCurrentReleaseOnFirstRun: document.getElementById('tgAnnounceFirst').value === 'true',
              maxPostsPerDay: maxPostsPerDay,
              minGapHours: minGapHours,
            });
            setLockedState(true, 'Unlocked');
            show(tgOut, true, 'Saved Telegram config. Publishing also requires TELEGRAM_PUBLISHING_ENABLED=true in the Worker.');
            await loadTelegramOverview();
          } catch (e) {
            show(tgOut, false, e.message);
          }
        });
      };

      const tgWebhookBtn = document.getElementById('tgWebhookBtn');
      tgWebhookBtn.onclick = function () {
        withBusy(tgWebhookBtn, 'Configuring…', async function () {
          try {
            const res = await callApi('/telegram/webhook/setup', 'POST', {});
            show(tgOut, true, 'Webhook set to ' + res.url + (res.botUsername ? ' for @' + res.botUsername : '') + '. Commands registered: ' + (res.commandsSet ? 'yes' : 'no') + '.');
            await loadTelegramOverview();
          } catch (e) {
            show(tgOut, false, e.message);
          }
        });
      };

      const tgTestBtn = document.getElementById('tgTestBtn');
      tgTestBtn.onclick = function () {
        withBusy(tgTestBtn, 'Sending…', async function () {
          try {
            const res = await callApi('/telegram/test', 'POST', {});
            show(tgOut, true, 'Test post sent to the channel (message ' + res.messageId + '). Delete it from Telegram if you do not want it public.');
          } catch (e) {
            show(tgOut, false, e.message);
          }
        });
      };

      const tgDryRunBtn = document.getElementById('tgDryRunBtn');
      tgDryRunBtn.onclick = function () {
        withBusy(tgDryRunBtn, 'Checking…', async function () {
          try {
            const res = await callApi('/telegram/run', 'POST', { dryRun: true });
            if (res.post) {
              show(tgOut, true, 'Dry run would publish: ' + res.post.kind + ' / ' + res.post.campaign + '\\n\\n' + res.post.text);
            } else {
              show(tgOut, true, 'Dry run: nothing would publish (' + (res.skippedReason || 'no candidate') + ').');
            }
          } catch (e) {
            show(tgOut, false, e.message);
          }
        });
      };

      const tgRunBtn = document.getElementById('tgRunBtn');
      tgRunBtn.onclick = function () {
        withBusy(tgRunBtn, 'Publishing…', async function () {
          try {
            const res = await callApi('/telegram/run', 'POST', { dryRun: false });
            if (res.published) {
              show(tgOut, true, 'Published to the channel (message ' + res.messageId + ').');
            } else {
              show(tgOut, true, 'Nothing published (' + (res.skippedReason || 'nothing due') + ').');
            }
            await loadTelegramOverview();
          } catch (e) {
            show(tgOut, false, e.message);
          }
        });
      };

      const tgAddPostBtn = document.getElementById('tgAddPostBtn');
      tgAddPostBtn.onclick = function () {
        withBusy(tgAddPostBtn, 'Scheduling…', async function () {
          try {
            const text = document.getElementById('tgPostText').value.trim();
            if (text.length < 10) throw new Error('Post text must be at least 10 characters.');
            const campaign = document.getElementById('tgPostCampaign').value.trim();
            const whenRaw = document.getElementById('tgPostAt').value;
            const publishAt = whenRaw ? new Date(whenRaw).getTime() : Date.now();
            if (!Number.isFinite(publishAt)) throw new Error('Publish time is not a valid date.');
            await callApi('/telegram/posts', 'POST', {
              text: text,
              campaign: campaign,
              publishAt: publishAt,
            });
            document.getElementById('tgPostText').value = '';
            document.getElementById('tgPostCampaign').value = '';
            show(tgOut, true, 'Post scheduled for ' + formatTgTime(publishAt) + '.');
            await loadTelegramOverview();
          } catch (e) {
            show(tgOut, false, e.message);
          }
        });
      };

      const rpSyncBtn = document.getElementById('rpSyncBtn');
      rpSyncBtn.onclick = function () {
        withBusy(rpSyncBtn, 'Syncing…', async function () {
          try {
            const makeMandatory = document.getElementById('rpMandatory').value === 'true';
            const markAnnounced = document.getElementById('rpMarkAnnounced').value !== 'false';
            const res = await callApi('/release-policy/admin/sync', 'POST', {
              makeMandatory: makeMandatory,
              markAnnounced: markAnnounced,
            });
            setLockedState(true, 'Unlocked');
            const v = res.policy && res.policy.latestVersion ? res.policy.latestVersion : 'latest';
            show(rpOut, true, 'Synced releasePolicy/latest to v' + v + ' (announced: ' + (res.lastAnnouncedVersion || '—') + ').');
            await loadReleasePolicyOverview();
            callApi('/cron/run', 'POST', { dryRun: true }).then(renderStats).catch(function () {});
          } catch (e) {
            show(rpOut, false, e.message);
          }
        });
      };
    })();
  </script>
</body>
</html>`;
}
