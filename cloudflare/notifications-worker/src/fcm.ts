import type { NotificationTopic } from './types.js';

export interface FcmSendParams {
  projectId: string;
  accessToken: string;
  topic: NotificationTopic;
  title: string;
  body: string;
  channelId?: string;
  data?: Record<string, string>;
  tag?: string;
  dryRun?: boolean;
  fetchFn?: typeof fetch;
}

export const defaultChannelForTopic = (topic: NotificationTopic): string =>
  topic === 'keys-stock' || topic === 'expirations' || topic === 'abuse-signals'
    ? 'admin_alerts'
    : 'streamz-announcements';

export function buildFcmTopicPayload(params: {
  topic: NotificationTopic;
  title: string;
  body: string;
  channelId?: string;
  data?: Record<string, string>;
  tag?: string;
  dryRun?: boolean;
}): Record<string, unknown> {
  const channelId = params.channelId?.trim() || defaultChannelForTopic(params.topic);
  const stringData: Record<string, string> = {};
  if (params.data) {
    for (const [k, v] of Object.entries(params.data)) {
      if (v !== undefined && v !== null && k !== 'title' && k !== 'body' && k !== 'topic' && k !== 'tag') {
        stringData[k] = String(v);
      }
    }
  }
  stringData.title = params.title;
  stringData.body = params.body;
  stringData.topic = params.topic;
  if (params.tag) {
    stringData.tag = params.tag;
  }

  return {
    validate_only: Boolean(params.dryRun),
    message: {
      topic: params.topic,
      notification: {
        title: params.title,
        body: params.body,
      },
      data: stringData,
      android: {
        priority: 'high',
        notification: {
          channel_id: channelId,
          color: '#E50914',
          ...(params.tag ? { tag: params.tag } : {}),
        },
      },
    },
  };
}

export async function sendFcmTopicNotification(
  params: FcmSendParams,
): Promise<{ name: string }> {
  const fetchFn = params.fetchFn ?? fetch;
  const endpoint = `https://fcm.googleapis.com/v1/projects/${params.projectId}/messages:send`;
  const payload = buildFcmTopicPayload(params);

  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`FCM send to '${params.topic}' failed (${res.status}): ${(await res.text()).slice(0, 350)}`);
  }
  const json = (await res.json()) as { name?: string };
  return { name: json.name ?? 'validated' };
}

export async function subscribeTokenToTopic(params: {
  accessToken: string;
  topic: NotificationTopic;
  token: string;
  fetchFn?: typeof fetch;
}): Promise<void> {
  const fetchFn = params.fetchFn ?? fetch;
  const res = await fetchFn('https://iid.googleapis.com/iid/v1:batchAdd', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      access_token_auth: 'true',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      to: `/topics/${params.topic}`,
      registration_tokens: [params.token],
    }),
  });
  if (!res.ok) {
    throw new Error(`IID topic batchAdd failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const body = (await res.json()) as { results?: Array<{ error?: string }> };
  const firstErr = body.results?.[0]?.error;
  if (firstErr) {
    throw new Error(`IID topic subscription refused token: ${firstErr}`);
  }
}

export async function unsubscribeTokenFromTopic(params: {
  accessToken: string;
  topic: NotificationTopic;
  token: string;
  fetchFn?: typeof fetch;
}): Promise<void> {
  const fetchFn = params.fetchFn ?? fetch;
  const res = await fetchFn('https://iid.googleapis.com/iid/v1:batchRemove', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      access_token_auth: 'true',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      to: `/topics/${params.topic}`,
      registration_tokens: [params.token],
    }),
  });
  if (!res.ok) {
    throw new Error(`IID topic batchRemove failed (${res.status})`);
  }
}
