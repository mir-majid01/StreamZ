export function renderConsoleHtml(projectId: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>StreamZ Notifications Console</title>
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
      --err: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top, rgba(229,9,20,0.12), transparent 55%), var(--bg);
      color: var(--text);
      padding: 20px 16px 48px;
    }
    .wrap { max-width: 680px; margin: 0 auto; display: grid; gap: 16px; }
    .head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
    h1 { margin: 0; font-size: 20px; letter-spacing: -0.02em; }
    .badge { font-size: 12px; color: var(--muted); border: 1px solid var(--border); padding: 4px 10px; border-radius: 999px; }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 16px;
      display: grid;
      gap: 12px;
    }
    h2 { margin: 0; font-size: 15px; font-weight: 600; }
    label { display: grid; gap: 6px; font-size: 13px; color: var(--muted); }
    input, textarea, select {
      width: 100%;
      background: #0a0a0d;
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 10px 12px;
      font: inherit;
    }
    textarea { min-height: 78px; resize: vertical; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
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
    }
    button.secondary { background: #1d1d24; border: 1px solid var(--border); color: var(--text); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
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
    .stat small { color: var(--muted); display: block; font-size: 11px; }
    .stat strong { font-size: 18px; display: block; margin-top: 2px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="head">
      <h1>StreamZ Notifications</h1>
      <span class="badge">${String(projectId).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c))} · Cloudflare FCM</span>
    </div>

    <div class="card">
      <h2>1. Admin Key</h2>
      <label>
        Worker Admin Secret
        <input id="secret" type="password" placeholder="Paste WORKER_ADMIN_SECRET" autocomplete="current-password" />
      </label>
      <div class="actions">
        <button id="connectBtn" type="button">Unlock & Load Status</button>
        <button id="cronBtn" type="button" class="secondary">Run Admin Checks Now</button>
      </div>
      <div id="stats" class="grid-stats"></div>
      <div id="authOut" class="status"></div>
    </div>

    <div class="card">
      <h2>2. Send Push Notification</h2>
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
        <input id="title" type="text" placeholder="e.g. New Hindi & English Releases Added" maxlength="100" />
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
          TMDB ID & Media Type (only if Open Movie/Series)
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
      <h2>3. 18+ VIP Keys & Adult Playlist</h2>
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
      <div class="actions">
        <button id="saveCatalogBtn" type="button" class="secondary">Save Adult Playlist Config</button>
      </div>
      <div id="vipKeysList" class="grid-stats"></div>
    </div>
  </div>

  <script>
    const secretEl = document.getElementById('secret');
    const authOut = document.getElementById('authOut');
    const sendOut = document.getElementById('sendOut');
    const statsEl = document.getElementById('stats');
    const saved = sessionStorage.getItem('sz_notify_secret');
    if (saved) secretEl.value = saved;

    const show = (el, ok, msg) => {
      el.className = 'status show ' + (ok ? 'ok' : 'err');
      el.textContent = typeof msg === 'string' ? msg : JSON.stringify(msg, null, 2);
    };

    const headers = () => {
      const s = secretEl.value.trim();
      if (s) sessionStorage.setItem('sz_notify_secret', s);
      return { 'Content-Type': 'application/json', 'X-Admin-Secret': s };
    };

    async function callApi(path, method = 'GET', body = null) {
      const res = await fetch(path, {
        method,
        headers: headers(),
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let data;
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
      if (!res.ok) throw new Error(data.error || text || ('HTTP ' + res.status));
      return data;
    }

    function renderStats(data) {
      const m = data.metrics || data;
      const items = [
        ['Unused Keys', m.unusedKeys ?? '—'],
        ['Expiring Today', m.expiringToday ?? '—'],
        ['Refusals (window)', m.abuseRefusals ?? '—'],
        ['Latest Release', m.latestReleaseVersion ?? '—'],
      ];
      statsEl.replaceChildren();
      for (const [label, value] of items) {
        const box = document.createElement('div');
        box.className = 'stat';
        const small = document.createElement('small');
        small.textContent = String(label);
        const strong = document.createElement('strong');
        strong.textContent = String(value);
        box.append(small, strong);
        statsEl.append(box);
      }
    }

    document.getElementById('connectBtn').onclick = async () => {
      try {
        const res = await callApi('/cron/run', 'POST', { dryRun: true });
        renderStats(res);
        show(authOut, true, res);
      } catch (e) {
        show(authOut, false, e.message);
      }
    };

    document.getElementById('cronBtn').onclick = async () => {
      try {
        const res = await callApi('/cron/run', 'POST', { force: false, dryRun: false });
        renderStats(res);
        show(authOut, true, res);
      } catch (e) {
        show(authOut, false, e.message);
      }
    };

    async function send(dryRun) {
      const target = document.getElementById('target').value;
      const title = document.getElementById('title').value.trim();
      const body = document.getElementById('body').value.trim();
      const screen = document.getElementById('screen').value;
      const tmdbId = document.getElementById('tmdbId').value.trim();
      const mediaType = document.getElementById('mediaType').value;
      if (!title || !body) return show(sendOut, false, 'Title and Message are required.');
      const data = target === 'streamz-users' ? { screen } : {};
      if (target === 'streamz-users' && screen === 'Detail' && tmdbId) {
        data.tmdbId = tmdbId;
        data.mediaType = mediaType;
      }
      try {
        const res = await callApi('/broadcast', 'POST', { target, title, body, data, dryRun });
        show(sendOut, true, res);
      } catch (e) {
        show(sendOut, false, e.message);
      }
    }

    document.getElementById('sendBtn').onclick = () => send(false);
    document.getElementById('dryBtn').onclick = () => send(true);

    const vipOut = document.getElementById('vipOut');
    const vipKeysList = document.getElementById('vipKeysList');

    async function loadVipOverview() {
      const res = await callApi('/vip/overview', 'GET');
      if (res.catalog) {
        document.getElementById('vipPlaylistUrl').value = res.catalog.playlistUrl || '';
        document.getElementById('vipPlaylistTitle').value = res.catalog.title || 'VIP Streams';
        document.getElementById('vipPlaylistEnabled').value = res.catalog.enabled ? 'true' : 'false';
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
          btn.onclick = async () => {
            try {
              await callApi('/vip/keys/revoke', 'POST', { keyId: k.keyId });
              await loadVipOverview();
            } catch (err) {
              show(vipOut, false, err.message);
            }
          };
          box.append(btn);
        }
        vipKeysList.append(box);
      }
    }

    document.getElementById('refreshVipBtn').onclick = async () => {
      try {
        await loadVipOverview();
        show(vipOut, true, 'Loaded VIP keys and catalog config.');
      } catch (e) {
        show(vipOut, false, e.message);
      }
    };

    document.getElementById('mintVipBtn').onclick = async () => {
      try {
        const count = Number(document.getElementById('vipCount').value) || 5;
        const durationDays = Number(document.getElementById('vipDays').value) || 30;
        const batchLabel = document.getElementById('vipBatch').value.trim();
        const res = await callApi('/vip/keys/generate', 'POST', { count, durationDays, batchLabel });
        show(vipOut, true, 'Save these one-time VIP keys now:\n\n' + (res.keys || []).join('\n'));
        await loadVipOverview();
      } catch (e) {
        show(vipOut, false, e.message);
      }
    };

    document.getElementById('saveCatalogBtn').onclick = async () => {
      try {
        const playlistUrl = document.getElementById('vipPlaylistUrl').value.trim();
        const title = document.getElementById('vipPlaylistTitle').value.trim();
        const enabled = document.getElementById('vipPlaylistEnabled').value === 'true';
        const res = await callApi('/vip/catalog', 'PUT', { enabled, playlistUrl, title });
        show(vipOut, true, res);
      } catch (e) {
        show(vipOut, false, e.message);
      }
    };
  </script>
</body>
</html>`;
}
