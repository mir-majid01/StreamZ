import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  parseTelegramConfig,
  processTelegramUpdate,
  runTelegramAutomation,
  sanitizeCampaign,
  sanitizeTelegramText,
  setupTelegramWebhook,
  verifyTelegramWebhookSecret,
} from '../dist/telegram.js';
import { decodeFields, encodeValue } from '../dist/firestoreRest.js';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const baseEnv = {
  FIREBASE_PROJECT_ID: 'streamz-c98b9',
  FIREBASE_CLIENT_EMAIL: 'firebase-adminsdk-test@streamz-c98b9.iam.gserviceaccount.com',
  FIREBASE_PRIVATE_KEY: PRIVATE_PEM,
};

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const firestoreBase = `https://firestore.googleapis.com/v1/projects/${baseEnv.FIREBASE_PROJECT_ID}/databases/(default)/documents`;

const createFirestoreStore = () => {
  const docs = new Map();
  return { docs };
};

const createFetchHarness = (store) => {
  const telegramCalls = [];
  const firestoreWrites = [];
  const fetchFn = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = (init.method || 'GET').toUpperCase();

    if (url === 'https://oauth2.googleapis.com/token') {
      return jsonResponse({ access_token: 'test-access-token', expires_in: 3600 });
    }

    if (url.startsWith(firestoreBase)) {
      const rest = url.slice(firestoreBase.length).replace(/^\//, '');
      const docPath = decodeURIComponent(rest.split('?')[0]);
      if (method === 'GET') {
        const doc = store.docs.get(docPath);
        if (!doc) return jsonResponse({ error: 'not found' }, 404);
        return jsonResponse({ name: docPath, fields: doc });
      }
      if (method === 'PATCH') {
        const body = init.body ? JSON.parse(init.body) : {};
        const merge = !url.includes('updateMask');
        if (url.includes('currentDocument.exists=false') && store.docs.has(docPath)) {
          return jsonResponse({ error: 'already exists' }, 412);
        }
        const next = merge ? { ...(store.docs.get(docPath) || {}), ...(body.fields || {}) } : body.fields || {};
        store.docs.set(docPath, next);
        firestoreWrites.push({ docPath, fields: body.fields || {}, url });
        return jsonResponse({ name: docPath, fields: next });
      }
      return jsonResponse({ error: 'unsupported' }, 400);
    }

    if (url.startsWith('https://api.telegram.org/')) {
      const methodName = url.split('/').pop();
      const payload = init.body ? JSON.parse(init.body) : {};
      telegramCalls.push({ method: methodName, payload });
      if (methodName === 'getMe') {
        return jsonResponse({
          ok: true,
          result: { id: 123456, is_bot: true, first_name: 'StreamZ', username: 'streamz_test_bot' },
        });
      }
      if (methodName === 'getChatMemberCount') {
        return jsonResponse({ ok: true, result: 1500 });
      }
      if (methodName === 'getWebhookInfo') {
        return jsonResponse({ ok: true, result: { url: '', pending_update_count: 0 } });
      }
      if (methodName === 'sendMessage') {
        return jsonResponse({ ok: true, result: { message_id: 99 } });
      }
      return jsonResponse({ ok: true, result: true });
    }

    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };
  return { fetchFn, telegramCalls, firestoreWrites };
};

test('sanitizeCampaign keeps campaign tags URL-safe and bounded', () => {
  assert.equal(sanitizeCampaign('Instagram Ad!! 2026'), 'instagram_ad_2026');
  assert.equal(sanitizeCampaign('  __Weekly Post__  '), 'weekly_post');
  assert.equal(sanitizeCampaign('', 'direct'), 'direct');
  assert.equal(sanitizeCampaign(null, 'fallback'), 'fallback');
  assert.equal(sanitizeCampaign('x'.repeat(200)).length, 48);
});

test('sanitizeTelegramText normalizes newlines and strips NUL bytes', () => {
  assert.equal(sanitizeTelegramText('Line one\r\nLine two\u0000'), 'Line one\nLine two');
  assert.equal(sanitizeTelegramText('a'.repeat(5000)).length, 3900);
});

test('parseTelegramConfig clamps numbers, drops invalid posts and sanitizes fields', () => {
  const config = parseTelegramConfig(
    {
      enabled: 'true',
      channelId: '  @MyChannel  ',
      maxPostsPerDay: 99,
      minGapHours: -10,
      lastWeeklySlots: ['monday-feature:2026-12-14', 42, ''],
      posts: [
        {
          id: 'post-1',
          text: 'A valid post body',
          campaign: 'Ad Campaign!',
          publishAt: 1700000000000,
          status: 'weird',
          kind: 'weekly',
          createdAt: 1700000000000,
        },
        { id: '', text: 'No id' },
        { id: 'post-2', text: '' },
        'not an object',
      ],
    },
    baseEnv,
  );
  assert.equal(config.enabled, true);
  assert.equal(config.channelId, '@MyChannel');
  assert.equal(config.maxPostsPerDay, 10);
  assert.equal(config.minGapHours, 0);
  assert.deepEqual(config.lastWeeklySlots, ['monday-feature:2026-12-14']);
  assert.equal(config.posts.length, 1);
  assert.equal(config.posts[0].status, 'scheduled');
  assert.equal(config.posts[0].campaign, 'ad_campaign');
});

test('verifyTelegramWebhookSecret uses a constant-time comparison', () => {
  const env = { ...baseEnv, TELEGRAM_WEBHOOK_SECRET: 'abc_DEF-123' };
  const make = (value) =>
    new Request('https://worker.example/telegram/webhook', {
      method: 'POST',
      headers: value ? { 'X-Telegram-Bot-Api-Secret-Token': value } : {},
    });
  assert.equal(verifyTelegramWebhookSecret(make('abc_DEF-123'), env), true);
  assert.equal(verifyTelegramWebhookSecret(make('abc_DEF-124'), env), false);
  assert.equal(verifyTelegramWebhookSecret(make('abc_DEF-1234'), env), false);
  assert.equal(verifyTelegramWebhookSecret(make(''), env), false);
  assert.equal(verifyTelegramWebhookSecret(make('abc_DEF-123'), { ...baseEnv }), false);
});

test('runTelegramAutomation exits before any network call when no bot token is set', async () => {
  const harness = createFetchHarness(createFirestoreStore());
  const result = await runTelegramAutomation({ ...baseEnv }, {}, harness.fetchFn);
  assert.equal(result.configured, false);
  assert.equal(result.published, false);
  assert.equal(result.skippedReason, 'bot-token-or-channel-missing');
  assert.equal(harness.telegramCalls.length, 0);
  assert.equal(harness.firestoreWrites.length, 0);
});

test('/start records campaign attribution without storing a raw Telegram user ID', async () => {
  const store = createFirestoreStore();
  const harness = createFetchHarness(store);
  const env = {
    ...baseEnv,
    TELEGRAM_BOT_TOKEN: '123:abc',
    TELEGRAM_METRICS_SALT: 'metrics-salt',
  };

  await processTelegramUpdate(
    env,
    {
      update_id: 1,
      message: {
        message_id: 5,
        chat: { id: 555, type: 'private' },
        from: { id: 555, first_name: 'Viewer' },
        text: '/start Instagram_Ad!!',
      },
    },
    harness.fetchFn,
  );

  assert.equal(harness.telegramCalls.length, 1);
  const sent = harness.telegramCalls[0];
  assert.equal(sent.method, 'sendMessage');
  assert.equal(sent.payload.chat_id, 555);
  assert.match(sent.payload.text, /Welcome to StreamZ/);
  assert.equal(sent.payload.reply_markup.inline_keyboard[0][0].callback_data, 'd:instagram_ad');

  const campaignEntry = [...store.docs.entries()].find(([path]) =>
    path.startsWith('telegramCampaigns/'),
  );
  assert.ok(campaignEntry, 'campaign document should be written');
  const campaignData = decodeFields(campaignEntry[1]);
  assert.equal(campaignData.campaign, 'instagram_ad');
  assert.equal(campaignData.starts, 1);
  assert.equal(campaignData.uniqueStarts, 1);

  const userEntry = [...store.docs.keys()].find((path) =>
    path.startsWith('telegramCampaignUsers/'),
  );
  assert.ok(userEntry);
  assert.equal(userEntry.includes('555'), false);
});

test('campaign button taps open the official URL and increment the counter once', async () => {
  const store = createFirestoreStore();
  const harness = createFetchHarness(store);
  const env = {
    ...baseEnv,
    TELEGRAM_BOT_TOKEN: '123:abc',
    TELEGRAM_METRICS_SALT: 'metrics-salt',
    TELEGRAM_WEBSITE_URL: 'https://streamz-launchpad.vercel.app',
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await processTelegramUpdate(
      env,
      {
        update_id: 2 + attempt,
        callback_query: {
          id: `cb-${attempt}`,
          from: { id: 555, first_name: 'Viewer' },
          message: { message_id: 5, chat: { id: 555, type: 'private' } },
          data: 'd:instagram_ad',
        },
      },
      harness.fetchFn,
    );
  }

  const answers = harness.telegramCalls.filter((call) => call.method === 'answerCallbackQuery');
  assert.equal(answers.length, 2);
  assert.equal(answers[0].payload.url, 'https://streamz-launchpad.vercel.app/download');

  const campaignEntry = [...store.docs.entries()].find(([path]) =>
    path.startsWith('telegramCampaigns/'),
  );
  const campaignData = decodeFields(campaignEntry[1]);
  assert.equal(campaignData.downloadClicks, 1);
});

test('runTelegramAutomation dry run selects a due post but never sends to the channel', async () => {
  const store = createFirestoreStore();
  store.docs.set('notificationState/telegramAutomationConfig', {
    enabled: encodeValue(true),
    channelId: encodeValue('@streamchannel'),
    lastReleaseAnnouncedVersion: encodeValue('2.3.23'),
    posts: encodeValue([
      {
        id: 'post-1',
        text: 'A scheduled post that is ready to go.',
        campaign: 'weekend',
        publishAt: 1_700_000_000_000,
        status: 'scheduled',
        kind: 'custom',
        createdAt: 1_699_999_000_000,
      },
    ]),
  });
  const harness = createFetchHarness(store);
  const env = {
    ...baseEnv,
    TELEGRAM_BOT_TOKEN: '123:abc',
  };

  const result = await runTelegramAutomation(
    env,
    { nowMs: 1_700_000_100_000, dryRun: true },
    harness.fetchFn,
  );

  assert.equal(result.published, false);
  assert.equal(result.post.id, 'post-1');
  assert.equal(harness.telegramCalls.length, 0, 'dry run must not call the Telegram API');
});

test('setupTelegramWebhook derives the webhook URL and registers commands', async () => {
  const harness = createFetchHarness(createFirestoreStore());
  const env = {
    ...baseEnv,
    TELEGRAM_BOT_TOKEN: '123:abc',
    TELEGRAM_WEBHOOK_SECRET: 'abc_DEF-123',
  };

  const result = await setupTelegramWebhook(
    env,
    'https://streamz.example.workers.dev/telegram/webhook',
    harness.fetchFn,
  );

  assert.equal(result.url, 'https://streamz.example.workers.dev/telegram/webhook');
  assert.equal(result.botUsername, 'streamz_test_bot');
  const setWebhook = harness.telegramCalls.find((call) => call.method === 'setWebhook');
  assert.equal(setWebhook.payload.url, result.url);
  assert.equal(setWebhook.payload.secret_token, 'abc_DEF-123');
  assert.deepEqual(setWebhook.payload.allowed_updates, ['message', 'callback_query']);
  const setCommands = harness.telegramCalls.find((call) => call.method === 'setMyCommands');
  assert.ok(setCommands.payload.commands.some((item) => item.command === 'download'));
});
