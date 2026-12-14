import { sendFcmTopicNotification } from './fcm.js';
import {
  getFirestoreDoc,
  patchFirestoreDoc,
  runFirestoreCountQuery,
  runFirestoreQuery,
} from './firestoreRest.js';
import { FREE_KEY_BATCH_ID } from './freeKey.js';
import { getGoogleAccessToken } from './googleAuth.js';
import type { CheckRunResult, Env, NotificationStateDoc, NotificationTopic } from './types.js';

const DAY_MS = 86_400_000;

export const compareSemver = (a: string, b: string): number => {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

export const utcDayBounds = (nowMs: number): { dayKey: string; startMs: number; endMs: number } => {
  const d = new Date(nowMs);
  const startMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0);
  const endMs = startMs + DAY_MS - 1;
  const dayKey = d.toISOString().slice(0, 10);
  return { dayKey, startMs, endMs };
};

export interface CheckExecutionOptions {
  nowMs?: number;
  force?: boolean;
  dryRun?: boolean;
  announceCurrentRelease?: boolean;
  fetchFn?: typeof fetch;
}

export async function runScheduledChecks(
  env: Env,
  options: CheckExecutionOptions = {},
): Promise<CheckRunResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const nowMs = options.nowMs ?? Date.now();
  const force = Boolean(options.force);
  const dryRun = Boolean(options.dryRun);
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const projectId = env.FIREBASE_PROJECT_ID;

  const [stateRaw, releaseRaw] = await Promise.all([
    getFirestoreDoc(projectId, accessToken, 'config/notificationState', fetchFn),
    getFirestoreDoc(projectId, accessToken, 'releasePolicy/latest', fetchFn),
  ]);
  const state = (stateRaw ?? {}) as NotificationStateDoc;

  const { dayKey, startMs, endMs } = utcDayBounds(nowMs);
  const sinceAbuseMs =
    typeof state.lastAbuseCheckAt === 'number' && state.lastAbuseCheckAt > 0
      ? Math.max(state.lastAbuseCheckAt, nowMs - 24 * 3_600_000)
      : nowMs - 60 * 60_000;

  const [totalUnusedKeys, freeKeyRows, expiringToday, refusedAudits, recentRotations, soonExpiringUsers, vipExpiringUsers] =
    await Promise.all([
    runFirestoreCountQuery(
      projectId,
      accessToken,
      {
        from: [{ collectionId: 'subscriptionKeys' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'status' },
            op: 'EQUAL',
            value: { stringValue: 'UNUSED' },
          },
        },
      },
      fetchFn,
    ),
    runFirestoreQuery(
      projectId,
      accessToken,
      {
        from: [{ collectionId: 'subscriptionKeys' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'batchId' },
            op: 'EQUAL',
            value: { stringValue: FREE_KEY_BATCH_ID },
          },
        },
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 200,
      },
      fetchFn,
    ).catch(() => []),
    runFirestoreCountQuery(
      projectId,
      accessToken,
      {
        from: [{ collectionId: 'users' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'expiresAt' },
                  op: 'GREATER_THAN_OR_EQUAL',
                  value: { integerValue: String(startMs) },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'expiresAt' },
                  op: 'LESS_THAN_OR_EQUAL',
                  value: { integerValue: String(endMs) },
                },
              },
            ],
          },
        },
      },
      fetchFn,
    ),
    runFirestoreQuery(
      projectId,
      accessToken,
      {
        from: [{ collectionId: 'adminAudit' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'action' },
                  op: 'EQUAL',
                  value: { stringValue: 'installation.refused' },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'timestamp' },
                  op: 'GREATER_THAN',
                  value: { integerValue: String(sinceAbuseMs) },
                },
              },
            ],
          },
        },
        orderBy: [{ field: { fieldPath: 'timestamp' }, direction: 'DESCENDING' }],
        limit: 25,
      },
      fetchFn,
    ),
    runFirestoreQuery(
      projectId,
      accessToken,
      {
        from: [{ collectionId: 'devices' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'rotatedAt' },
            op: 'GREATER_THAN',
            value: { integerValue: String(sinceAbuseMs) },
          },
        },
        orderBy: [{ field: { fieldPath: 'rotatedAt' }, direction: 'DESCENDING' }],
        limit: 50,
      },
      fetchFn,
    ),
    runFirestoreQuery(
      projectId,
      accessToken,
      {
        from: [{ collectionId: 'users' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'expiresAt' },
                  op: 'GREATER_THAN',
                  value: { integerValue: String(nowMs - DAY_MS) },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'expiresAt' },
                  op: 'LESS_THAN_OR_EQUAL',
                  value: { integerValue: String(nowMs + 3 * DAY_MS) },
                },
              },
            ],
          },
        },
        limit: 60,
      },
      fetchFn,
    ),
    runFirestoreQuery(
      projectId,
      accessToken,
      {
        from: [{ collectionId: 'users' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'vipExpiresAt' },
                  op: 'GREATER_THAN',
                  value: { integerValue: String(nowMs) },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'vipExpiresAt' },
                  op: 'LESS_THAN_OR_EQUAL',
                  value: { integerValue: String(nowMs + 3 * DAY_MS) },
                },
              },
            ],
          },
        },
        limit: 40,
      },
      fetchFn,
    ),
  ]);

  const freeUnusedKeys = freeKeyRows.filter(
    (row) => String(row.data.status ?? '').toUpperCase() === 'UNUSED',
  ).length;
  const unusedKeys = Math.max(0, totalUnusedKeys - freeUnusedKeys);

  const rotationCountsByUid = new Map<string, number>();
  for (const row of recentRotations) {
    const uid = typeof row.data.uid === 'string' ? row.data.uid : '';
    if (!uid) continue;
    rotationCountsByUid.set(uid, (rotationCountsByUid.get(uid) ?? 0) + 1);
  }
  const abuseRotationThreshold = Math.max(1, Number(env.ABUSE_ROTATION_THRESHOLD ?? 2) || 2);
  const suspiciousUids = [...rotationCountsByUid.entries()].filter(
    ([, count]) => count >= abuseRotationThreshold,
  );

  const stockThreshold = Math.max(1, Number(env.KEYS_STOCK_THRESHOLD ?? 10) || 10);
  const stockCooldownMs =
    Math.max(1, Number(env.KEYS_STOCK_COOLDOWN_HOURS ?? 12) || 12) * 3_600_000;

  const sent: CheckRunResult['sent'] = [];
  const nextState: Partial<NotificationStateDoc> = {
    lastCronRunAt: nowMs,
    lastAbuseCheckAt: nowMs,
    lastKeysStockCount: unusedKeys,
  };

  const dispatch = async (
    topic: NotificationTopic,
    title: string,
    body: string,
    data: Record<string, string>,
    tag: string,
  ): Promise<boolean> => {
    const res = await sendFcmTopicNotification({
      projectId,
      accessToken,
      topic,
      title,
      body,
      data,
      tag,
      dryRun,
      fetchFn,
    });
    sent.push({ topic, title, body, messageId: res.name });
    return true;
  };

  // 1. Key stock alert (`keys-stock`)
  if (unusedKeys < stockThreshold) {
    const droppedToZero =
      unusedKeys === 0 &&
      typeof state.lastKeysStockCount === 'number' &&
      state.lastKeysStockCount > 0;
    const cooldownElapsed =
      nowMs - Number(state.lastKeysStockAlertAt ?? 0) >= stockCooldownMs;

    if (force || droppedToZero || cooldownElapsed) {
      const title = unusedKeys === 0 ? 'Out of unused keys!' : 'Key stock running low';
      const body =
        unusedKeys === 0
          ? '0 unused keys left — generate a new batch immediately.'
          : `${unusedKeys} unused key${unusedKeys === 1 ? '' : 's'} left — generate a new batch soon.`;
      await dispatch(
        'keys-stock',
        title,
        body,
        { type: 'keys-stock', unusedKeys: String(unusedKeys) },
        'streamz-admin-keys-stock',
      );
      nextState.lastKeysStockAlertAt = nowMs;
    } else {
      sent.push({
        topic: 'keys-stock',
        title: 'Key stock running low',
        body: `${unusedKeys} unused keys remaining`,
        skippedReason: 'cooldown-active',
      });
    }
  }

  // 2. Daily expirations digest (`expirations`)
  if (expiringToday > 0) {
    if (force || state.lastExpirationsDay !== dayKey) {
      const title = `${expiringToday} subscription${expiringToday === 1 ? '' : 's'} expire today`;
      const body = 'Open Expiring Soon in StreamZ Admin to review or extend.';
      await dispatch(
        'expirations',
        title,
        body,
        { type: 'expirations', count: String(expiringToday), day: dayKey },
        `streamz-admin-expirations-${dayKey}`,
      );
      nextState.lastExpirationsDay = dayKey;
    } else {
      sent.push({
        topic: 'expirations',
        title: `${expiringToday} subscriptions expire today`,
        body: 'Daily digest already sent',
        skippedReason: 'already-sent-today',
      });
    }
  }

  // 3. Abuse signals (`abuse-signals`)
  if (refusedAudits.length > 0 || suspiciousUids.length > 0) {
    const parts: string[] = [];
    if (refusedAudits.length > 0) {
      parts.push(`${refusedAudits.length} installation ceiling refusal${refusedAudits.length === 1 ? '' : 's'}`);
    }
    if (suspiciousUids.length > 0) {
      parts.push(`${suspiciousUids.length} account${suspiciousUids.length === 1 ? '' : 's'} with repeated device rotations`);
    }
    const title = 'Abuse signals detected';
    const body = parts.join(' & ') + ' — review Devices & Audit in StreamZ Admin.';
    await dispatch(
      'abuse-signals',
      title,
      body,
      {
        type: 'abuse-signals',
        refusals: String(refusedAudits.length),
        suspiciousUids: String(suspiciousUids.length),
      },
      'streamz-admin-abuse',
    );
    nextState.lastAbuseAlertAt = nowMs;
  }

  // 4. StreamZ users new release broadcast (`streamz-users`)
  const latestVersion =
    typeof releaseRaw?.latestVersion === 'string' && releaseRaw.latestVersion.trim()
      ? releaseRaw.latestVersion.trim()
      : null;

  if (latestVersion && env.ENABLE_RELEASE_BROADCAST !== 'false') {
    const baseline =
      typeof state.lastAnnouncedVersion === 'string' ? state.lastAnnouncedVersion : null;

    if (!baseline && !options.announceCurrentRelease) {
      // Seed baseline without retroactively pushing an already-live release.
      nextState.lastAnnouncedVersion = latestVersion;
    } else if (
      (baseline && compareSemver(latestVersion, baseline) > 0) ||
      options.announceCurrentRelease
    ) {
      const notes =
        typeof releaseRaw?.releaseNotes === 'string' && releaseRaw.releaseNotes.trim()
          ? releaseRaw.releaseNotes.trim().split('\n')[0].replace(/^[•*-]\s*/, '')
          : 'Tap to install the latest StreamZ release.';
      const title = `StreamZ v${latestVersion} is available`;
      await dispatch(
        'streamz-users',
        title,
        notes,
        { type: 'release', screen: 'Update', version: latestVersion },
        `streamz-release-${latestVersion}`,
      );
      nextState.lastAnnouncedVersion = latestVersion;
    }
  }

  // 5. Automatic per-user subscription & VIP expiration reminders (`user-${uid}`)
  const notifiedMap: Record<string, string> = {};
  if (state.userExpiryNotified && typeof state.userExpiryNotified === 'object') {
    for (const [k, v] of Object.entries(state.userExpiryNotified)) {
      if (typeof v === 'string' && v.startsWith(dayKey)) {
        notifiedMap[k] = v;
      }
    }
  }
  let userExpiryAlerts = 0;

  for (const row of soonExpiringUsers) {
    const uid = row.id;
    const expiresAt = typeof row.data.expiresAt === 'number' ? row.data.expiresAt : null;
    if (!uid || expiresAt === null || !/^[A-Za-z0-9_.-]+$/.test(uid)) continue;
    const isExpired = expiresAt <= nowMs;
    const marker = `${dayKey}:${isExpired ? 'expired' : 'soon'}`;
    if (!force && notifiedMap[uid] === marker) continue;

    const daysLeft = Math.max(0, Math.ceil((expiresAt - nowMs) / DAY_MS));
    const title = isExpired
      ? 'StreamZ subscription expired'
      : 'StreamZ subscription expiring soon';
    const body = isExpired
      ? 'Your access key has expired. Enter a new key to continue watching.'
      : daysLeft <= 1
        ? 'Your StreamZ access expires within 24 hours. Renew to keep watching.'
        : `Your StreamZ access expires in ${daysLeft} days. Renew to avoid interruption.`;

    try {
      await dispatch(
        `user-${uid}`,
        title,
        body,
        { type: 'expiry', screen: isExpired ? 'Home' : 'Settings' },
        `streamz-expiry-${uid}-${dayKey}`,
      );
      notifiedMap[uid] = marker;
      userExpiryAlerts += 1;
    } catch {
      /* topic may have zero subscribers if user disabled notifications */
    }
  }

  for (const row of vipExpiringUsers) {
    const uid = row.id;
    if (!uid || !/^[A-Za-z0-9_.-]+$/.test(uid)) continue;
    const vipKey = `${uid}:vip`;
    const marker = `${dayKey}:vip-soon`;
    if (!force && notifiedMap[vipKey] === marker) continue;
    try {
      await dispatch(
        `user-${uid}`,
        'VIP pass expiring soon',
        'Your VIP access expires within 3 days.',
        { type: 'vip-expiry', screen: 'Settings' },
        `streamz-vip-expiry-${uid}-${dayKey}`,
      );
      notifiedMap[vipKey] = marker;
      userExpiryAlerts += 1;
    } catch {
      /* ignore */
    }
  }
  nextState.userExpiryNotified = notifiedMap;

  // 6. Automatic daily new movie drop (`streamz-users` when TMDB_API_KEY is configured)
  if (
    env.TMDB_API_KEY &&
    env.ENABLE_NEW_MOVIE_BROADCAST !== 'false' &&
    (force || state.lastMovieDay !== dayKey)
  ) {
    try {
      const tmdbRes = await fetchFn(
        `https://api.themoviedb.org/3/movie/now_playing?api_key=${encodeURIComponent(env.TMDB_API_KEY)}&page=1`,
      );
      if (tmdbRes.ok) {
        const tmdbJson = (await tmdbRes.json()) as {
          results?: Array<{ id?: number; title?: string; overview?: string }>;
        };
        const candidate = (tmdbJson.results ?? []).find(
          (m) =>
            typeof m.id === 'number' &&
            typeof m.title === 'string' &&
            m.title.trim().length > 0 &&
            m.id !== state.lastAnnouncedMovieId,
        );
        if (candidate?.id && candidate.title) {
          const snippet =
            typeof candidate.overview === 'string' && candidate.overview.trim()
              ? candidate.overview.trim().slice(0, 120)
              : 'Now streaming on StreamZ — tap to watch.';
          await dispatch(
            'streamz-users',
            `New Movie: ${candidate.title}`,
            snippet,
            { type: 'movie', screen: 'Detail', tmdbId: String(candidate.id), mediaType: 'movie' },
            `streamz-movie-${candidate.id}`,
          );
          nextState.lastMovieDay = dayKey;
          nextState.lastAnnouncedMovieId = candidate.id;
        }
      }
    } catch {
      /* TMDB transient errors must not fail the rest of the cron run */
    }
  }

  if (!dryRun) {
    await patchFirestoreDoc(
      projectId,
      accessToken,
      'config/notificationState',
      nextState as Record<string, unknown>,
      fetchFn,
    );
  }

  return {
    checkedAt: nowMs,
    dryRun,
    metrics: {
      unusedKeys,
      freeUnusedKeys,
      expiringToday,
      abuseRefusals: refusedAudits.length,
      suspiciousRotationUids: suspiciousUids.length,
      userExpiryAlerts,
      latestReleaseVersion: latestVersion,
    },
    sent,
  };
}
