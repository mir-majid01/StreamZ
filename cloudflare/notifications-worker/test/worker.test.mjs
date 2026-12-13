import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker from '../dist/index.js';
import { buildFcmTopicPayload, defaultChannelForTopic } from '../dist/fcm.js';
import { compareSemver, runScheduledChecks, utcDayBounds } from '../dist/checks.js';
import { timingSafeEqualSecret, verifyFirebaseIdToken } from '../dist/googleAuth.js';
import { decodeValue, encodeValue } from '../dist/firestoreRest.js';
import {
  generateCanonicalVipBody,
  generateVipKeys,
  sha256Hex,
  updateVipCatalogConfig,
} from '../dist/vipAdmin.js';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const PUBLIC_JWK = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid-1', alg: 'RS256', use: 'sig' };

const baseEnv = {
  FIREBASE_PROJECT_ID: 'streamz-c98b9',
  FIREBASE_CLIENT_EMAIL: 'firebase-adminsdk-test@streamz-c98b9.iam.gserviceaccount.com',
  FIREBASE_PRIVATE_KEY: PRIVATE_PEM,
  WORKER_ADMIN_SECRET: 'super-secret-admin-key',
  KEYS_STOCK_THRESHOLD: '10',
  KEYS_STOCK_COOLDOWN_HOURS: '12',
  ABUSE_ROTATION_THRESHOLD: '2',
  ENABLE_RELEASE_BROADCAST: 'true',
};

const signJwt = (payload, header = { alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' }) => {
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
  return `${h}.${p}.${sig}`;
};

test('Firestore value encode/decode roundtrips cleanly', () => {
  const sample = {
    uid: 'u1',
    count: 5,
    ratio: 0.75,
    active: true,
    empty: null,
    tags: ['a', 'b'],
  };
  for (const [k, v] of Object.entries(sample)) {
    assert.deepEqual(decodeValue(encodeValue(v)), v, `mismatch for ${k}`);
  }
});

test('FCM payload builds channel_id and stringified data per audience', () => {
  assert.equal(defaultChannelForTopic('keys-stock'), 'admin_alerts');
  assert.equal(defaultChannelForTopic('expirations'), 'admin_alerts');
  assert.equal(defaultChannelForTopic('abuse-signals'), 'admin_alerts');
  assert.equal(defaultChannelForTopic('streamz-users'), 'streamz-announcements');

  const userPayload = buildFcmTopicPayload({
    topic: 'streamz-users',
    title: 'New Drop',
    body: 'Watch now',
    data: { screen: 'Detail', tmdbId: '550', mediaType: 'movie' },
  });
  assert.equal(userPayload.message.topic, 'streamz-users');
  assert.equal(userPayload.message.android.notification.channel_id, 'streamz-announcements');
  assert.equal(userPayload.message.data.tmdbId, '550');

  const adminPayload = buildFcmTopicPayload({
    topic: 'keys-stock',
    title: 'Low Stock',
    body: '4 left',
  });
  assert.equal(adminPayload.message.android.notification.channel_id, 'admin_alerts');
});

test('compareSemver & utcDayBounds behave deterministically', () => {
  assert.equal(compareSemver('2.3.14', '2.3.13') > 0, true);
  assert.equal(compareSemver('2.3.13', '2.3.13'), 0);
  assert.equal(compareSemver('2.3.12', '2.3.13') < 0, true);

  const bounds = utcDayBounds(Date.UTC(2026, 11, 13, 14, 30, 0));
  assert.equal(bounds.dayKey, '2026-12-13');
  assert.equal(bounds.startMs, Date.UTC(2026, 11, 13, 0, 0, 0, 0));
  assert.equal(bounds.endMs, Date.UTC(2026, 11, 13, 23, 59, 59, 999));
});

test('timingSafeEqualSecret compares digests without leaking lengths', async () => {
  assert.equal(await timingSafeEqualSecret('abc123', 'abc123'), true);
  assert.equal(await timingSafeEqualSecret('abc123', 'abc124'), false);
  assert.equal(await timingSafeEqualSecret('', 'abc123'), false);
  assert.equal(await timingSafeEqualSecret(undefined, 'abc123'), false);
});

test('verifyFirebaseIdToken accepts valid signed RS256 Firebase tokens and rejects tampered', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const validJwt = signJwt({
    aud: 'streamz-c98b9',
    iss: 'https://securetoken.google.com/streamz-c98b9',
    sub: 'user-123',
    email: 'user@example.com',
    role: 'admin',
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });

  const mockFetch = async () =>
    new Response(JSON.stringify({ keys: [PUBLIC_JWK] }), {
      status: 200,
      headers: { 'cache-control': 'max-age=300' },
    });

  const verified = await verifyFirebaseIdToken(validJwt, 'streamz-c98b9', mockFetch);
  assert.deepEqual(verified, { uid: 'user-123', email: 'user@example.com', role: 'admin' });

  const wrongAud = signJwt({
    aud: 'other-project',
    iss: 'https://securetoken.google.com/streamz-c98b9',
    sub: 'user-123',
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });
  assert.equal(await verifyFirebaseIdToken(wrongAud, 'streamz-c98b9', mockFetch), null);
});

test('runScheduledChecks sends admin alerts and release notifications respecting cooldowns & baseline', async () => {
  const fcmCalls = [];
  let patchedState = null;
  const nowMs = Date.UTC(2026, 11, 13, 15, 0, 0);

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    if (u === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'mock-sa-token', expires_in: 3600 }), { status: 200 });
    }
    if (u.endsWith('/documents/config/notificationState') && (!init.method || init.method === 'GET')) {
      return new Response(
        JSON.stringify({
          fields: {
            lastAnnouncedVersion: { stringValue: '2.3.13' },
            lastKeysStockAlertAt: { integerValue: String(nowMs - 24 * 3600_000) },
          },
        }),
        { status: 200 },
      );
    }
    if (u.endsWith('/documents/releasePolicy/latest')) {
      return new Response(
        JSON.stringify({
          fields: {
            latestVersion: { stringValue: '2.3.14' },
            releaseNotes: { stringValue: '• Push notifications support\n• Stability fixes' },
          },
        }),
        { status: 200 },
      );
    }
    if (u.includes(':runAggregationQuery')) {
      const body = JSON.parse(init.body);
      const coll = body.structuredAggregationQuery.structuredQuery.from[0].collectionId;
      const total = coll === 'subscriptionKeys' ? 4 : 2;
      return new Response(
        JSON.stringify([{ result: { aggregateFields: { total: { integerValue: String(total) } } } }]),
        { status: 200 },
      );
    }
    if (u.includes(':runQuery')) {
      const body = JSON.parse(init.body);
      const coll = body.structuredQuery.from[0].collectionId;
      if (coll === 'adminAudit') {
        return new Response(
          JSON.stringify([
            {
              document: {
                name: 'projects/streamz-c98b9/databases/(default)/documents/adminAudit/a1',
                fields: { action: { stringValue: 'installation.refused' }, timestamp: { integerValue: String(nowMs - 60_000) } },
              },
            },
          ]),
          { status: 200 },
        );
      }
      if (coll === 'users') {
        const filters = JSON.stringify(body.structuredQuery.where);
        if (filters.includes('expiresAt')) {
          return new Response(
            JSON.stringify([
              {
                document: {
                  name: 'projects/streamz-c98b9/databases/(default)/documents/users/user123',
                  fields: { expiresAt: { integerValue: String(nowMs + 3600_000) } },
                },
              },
            ]),
            { status: 200 },
          );
        }
      }
      return new Response(JSON.stringify([{}]), { status: 200 });
    }
    if (u.startsWith('https://api.themoviedb.org/3/movie/now_playing')) {
      return new Response(
        JSON.stringify({
          results: [{ id: 901, title: 'Midnight Horizon', overview: 'Action thriller now streaming.' }],
        }),
        { status: 200 },
      );
    }
    if (u.endsWith('/messages:send')) {
      const payload = JSON.parse(init.body);
      fcmCalls.push(payload.message);
      return new Response(JSON.stringify({ name: `msg-${fcmCalls.length}` }), { status: 200 });
    }
    if (u.includes('/documents/config/notificationState') && init.method === 'PATCH') {
      patchedState = JSON.parse(init.body);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${init.method || 'GET'} ${u}`);
  };

  const res = await runScheduledChecks(
    { ...baseEnv, TMDB_API_KEY: 'tmdb-test-key' },
    { nowMs, fetchFn: mockFetch },
  );
  assert.equal(res.metrics.unusedKeys, 4);
  assert.equal(res.metrics.expiringToday, 2);
  assert.equal(res.metrics.abuseRefusals, 1);
  assert.equal(res.metrics.userExpiryAlerts, 1);
  assert.equal(res.metrics.latestReleaseVersion, '2.3.14');

  const topics = fcmCalls.map((m) => m.topic).sort();
  assert.deepEqual(topics, [
    'abuse-signals',
    'expirations',
    'keys-stock',
    'streamz-users',
    'streamz-users',
    'user-user123',
  ]);
  assert.ok(patchedState.fields.lastAnnouncedVersion.stringValue === '2.3.14');
  assert.equal(patchedState.fields.lastAnnouncedMovieId.integerValue, '901');
});

test('Worker HTTP endpoints enforce auth and serve health & console', async () => {
  const healthRes = await worker.fetch(new Request('https://example.workers.dev/health'), baseEnv);
  assert.equal(healthRes.status, 200);
  assert.equal((await healthRes.json()).ok, true);

  const consoleRes = await worker.fetch(new Request('https://example.workers.dev/'), baseEnv);
  assert.equal(consoleRes.status, 200);
  assert.match(await consoleRes.text(), /StreamZ Notifications/);

  const unauthBroadcast = await worker.fetch(
    new Request('https://example.workers.dev/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'streamz-users', title: 'Hi', body: 'World' }),
    }),
    baseEnv,
  );
  assert.equal(unauthBroadcast.status, 401);

  const unauthReg = await worker.fetch(
    new Request('https://example.workers.dev/devices/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'x'.repeat(40) }),
    }),
    baseEnv,
  );
  assert.equal(unauthReg.status, 401);
});

test('VIP key generator mints unambiguous VIP keys and hashes deterministically', async () => {
  const patches = [];
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    if (u === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'mock-sa', expires_in: 3600 }), { status: 200 });
    }
    if (init.method === 'PATCH') {
      patches.push({ url: u, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    throw new Error(`Unexpected fetch ${u}`);
  };

  const body = generateCanonicalVipBody();
  assert.match(body, /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);

  const minted = await generateVipKeys(
    baseEnv,
    { count: 2, durationDays: 45, batchLabel: 'vip-test', actor: 'admin@test' },
    mockFetch,
  );
  assert.equal(minted.keys.length, 2);
  for (const key of minted.keys) {
    assert.match(key, /^VIP-[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
    const expectedHash = await sha256Hex(key.replace(/^VIP-/, ''));
    assert.ok(patches.some((p) => p.url.includes(`/vipKeys/${expectedHash}?`)));
  }

  await assert.rejects(
    updateVipCatalogConfig(baseEnv, { enabled: true, playlistUrl: 'http://insecure.test/a.m3u' }, mockFetch),
    /https:\/\//,
  );
  const savedCatalog = await updateVipCatalogConfig(
    baseEnv,
    { enabled: true, playlistUrl: 'https://cdn.example.com/vip.m3u', title: 'VIP' },
    mockFetch,
  );
  assert.equal(savedCatalog.enabled, true);
});
