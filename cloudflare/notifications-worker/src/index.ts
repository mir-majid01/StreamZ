import {
  ALLOWED_AI_MODELS,
  AI_CONFIG_DOC_PATH,
  DEFAULT_AI_MODEL,
  REASONING_EFFORTS,
  buildNvidiaPayload,
  callNvidiaWithRetry,
  checkAiRateLimits,
  checkUserAllowedForAi,
  classifyIntent,
  createUpstreamDeadline,
  invalidateAiConfigCache,
  isRequestTooLarge,
  maskApiKey,
  readStoredAiConfig,
  runEntertainmentResearch,
  sanitizeMessages,
  validateMaxTokens,
  validateModelSelection,
  validateTemperature,
  formatAppContextBlock,
  type AiChatRequestBody,
  type ReasoningEffort,
  type StoredAiConfig,
} from './aiService.js';
import { runScheduledChecks } from './checks.js';
import { renderConsoleHtml } from './consoleHtml.js';
import {
  sendFcmTopicNotification,
  subscribeTokenToTopic,
  unsubscribeTokenFromTopic,
} from './fcm.js';
import {
  readMaintenancePolicyAdminState,
  writeMaintenancePolicy,
} from './maintenancePolicy.js';
import { patchFirestoreDoc } from './firestoreRest.js';
import {
  authorizeAdminRequest,
  extractBearerToken,
  getGoogleAccessToken,
  verifyFirebaseIdToken,
} from './googleAuth.js';
import {
  getFreeKeyAdminOverview,
  handleFreeKeyClaimPage,
  handleFreeKeyGo,
  handleFreeKeyGoPage,
  handleFreeKeyMint,
  renderFreeKeyPage,
  revokeFreeSubscriptionKey,
  startFreeKeySession,
  updateFreeKeyConfig,
} from './freeKey.js';
import {
  issuePlayIntegrityNonce,
  readPlayIntegrityConfig,
  readPlayIntegrityStats,
  updatePlayIntegrityConfig,
  verifyPlayIntegritySubmission,
} from './playIntegrity.js';
import {
  readReleasePolicyAdminState,
  syncReleasePolicyFromGitHub,
} from './releasePolicy.js';
import {
  addTelegramPost,
  cancelTelegramPost,
  getTelegramAdminOverview,
  processTelegramUpdate,
  publishTelegramPostNow,
  runTelegramAutomation,
  sendTelegramTestPost,
  setTelegramCommands,
  setupTelegramWebhook,
  updateTelegramConfig,
  verifyTelegramWebhookSecret,
  type TelegramConfigUpdate,
  type TelegramPostInput,
} from './telegram.js';
import {
  checkMusicRateLimits,
  getMusicCatalog,
  normalizeMusicRegion,
  sanitizeMusicQuery,
  SUPPORTED_MUSIC_PROVIDERS,
  type MusicProviderId,
} from './musicCatalog.js';
import {
  generateVipKeys,
  getVipCatalogConfig,
  listVipKeys,
  revokeVipKey,
  updateVipCatalogConfig,
} from './vipAdmin.js';
import {
  cancelAccountDeletion,
  getAccountDeletionStatus,
  handleDeleteConfirmExecute,
  handleDeleteConfirmPage,
  renderDeletionHtmlPage,
  requestAccountDeletion,
} from './accountDeletion.js';
import {
  checkMangaRateLimits,
  getMangaCatalogRelay,
  getMangaChaptersRelay,
  getMangaPagesRelay,
  getMangaTitleRelay,
  proxyMangaImage,
} from './mangaRelay.js';
import type { BroadcastRequest, Env, NotificationTopic } from './types.js';

const ALLOWED_TOPICS = new Set<NotificationTopic>([
  'keys-stock',
  'expirations',
  'abuse-signals',
  'streamz-users',
]);

const ADMIN_TOPICS: NotificationTopic[] = ['keys-stock', 'expirations', 'abuse-signals'];

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const adminCorsHeaders = {
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Secret',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

const securityHtmlHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
};

const json = (body: unknown, status = 200, extraHeaders?: Record<string, string>): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders, ...extraHeaders },
  });

const adminJson = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...adminCorsHeaders },
  });

const htmlResponse = (html: string, status = 200, cookies: string[] = []): Response => {
  const headers = new Headers(securityHtmlHeaders);
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(html, { status, headers });
};

const jsonWithCookies = (
  body: unknown,
  status = 200,
  cookies: string[] = [],
  extraHeaders?: Record<string, string>,
): Response => {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...corsHeaders,
    ...extraHeaders,
  });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(JSON.stringify(body), { status, headers });
};

const isValidFcmToken = (token: unknown): token is string =>
  typeof token === 'string' && token.length >= 32 && token.length <= 4096 && !/\s/.test(token);

async function writeStoredAiConfig(env: Env, config: StoredAiConfig): Promise<void> {
  const accessToken = await getGoogleAccessToken(env);
  await patchFirestoreDoc(env.FIREBASE_PROJECT_ID, accessToken, AI_CONFIG_DOC_PATH, {
    apiKey: config.apiKey ?? '',
    defaultModel: config.defaultModel ?? DEFAULT_AI_MODEL,
    updatedAt: config.updatedAt ?? Date.now(),
    updatedBy: config.updatedBy ?? 'admin',
  });
  invalidateAiConfigCache();
}

// Admin surface is same-origin console / non-browser only: it must never
// be CORS-readable or preflightable from arbitrary websites. Public app
// routes keep wildcard CORS (native fetch ignores it; web builds may not).
const isAdminRoute = (path: string, method: string): boolean =>
  path === '/admin/status' ||
  path === '/broadcast' ||
  path === '/cron/run' ||
  path.startsWith('/vip/') ||
  path.startsWith('/release-policy/admin') ||
  (path.startsWith('/telegram/') && path !== '/telegram/webhook') ||
  path.startsWith('/integrity/admin/') ||
  path.startsWith('/free-key/admin/') ||
  path.startsWith('/maintenance/admin') ||
  (path === '/ai/config' && method !== 'GET');

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      // No Access-Control-Allow-Origin for admin paths: preflight fails in
      // browsers, same-origin console and curl are unaffected.
      return new Response(null, {
        status: 204,
        headers: isAdminRoute(path, request.method) ? adminCorsHeaders : corsHeaders,
      });
    }

    if (request.method === 'GET' && (path === '/' || path === '/console')) {
      return new Response(renderConsoleHtml(env.FIREBASE_PROJECT_ID), {
        status: 200,
        headers: securityHtmlHeaders,
      });
    }

    if (request.method === 'GET' && path === '/health') {
      return json({
        ok: true,
        service: 'streamz-notifications-worker',
      });
    }

    if (request.method === 'POST' && path === '/telegram/webhook') {
      if (!verifyTelegramWebhookSecret(request, env)) {
        return json({ error: 'Invalid Telegram webhook secret' }, 401);
      }
      let update: Parameters<typeof processTelegramUpdate>[1];
      try {
        update = (await request.json()) as Parameters<typeof processTelegramUpdate>[1];
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      try {
        await processTelegramUpdate(env, update);
        return json({ ok: true });
      } catch (err) {
        // A non-2xx response asks Telegram to retry delivery.
        console.error('[worker] /telegram/webhook error:', err);
        return json({ error: 'Telegram update processing failed' }, 500);
      }
    }

    if (request.method === 'GET' && path === '/admin/status') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) {
        return adminJson({ error: 'Invalid or missing admin secret' }, 401);
      }
      return adminJson({
        ok: true,
        actor: auth.actor,
        role: auth.role,
        projectId: env.FIREBASE_PROJECT_ID,
      });
    }

    if (request.method === 'POST' && path === '/devices/register') {
      const idToken = extractBearerToken(request);
      if (!idToken) return json({ error: 'Missing Firebase ID token' }, 401);

      const caller = await verifyFirebaseIdToken(idToken, env.FIREBASE_PROJECT_ID);
      if (!caller) return json({ error: 'Invalid or expired Firebase ID token' }, 401);

      let body: { token?: unknown; topic?: unknown };
      try {
        body = (await request.json()) as { token?: unknown; topic?: unknown };
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }

      if (!isValidFcmToken(body.token)) {
        return json({ error: 'Invalid FCM token' }, 400);
      }

      const requestedTopic = typeof body.topic === 'string' ? body.topic.trim() : 'streamz-users';
      const isAdminTopic = ADMIN_TOPICS.includes(requestedTopic as NotificationTopic);
      if (isAdminTopic && caller.role !== 'admin' && caller.role !== 'manager') {
        return json({ error: 'Staff role required for admin notification topics' }, 403);
      }
      const topic: NotificationTopic = isAdminTopic
        ? (requestedTopic as NotificationTopic)
        : 'streamz-users';

      const token = body.token;
      try {
        const accessToken = await getGoogleAccessToken(env);
        const topics: NotificationTopic[] = [topic];
        if (topic === 'streamz-users' && /^[A-Za-z0-9_.-]+$/.test(caller.uid)) {
          topics.push(`user-${caller.uid}`);
        }
        const settled = await Promise.allSettled(
          topics.map((targetTopic) =>
            subscribeTokenToTopic({
              projectId: env.FIREBASE_PROJECT_ID,
              accessToken,
              topic: targetTopic,
              token,
            }),
          ),
        );
        let failureCount = 0;
        settled.forEach((result, i) => {
          if (result.status !== 'rejected') return;
          failureCount += 1;
          const targetTopic = topics[i];
          const logLabel = targetTopic.startsWith('user-')
            ? 'user-topic'
            : ADMIN_TOPICS.includes(targetTopic) || targetTopic === 'streamz-users'
              ? targetTopic
              : 'unknown-topic';
          const msg = result.reason instanceof Error ? result.reason.message : '';
          const statusMatch = msg.match(/^FCM topic subscribe failed \((\d{3})\):/);
          const safeStatus = statusMatch ? statusMatch[1] : 'unknown';
          // Never log raw FCM response bodies, tokens, UIDs, JWTs, credentials, or exception messages.
          console.error(
            `[worker] /devices/register topic failed topic=${logLabel} status=${safeStatus}`,
          );
        });
        if (failureCount > 0) {
          return json({ error: 'Topic registration failed' }, 502);
        }
        return json({ ok: true, uid: caller.uid, topic });
      } catch (err) {
        const errName =
          err instanceof Error &&
          /^(?:Error|TypeError|RangeError|AbortError|SyntaxError)$/.test(err.name)
            ? err.name
            : 'Error';
        console.error(`[worker] /devices/register setup failed name=${errName}`);
        return json({ error: 'Topic registration failed' }, 502);
      }
    }

    if (request.method === 'POST' && path === '/devices/unregister') {
      const idToken = extractBearerToken(request);
      if (!idToken) return json({ error: 'Missing Firebase ID token' }, 401);
      const caller = await verifyFirebaseIdToken(idToken, env.FIREBASE_PROJECT_ID);
      if (!caller) return json({ error: 'Invalid or expired Firebase ID token' }, 401);
      let body: { token?: unknown };
      try {
        body = (await request.json()) as { token?: unknown };
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      if (!isValidFcmToken(body.token)) {
        return json({ error: 'Invalid FCM token' }, 400);
      }
      const token = body.token;
      try {
        const accessToken = await getGoogleAccessToken(env);
        // Without a server-side token-ownership mapping, restrict unregister to the
        // caller's own user-<uid> topic so no caller can remove another user's token
        // from streamz-users or ADMIN_TOPICS.
        const topics: NotificationTopic[] = [];
        if (/^[A-Za-z0-9_.-]+$/.test(caller.uid)) {
          topics.push(`user-${caller.uid}`);
        }
        const settled = await Promise.allSettled(
          topics.map((topic) =>
            unsubscribeTokenFromTopic({
              projectId: env.FIREBASE_PROJECT_ID,
              accessToken,
              topic,
              token,
            }),
          ),
        );
        let failureCount = 0;
        settled.forEach((result, i) => {
          if (result.status !== 'rejected') return;
          failureCount += 1;
          const topic = topics[i];
          const logLabel = topic.startsWith('user-') ? 'user-topic' : topic;
          const msg = result.reason instanceof Error ? result.reason.message : '';
          const statusMatch = msg.match(/\((\d{3})\)/);
          // Never log the FCM token, UID-token pairs, or raw upstream response text.
          console.error(
            `[worker] /devices/unregister topic failed topic=${logLabel} status=${statusMatch ? statusMatch[1] : 'unknown'}`,
          );
        });
        if (failureCount > 0) {
          return json({ error: 'Topic unregistration failed' }, 502);
        }
        return json({ ok: true });
      } catch (err) {
        const errName = err instanceof Error ? err.name : 'Error';
        console.error(`[worker] /devices/unregister setup failed name=${errName}`);
        return json({ error: 'Topic unregistration failed' }, 502);
      }
    }

    if (request.method === 'POST' && path === '/broadcast') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return adminJson({ error: 'Unauthorized' }, 401);

      let reqBody: Partial<BroadcastRequest>;
      try {
        reqBody = (await request.json()) as Partial<BroadcastRequest>;
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }

      const title = typeof reqBody.title === 'string' ? reqBody.title.trim() : '';
      const msgBody = typeof reqBody.body === 'string' ? reqBody.body.trim() : '';
      const target = reqBody.target;
      if (!title || !msgBody) {
        return adminJson({ error: 'Both title and body are required' }, 400);
      }

      const targets: NotificationTopic[] =
        target === 'all-admin'
          ? ADMIN_TOPICS
          : typeof target === 'string' && ALLOWED_TOPICS.has(target as NotificationTopic)
            ? [target as NotificationTopic]
            : [];
      if (targets.length === 0) {
        return adminJson({ error: 'Unsupported target topic' }, 400);
      }

      try {
        const accessToken = await getGoogleAccessToken(env);
        const results = await Promise.all(
          targets.map(async (topic) => {
            const sent = await sendFcmTopicNotification({
              projectId: env.FIREBASE_PROJECT_ID,
              accessToken,
              topic,
              title,
              body: msgBody,
              channelId: reqBody.channelId,
              data: reqBody.data,
              dryRun: reqBody.dryRun,
            });
            return { topic, messageId: sent.name };
          }),
        );
        return adminJson({ ok: true, actor: auth.actor, dryRun: Boolean(reqBody.dryRun), results });
      } catch (err) {
        console.error('[worker] /broadcast error:', err);
        return adminJson({ error: 'Broadcast failed' }, 502);
      }
    }

    if (request.method === 'POST' && path === '/cron/run') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return adminJson({ error: 'Unauthorized' }, 401);

      let options: { force?: boolean; dryRun?: boolean; announceCurrentRelease?: boolean } = {};
      try {
        if (request.headers.get('content-type')?.includes('application/json')) {
          options = (await request.json()) as typeof options;
        }
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }

      try {
        const result = await runScheduledChecks(env, options);
        return adminJson({ ok: true, actor: auth.actor, ...result });
      } catch (err) {
        console.error('[worker] /cron/run error:', err);
        return adminJson({ error: 'Scheduled check failed' }, 502);
      }
    }

    if (request.method === 'GET' && path === '/vip/overview') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return adminJson({ error: 'Unauthorized' }, 401);
      try {
        const [keys, catalog] = await Promise.all([
          listVipKeys(env),
          getVipCatalogConfig(env),
        ]);
        return adminJson({ ok: true, keys, catalog });
      } catch (err) {
        console.error('[worker] /vip/overview error:', err);
        return adminJson({ error: 'Failed to load VIP overview' }, 502);
      }
    }

    if (request.method === 'POST' && path === '/vip/keys/generate') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: { count?: number; durationDays?: number; batchLabel?: string } = {};
      try {
        if (request.headers.get('content-type')?.includes('application/json')) {
          body = (await request.json()) as typeof body;
        }
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }
      try {
        const minted = await generateVipKeys(env, { ...body, actor: auth.actor });
        return adminJson({ ok: true, ...minted });
      } catch (err) {
        console.error('[worker] /vip/keys/generate error:', err);
        return adminJson({ error: 'VIP key minting failed' }, 502);
      }
    }

    if (request.method === 'POST' && path === '/vip/keys/revoke') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: { keyId?: string };
      try {
        body = (await request.json()) as { keyId?: string };
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }
      if (!body.keyId) return adminJson({ error: 'keyId is required' }, 400);
      try {
        const result = await revokeVipKey(env, body.keyId);
        return adminJson({ ok: true, ...result });
      } catch (err) {
        console.error('[worker] /vip/keys/revoke error:', err);
        return adminJson({ error: 'VIP key revoke failed' }, 400);
      }
    }

    if (request.method === 'PUT' && path === '/vip/catalog') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: {
        enabled?: boolean;
        playlistUrl?: string;
        title?: string;
        telegramChannels?: string[];
        teraboxLinks?: string[];
      };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }
      try {
        const catalog = await updateVipCatalogConfig(env, { ...body, actor: auth.actor });
        return adminJson({ ok: true, catalog });
      } catch (err) {
        console.error('[worker] /vip/catalog error:', err);
        return adminJson({ error: 'Catalog update failed' }, 400);
      }
    }

    if (request.method === 'POST' && path === '/integrity/nonce') {
      const idToken = extractBearerToken(request);
      if (!idToken) return json({ error: 'Missing Firebase ID token', code: 'UNAUTHENTICATED' }, 401);
      const caller = await verifyFirebaseIdToken(idToken, env.FIREBASE_PROJECT_ID);
      if (!caller) return json({ error: 'Invalid or expired Firebase ID token', code: 'UNAUTHENTICATED' }, 401);
      let body: { purpose?: unknown } = {};
      try {
        if (request.headers.get('content-type')?.includes('application/json')) {
          body = (await request.json()) as { purpose?: unknown };
        }
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      const purpose = typeof body.purpose === 'string' && body.purpose.trim() ? body.purpose.trim().slice(0, 24) : 'free-key';
      try {
        const cfg = await readPlayIntegrityConfig(env);
        if (cfg.mode === 'off') {
          return json({ ok: true, mode: 'off' }, 200, { 'Cache-Control': 'no-store' });
        }
        const nonce = await issuePlayIntegrityNonce(env, { uid: caller.uid, purpose });
        return json(
          {
            ok: true,
            mode: cfg.mode,
            nonce,
            cloudProjectNumber: cfg.cloudProjectNumber,
          },
          200,
          { 'Cache-Control': 'no-store' },
        );
      } catch (err) {
        console.error('[worker] /integrity/nonce error:', err);
        return json({ error: 'Could not issue integrity nonce', code: 'SERVER_ERROR' }, 502);
      }
    }

    if (request.method === 'GET' && path === '/release-policy/admin') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return adminJson({ error: 'Unauthorized' }, 401);
      try {
        const state = await readReleasePolicyAdminState(env);
        return adminJson({ ok: true, ...state });
      } catch (err) {
        console.error('[worker] /release-policy/admin error:', err);
        return adminJson({ error: 'Failed to load release policy' }, 502);
      }
    }

    if (request.method === 'GET' && path === '/maintenance/admin') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return adminJson({ error: 'Unauthorized' }, 401);
      try {
        const state = await readMaintenancePolicyAdminState(env);
        return adminJson({ ok: true, ...state });
      } catch (err) {
        console.error('[worker] /maintenance/admin error:', err);
        return adminJson({ error: 'Failed to load maintenance policy' }, 502);
      }
    }

    if (request.method === 'POST' && path === '/maintenance/admin') {
      const auth = await authorizeAdminRequest(request, env, fetch, {
        requireAdminRole: true,
      });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);

      let body: {
        enabled?: unknown;
        message?: unknown;
        startsAt?: unknown;
        endsAt?: unknown;
      } = {};
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }

      if (typeof body.enabled !== 'boolean') {
        return adminJson({ error: 'enabled is required and must be a boolean' }, 400);
      }

      const message =
        typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) {
        return adminJson({ error: 'message is required' }, 400);
      }
      if (message.length > 500) {
        return adminJson({ error: 'message must be 500 characters or fewer' }, 400);
      }

      const startsAt =
        typeof body.startsAt === 'number' && Number.isFinite(body.startsAt)
          ? body.startsAt
          : null;
      const endsAt =
        typeof body.endsAt === 'number' && Number.isFinite(body.endsAt)
          ? body.endsAt
          : null;
      if (startsAt !== null && endsAt !== null && endsAt <= startsAt) {
        return adminJson({ error: 'endsAt must be after startsAt' }, 400);
      }

      const policy = {
        enabled: body.enabled,
        message,
        startsAt,
        endsAt,
        updatedAt: Date.now(),
        updatedBy: auth.actor ?? 'admin',
      };

      try {
        const result = await writeMaintenancePolicy(env, policy, fetch);
        return adminJson({
          ok: true,
          actor: auth.actor,
          policy,
          broadcast: result.broadcast,
        });
      } catch (err) {
        console.error('[worker] /maintenance/admin write error:', err);
        return adminJson({ error: 'Failed to write maintenance policy' }, 502);
      }
    }

    if (request.method === 'POST' && path === '/release-policy/admin/sync') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: { makeMandatory?: unknown; markAnnounced?: unknown; minimumSupportedVersion?: unknown } = {};
      try {
        body = (await request.json()) as typeof body;
      } catch {
        /* empty JSON body uses safe defaults */
      }
      try {
        const result = await syncReleasePolicyFromGitHub(env, {
          makeMandatory: body.makeMandatory === true,
          markAnnounced: body.markAnnounced !== false,
          minimumSupportedVersion:
            typeof body.minimumSupportedVersion === 'string' ? body.minimumSupportedVersion : undefined,
        });
        return adminJson({ ok: true, ...result });
      } catch (err) {
        console.error('[worker] /release-policy/admin/sync error:', err);
        return adminJson({ error: err instanceof Error ? err.message : 'Release sync failed' }, 400);
      }
    }

    if (request.method === 'GET' && path === '/telegram/overview') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return adminJson({ error: 'Unauthorized' }, 401);
      try {
        const overview = await getTelegramAdminOverview(env);
        return adminJson({ ok: true, ...overview });
      } catch (err) {
        console.error('[worker] /telegram/overview error:', err);
        return adminJson({ error: 'Failed to load Telegram overview' }, 502);
      }
    }

    if (request.method === 'PUT' && path === '/telegram/config') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: TelegramConfigUpdate = {};
      try {
        body = (await request.json()) as TelegramConfigUpdate;
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }
      try {
        const config = await updateTelegramConfig(env, body);
        return adminJson({ ok: true, config });
      } catch (err) {
        return adminJson(
          { error: err instanceof Error ? err.message : 'Telegram config update failed' },
          400,
        );
      }
    }

    if (request.method === 'POST' && path === '/telegram/posts') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: TelegramPostInput = {};
      try {
        body = (await request.json()) as TelegramPostInput;
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }
      try {
        const post = await addTelegramPost(env, body);
        return adminJson({ ok: true, post });
      } catch (err) {
        return adminJson(
          { error: err instanceof Error ? err.message : 'Could not schedule Telegram post' },
          400,
        );
      }
    }

    if (request.method === 'POST' && path === '/telegram/posts/cancel') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: { postId?: unknown } = {};
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }
      try {
        const post = await cancelTelegramPost(env, typeof body.postId === 'string' ? body.postId : '');
        return adminJson({ ok: true, post });
      } catch (err) {
        return adminJson(
          { error: err instanceof Error ? err.message : 'Could not cancel Telegram post' },
          400,
        );
      }
    }

    if (request.method === 'POST' && path === '/telegram/posts/publish') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: { postId?: unknown } = {};
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }
      try {
        const result = await publishTelegramPostNow(
          env,
          typeof body.postId === 'string' ? body.postId : '',
        );
        return adminJson({ ok: true, ...result });
      } catch (err) {
        console.error('[worker] /telegram/posts/publish error:', err);
        return adminJson(
          { error: err instanceof Error ? err.message : 'Could not publish Telegram post' },
          502,
        );
      }
    }

    if (request.method === 'POST' && path === '/telegram/run') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: { dryRun?: unknown; force?: unknown } = {};
      try {
        body = (await request.json()) as typeof body;
      } catch {
        /* empty body uses safe defaults */
      }
      try {
        const result = await runTelegramAutomation(env, {
          dryRun: body.dryRun === true,
          force: body.force === true,
        });
        return adminJson({ ok: true, ...result });
      } catch (err) {
        console.error('[worker] /telegram/run error:', err);
        return adminJson(
          { error: err instanceof Error ? err.message : 'Telegram automation run failed' },
          502,
        );
      }
    }

    if (request.method === 'POST' && path === '/telegram/webhook/setup') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      try {
        const result = await setupTelegramWebhook(env, request.url);
        return adminJson({ ok: true, ...result });
      } catch (err) {
        return adminJson(
          { error: err instanceof Error ? err.message : 'Could not configure Telegram webhook' },
          400,
        );
      }
    }

    if (request.method === 'POST' && path === '/telegram/commands') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      try {
        const ok = await setTelegramCommands(env);
        return adminJson({ ok, commandsSet: ok });
      } catch (err) {
        return adminJson(
          { error: err instanceof Error ? err.message : 'Could not set Telegram commands' },
          400,
        );
      }
    }

    if (request.method === 'POST' && path === '/telegram/test') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      try {
        const result = await sendTelegramTestPost(env);
        return adminJson({ ok: true, ...result });
      } catch (err) {
        console.error('[worker] /telegram/test error:', err);
        return adminJson(
          { error: err instanceof Error ? err.message : 'Could not send Telegram test post' },
          502,
        );
      }
    }

    if (request.method === 'GET' && path === '/integrity/admin/overview') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return adminJson({ error: 'Unauthorized' }, 401);
      try {
        const [config, stats] = await Promise.all([
          readPlayIntegrityConfig(env),
          readPlayIntegrityStats(env),
        ]);
        return adminJson({ ok: true, config, stats });
      } catch (err) {
        console.error('[worker] /integrity/admin/overview error:', err);
        return adminJson({ error: 'Failed to load Play Integrity overview' }, 502);
      }
    }

    if (request.method === 'PUT' && path === '/integrity/admin/config') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }
      try {
        const config = await updatePlayIntegrityConfig(env, { ...body, actor: auth.actor });
        return adminJson({ ok: true, config });
      } catch (err) {
        console.error('[worker] /integrity/admin/config error:', err);
        return adminJson({ error: err instanceof Error ? err.message : 'Config update failed' }, 400);
      }
    }

    if (request.method === 'POST' && path === '/free-key/start-session') {
      const idToken = extractBearerToken(request);
      if (!idToken) return json({ error: 'Missing Firebase ID token', code: 'UNAUTHENTICATED' }, 401);
      const caller = await verifyFirebaseIdToken(idToken, env.FIREBASE_PROJECT_ID);
      if (!caller) return json({ error: 'Invalid or expired Firebase ID token', code: 'UNAUTHENTICATED' }, 401);
      let body: {
        installationId?: unknown;
        integrityNonce?: unknown;
        integrityToken?: unknown;
        integrityError?: unknown;
      } = {};
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      if (typeof body.installationId !== 'string') {
        return json({ error: 'installationId is required', code: 'INVALID_INSTALLATION' }, 400);
      }
      try {
        const pi = await verifyPlayIntegritySubmission(env, {
          uid: caller.uid,
          purpose: 'free-key',
          nonce: typeof body.integrityNonce === 'string' ? body.integrityNonce : null,
          token: typeof body.integrityToken === 'string' ? body.integrityToken : null,
          clientError: typeof body.integrityError === 'string' ? body.integrityError : null,
        });
        if (!pi.allowed) {
          return json(
            {
              error: 'App verification failed. Install the official unmodified StreamZ APK and try again.',
              code: 'INTEGRITY_FAILED',
              reason: pi.reason,
            },
            403,
            { 'Cache-Control': 'no-store' },
          );
        }
        const started = await startFreeKeySession(request, env, caller, body.installationId);
        return json(
          { ...started.body, integrityMode: pi.mode, integrityOk: pi.ok },
          started.status,
          { 'Cache-Control': 'no-store' },
        );
      } catch (err) {
        console.error('[worker] /free-key/start-session error:', err);
        return json({ error: 'Could not start free key session. Please try again.', code: 'SERVER_ERROR' }, 502);
      }
    }

    if ((request.method === 'GET' || request.method === 'HEAD') && path === '/free-key/go') {
      try {
        const res = await handleFreeKeyGoPage(request, env);
        if (res.status === 204) {
          return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
        }
        return htmlResponse(res.html ?? renderFreeKeyPage({
          title: 'Error',
          heading: 'Unable to continue',
          message: 'Please return to StreamZ and try again.',
        }), res.status);
      } catch (err) {
        console.error('[worker] GET /free-key/go error:', err);
        return htmlResponse(renderFreeKeyPage({
          title: 'Server Error',
          heading: 'Verification service unavailable',
          message: 'Please return to StreamZ and try again in a moment.',
        }), 502);
      }
    }

    if (request.method === 'POST' && path === '/free-key/go') {
      try {
        const res = await handleFreeKeyGo(request, env);
        if (res.status === 302 && res.location) {
          const headers = new Headers({
            Location: res.location,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          });
          for (const cookie of res.cookies ?? []) headers.append('Set-Cookie', cookie);
          return new Response(null, { status: 302, headers });
        }
        return htmlResponse(res.html ?? renderFreeKeyPage({
          title: 'Error',
          heading: 'Unable to continue',
          message: 'Please return to StreamZ and try again.',
        }), res.status, res.cookies);
      } catch (err) {
        console.error('[worker] POST /free-key/go error:', err);
        return htmlResponse(renderFreeKeyPage({
          title: 'Server Error',
          heading: 'Verification service unavailable',
          message: 'Please return to StreamZ and try again in a moment.',
        }), 502);
      }
    }

    if (request.method === 'GET' && path === '/free-key/claim') {
      try {
        const res = await handleFreeKeyClaimPage(request, env);
        return htmlResponse(res.html, res.status, res.cookies);
      } catch (err) {
        console.error('[worker] /free-key/claim error:', err);
        return htmlResponse(renderFreeKeyPage({
          title: 'Server Error',
          heading: 'Unable to load key claim',
          message: 'Please refresh once or return to StreamZ and try again.',
        }), 502);
      }
    }

    if (request.method === 'POST' && path === '/free-key/mint') {
      const contentType = request.headers.get('content-type') ?? '';
      const isForm = contentType.includes('application/x-www-form-urlencoded');
      let explicitToken: string | null = null;
      if (isForm) {
        try {
          const form = await request.formData();
          const tok = form.get('token');
          if (typeof tok === 'string' && tok.trim()) explicitToken = tok.trim();
        } catch {
          explicitToken = null;
        }
      } else if (contentType.includes('application/json')) {
        try {
          const body = (await request.json()) as { token?: unknown };
          if (typeof body.token === 'string' && body.token.trim()) explicitToken = body.token.trim();
        } catch {
          explicitToken = null;
        }
      }
      try {
        const res = await handleFreeKeyMint(request, env, explicitToken);
        if (isForm) {
          if (res.status === 200 && typeof res.body.key === 'string') {
            return htmlResponse(renderFreeKeyPage({
              title: 'Your 24h StreamZ Key',
              heading: 'Your 24-Hour Free Key',
              message: 'Tap Open & Activate in StreamZ below, or copy the key and paste it manually.',
              key: res.body.key,
              durationHours: Number(res.body.durationHours ?? 24),
            }), 200, res.cookies);
          }
          return htmlResponse(renderFreeKeyPage({
            title: 'Unable to Generate Key',
            heading: 'Could not generate key',
            message: String(res.body.error ?? 'Please return to StreamZ and try again.'),
          }), res.status, res.cookies);
        }
        return jsonWithCookies(res.body, res.status, res.cookies);
      } catch (err) {
        console.error('[worker] /free-key/mint error:', err);
        if (isForm) {
          return htmlResponse(renderFreeKeyPage({
            title: 'Server Error',
            heading: 'Key generation failed',
            message: 'Please try again in a moment.',
          }), 502);
        }
        return json({ error: 'Key generation failed. Please try again.', code: 'SERVER_ERROR' }, 502);
      }
    }

    if (request.method === 'GET' && path === '/free-key/admin/overview') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return adminJson({ error: 'Unauthorized' }, 401);
      try {
        const overview = await getFreeKeyAdminOverview(env, url.origin);
        return adminJson({ ok: true, ...overview });
      } catch (err) {
        console.error('[worker] /free-key/admin/overview error:', err);
        return adminJson({ error: 'Failed to load free key overview' }, 502);
      }
    }

    if (request.method === 'PUT' && path === '/free-key/admin/config') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }
      try {
        const config = await updateFreeKeyConfig(env, {
          ...body,
          actor: auth.actor,
          workerOrigin: url.origin,
        });
        return adminJson({ ok: true, destinationUrl: `${url.origin}/free-key/claim`, config });
      } catch (err) {
        console.error('[worker] /free-key/admin/config error:', err);
        return adminJson({ error: err instanceof Error ? err.message : 'Config update failed' }, 400);
      }
    }

    if (request.method === 'POST' && path === '/free-key/admin/revoke') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: { keyId?: unknown } = {};
      try {
        body = (await request.json()) as { keyId?: unknown };
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }
      if (typeof body.keyId !== 'string' || !body.keyId.trim()) {
        return adminJson({ error: 'keyId is required' }, 400);
      }
      try {
        const result = await revokeFreeSubscriptionKey(env, body.keyId, auth.actor ?? 'worker-admin');
        return adminJson({ ok: true, ...result });
      } catch (err) {
        console.error('[worker] /free-key/admin/revoke error:', err);
        return adminJson({ error: err instanceof Error ? err.message : 'Revoke failed' }, 400);
      }
    }

    if (request.method === 'GET' && path === '/ai/config') {
      const auth = await authorizeAdminRequest(request, env);
      const envKey = env.NVIDIA_API_KEY?.trim() ?? '';
      // Avoid unauthenticated Firestore reads when env secret is already set; otherwise use cached config.
      const stored = envKey && !auth.authorized ? {} : await readStoredAiConfig(env);
      const kvKey = stored.apiKey?.trim() ?? '';
      const activeKey = envKey || kvKey;
      const source = envKey ? 'env' : kvKey ? 'kv' : 'none';
      const defaultModel = validateModelSelection(stored.defaultModel, DEFAULT_AI_MODEL);
      const respond = auth.authorized ? adminJson : json;
      return respond({
        configured: Boolean(activeKey),
        source,
        defaultModel,
        allowedModels: Array.from(ALLOWED_AI_MODELS),
        capabilities: {
          streaming: true,
          vision: true,
          toolCalling: true,
          thinkingControl: true,
          reasoningEfforts: Array.from(REASONING_EFFORTS),
          research: true,
        },
        updatedAt: stored.updatedAt ?? null,
        ...(auth.authorized ? { maskedKey: maskApiKey(activeKey) } : {}),
      });
    }

    if (request.method === 'PUT' && path === '/ai/config') {
      const auth = await authorizeAdminRequest(request, env, fetch, { requireAdminRole: true });
      if (!auth.authorized) return adminJson({ error: 'Admin role required' }, 403);
      let body: { apiKey?: unknown; defaultModel?: unknown };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return adminJson({ error: 'Invalid JSON body' }, 400);
      }
      const prev = await readStoredAiConfig(env, fetch, true);
      let nextKey = prev.apiKey ?? '';
      if (typeof body.apiKey === 'string') {
        const trimmed = body.apiKey.trim();
        if (trimmed && (!/^nvapi-[A-Za-z0-9_-]{20,}$/.test(trimmed) || trimmed.length > 200)) {
          return adminJson({ error: 'Invalid NVIDIA API key format' }, 400);
        }
        nextKey = trimmed;
      }
      const nextModel =
        typeof body.defaultModel === 'string' && body.defaultModel.trim()
          ? validateModelSelection(body.defaultModel, prev.defaultModel || DEFAULT_AI_MODEL)
          : prev.defaultModel || DEFAULT_AI_MODEL;
      const updated: StoredAiConfig = {
        apiKey: nextKey,
        defaultModel: nextModel,
        updatedAt: Date.now(),
        updatedBy: auth.actor ?? 'admin',
      };
      try {
        await writeStoredAiConfig(env, updated);
      } catch (err) {
        console.error('[worker] /ai/config write error:', err);
        return adminJson({ error: 'Failed to save AI configuration' }, 502);
      }
      const envKey = env.NVIDIA_API_KEY?.trim() ?? '';
      const effectiveKey = envKey || nextKey;
      return adminJson({
        ok: true,
        configured: Boolean(effectiveKey),
        source: envKey ? 'env' : nextKey ? 'kv' : 'none',
        defaultModel: nextModel,
        maskedKey: maskApiKey(effectiveKey),
        updatedAt: updated.updatedAt,
      });
    }

    if (request.method === 'POST' && path === '/ai-chat') {
      const requestId = crypto.randomUUID();
      // 1. Auth FIRST — never touch Firestore/OAuth before verifying caller identity.
      const token = extractBearerToken(request);
      if (!token) return json({ error: 'Unauthorized', code: 'UNAUTHORIZED', requestId }, 401);
      const verified = await verifyFirebaseIdToken(token, env.FIREBASE_PROJECT_ID);
      if (!verified) return json({ error: 'Unauthorized', code: 'UNAUTHORIZED', requestId }, 401);

      // 2. Per-UID + per-IP rate limiting.
      const clientIp = request.headers.get('cf-connecting-ip') ?? '';
      const rl = checkAiRateLimits(verified.uid, clientIp);
      if (!rl.allowed) {
        return json(
          { error: 'Rate limit exceeded. Please wait a moment.', code: 'RATE_LIMITED', requestId },
          429,
          { 'Retry-After': String(rl.retryAfterSec) },
        );
      }

      // 3. Enforce active, non-suspended account & subscription (admins/managers bypass expiry).
      if (verified.role !== 'admin' && verified.role !== 'manager') {
        const statusCheck = await checkUserAllowedForAi(env, verified.uid);
        if (!statusCheck.allowed) {
          return json(
            { error: 'Active subscription required for StreamZ AI', code: statusCheck.reason ?? 'FORBIDDEN', requestId },
            403,
          );
        }
      }

      // 4. Request size & body schema validation.
      if (isRequestTooLarge(request.headers.get('content-length'))) {
        return json({ error: 'Request too large', code: 'PAYLOAD_TOO_LARGE', requestId }, 413);
      }
      let rawText: string;
      try {
        rawText = await request.text();
      } catch {
        return json({ error: 'Could not read request body', code: 'BAD_REQUEST', requestId }, 400);
      }
      if (rawText.length > 2_400_000) {
        return json({ error: 'Request too large', code: 'PAYLOAD_TOO_LARGE', requestId }, 413);
      }
      let body: AiChatRequestBody;
      try {
        body = JSON.parse(rawText) as AiChatRequestBody;
      } catch {
        return json({ error: 'Invalid JSON body', code: 'BAD_REQUEST', requestId }, 400);
      }

      const msgCheck = sanitizeMessages(body.messages);
      if (!msgCheck.ok) {
        return json({ error: msgCheck.error ?? 'Invalid messages', code: 'BAD_REQUEST', requestId }, 400);
      }

      // 5. Load shared NVIDIA API key (prefer encrypted Worker Secret over Firestore fallback).
      const envKey = env.NVIDIA_API_KEY?.trim() ?? '';
      const stored = envKey ? {} : await readStoredAiConfig(env);
      const sharedKey = envKey || stored.apiKey?.trim() || '';
      if (!sharedKey) {
        return json(
          { error: 'Shared NVIDIA API key not configured on server', code: 'NOT_CONFIGURED', requestId },
          503,
        );
      }

      const chosenModel = validateModelSelection(body.model, stored.defaultModel || DEFAULT_AI_MODEL);
      const thinkingEnabled = Boolean(body.thinkingEnabled);
      const effortRaw = typeof body.reasoningEffort === 'string' ? body.reasoningEffort.trim() : 'low';
      const reasoningEffort: ReasoningEffort = REASONING_EFFORTS.has(effortRaw as ReasoningEffort)
        ? (effortRaw as ReasoningEffort)
        : 'low';
      const maxTokens = validateMaxTokens(body.maxTokens);
      const temperature = validateTemperature(body.temperature);
      const wantsStream = Boolean(body.stream);
      const enableResearch = body.enableResearch !== false;

      const lastUser = [...msgCheck.messages].reverse().find((m) => m.role === 'user');
      const hasImage = Boolean(lastUser?.imageDataUrl);
      const intentInfo = classifyIntent(lastUser?.content ?? '', hasImage);

      // Streaming NDJSON response emitting real pipeline stages + live NVIDIA SSE deltas.
      if (wantsStream) {
        const encoder = new TextEncoder();
        // Idle deadline (45s without a chunk) covering headers + body;
        // client disconnect aborts upstream generation immediately.
        const deadline = createUpstreamDeadline(request.signal, 45_000);
        let upstreamReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const send = (event: Record<string, unknown>) => {
              try {
                controller.enqueue(encoder.encode(`${JSON.stringify({ ...event, requestId })}\n`));
              } catch {
                // Stream already cancelled by the client.
              }
            };
            try {
              send({ type: 'stage', stage: 'understanding', label: 'Understanding your request', status: 'done', detail: intentInfo.intent });
              let contextBlock = '';
              let sources: unknown[] = [];
              let matches: unknown[] = [];
              if (enableResearch && intentInfo.needsResearch && lastUser?.content) {
                const res = await runEntertainmentResearch(
                  lastUser.content,
                  intentInfo.intent,
                  env,
                  fetch,
                  (stage, label, status, detail) => send({ type: 'stage', stage, label, status, detail }),
                  deadline.signal,
                );
                contextBlock = res.contextBlock;
                sources = res.sources;
                matches = res.matches;
                if (sources.length) send({ type: 'sources', sources });
                if (matches.length) send({ type: 'matches', matches });
              }

              send({ type: 'stage', stage: 'preparing', label: 'Preparing your results', status: 'active', detail: chosenModel });
              const appContextBlock = formatAppContextBlock(body.appContext);
              const payload = buildNvidiaPayload({
                model: chosenModel,
                messages: msgCheck.messages,
                contextBlock,
                appContextBlock,
                timezone: typeof body.timezone === 'string' ? body.timezone : undefined,
                thinkingEnabled,
                reasoningEffort,
                maxTokens,
                temperature,
                stream: true,
              });

              const upstream = await callNvidiaWithRetry(sharedKey, payload, fetch, 2, {
                signal: deadline.signal,
              });
              if (!upstream.ok || !upstream.body) {
                const code = upstream.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_ERROR';
                send({ type: 'stage', stage: 'preparing', label: 'Preparing your results', status: 'failed', detail: `HTTP ${upstream.status}` });
                send({ type: 'error', code, status: upstream.status, message: upstream.status === 429 ? 'AI provider rate limit reached. Please retry shortly.' : `AI provider responded HTTP ${upstream.status}.` });
                return;
              }

              const reader = upstream.body.getReader();
              upstreamReader = reader;
              const decoder = new TextDecoder();
              let buffer = '';
              let totalContent = '';
              let totalReasoning = '';
              let finishReason: string | null = null;

              while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                deadline.touch();
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() ?? '';
                for (const rawLine of lines) {
                  const line = rawLine.trim();
                  if (!line.startsWith('data:')) continue;
                  const dataStr = line.slice(5).trim();
                  if (!dataStr || dataStr === '[DONE]') continue;
                  try {
                    const chunk = JSON.parse(dataStr) as {
                      choices?: Array<{
                        delta?: { content?: string | null; reasoning_content?: string | null };
                        finish_reason?: string | null;
                      }>;
                    };
                    const choice = chunk.choices?.[0];
                    if (choice?.finish_reason) finishReason = choice.finish_reason;
                    const rDelta = choice?.delta?.reasoning_content;
                    if (typeof rDelta === 'string' && rDelta) {
                      totalReasoning += rDelta;
                      send({ type: 'reasoning', delta: rDelta });
                    }
                    const cDelta = choice?.delta?.content;
                    if (typeof cDelta === 'string' && cDelta) {
                      totalContent += cDelta;
                      send({ type: 'delta', delta: cDelta });
                    }
                  } catch {
                    // Ignore malformed SSE keepalive chunks safely
                  }
                }
              }

              if (!totalContent.trim()) {
                const code = totalReasoning && finishReason === 'length' ? 'TRUNCATED_THINKING' : 'EMPTY_RESPONSE';
                send({ type: 'stage', stage: 'preparing', label: 'Preparing your results', status: 'failed', detail: code });
                send({
                  type: 'error',
                  code,
                  message:
                    code === 'TRUNCATED_THINKING'
                      ? 'Reasoning used the entire token budget before answering. Turn Thinking off or raise Max Tokens and retry.'
                      : 'The AI returned an empty response. Please retry.',
                });
                return;
              }
              send({ type: 'stage', stage: 'preparing', label: 'Preparing your results', status: 'done' });
              send({ type: 'done', usedModel: chosenModel, finishReason, hasReasoning: Boolean(totalReasoning) });
            } catch (err) {
              if (!deadline.signal.aborted) {
                console.error('[worker] /ai-chat stream error:', requestId, err);
                send({ type: 'error', code: 'UPSTREAM_ERROR', message: 'Connection interrupted while generating response.' });
              } else if (deadline.timedOut) {
                send({ type: 'error', code: 'UPSTREAM_TIMEOUT', message: 'AI provider stalled. Please retry.' });
              }
              // Client disconnect: nothing to send, upstream already aborted.
            } finally {
              deadline.dispose();
              try {
                controller.close();
              } catch {
                // Already cancelled.
              }
            }
          },
          cancel() {
            deadline.abort();
            void upstreamReader?.cancel().catch(() => undefined);
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'Cache-Control': 'no-store',
            ...corsHeaders,
          },
        });
      }

      // Non-streaming JSON mode (backwards compatible + safe parsing + research context).
      try {
        let contextBlock = '';
        let sources: unknown[] = [];
        let matches: unknown[] = [];
        if (enableResearch && intentInfo.needsResearch && lastUser?.content) {
          const res = await runEntertainmentResearch(
            lastUser.content,
            intentInfo.intent,
            env,
            fetch,
            undefined,
            request.signal,
          );
          contextBlock = res.contextBlock;
          sources = res.sources;
          matches = res.matches;
        }
        const appContextBlock = formatAppContextBlock(body.appContext);
        const payload = buildNvidiaPayload({
          model: chosenModel,
          messages: msgCheck.messages,
          contextBlock,
          appContextBlock,
          timezone: typeof body.timezone === 'string' ? body.timezone : undefined,
          thinkingEnabled,
          reasoningEffort,
          maxTokens,
          temperature,
          stream: false,
        });
        // Total deadline covering headers + body read.
        const deadline = createUpstreamDeadline(request.signal, 60_000);
        let text: string;
        let upstream: Response;
        try {
          upstream = await callNvidiaWithRetry(sharedKey, payload, fetch, 2, {
            signal: deadline.signal,
            timeoutMs: 60_000,
          });
          text = await upstream.text();
        } finally {
          deadline.dispose();
        }
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          return json(
            { error: 'AI provider returned an invalid response', code: 'INVALID_UPSTREAM_JSON', requestId },
            upstream.ok ? 502 : upstream.status,
          );
        }
        if (!upstream.ok) {
          return json(
            {
              error: upstream.status === 429 ? 'AI provider rate limit reached.' : `AI provider responded HTTP ${upstream.status}.`,
              code: upstream.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_ERROR',
              requestId,
            },
            upstream.status,
          );
        }
        const choices = parsed.choices as Array<{ message?: { content?: string | null; reasoning_content?: string | null }; finish_reason?: string | null }> | undefined;
        const msg = choices?.[0]?.message;
        const finishReason = choices?.[0]?.finish_reason ?? null;
        const content = typeof msg?.content === 'string' ? msg.content.trim() : '';
        if (!content) {
          const code = msg?.reasoning_content && finishReason === 'length' ? 'TRUNCATED_THINKING' : 'EMPTY_RESPONSE';
          return json(
            {
              error:
                code === 'TRUNCATED_THINKING'
                  ? 'Reasoning used the entire token budget before answering. Turn Thinking off or raise Max Tokens and retry.'
                  : 'Empty response from AI provider.',
              code,
              requestId,
              finishReason,
            },
            502,
          );
        }
        return json({ ...parsed, requestId, usedModel: chosenModel, finishReason, sources, matches }, 200);
      } catch (err) {
        console.error('[worker] /ai-chat error:', requestId, err);
        return json({ error: 'Upstream AI request failed', code: 'TIMEOUT_OR_NETWORK', requestId }, 504);
      }
    }

    if (request.method === 'GET' && path === '/music/catalog') {
      const token = extractBearerToken(request);
      if (!token) return json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
      const verified = await verifyFirebaseIdToken(token, env.FIREBASE_PROJECT_ID);
      if (!verified) return json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);

      const clientIp = request.headers.get('cf-connecting-ip') ?? '';
      const rl = checkMusicRateLimits(verified.uid, clientIp);
      if (!rl.allowed) {
        return json(
          { error: 'Rate limit exceeded. Please wait a moment.', code: 'RATE_LIMITED' },
          429,
          { 'Retry-After': String(rl.retryAfterSec) },
        );
      }

      const rawProvider = (url.searchParams.get('provider') ?? '').trim();
      if (!SUPPORTED_MUSIC_PROVIDERS.has(rawProvider as MusicProviderId)) {
        return json({ error: 'Unsupported music provider', code: 'BAD_REQUEST' }, 400);
      }
      const region = normalizeMusicRegion(url.searchParams.get('region'));
      const query = sanitizeMusicQuery(url.searchParams.get('q'));

      try {
        const result = await getMusicCatalog(env, {
          provider: rawProvider as MusicProviderId,
          region,
          query,
        });
        return json(result, 200, { 'Cache-Control': 'no-store' });
      } catch (err) {
        console.error('[worker] /music/catalog error:', err instanceof Error ? err.message : err);
        return json(
          { error: 'Could not load music catalog right now.', code: 'UPSTREAM_ERROR' },
          502,
          { 'Cache-Control': 'no-store' },
        );
      }
    }

    if (request.method === 'GET' && path === '/manga/img') {
      try {
        return await proxyMangaImage(url.searchParams.get('url'));
      } catch (err) {
        console.error('[worker] /manga/img error:', err instanceof Error ? err.message : err);
        return new Response('Image relay unavailable', { status: 502 });
      }
    }

    if (request.method === 'GET' && path.startsWith('/manga/')) {
      const clientIp = request.headers.get('cf-connecting-ip') ?? '';
      const rl = checkMangaRateLimits(clientIp);
      if (!rl.allowed) {
        return json(
          { error: 'Rate limit exceeded. Please retry shortly.', code: 'RATE_LIMITED' },
          429,
          { 'Retry-After': String(rl.retryAfterSec) },
        );
      }

      if (path === '/manga/catalog') {
        try {
          const result = await getMangaCatalogRelay({
            category: url.searchParams.get('category'),
            query: url.searchParams.get('q'),
            page: Number(url.searchParams.get('page') ?? 1),
            limit: Number(url.searchParams.get('limit') ?? 20),
            origin: url.origin,
            _env: env,
          });
          return json(result, 200, { 'Cache-Control': 'public, max-age=300' });
        } catch (err) {
          console.error('[worker] /manga/catalog error:', err instanceof Error ? err.message : err);
          return json({ error: 'Could not load manga catalog right now.', code: 'UPSTREAM_ERROR' }, 502);
        }
      }

      if (path === '/manga/title') {
        const id = url.searchParams.get('id')?.trim() ?? '';
        if (!id) return json({ error: 'id is required', code: 'BAD_REQUEST' }, 400);
        try {
          const result = await getMangaTitleRelay(id, url.origin);
          return json(result, 200, { 'Cache-Control': 'public, max-age=600' });
        } catch (err) {
          console.error('[worker] /manga/title error:', err instanceof Error ? err.message : err);
          return json({ error: 'Could not load manga details right now.', code: 'UPSTREAM_ERROR' }, 502);
        }
      }

      if (path === '/manga/chapters') {
        const id = url.searchParams.get('id')?.trim() ?? '';
        if (!id) return json({ error: 'id is required', code: 'BAD_REQUEST' }, 400);
        try {
          const result = await getMangaChaptersRelay({
            mangaId: id,
            language: url.searchParams.get('lang') ?? 'en',
            order: url.searchParams.get('order') === 'desc' ? 'desc' : 'asc',
            offset: Number(url.searchParams.get('offset') ?? 0),
            limit: Number(url.searchParams.get('limit') ?? 80),
            title: url.searchParams.get('title') ?? undefined,
            altTitle: url.searchParams.get('altTitle') ?? undefined,
            origin: url.origin,
          });
          return json(result, 200, { 'Cache-Control': 'public, max-age=300' });
        } catch (err) {
          console.error('[worker] /manga/chapters error:', err instanceof Error ? err.message : err);
          return json({ error: 'Could not load manga chapters right now.', code: 'UPSTREAM_ERROR' }, 502);
        }
      }

      if (path === '/manga/pages') {
        const chapterId = url.searchParams.get('chapterId')?.trim() ?? '';
        if (!chapterId) return json({ error: 'chapterId is required', code: 'BAD_REQUEST' }, 400);
        const dataSaver = url.searchParams.get('dataSaver') !== 'false';
        try {
          const result = await getMangaPagesRelay({
            chapterId,
            dataSaver,
            origin: url.origin,
          });
          return json(result, 200, { 'Cache-Control': 'no-store' });
        } catch (err) {
          console.error('[worker] /manga/pages error:', err instanceof Error ? err.message : err);
          return json({ error: 'Could not load chapter pages right now.', code: 'UPSTREAM_ERROR' }, 502);
        }
      }
    }

    if (request.method === 'POST' && path === '/account/delete/request') {
      const token = extractBearerToken(request);
      if (!token) return json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
      const verified = await verifyFirebaseIdToken(token, env.FIREBASE_PROJECT_ID);
      if (!verified) return json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);

      let body: { reason?: unknown; keepDownloads?: unknown } = {};
      try {
        if (request.headers.get('content-type')?.includes('application/json')) {
          body = (await request.json()) as typeof body;
        }
      } catch {
        return json({ error: 'Invalid JSON body', code: 'BAD_REQUEST' }, 400);
      }

      try {
        const result = await requestAccountDeletion(request, env, verified, body);
        return json(result.body, result.status, { 'Cache-Control': 'no-store' });
      } catch (err) {
        console.error('[worker] /account/delete/request error:', err);
        return json(
          { error: 'Could not send account deletion confirmation email.', code: 'SERVER_ERROR' },
          502,
          { 'Cache-Control': 'no-store' },
        );
      }
    }

    if (request.method === 'GET' && path === '/account/delete/status') {
      const token = extractBearerToken(request);
      if (!token) return json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
      const verified = await verifyFirebaseIdToken(token, env.FIREBASE_PROJECT_ID);
      if (!verified) return json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
      try {
        const status = await getAccountDeletionStatus(env, verified);
        return json({ ok: true, ...status }, 200, { 'Cache-Control': 'no-store' });
      } catch (err) {
        console.error('[worker] /account/delete/status error:', err);
        return json({ error: 'Could not check deletion status.', code: 'SERVER_ERROR' }, 502);
      }
    }

    if (request.method === 'POST' && path === '/account/delete/cancel') {
      const token = extractBearerToken(request);
      if (!token) return json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
      const verified = await verifyFirebaseIdToken(token, env.FIREBASE_PROJECT_ID);
      if (!verified) return json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
      try {
        const result = await cancelAccountDeletion(env, verified);
        return json({ ok: true, ...result }, 200, { 'Cache-Control': 'no-store' });
      } catch (err) {
        console.error('[worker] /account/delete/cancel error:', err);
        return json({ error: 'Could not cancel deletion request.', code: 'SERVER_ERROR' }, 502);
      }
    }

    if (request.method === 'GET' && path === '/account/delete/confirm') {
      try {
        const res = await handleDeleteConfirmPage(url, env);
        return htmlResponse(res.html, res.status);
      } catch (err) {
        console.error('[worker] GET /account/delete/confirm error:', err);
        return htmlResponse(
          renderDeletionHtmlPage({
            title: 'Server Error',
            heading: 'Unable to load confirmation',
            message: 'Please try opening the confirmation link again in a moment.',
          }),
          502,
        );
      }
    }

    if (request.method === 'POST' && path === '/account/delete/confirm') {
      try {
        const res = await handleDeleteConfirmExecute(request, env);
        return htmlResponse(res.html, res.status);
      } catch (err) {
        console.error('[worker] POST /account/delete/confirm error:', err);
        return htmlResponse(
          renderDeletionHtmlPage({
            title: 'Deletion Failed',
            heading: 'Unable to delete account right now',
            message: 'Please try again in a moment or contact StreamZ support.',
          }),
          502,
        );
      }
    }

    return json({ error: 'Not found' }, 404);
  },

  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runScheduledChecks(env).catch((err) => {
        console.error('[streamz-notifications-worker] cron error:', err);
      }),
    );
    ctx.waitUntil(
      runTelegramAutomation(env).catch((err) => {
        console.error('[streamz-notifications-worker] telegram cron error:', err);
      }),
    );
  },
};
