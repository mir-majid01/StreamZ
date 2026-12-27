/* StreamZ Admin — standalone operator console for the StreamZ Cloudflare Worker. */
(function () {
  'use strict';

  const STORAGE_BASE = 'streamz.admin.baseUrl';
  const STORAGE_SECRET = 'streamz.admin.secret';

  const PANEL_TITLES = {
    overview: 'Overview',
    maintenance: 'Maintenance',
    broadcast: 'Broadcast',
    cron: 'Checks & Cron',
    release: 'Release Policy',
    freekey: 'Free Key',
    vip: 'VIP',
    integrity: 'Play Integrity',
    telegram: 'Telegram',
    ai: 'AI Config',
  };

  const $ = (id) => document.getElementById(id);

  const state = {
    baseUrl: '',
    secret: '',
    panel: 'overview',
    loaded: {},
    unlocking: false,
  };

  /* ------------------------------------------------------------------ helpers */

  function storageGet(store, key) {
    try { return store.getItem(key) || ''; } catch { return ''; }
  }
  function storageSet(store, key, value) {
    try {
      if (value) store.setItem(key, value);
      else store.removeItem(key);
    } catch { /* restricted storage */ }
  }

  function normalizeBaseUrl(raw) {
    let v = String(raw || '').trim();
    if (!v) return '';
    if (!/^https?:\/\//i.test(v) && v.charAt(0) !== '/') v = 'https://' + v;
    return v.replace(/\/+$/, '');
  }

  function fmtTime(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
    try { return new Date(ms).toLocaleString(); } catch { return String(ms); }
  }

  function toLocalInputValue(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function fromLocalInputMs(value) {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }

  function parseIntField(id, label, min, max) {
    const raw = $(id).value.trim();
    const value = Number(raw);
    if (!raw || !Number.isFinite(value) || Math.floor(value) !== value) {
      throw new Error(label + ' must be a whole number.');
    }
    if (value < min || value > max) {
      throw new Error(label + ' must be between ' + min + ' and ' + max + '.');
    }
    return value;
  }

  function show(el, ok, msg) {
    el.className = 'status show ' + (ok ? 'ok' : 'err');
    el.textContent = typeof msg === 'string' ? msg : JSON.stringify(msg, null, 2);
  }

  function clearStatus(el) {
    el.className = 'status';
    el.textContent = '';
  }

  function renderStatCards(container, pairs) {
    container.replaceChildren();
    for (const pair of pairs) {
      const box = document.createElement('div');
      box.className = 'stat';
      const small = document.createElement('small');
      small.textContent = String(pair[0]);
      const strong = document.createElement('strong');
      strong.textContent = String(pair[1] == null || pair[1] === '' ? '—' : pair[1]);
      if (pair[2]) strong.className = pair[2];
      box.append(small, strong);
      container.append(box);
    }
  }

  function renderEmpty(listEl, text) {
    listEl.replaceChildren();
    const p = document.createElement('p');
    p.className = 'empty-note';
    p.textContent = text;
    listEl.append(p);
  }

  function makeStat(label, value, mono) {
    const box = document.createElement('div');
    box.className = 'stat';
    const small = document.createElement('small');
    small.textContent = String(label);
    const strong = document.createElement('strong');
    strong.textContent = String(value == null || value === '' ? '—' : value);
    if (mono) strong.className = 'mono';
    box.append(small, strong);
    return box;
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

  /* --------------------------------------------------------------------- api */

  async function api(path, method, body) {
    const url = state.baseUrl + path;
    const headers = { 'Content-Type': 'application/json', 'X-Admin-Secret': state.secret };
    let res;
    try {
      res = await fetch(url, {
        method: method || 'GET',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      throw new Error('Could not reach the Worker. Check the Base URL and your connection.');
    }
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (res.status === 401 || res.status === 403) {
      if (!state.unlocking) {
        lock('Admin authorization failed (HTTP ' + res.status + ').');
      }
      throw new Error(data.error || 'Admin authorization failed (HTTP ' + res.status + ').');
    }
    if (!res.ok) {
      throw new Error(data.error || (typeof data.raw === 'string' && data.raw) || ('HTTP ' + res.status));
    }
    return data;
  }

  /* ------------------------------------------------------------------- lock */

  function lock(message) {
    state.secret = '';
    storageSet(sessionStorage, STORAGE_SECRET, '');
    $('appShell').hidden = true;
    $('lockScreen').hidden = false;
    $('lockSecret').value = '';
    if (message) {
      show($('lockOut'), false, message);
    } else {
      clearStatus($('lockOut'));
    }
    $('lockSecret').focus();
  }

  async function unlock(baseRaw, secretRaw) {
    const baseUrl = normalizeBaseUrl(baseRaw);
    const secret = String(secretRaw || '').trim();
    if (!secret) {
      show($('lockOut'), false, 'Enter the WORKER_ADMIN_SECRET.');
      return;
    }
    state.baseUrl = baseUrl;
    state.secret = secret;
    state.unlocking = true;
    $('unlockBtn').disabled = true;
    $('unlockBtn').textContent = 'Unlocking…';
    try {
      const status = await api('/admin/status', 'GET');
      storageSet(localStorage, STORAGE_BASE, baseUrl);
      storageSet(sessionStorage, STORAGE_SECRET, secret);
      clearStatus($('lockOut'));
      enterApp(status);
    } catch (err) {
      state.secret = '';
      $('lockSecret').value = secret;
      show($('lockOut'), false, err.message);
    } finally {
      state.unlocking = false;
      $('unlockBtn').disabled = false;
      $('unlockBtn').textContent = 'Unlock';
    }
  }

  function enterApp(status) {
    $('lockScreen').hidden = true;
    $('appShell').hidden = false;
    $('lockBadge').className = 'badge unlocked';
    $('lockBadge').textContent = 'Unlocked';
    $('baseUrlLabel').textContent = state.baseUrl || location.origin;
    $('ovStats').replaceChildren();
    if (status) {
      renderStatCards($('ovStats'), [
        ['Actor', status.actor || '—'],
        ['Role', status.role || '—'],
        ['Project', status.projectId || '—'],
      ]);
    }
    state.loaded = {};
    selectPanel(state.panel || 'overview');
  }

  /* --------------------------------------------------------------- navigation */

  function selectPanel(name) {
    if (!PANEL_TITLES[name]) name = 'overview';
    state.panel = name;
    $('panelTitle').textContent = PANEL_TITLES[name];

    for (const btn of document.querySelectorAll('#nav .nav-item')) {
      btn.classList.toggle('active', btn.dataset.panel === name);
    }
    for (const section of document.querySelectorAll('.panel')) {
      section.hidden = section.dataset.panel !== name;
    }
    loadPanel(name);
  }

  function loadPanel(name) {
    const loaders = {
      overview: loadOverview,
      maintenance: loadMaintenance,
      broadcast: async () => {},
      cron: async () => {},
      release: loadReleasePolicy,
      freekey: loadFreeKey,
      vip: loadVip,
      integrity: loadIntegrity,
      telegram: loadTelegram,
      ai: loadAi,
    };
    const fn = loaders[name];
    if (!fn) return Promise.resolve();
    return Promise.resolve(fn()).then(() => { state.loaded[name] = true; }).catch((err) => {
      const out = $({
        overview: 'ovOut', maintenance: 'mpOut', release: 'rpOut', freekey: 'fkOut',
        vip: 'vipOut', integrity: 'piOut', telegram: 'tgOut', ai: 'aiOut',
      }[name] || 'ovOut');
      if (out) show(out, false, err.message);
    });
  }

  /* ----------------------------------------------------------------- overview */

  async function loadOverview() {
    const status = await api('/admin/status', 'GET');
    let health = null;
    try {
      const res = await fetch(state.baseUrl + '/health');
      health = await res.json();
    } catch { /* health is informational only */ }
    renderStatCards($('ovStats'), [
      ['Worker', health && health.ok ? 'Healthy' : 'Unknown'],
      ['Actor', status.actor || '—'],
      ['Role', status.role || '—'],
      ['Project', status.projectId || '—'],
    ]);
  }

  /* -------------------------------------------------------------- maintenance */

  let maintenancePolicy = null;

  async function loadMaintenance() {
    const res = await api('/maintenance/admin', 'GET');
    maintenancePolicy = res.policy || null;
    applyMaintenanceForm(maintenancePolicy);
    renderMaintenanceStats(maintenancePolicy);
  }

  function renderMaintenanceStats(p) {
    renderStatCards($('mpStats'), [
      ['Switch', p ? (p.enabled ? 'ENABLED' : 'Disabled') : 'Never set'],
      ['Starts At', p && p.startsAt ? fmtTime(p.startsAt) : 'Immediate'],
      ['Ends At', p && p.endsAt ? fmtTime(p.endsAt) : 'Open-ended'],
      ['Updated', p && p.updatedAt ? fmtTime(p.updatedAt) : 'Never'],
    ]);
  }

  function applyMaintenanceForm(p) {
    $('mpEnabled').value = p && p.enabled ? 'true' : 'false';
    $('mpMessage').value = p && p.message ? p.message : '';
    $('mpStartsAt').value = p && p.startsAt ? toLocalInputValue(p.startsAt) : '';
    $('mpEndsAt').value = p && p.endsAt ? toLocalInputValue(p.endsAt) : '';
    updateMessageCount();
  }

  function updateMessageCount() {
    $('mpMessageCount').textContent = $('mpMessage').value.length + '/500';
  }

  function readMaintenanceForm() {
    const message = $('mpMessage').value.trim();
    if (!message) throw new Error('Enter a message for users.');
    if (message.length > 500) throw new Error('Message must be 500 characters or fewer.');
    const startsAt = fromLocalInputMs($('mpStartsAt').value);
    const endsAt = fromLocalInputMs($('mpEndsAt').value);
    if (startsAt !== null && endsAt !== null && endsAt <= startsAt) {
      throw new Error('End time must be after the start time.');
    }
    return { enabled: $('mpEnabled').value === 'true', message, startsAt, endsAt };
  }

  async function saveMaintenance(body, okPrefix) {
    const res = await api('/maintenance/admin', 'POST', body);
    maintenancePolicy = res.policy || null;
    renderMaintenanceStats(maintenancePolicy);
    applyMaintenanceForm(maintenancePolicy);
    let msg = okPrefix || (body.enabled ? 'Maintenance enabled — all devices are blocked.' : 'Maintenance disabled — the app is open.');
    if (body.enabled) {
      if (res.broadcast && res.broadcast.ok) {
        msg += '\nAll-user notification sent to streamz-users.';
      } else if (res.broadcast && res.broadcast.error) {
        msg += '\nNotification could not be sent: ' + res.broadcast.error;
      }
    }
    show($('mpOut'), true, msg);
  }

  async function maintenanceQuick(enabled) {
    try {
      const message = $('mpMessage').value.trim() ||
        'StreamZ is being updated and will be back shortly. Thanks for your patience.';
      await saveMaintenance({ enabled, message, startsAt: null, endsAt: null });
    } catch (err) {
      show($('mpOut'), false, err.message);
    }
  }

  /* ---------------------------------------------------------------- broadcast */

  /* --------------------------------------------------------------------- cron */

  function renderCronResult(res) {
    const m = res.metrics || {};
    renderStatCards($('cronStats'), [
      ['Unused Keys', m.unusedKeys ?? '—'],
      ['Free Unused', m.freeUnusedKeys ?? 0],
      ['Expiring Today', m.expiringToday ?? '—'],
      ['Abuse Refusals', m.abuseRefusals ?? '—'],
      ['Suspicious Rotations', m.suspiciousRotationUids ?? '—'],
      ['Latest Release', m.latestReleaseVersion ?? '—'],
      ['Sent', (res.sent || []).length],
    ]);
  }

  /* ------------------------------------------------------------ release policy */

  async function loadReleasePolicy() {
    const res = await api('/release-policy/admin', 'GET');
    const p = res.policy || {};
    renderStatCards($('rpStats'), [
      ['Latest Version', p.latestVersion || '—'],
      ['Version Code', p.latestVersionCode || '—'],
      ['Minimum Supported', p.minimumSupportedVersion || '—'],
      ['Last Announced', res.lastAnnouncedVersion || '—'],
      ['APK Size', p.apkSizeBytes ? (Math.round((p.apkSizeBytes / 1048576) * 10) / 10) + ' MB' : '—'],
    ]);
  }

  /* ----------------------------------------------------------------- free key */

  async function loadFreeKey() {
    const res = await api('/free-key/admin/overview', 'GET');
    if (res.config) {
      $('fkEnabled').value = res.config.enabled ? 'true' : 'false';
      $('fkShortenerUrl').value = res.config.shortenerUrl || '';
      $('fkApiTemplate').value = res.config.apiEndpointTemplate || '';
      $('fkDurationHours').value = String(res.config.durationHours ?? 24);
      $('fkCooldownHours').value = String(res.config.cooldownHours ?? 20);
      $('fkMinWaitSec').value = String(res.config.minWaitSeconds ?? 10);
    }
    const m = res.metrics || {};
    renderStatCards($('fkStats'), [
      ['Total Free Keys', m.totalFreeKeys ?? 0],
      ['Unused (Pending)', m.unusedFreeKeys ?? 0],
      ['Active', m.activeFreeKeys ?? 0],
      ['Expired / Revoked', m.expiredOrRevokedFreeKeys ?? 0],
      ['Minted (24h)', m.mintedLast24h ?? 0],
      ['Activated (24h)', m.activatedLast24h ?? 0],
      ['Link Starts (24h)', m.startedSessionsLast24h ?? 0],
      ['Conversion (24h)', (m.conversionRatePct ?? 0) + '%'],
      ['Shortener API Key', res.config && res.config.apiKeyConfigured
        ? (res.config.maskedApiKey || 'Configured')
        : 'Not set'],
    ]);

    const keysList = $('fkKeysList');
    const keys = (res.recentKeys || []).slice(0, 12);
    if (!keys.length) {
      renderEmpty(keysList, 'No free keys minted yet.');
    } else {
      keysList.replaceChildren();
      for (const k of keys) {
        const box = makeStat(
          (k.status || 'UNUSED') + ' · ' + (k.email || fmtTime(k.createdAt)),
          String(k.keyId || '').slice(0, 16) + '…',
          true,
        );
        if (k.status !== 'REVOKED') {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'secondary small';
          btn.style.marginTop = '6px';
          btn.textContent = 'Revoke';
          btn.onclick = () => withBusy(btn, 'Revoking…', async () => {
            try {
              await api('/free-key/admin/revoke', 'POST', { keyId: k.keyId });
              show($('fkOut'), true, 'Free key revoked.');
              await loadFreeKey();
            } catch (err) {
              show($('fkOut'), false, err.message);
            }
          });
          box.append(btn);
        }
        keysList.append(box);
      }
    }

    const sessionsList = $('fkSessionsList');
    const sessions = (res.recentSessions || []).slice(0, 12);
    if (!sessions.length) {
      renderEmpty(sessionsList, 'No claim sessions yet.');
    } else {
      sessionsList.replaceChildren();
      for (const s of sessions) {
        const box = makeStat(
          (s.status || 'started') + ' · ' + (s.mode || 'static'),
          s.email || String(s.sessionId || '').slice(0, 16) + '…',
          !s.email,
        );
        const when = fmtTime(s.createdAt);
        const note = document.createElement('span');
        note.className = 'muted small';
        note.textContent = when;
        box.append(note);
        sessionsList.append(box);
      }
    }
  }

  /* ---------------------------------------------------------------------- VIP */

  async function loadVip() {
    const res = await api('/vip/overview', 'GET');
    if (res.catalog) {
      $('vipPlaylistUrl').value = res.catalog.playlistUrl || '';
      $('vipPlaylistTitle').value = res.catalog.title || 'VIP Streams';
      $('vipPlaylistEnabled').value = res.catalog.enabled ? 'true' : 'false';
      $('vipTelegramChannels').value = (res.catalog.telegramChannels || []).join('\n');
      $('vipTeraboxLinks').value = (res.catalog.teraboxLinks || []).join('\n');
    }
    renderVipKeys(res.keys || []);
  }

  function renderVipKeys(keys) {
    const list = $('vipKeysList');
    const rows = keys.slice(0, 12);
    if (!rows.length) {
      renderEmpty(list, 'No VIP keys yet.');
      return;
    }
    list.replaceChildren();
    for (const k of rows) {
      const box = makeStat(
        (k.status || 'UNUSED') + ' · ' + (k.durationDays || 30) + 'd',
        String(k.keyId || '').slice(0, 16) + '…',
        true,
      );
      if (k.status === 'UNUSED' || k.status === 'ACTIVE') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'secondary small';
        btn.style.marginTop = '6px';
        btn.textContent = 'Revoke';
        btn.onclick = () => withBusy(btn, 'Revoking…', async () => {
          try {
            await api('/vip/keys/revoke', 'POST', { keyId: k.keyId });
            show($('vipOut'), true, 'VIP key revoked.');
            await loadVip();
          } catch (err) {
            show($('vipOut'), false, err.message);
          }
        });
        box.append(btn);
      }
      list.append(box);
    }
  }

  /* ----------------------------------------------------------- play integrity */

  async function loadIntegrity() {
    const res = await api('/integrity/admin/overview', 'GET');
    if (res.config) {
      $('piMode').value = res.config.mode || 'monitor';
      $('piProjectNumber').value = res.config.cloudProjectNumber || '283831382421';
      $('piPackage').value = res.config.expectedPackageName || 'stream.z';
      $('piStrictDevice').value = res.config.requireDeviceIntegrity ? 'true' : 'false';
      $('piCerts').value = res.config.allowedCertSha256Hex || '';
    }
    const st = res.stats || {};
    renderStatCards($('piStats'), [
      ['Checked', st.totalChecked ?? 0],
      ['Passed', st.passed ?? 0],
      ['Failed', st.failed ?? 0],
      ['Missing Token', st.missingToken ?? 0],
      ['Last Reason', st.lastReason || 'none'],
      ['Last Check', st.lastUpdatedAt ? fmtTime(st.lastUpdatedAt) : 'never'],
    ]);

    const list = $('piEventsList');
    const events = (st.recentEvents || []).slice(0, 12);
    if (!events.length) {
      renderEmpty(list, 'No Play Integrity checks recorded yet.');
      return;
    }
    list.replaceChildren();
    for (const ev of events) {
      const box = makeStat(
        (ev.ok ? 'PASS' : 'FAIL') + ' · ' + (ev.mode || 'monitor') + ' · ' + (ev.purpose || ''),
        ev.reason || 'UNKNOWN',
        true,
      );
      list.append(box);
    }
  }

  /* ----------------------------------------------------------------- telegram */

  async function loadTelegram() {
    const res = await api('/telegram/overview', 'GET');
    const cfg = res.config || {};
    $('tgChannelId').value = cfg.channelId || res.channelId || '';
    $('tgEnabled').value = cfg.enabled ? 'true' : 'false';
    $('tgWeekly').value = cfg.weeklyPlanEnabled ? 'true' : 'false';
    $('tgAnnounceFirst').value = cfg.announceCurrentReleaseOnFirstRun ? 'true' : 'false';
    $('tgMaxPerDay').value = String(cfg.maxPostsPerDay ?? 3);
    $('tgMinGap').value = String(cfg.minGapHours ?? 4);

    renderStatCards($('tgStats'), [
      ['Configured', res.configured ? 'Yes' : 'No'],
      ['Publishing', res.publishingGloballyEnabled ? 'On' : 'Off'],
      ['Bot', res.botUsername ? '@' + res.botUsername : '—'],
      ['Members', res.memberCount ?? '—'],
      ['Webhook', res.webhookUrl ? 'Set' : 'Not set'],
      ['Pending Updates', res.pendingUpdateCount ?? '—'],
      ['Last Error', res.lastError || 'none'],
    ]);

    const postsList = $('tgPostsList');
    const posts = (res.posts || []).slice(0, 15);
    if (!posts.length) {
      renderEmpty(postsList, 'No posts scheduled yet.');
      return;
    }
    postsList.replaceChildren();
    for (const p of posts) {
      const box = makeStat(
        (p.status || 'draft') + ' · ' + fmtTime(p.publishAt),
        (p.text || '').slice(0, 140),
      );
      if (p.status === 'scheduled') {
        const actions = document.createElement('div');
        actions.className = 'mini-actions';
        const publishBtn = document.createElement('button');
        publishBtn.type = 'button';
        publishBtn.className = 'primary small';
        publishBtn.textContent = 'Publish';
        publishBtn.onclick = () => withBusy(publishBtn, 'Publishing…', async () => {
          try {
            const res = await api('/telegram/posts/publish', 'POST', { postId: p.id });
            show($('tgOut'), true, 'Published post (message #' + (res.messageId ?? '—') + ').');
            await loadTelegram();
          } catch (err) { show($('tgOut'), false, err.message); }
        });
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'secondary small';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onclick = () => withBusy(cancelBtn, 'Cancelling…', async () => {
          try {
            await api('/telegram/posts/cancel', 'POST', { postId: p.id });
            show($('tgOut'), true, 'Post cancelled.');
            await loadTelegram();
          } catch (err) { show($('tgOut'), false, err.message); }
        });
        actions.append(publishBtn, cancelBtn);
        box.append(actions);
      }
      postsList.append(box);
    }
  }

  /* ----------------------------------------------------------------------- AI */

  async function loadAi() {
    const res = await api('/ai/config', 'GET');
    const modelSelect = $('aiModel');
    modelSelect.replaceChildren();
    const models = res.allowedModels || [];
    for (const m of models) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      modelSelect.append(opt);
    }
    if (res.defaultModel) modelSelect.value = res.defaultModel;
    renderStatCards($('aiStats'), [
      ['Configured', res.configured ? 'Yes' : 'No'],
      ['Key Source', res.source || 'none'],
      ['Default Model', res.defaultModel || '—'],
      ['Masked Key', res.maskedKey || '—'],
      ['Updated', res.updatedAt ? fmtTime(res.updatedAt) : 'never'],
    ]);
  }

  /* ------------------------------------------------------------- wire handlers */

  function wire() {
    /* unlock */
    $('unlockForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      void unlock($('lockBaseUrl').value, $('lockSecret').value);
    });
    $('lockToggleSecret').addEventListener('click', () => {
      const input = $('lockSecret');
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      $('lockToggleSecret').textContent = showing ? 'Show' : 'Hide';
    });

    /* nav */
    for (const btn of document.querySelectorAll('#nav .nav-item')) {
      btn.addEventListener('click', () => selectPanel(btn.dataset.panel));
    }
    $('lockBtn').addEventListener('click', () => {
      state.secret = '';
      storageSet(localStorage, STORAGE_BASE, state.baseUrl);
      lock('');
    });
    $('refreshBtn').addEventListener('click', () => {
      state.loaded[state.panel] = false;
      void loadPanel(state.panel);
    });

    /* maintenance */
    $('mpMessage').addEventListener('input', updateMessageCount);
    $('mpRefreshBtn').addEventListener('click', () => withBusy($('mpRefreshBtn'), 'Loading…', async () => {
      try {
        await loadMaintenance();
        show($('mpOut'), true, 'Loaded current maintenance policy.');
      } catch (err) { show($('mpOut'), false, err.message); }
    }));
    $('mpSaveBtn').addEventListener('click', () => withBusy($('mpSaveBtn'), 'Saving…', async () => {
      try {
        const body = readMaintenanceForm();
        if (body.enabled) {
          const ok = window.confirm(
            'Enable maintenance mode? Every user will be blocked immediately and notified.',
          );
          if (!ok) return;
        }
        await saveMaintenance(body);
      } catch (err) { show($('mpOut'), false, err.message); }
    }));
    $('mpEnableNowBtn').addEventListener('click', () => withBusy($('mpEnableNowBtn'), 'Enabling…', async () => {
      const ok = window.confirm(
        'Enable maintenance mode now? Every user will be blocked immediately and notified.',
      );
      if (!ok) return;
      await maintenanceQuick(true);
    }));
    $('mpDisableNowBtn').addEventListener('click', () => withBusy($('mpDisableNowBtn'), 'Disabling…', async () => {
      await maintenanceQuick(false);
    }));

    /* broadcast */
    $('bcSendBtn').addEventListener('click', () => withBusy($('bcSendBtn'), 'Sending…', async () => {
      try {
        const title = $('bcTitle').value.trim();
        const bodyText = $('bcBody').value.trim();
        if (!title || !bodyText) throw new Error('Title and body are required.');
        const target = $('bcTarget').value;
        const dryRun = $('bcDryRun').checked;
        const payload = { target, title, body: bodyText, dryRun };
        const dataRaw = $('bcData').value.trim();
        if (dataRaw) {
          let data;
          try { data = JSON.parse(dataRaw); } catch { throw new Error('Data must be valid JSON.'); }
          if (!data || typeof data !== 'object' || Array.isArray(data)) {
            throw new Error('Data must be a JSON object.');
          }
          payload.data = data;
        }
        const res = await api('/broadcast', 'POST', payload);
        const results = res.results || [];
        renderStatCards($('bcResults'), results.map((r) => [r.topic, r.messageId || '—']));
        show($('bcOut'), true,
          dryRun ? 'Dry run complete — nothing was sent.' : 'Notification sent to ' + results.length + ' topic(s).');
      } catch (err) { show($('bcOut'), false, err.message); }
    }));

    /* cron */
    const runCron = (btn, payload) => withBusy(btn, 'Running…', async () => {
      try {
        const res = await api('/cron/run', 'POST', payload);
        renderCronResult(res);
        show($('cronOut'), true,
          payload.dryRun ? 'Dry run complete.' : 'Checks ran successfully.');
      } catch (err) { show($('cronOut'), false, err.message); }
    });
    $('cronDryBtn').addEventListener('click', () => runCron($('cronDryBtn'), { dryRun: true }));
    $('cronRunBtn').addEventListener('click', () => runCron($('cronRunBtn'), { dryRun: false }));
    $('cronForceBtn').addEventListener('click', () => runCron($('cronForceBtn'), { dryRun: false, force: true }));

    /* release policy */
    $('rpRefreshBtn').addEventListener('click', () => withBusy($('rpRefreshBtn'), 'Loading…', async () => {
      try {
        await loadReleasePolicy();
        show($('rpOut'), true, 'Loaded current release policy.');
      } catch (err) { show($('rpOut'), false, err.message); }
    }));
    $('rpSyncBtn').addEventListener('click', () => withBusy($('rpSyncBtn'), 'Syncing…', async () => {
      try {
        const res = await api('/release-policy/admin/sync', 'POST', {
          makeMandatory: $('rpMandatory').value === 'true',
          markAnnounced: $('rpMarkAnnounced').value !== 'false',
        });
        await loadReleasePolicy();
        const v = res.policy && res.policy.latestVersion ? res.policy.latestVersion : 'latest';
        show($('rpOut'), true, 'Synced releasePolicy/latest to v' + v + '.');
      } catch (err) { show($('rpOut'), false, err.message); }
    }));

    /* free key */
    $('fkRefreshBtn').addEventListener('click', () => withBusy($('fkRefreshBtn'), 'Loading…', async () => {
      try {
        await loadFreeKey();
        show($('fkOut'), true, 'Loaded free key overview.');
      } catch (err) { show($('fkOut'), false, err.message); }
    }));
    $('fkSaveBtn').addEventListener('click', () => withBusy($('fkSaveBtn'), 'Saving…', async () => {
      try {
        const shortenerUrl = $('fkShortenerUrl').value.trim();
        if (shortenerUrl && !shortenerUrl.startsWith('https://')) {
          throw new Error('Shortener URL must start with https://');
        }
        const apiEndpointTemplate = $('fkApiTemplate').value.trim();
        if (apiEndpointTemplate && !apiEndpointTemplate.startsWith('https://')) {
          throw new Error('API endpoint template must start with https://');
        }
        const payload = {
          enabled: $('fkEnabled').value === 'true',
          shortenerUrl,
          apiEndpointTemplate,
          durationHours: parseIntField('fkDurationHours', 'Duration', 1, 24),
          cooldownHours: parseIntField('fkCooldownHours', 'Cooldown', 0, 168),
          minWaitSeconds: parseIntField('fkMinWaitSec', 'Min wait', 0, 300),
        };
        const apiKey = $('fkApiKey').value.trim();
        if (apiKey) payload.apiKey = apiKey;
        await api('/free-key/admin/config', 'PUT', payload);
        $('fkApiKey').value = '';
        await loadFreeKey();
        show($('fkOut'), true, 'Free key configuration saved.');
      } catch (err) { show($('fkOut'), false, err.message); }
    }));
    $('fkClearApiBtn').addEventListener('click', () => withBusy($('fkClearApiBtn'), 'Clearing…', async () => {
      try {
        await api('/free-key/admin/config', 'PUT', { clearApiKey: true });
        $('fkApiKey').value = '';
        await loadFreeKey();
        show($('fkOut'), true, 'Shortener API key cleared.');
      } catch (err) { show($('fkOut'), false, err.message); }
    }));

    /* VIP */
    $('vipRefreshBtn').addEventListener('click', () => withBusy($('vipRefreshBtn'), 'Loading…', async () => {
      try {
        await loadVip();
        show($('vipOut'), true, 'Loaded VIP overview.');
      } catch (err) { show($('vipOut'), false, err.message); }
    }));
    $('vipSaveCatalogBtn').addEventListener('click', () => withBusy($('vipSaveCatalogBtn'), 'Saving…', async () => {
      try {
        const lines = (id) => $(id).value.split('\n').map((s) => s.trim()).filter(Boolean);
        await api('/vip/catalog', 'PUT', {
          enabled: $('vipPlaylistEnabled').value === 'true',
          playlistUrl: $('vipPlaylistUrl').value.trim(),
          title: $('vipPlaylistTitle').value.trim(),
          telegramChannels: lines('vipTelegramChannels'),
          teraboxLinks: lines('vipTeraboxLinks'),
        });
        await loadVip();
        show($('vipOut'), true, 'VIP catalog saved.');
      } catch (err) { show($('vipOut'), false, err.message); }
    }));
    $('vipGenerateBtn').addEventListener('click', () => withBusy($('vipGenerateBtn'), 'Generating…', async () => {
      try {
        const res = await api('/vip/keys/generate', 'POST', {
          count: parseIntField('vipCount', 'Count', 1, 50),
          durationDays: parseIntField('vipDurationDays', 'Duration', 1, 3650),
          batchLabel: $('vipBatchLabel').value.trim(),
        });
        const minted = $('vipMintedList');
        const keys = res.keys || [];
        if (!keys.length) {
          renderEmpty(minted, 'No keys returned.');
        } else {
          minted.replaceChildren();
          for (const k of keys) {
            const box = makeStat((res.durationDays || '') + 'd key', k, true);
            minted.append(box);
          }
          show($('vipGenOut'), true, 'Generated ' + keys.length + ' key(s). Copy them now — only hashes are stored.');
        }
        await loadVip();
      } catch (err) { show($('vipGenOut'), false, err.message); }
    }));

    /* integrity */
    $('piRefreshBtn').addEventListener('click', () => withBusy($('piRefreshBtn'), 'Loading…', async () => {
      try {
        await loadIntegrity();
        show($('piOut'), true, 'Loaded Play Integrity status.');
      } catch (err) { show($('piOut'), false, err.message); }
    }));
    $('piSaveBtn').addEventListener('click', () => withBusy($('piSaveBtn'), 'Saving…', async () => {
      try {
        await api('/integrity/admin/config', 'PUT', {
          mode: $('piMode').value,
          cloudProjectNumber: $('piProjectNumber').value.trim(),
          expectedPackageName: $('piPackage').value.trim(),
          requireDeviceIntegrity: $('piStrictDevice').value === 'true',
          allowedCertSha256Hex: $('piCerts').value.trim(),
        });
        await loadIntegrity();
        show($('piOut'), true, 'Play Integrity configuration saved.');
      } catch (err) { show($('piOut'), false, err.message); }
    }));

    /* telegram */
    $('tgRefreshBtn').addEventListener('click', () => withBusy($('tgRefreshBtn'), 'Loading…', async () => {
      try {
        await loadTelegram();
        show($('tgOut'), true, 'Loaded Telegram status.');
      } catch (err) { show($('tgOut'), false, err.message); }
    }));
    $('tgSaveConfigBtn').addEventListener('click', () => withBusy($('tgSaveConfigBtn'), 'Saving…', async () => {
      try {
        await api('/telegram/config', 'PUT', {
          channelId: $('tgChannelId').value.trim(),
          enabled: $('tgEnabled').value === 'true',
          weeklyPlanEnabled: $('tgWeekly').value === 'true',
          announceCurrentReleaseOnFirstRun: $('tgAnnounceFirst').value === 'true',
          maxPostsPerDay: parseIntField('tgMaxPerDay', 'Max posts per day', 1, 10),
          minGapHours: parseIntField('tgMinGap', 'Minimum gap', 0, 72),
        });
        await loadTelegram();
        show($('tgOut'), true, 'Telegram configuration saved.');
      } catch (err) { show($('tgOut'), false, err.message); }
    }));
    $('tgSetupWebhookBtn').addEventListener('click', () => withBusy($('tgSetupWebhookBtn'), 'Setting up…', async () => {
      try {
        const res = await api('/telegram/webhook/setup', 'POST', {});
        show($('tgOut'), true,
          'Webhook set to ' + (res.url || '—') + (res.commandsSet ? '\nBot commands updated.' : ''));
        await loadTelegram();
      } catch (err) { show($('tgOut'), false, err.message); }
    }));
    $('tgCommandsBtn').addEventListener('click', () => withBusy($('tgCommandsBtn'), 'Updating…', async () => {
      try {
        const res = await api('/telegram/commands', 'POST', {});
        show($('tgOut'), res.commandsSet !== false, res.commandsSet !== false
          ? 'Telegram bot commands updated.'
          : 'Telegram reported the commands were not updated.');
      } catch (err) { show($('tgOut'), false, err.message); }
    }));
    $('tgTestBtn').addEventListener('click', () => withBusy($('tgTestBtn'), 'Sending…', async () => {
      try {
        await api('/telegram/test', 'POST', {});
        show($('tgOut'), true, 'Test post sent.');
      } catch (err) { show($('tgOut'), false, err.message); }
    }));
    $('tgDryRunBtn').addEventListener('click', () => withBusy($('tgDryRunBtn'), 'Running…', async () => {
      try {
        const res = await api('/telegram/run', 'POST', { dryRun: true });
        show($('tgOut'), true, 'Dry run: ' + (res.published ? 'would publish' : (res.skippedReason || 'nothing due')));
      } catch (err) { show($('tgOut'), false, err.message); }
    }));
    $('tgRunBtn').addEventListener('click', () => withBusy($('tgRunBtn'), 'Running…', async () => {
      try {
        const res = await api('/telegram/run', 'POST', { dryRun: false });
        show($('tgOut'), true, res.published
          ? 'Published to the channel.'
          : 'Nothing published (' + (res.skippedReason || 'nothing due') + ').');
        await loadTelegram();
      } catch (err) { show($('tgOut'), false, err.message); }
    }));
    $('tgAddPostBtn').addEventListener('click', () => withBusy($('tgAddPostBtn'), 'Scheduling…', async () => {
      try {
        const text = $('tgPostText').value.trim();
        if (text.length < 10) throw new Error('Post text must be at least 10 characters.');
        const publishAt = fromLocalInputMs($('tgPostSchedule').value);
        const payload = { text };
        if (publishAt !== null) payload.publishAt = publishAt;
        await api('/telegram/posts', 'POST', payload);
        $('tgPostText').value = '';
        $('tgPostSchedule').value = '';
        await loadTelegram();
        show($('tgPostOut'), true, 'Post scheduled.');
      } catch (err) { show($('tgPostOut'), false, err.message); }
    }));

    /* AI */
    $('aiRefreshBtn').addEventListener('click', () => withBusy($('aiRefreshBtn'), 'Loading…', async () => {
      try {
        await loadAi();
        show($('aiOut'), true, 'Loaded AI configuration.');
      } catch (err) { show($('aiOut'), false, err.message); }
    }));
    $('aiSaveBtn').addEventListener('click', () => withBusy($('aiSaveBtn'), 'Saving…', async () => {
      try {
        const payload = { defaultModel: $('aiModel').value };
        const apiKey = $('aiApiKey').value.trim();
        if (apiKey) payload.apiKey = apiKey;
        await api('/ai/config', 'PUT', payload);
        $('aiApiKey').value = '';
        await loadAi();
        show($('aiOut'), true, 'AI configuration saved.');
      } catch (err) { show($('aiOut'), false, err.message); }
    }));
  }

  /* -------------------------------------------------------------------- boot */

  function boot() {
    wire();
    const savedBase = storageGet(localStorage, STORAGE_BASE);
    const savedSecret = storageGet(sessionStorage, STORAGE_SECRET);
    $('lockBaseUrl').value = savedBase;
    if (savedSecret) {
      state.baseUrl = savedBase;
      state.secret = savedSecret;
      api('/admin/status', 'GET')
        .then((status) => enterApp(status))
        .catch(() => lock(''));
    } else {
      lock('');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
