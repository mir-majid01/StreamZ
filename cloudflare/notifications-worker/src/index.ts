import { runScheduledChecks } from './checks.js';
import { renderConsoleHtml } from './consoleHtml.js';
import { sendFcmTopicNotification, subscribeTokenToTopic } from './fcm.js';
import {
  authorizeAdminRequest,
  extractBearerToken,
  getGoogleAccessToken,
  verifyFirebaseIdToken,
} from './googleAuth.js';
import {
  generateVipKeys,
  getVipCatalogConfig,
  listVipKeys,
  revokeVipKey,
  updateVipCatalogConfig,
} from './vipAdmin.js';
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
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Secret',
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders },
  });

const isValidFcmToken = (token: unknown): token is string =>
  typeof token === 'string' && token.length >= 32 && token.length <= 4096 && !/\s/.test(token);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'GET' && (path === '/' || path === '/console')) {
      return new Response(renderConsoleHtml(env.FIREBASE_PROJECT_ID), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (request.method === 'GET' && path === '/health') {
      return json({
        ok: true,
        service: 'streamz-notifications-worker',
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

      const topic: NotificationTopic =
        body.topic === 'keys-stock' ||
        body.topic === 'expirations' ||
        body.topic === 'abuse-signals'
          ? body.topic
          : 'streamz-users';

      try {
        const accessToken = await getGoogleAccessToken(env);
        const subs: Array<Promise<void>> = [
          subscribeTokenToTopic({ accessToken, topic, token: body.token }),
        ];
        if (topic === 'streamz-users' && /^[A-Za-z0-9_.-]+$/.test(caller.uid)) {
          subs.push(
            subscribeTokenToTopic({
              accessToken,
              topic: `user-${caller.uid}`,
              token: body.token,
            }),
          );
        }
        await Promise.all(subs);
        return json({ ok: true, uid: caller.uid, topic });
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : 'Topic registration failed' },
          502,
        );
      }
    }

    if (request.method === 'POST' && path === '/broadcast') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return json({ error: 'Unauthorized' }, 401);

      let reqBody: Partial<BroadcastRequest>;
      try {
        reqBody = (await request.json()) as Partial<BroadcastRequest>;
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }

      const title = typeof reqBody.title === 'string' ? reqBody.title.trim() : '';
      const msgBody = typeof reqBody.body === 'string' ? reqBody.body.trim() : '';
      const target = reqBody.target;
      if (!title || !msgBody) {
        return json({ error: 'Both title and body are required' }, 400);
      }

      const targets: NotificationTopic[] =
        target === 'all-admin'
          ? ADMIN_TOPICS
          : typeof target === 'string' && ALLOWED_TOPICS.has(target as NotificationTopic)
            ? [target as NotificationTopic]
            : [];
      if (targets.length === 0) {
        return json({ error: 'Unsupported target topic' }, 400);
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
        return json({ ok: true, actor: auth.actor, dryRun: Boolean(reqBody.dryRun), results });
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : 'Broadcast failed' },
          502,
        );
      }
    }

    if (request.method === 'POST' && path === '/cron/run') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return json({ error: 'Unauthorized' }, 401);

      let options: { force?: boolean; dryRun?: boolean; announceCurrentRelease?: boolean } = {};
      try {
        if (request.headers.get('content-type')?.includes('application/json')) {
          options = (await request.json()) as typeof options;
        }
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }

      try {
        const result = await runScheduledChecks(env, options);
        return json({ ok: true, actor: auth.actor, ...result });
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : 'Scheduled check failed' },
          502,
        );
      }
    }

    if (request.method === 'GET' && path === '/vip/overview') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return json({ error: 'Unauthorized' }, 401);
      try {
        const [keys, catalog] = await Promise.all([
          listVipKeys(env),
          getVipCatalogConfig(env),
        ]);
        return json({ ok: true, keys, catalog });
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : 'Failed to load VIP overview' },
          502,
        );
      }
    }

    if (request.method === 'POST' && path === '/vip/keys/generate') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return json({ error: 'Unauthorized' }, 401);
      let body: { count?: number; durationDays?: number; batchLabel?: string } = {};
      try {
        if (request.headers.get('content-type')?.includes('application/json')) {
          body = (await request.json()) as typeof body;
        }
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      try {
        const minted = await generateVipKeys(env, { ...body, actor: auth.actor });
        return json({ ok: true, ...minted });
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : 'VIP key minting failed' },
          502,
        );
      }
    }

    if (request.method === 'POST' && path === '/vip/keys/revoke') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return json({ error: 'Unauthorized' }, 401);
      let body: { keyId?: string };
      try {
        body = (await request.json()) as { keyId?: string };
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      if (!body.keyId) return json({ error: 'keyId is required' }, 400);
      try {
        const result = await revokeVipKey(env, body.keyId);
        return json({ ok: true, ...result });
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : 'VIP key revoke failed' },
          400,
        );
      }
    }

    if (request.method === 'PUT' && path === '/vip/catalog') {
      const auth = await authorizeAdminRequest(request, env);
      if (!auth.authorized) return json({ error: 'Unauthorized' }, 401);
      let body: { enabled?: boolean; playlistUrl?: string; title?: string };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      try {
        const catalog = await updateVipCatalogConfig(env, { ...body, actor: auth.actor });
        return json({ ok: true, catalog });
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : 'Catalog update failed' },
          400,
        );
      }
    }

    if (request.method === 'POST' && path === '/ai-chat') {
      if (!env.NVIDIA_API_KEY) {
        return json({ error: 'NVIDIA_API_KEY not configured on server' }, 503);
      }
      const token = extractBearerToken(request);
      if (!token) return json({ error: 'Unauthorized' }, 401);
      const verified = await verifyFirebaseIdToken(token, env.FIREBASE_PROJECT_ID);
      if (!verified) return json({ error: 'Unauthorized' }, 401);
      let body: { messages?: Array<{ role: string; content: string }>; model?: string };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      const res = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.NVIDIA_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: body.model || 'meta/llama-3.3-70b-instruct',
          messages: body.messages ?? [],
          temperature: 0.6,
          max_tokens: 900,
        }),
      });
      const data = await res.json();
      return json(data, res.status);
    }

    return json({ error: 'Not found' }, 404);
  },

  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runScheduledChecks(env).catch((err) => {
        console.error('[streamz-notifications-worker] cron error:', err);
      }),
    );
  },
};
