import {
  deleteFirestoreDoc,
  getFirestoreDoc,
  getFirestoreDocWithMeta,
  patchFirestoreDoc,
  patchFirestoreDocPrecondition,
  runFirestoreQuery,
} from './firestoreRest.js';
import {
  getGoogleAccessToken,
  getIdentityToolkitAccessToken,
  toBase64Url,
  type VerifiedFirebaseToken,
} from './googleAuth.js';
import { sha256Hex } from './vipAdmin.js';
import type { Env } from './types.js';

export const EMAIL_CONFIG_DOC_PATH = 'notificationState/emailConfig';
const DELETION_COLLECTION = 'accountDeletionRequests';
const TOKEN_TTL_MS = 30 * 60_000;
const REQUEST_COOLDOWN_MS = 60_000;

interface StoredEmailConfig {
  brevoApiKey?: string;
  resendApiKey?: string;
  fromEmail?: string;
  fromName?: string;
  updatedAt?: number;
}

export interface DeletionRequestDoc {
  tokenHash: string;
  uid: string;
  email: string;
  reason?: string;
  keepDownloads?: boolean;
  status: 'pending' | 'processing' | 'completed' | 'cancelled';
  createdAt: number;
  expiresAt: number;
  completedAt?: number | null;
}

const uidBuckets = new Map<string, number>();
let cachedBrevoSender: { email: string; name?: string; expiresAt: number } | null = null;

export function resetAccountDeletionStateForTest(): void {
  uidBuckets.clear();
  cachedBrevoSender = null;
}

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c),
  );

const randomDeletionToken = (): string => {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
};

async function resolveBrevoSender(
  apiKey: string,
  fallbackName: string,
  fetchFn: typeof fetch,
): Promise<{ email: string; name: string }> {
  const now = Date.now();
  if (cachedBrevoSender && cachedBrevoSender.expiresAt > now) {
    return {
      email: cachedBrevoSender.email,
      name: cachedBrevoSender.name || fallbackName,
    };
  }
  try {
    const sendersRes = await fetchFn('https://api.brevo.com/v3/senders', {
      headers: { 'api-key': apiKey, Accept: 'application/json' },
    });
    if (sendersRes.ok) {
      const data = (await sendersRes.json()) as {
        senders?: Array<{ email?: string; name?: string; active?: boolean }>;
      };
      const list = Array.isArray(data.senders) ? data.senders : [];
      const active =
        list.find((s) => s.active !== false && typeof s.email === 'string' && s.email.includes('@')) ??
        list.find((s) => typeof s.email === 'string' && s.email.includes('@'));
      if (active?.email) {
        const name = active.name?.trim() || fallbackName;
        cachedBrevoSender = { email: active.email.trim(), name, expiresAt: now + 3_600_000 };
        return { email: active.email.trim(), name };
      }
    }
  } catch {
    // Fall through to /v3/account lookup
  }

  try {
    const acctRes = await fetchFn('https://api.brevo.com/v3/account', {
      headers: { 'api-key': apiKey, Accept: 'application/json' },
    });
    if (acctRes.ok) {
      const acct = (await acctRes.json()) as { email?: string };
      if (typeof acct.email === 'string' && acct.email.includes('@')) {
        const email = acct.email.trim();
        cachedBrevoSender = { email, name: fallbackName, expiresAt: now + 3_600_000 };
        return { email, name: fallbackName };
      }
    }
  } catch {
    // Fall back below
  }

  return { email: 'noreply@streamz.app', name: fallbackName };
}

async function readEmailProviderConfig(
  env: Env,
  accessToken: string,
  fetchFn: typeof fetch,
): Promise<{
  provider: 'brevo' | 'resend' | null;
  apiKey: string;
  fromEmail: string;
  fromName: string;
}> {
  const envBrevo = env.BREVO_API_KEY?.trim() ?? '';
  const envResend = env.RESEND_API_KEY?.trim() ?? '';
  let stored: StoredEmailConfig | null = null;
  if (!envBrevo && !envResend) {
    stored = (await getFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      EMAIL_CONFIG_DOC_PATH,
      fetchFn,
    ).catch(() => null)) as StoredEmailConfig | null;
  }

  const brevoKey = envBrevo || stored?.brevoApiKey?.trim() || '';
  const resendKey = envResend || stored?.resendApiKey?.trim() || '';
  const fromName =
    env.EMAIL_FROM_NAME?.trim() || stored?.fromName?.trim() || 'StreamZ Security';

  if (brevoKey) {
    const explicitFrom = env.EMAIL_FROM?.trim() || stored?.fromEmail?.trim() || '';
    const resolved = explicitFrom
      ? { email: explicitFrom, name: fromName }
      : await resolveBrevoSender(brevoKey, fromName, fetchFn);
    return {
      provider: 'brevo',
      apiKey: brevoKey,
      fromEmail: resolved.email,
      fromName: resolved.name,
    };
  }
  if (resendKey) {
    return {
      provider: 'resend',
      apiKey: resendKey,
      fromEmail:
        env.EMAIL_FROM?.trim() ||
        stored?.fromEmail?.trim() ||
        'StreamZ <onboarding@resend.dev>',
      fromName,
    };
  }
  return { provider: null, apiKey: '', fromEmail: '', fromName };
}

function buildDeletionEmailContent(params: {
  email: string;
  confirmUrl: string;
  keepDownloads: boolean;
}): { subject: string; html: string; text: string } {
  const safeEmail = escapeHtml(params.email);
  const safeUrl = escapeHtml(params.confirmUrl);
  const subject = 'Confirm permanent deletion of your StreamZ account';

  const text = [
    `We received a request to permanently delete the StreamZ account for ${params.email}.`,
    '',
    'This will permanently remove:',
    '- Your Google Sign-In link & StreamZ user profile',
    '- Your subscription access & device registrations',
    '- Your cloud watch stats & Watch Party identity',
    params.keepDownloads
      ? '- Note: You chose to keep offline downloaded files on your device.'
      : '- Your local app history, saved lists, and offline downloads',
    '',
    'To confirm permanent deletion, open this link within 30 minutes:',
    params.confirmUrl,
    '',
    "If you didn't ask to delete your account, ignore this email or cancel the request inside StreamZ Settings.",
  ].join('\n');

  const html = `<!doctype html>
<html>
<body style="margin:0;padding:24px;background:#08080b;color:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:540px;margin:0 auto;background:#121218;border:1px solid rgba(255,255,255,0.1);border-radius:18px;padding:28px;">
    <div style="font-size:20px;font-weight:700;letter-spacing:-0.4px;margin-bottom:6px;">
      Stream<span style="color:#E50914;">Z</span>
    </div>
    <h1 style="margin:8px 0 12px;font-size:20px;color:#ffffff;">Confirm Account Deletion</h1>
    <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#c7c7d1;">
      We received a request to permanently delete the StreamZ account associated with
      <strong style="color:#ffffff;">${safeEmail}</strong>.
    </p>
    <div style="background:#191922;border:1px solid rgba(229,9,20,0.28);border-radius:12px;padding:14px 16px;margin:16px 0;">
      <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:#ff6b6b;margin-bottom:8px;">
        What will be erased permanently
      </div>
      <ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.65;color:#d6d6e0;">
        <li>StreamZ account profile and Firebase authentication access</li>
        <li>Linked subscription keys and registered device sessions</li>
        <li>Cloud watch statistics and Watch Party profile</li>
        <li>${
          params.keepDownloads
            ? 'App lists and history (offline video files on device kept as requested)'
            : 'All local history, saved lists, and offline downloads on device'
        }</li>
      </ul>
    </div>
    <p style="margin:18px 0;text-align:center;">
      <a href="${safeUrl}" style="display:inline-block;background:#E50914;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:13px 24px;border-radius:10px;">
        Confirm Account Deletion
      </a>
    </p>
    <p style="margin:0 0 10px;font-size:12px;line-height:1.6;color:#9a9aa6;">
      This confirmation link expires in <strong>30 minutes</strong>. If the button doesn't open, copy and paste this link:
      <br />
      <span style="word-break:break-all;color:#c7c7d1;">${safeUrl}</span>
    </p>
    <p style="margin:16px 0 0;padding-top:14px;border-top:1px solid rgba(255,255,255,0.08);font-size:12px;color:#8c8c98;">
      Didn't request this? No changes have been made yet — you can safely ignore this email or cancel the request inside StreamZ Settings.
    </p>
  </div>
</body>
</html>`;

  return { subject, html, text };
}

async function sendConfirmationEmail(
  config: {
    provider: 'brevo' | 'resend';
    apiKey: string;
    fromEmail: string;
    fromName: string;
  },
  toEmail: string,
  content: { subject: string; html: string; text: string },
  fetchFn: typeof fetch,
): Promise<void> {
  if (config.provider === 'brevo') {
    const res = await fetchFn('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': config.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { name: config.fromName, email: config.fromEmail },
        to: [{ email: toEmail }],
        subject: content.subject,
        htmlContent: content.html,
        textContent: content.text,
      }),
    });
    if (!res.ok) {
      throw new Error(`Brevo email failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    }
    return;
  }

  const fromHeader = config.fromEmail.includes('<')
    ? config.fromEmail
    : `${config.fromName} <${config.fromEmail}>`;
  const res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: fromHeader,
      to: [toEmail],
      subject: content.subject,
      html: content.html,
      text: content.text,
    }),
  });
  if (!res.ok) {
    throw new Error(`Resend email failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
}

export async function requestAccountDeletion(
  request: Request,
  env: Env,
  caller: VerifiedFirebaseToken,
  body: { reason?: unknown; keepDownloads?: unknown },
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const email = caller.email?.trim() ?? '';
  if (!email) {
    return {
      status: 400,
      body: {
        error: 'This account has no verified email address to send confirmation to.',
        code: 'MISSING_EMAIL',
      },
    };
  }

  const nowMs = Date.now();
  const lastAt = uidBuckets.get(caller.uid) ?? 0;
  if (nowMs - lastAt < REQUEST_COOLDOWN_MS) {
    const retryAfterSec = Math.ceil((REQUEST_COOLDOWN_MS - (nowMs - lastAt)) / 1000);
    return {
      status: 429,
      body: {
        error: `Please wait ${retryAfterSec}s before requesting another confirmation email.`,
        code: 'COOLDOWN',
        retryAfterSec,
      },
    };
  }

  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const emailConfig = await readEmailProviderConfig(env, accessToken, fetchFn);
  if (!emailConfig.provider) {
    return {
      status: 503,
      body: {
        error:
          'Confirmation email service is not configured on the server yet. Ask the administrator to set BREVO_API_KEY or RESEND_API_KEY.',
        code: 'EMAIL_NOT_CONFIGURED',
      },
    };
  }

  // Cancel any older pending requests for the same UID so only the latest link is active.
  const existing = await runFirestoreQuery(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    {
      from: [{ collectionId: DELETION_COLLECTION }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            {
              fieldFilter: {
                field: { fieldPath: 'uid' },
                op: 'EQUAL',
                value: { stringValue: caller.uid },
              },
            },
            {
              fieldFilter: {
                field: { fieldPath: 'status' },
                op: 'EQUAL',
                value: { stringValue: 'pending' },
              },
            },
          ],
        },
      },
    },
    fetchFn,
  ).catch(() => []);

  await Promise.all(
    existing.map((doc) =>
      patchFirestoreDoc(
        env.FIREBASE_PROJECT_ID,
        accessToken,
        `${DELETION_COLLECTION}/${doc.id}`,
        { status: 'cancelled' },
        fetchFn,
      ).catch(() => {}),
    ),
  );

  const rawToken = randomDeletionToken();
  const tokenHash = await sha256Hex(rawToken);
  const origin = new URL(request.url).origin;
  const confirmUrl = `${origin}/account/delete/confirm?token=${encodeURIComponent(rawToken)}`;
  const expiresAt = nowMs + TOKEN_TTL_MS;
  const reason =
    typeof body.reason === 'string' ? body.reason.trim().slice(0, 120) : '';
  const keepDownloads = body.keepDownloads === true;

  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `${DELETION_COLLECTION}/${tokenHash}`,
    {
      tokenHash,
      uid: caller.uid,
      email,
      reason,
      keepDownloads,
      status: 'pending',
      createdAt: nowMs,
      expiresAt,
      completedAt: null,
    },
    fetchFn,
  );

  const mailContent = buildDeletionEmailContent({
    email,
    confirmUrl,
    keepDownloads,
  });

  try {
    await sendConfirmationEmail(
      {
        provider: emailConfig.provider,
        apiKey: emailConfig.apiKey,
        fromEmail: emailConfig.fromEmail,
        fromName: emailConfig.fromName,
      },
      email,
      mailContent,
      fetchFn,
    );
  } catch (err) {
    // Clean up unsent token so user can retry immediately.
    await patchFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      `${DELETION_COLLECTION}/${tokenHash}`,
      { status: 'cancelled' },
      fetchFn,
    ).catch(() => {});
    throw err;
  }

  uidBuckets.set(caller.uid, nowMs);

  return {
    status: 200,
    body: {
      ok: true,
      status: 'pending',
      email,
      expiresAt,
      provider: emailConfig.provider,
    },
  };
}

export async function getAccountDeletionStatus(
  env: Env,
  caller: VerifiedFirebaseToken,
  fetchFn: typeof fetch = fetch,
): Promise<{ status: string; email?: string; expiresAt?: number }> {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const docs = await runFirestoreQuery(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    {
      from: [{ collectionId: DELETION_COLLECTION }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'uid' },
          op: 'EQUAL',
          value: { stringValue: caller.uid },
        },
      },
    },
    fetchFn,
  );

  const sorted = docs
    .map((d) => d.data as unknown as DeletionRequestDoc)
    .sort((a, b) => Number(b.createdAt ?? 0) - Number(a.createdAt ?? 0));

  const latest = sorted[0];
  if (!latest) return { status: 'none' };
  if (latest.status === 'pending' && Number(latest.expiresAt ?? 0) < Date.now()) {
    return { status: 'expired', email: latest.email, expiresAt: latest.expiresAt };
  }
  return {
    status: latest.status,
    email: latest.email,
    expiresAt: latest.expiresAt,
  };
}

export async function cancelAccountDeletion(
  env: Env,
  caller: VerifiedFirebaseToken,
  fetchFn: typeof fetch = fetch,
): Promise<{ cancelledCount: number }> {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const pending = await runFirestoreQuery(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    {
      from: [{ collectionId: DELETION_COLLECTION }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            {
              fieldFilter: {
                field: { fieldPath: 'uid' },
                op: 'EQUAL',
                value: { stringValue: caller.uid },
              },
            },
            {
              fieldFilter: {
                field: { fieldPath: 'status' },
                op: 'EQUAL',
                value: { stringValue: 'pending' },
              },
            },
          ],
        },
      },
    },
    fetchFn,
  );

  await Promise.all(
    pending.map((doc) =>
      patchFirestoreDoc(
        env.FIREBASE_PROJECT_ID,
        accessToken,
        `${DELETION_COLLECTION}/${doc.id}`,
        { status: 'cancelled' },
        fetchFn,
      ),
    ),
  );
  return { cancelledCount: pending.length };
}

export function renderDeletionHtmlPage(opts: {
  title: string;
  heading: string;
  message: string;
  actionToken?: string;
  email?: string;
  done?: boolean;
}): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(opts.title)}</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#050507;color:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}
    .card{width:100%;max-width:440px;background:#111116;border:1px solid rgba(255,255,255,0.1);border-radius:20px;padding:28px;box-sizing:border-box;}
    .brand{font-size:20px;font-weight:700;letter-spacing:-0.4px;margin-bottom:8px;}
    .brand span{color:#E50914;}
    h1{margin:6px 0 10px;font-size:22px;color:#fff;}
    p{margin:0 0 18px;font-size:14px;line-height:1.6;color:#c4c4cf;}
    .btn{width:100%;border:0;border-radius:12px;background:#E50914;color:#fff;font-size:15px;font-weight:700;padding:14px 18px;cursor:pointer;}
    .pill{display:inline-block;background:rgba(229,9,20,0.14);border:1px solid rgba(229,9,20,0.4);color:#ff8080;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:600;margin-bottom:14px;}
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">Stream<span>Z</span></div>
    ${opts.done ? '<div class="pill">Deletion Completed</div>' : ''}
    <h1>${escapeHtml(opts.heading)}</h1>
    <p>${escapeHtml(opts.message)}</p>
    ${
      opts.actionToken
        ? `<form method="POST" action="/account/delete/confirm">
             <input type="hidden" name="token" value="${escapeHtml(opts.actionToken)}" />
             <button class="btn" type="submit">Yes, Permanently Delete ${
               opts.email ? escapeHtml(opts.email) : 'My Account'
             }</button>
           </form>`
        : ''
    }
  </div>
</body>
</html>`;
}

export async function handleDeleteConfirmPage(
  url: URL,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; html: string }> {
  const token = (url.searchParams.get('token') ?? '').trim();
  if (!token) {
    return {
      status: 400,
      html: renderDeletionHtmlPage({
        title: 'Invalid Link',
        heading: 'Missing confirmation token',
        message: 'This deletion link is incomplete. Request a new one from StreamZ Settings.',
      }),
    };
  }

  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const tokenHash = await sha256Hex(token);
  const doc = (await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `${DELETION_COLLECTION}/${tokenHash}`,
    fetchFn,
  )) as DeletionRequestDoc | null;

  if (!doc) {
    return {
      status: 404,
      html: renderDeletionHtmlPage({
        title: 'Link Not Found',
        heading: 'Confirmation link invalid',
        message: 'This deletion link could not be found or has already been removed.',
      }),
    };
  }

  if (doc.status === 'completed') {
    return {
      status: 200,
      html: renderDeletionHtmlPage({
        title: 'Account Deleted',
        heading: 'Your account is already deleted',
        message: 'You can return to StreamZ and sign out or close the app.',
        done: true,
      }),
    };
  }

  if (doc.status === 'processing') {
    return {
      status: 409,
      html: renderDeletionHtmlPage({
        title: 'Deletion In Progress',
        heading: 'Deletion already in progress',
        message:
          'Your account deletion is being processed. Wait a moment, then open this link again to check the result.',
      }),
    };
  }

  if (doc.status !== 'pending' || Number(doc.expiresAt ?? 0) < Date.now()) {
    return {
      status: 410,
      html: renderDeletionHtmlPage({
        title: 'Link Expired',
        heading: 'Confirmation link expired',
        message:
          'This deletion confirmation link was cancelled or expired. Open StreamZ Settings to start a new request.',
      }),
    };
  }

  return {
    status: 200,
    html: renderDeletionHtmlPage({
      title: 'Confirm StreamZ Account Deletion',
      heading: 'Confirm Permanent Deletion',
      message: `Press the button below to permanently delete the StreamZ account for ${doc.email} along with associated cloud profile, subscription links, and device records. This cannot be undone.`,
      actionToken: token,
      email: doc.email,
    }),
  };
}

const DELETE_BATCH_SIZE = 25;
const SUBCOLLECTION_PAGE_SIZE = 100;

/** Delete docs in bounded batches; any failure propagates so the request can be retried. */
async function deleteFirestoreDocs(
  projectId: string,
  accessToken: string,
  docPaths: string[],
  fetchFn: typeof fetch,
): Promise<void> {
  for (let i = 0; i < docPaths.length; i += DELETE_BATCH_SIZE) {
    await Promise.all(
      docPaths
        .slice(i, i + DELETE_BATCH_SIZE)
        .map((docPath) => deleteFirestoreDoc(projectId, accessToken, docPath, fetchFn)),
    );
  }
}

async function deleteCollectionDocsForUid(
  projectId: string,
  accessToken: string,
  collectionId: string,
  uid: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const rows = await runFirestoreQuery(
    projectId,
    accessToken,
    {
      from: [{ collectionId }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'uid' },
          op: 'EQUAL',
          value: { stringValue: uid },
        },
      },
    },
    fetchFn,
  );

  await deleteFirestoreDocs(
    projectId,
    accessToken,
    rows.map((r) => `${collectionId}/${encodeURIComponent(r.id)}`),
    fetchFn,
  );
}

/**
 * List every doc id in a (sub)collection via Firestore REST pagination.
 * Ids are collected before any deletion so page tokens stay stable.
 * `showMissing` also surfaces parent docs that were deleted while their
 * subcollections remained, so orphaned children are not skipped.
 */
async function listFirestoreCollectionDocIds(
  projectId: string,
  accessToken: string,
  collectionPath: string,
  fetchFn: typeof fetch,
): Promise<string[]> {
  const ids: string[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken = '';
  do {
    const params = new URLSearchParams({
      pageSize: String(SUBCOLLECTION_PAGE_SIZE),
      showMissing: 'true',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const res = await fetchFn(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
        `/databases/(default)/documents/${collectionPath}?${params.toString()}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!res.ok) {
      throw new Error(
        `Firestore LIST ${collectionPath} failed (${res.status}): ${(await res.text()).slice(0, 250)}`,
      );
    }
    const data = (await res.json()) as {
      documents?: Array<{ name?: string }>;
      nextPageToken?: string;
    };
    for (const doc of data.documents ?? []) {
      const id = typeof doc.name === 'string' ? doc.name.split('/').pop() : '';
      if (id) ids.push(id);
    }
    pageToken = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
    if (pageToken) {
      if (seenPageTokens.has(pageToken)) {
        throw new Error(`Firestore LIST ${collectionPath} returned a repeated page token`);
      }
      seenPageTokens.add(pageToken);
    }
  } while (pageToken);
  return ids;
}

/**
 * Delete users/{uid}/aiConversations/{convId}/messages/* and then each
 * conversation doc. Scoped strictly under this uid's document; conversation
 * docs carry no uid field, so a collection-group query would be unsafe here.
 */
async function deleteUserAiConversations(
  projectId: string,
  accessToken: string,
  uid: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const conversationsPath = `users/${encodeURIComponent(uid)}/aiConversations`;
  const conversationIds = await listFirestoreCollectionDocIds(
    projectId,
    accessToken,
    conversationsPath,
    fetchFn,
  );
  for (const conversationId of conversationIds) {
    const conversationPath = `${conversationsPath}/${encodeURIComponent(conversationId)}`;
    const messageIds = await listFirestoreCollectionDocIds(
      projectId,
      accessToken,
      `${conversationPath}/messages`,
      fetchFn,
    );
    await deleteFirestoreDocs(
      projectId,
      accessToken,
      messageIds.map((id) => `${conversationPath}/messages/${encodeURIComponent(id)}`),
      fetchFn,
    );
    await deleteFirestoreDoc(projectId, accessToken, conversationPath, fetchFn);
  }
}

async function deleteFirebaseAuthAccount(
  projectId: string,
  identityToken: string,
  uid: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const res = await fetchFn(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:delete`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${identityToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ localId: uid }),
    },
  );
  if (res.ok) return;
  const text = await res.text();
  if (/USER_NOT_FOUND/i.test(text)) return;
  throw new Error(`Identity Toolkit accounts:delete failed (${res.status}): ${text.slice(0, 200)}`);
}

export async function handleDeleteConfirmExecute(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; html: string }> {
  let token = '';
  const ct = request.headers.get('content-type') ?? '';
  if (ct.includes('application/x-www-form-urlencoded')) {
    const form = await request.formData().catch(() => null);
    const val = form?.get('token');
    if (typeof val === 'string') token = val.trim();
  } else if (ct.includes('application/json')) {
    const json = (await request.json().catch(() => ({}))) as { token?: unknown };
    if (typeof json.token === 'string') token = json.token.trim();
  }

  if (!token) {
    return {
      status: 400,
      html: renderDeletionHtmlPage({
        title: 'Invalid Request',
        heading: 'Missing token',
        message: 'Confirmation token is required.',
      }),
    };
  }

  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const tokenHash = await sha256Hex(token);
  const docMeta = await getFirestoreDocWithMeta(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `${DELETION_COLLECTION}/${tokenHash}`,
    fetchFn,
  );

  if (!docMeta) {
    return {
      status: 404,
      html: renderDeletionHtmlPage({
        title: 'Not Found',
        heading: 'Confirmation link not found',
        message: 'This deletion request does not exist or has already been cleaned up.',
      }),
    };
  }

  const doc = docMeta.data as unknown as DeletionRequestDoc;
  if (doc.status === 'completed') {
    return {
      status: 200,
      html: renderDeletionHtmlPage({
        title: 'Account Deleted',
        heading: 'Account permanently deleted',
        message: 'Your StreamZ account and associated records have been deleted.',
        done: true,
      }),
    };
  }

  if (doc.status === 'processing') {
    return {
      status: 409,
      html: renderDeletionHtmlPage({
        title: 'Deletion In Progress',
        heading: 'Deletion already in progress',
        message:
          'Your account deletion is being processed. Wait a moment, then open the confirmation link again to check the result.',
      }),
    };
  }

  if (doc.status !== 'pending' || Number(doc.expiresAt ?? 0) < Date.now()) {
    return {
      status: 410,
      html: renderDeletionHtmlPage({
        title: 'Expired',
        heading: 'Confirmation link expired',
        message: 'This deletion link is no longer active. Request a new one from StreamZ Settings.',
      }),
    };
  }

  // Claim the request as 'processing' first. It is only marked 'completed'
  // after both the Firestore records and the Firebase Auth account are gone,
  // so a failure below can revert it to 'pending' and the same link can be
  // retried instead of falsely reporting the account as already deleted.
  const claimed = await patchFirestoreDocPrecondition(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    `${DELETION_COLLECTION}/${tokenHash}`,
    { status: 'processing', completedAt: null },
    { updateTime: docMeta.updateTime },
    fetchFn,
  );

  if (!claimed) {
    return {
      status: 409,
      html: renderDeletionHtmlPage({
        title: 'Deletion In Progress',
        heading: 'Deletion already in progress',
        message:
          'Your account deletion is already being processed. Wait a moment, then open the confirmation link again to check the result.',
      }),
    };
  }

  try {
    // Fetch the Identity Toolkit token up front so a token failure aborts
    // before anything is deleted.
    const identityToken = await getIdentityToolkitAccessToken(env, fetchFn);

    // Firestore records first, Auth account last: if anything fails, the
    // user can still sign in and request a fresh link if this one is lost.
    // Every step is idempotent, so retrying the same link is safe.
    await Promise.all([
      deleteCollectionDocsForUid(env.FIREBASE_PROJECT_ID, accessToken, 'devices', doc.uid, fetchFn),
      deleteCollectionDocsForUid(
        env.FIREBASE_PROJECT_ID,
        accessToken,
        'userDailyStats',
        doc.uid,
        fetchFn,
      ),
      deleteCollectionDocsForUid(
        env.FIREBASE_PROJECT_ID,
        accessToken,
        'watchSessions',
        doc.uid,
        fetchFn,
      ),
    ]);
    await deleteUserAiConversations(env.FIREBASE_PROJECT_ID, accessToken, doc.uid, fetchFn);
    await deleteFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      `users/${encodeURIComponent(doc.uid)}`,
      fetchFn,
    );
    await deleteFirebaseAuthAccount(env.FIREBASE_PROJECT_ID, identityToken, doc.uid, fetchFn);

    await patchFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      `${DELETION_COLLECTION}/${tokenHash}`,
      { status: 'completed', completedAt: Date.now() },
      fetchFn,
    );
  } catch (err) {
    console.error('[worker] account deletion failed; reverting request to pending:', err);
    let reverted = true;
    try {
      await patchFirestoreDoc(
        env.FIREBASE_PROJECT_ID,
        accessToken,
        `${DELETION_COLLECTION}/${tokenHash}`,
        {
          status: 'pending',
          completedAt: null,
          // The user confirmed in time; a server-side failure should not
          // burn the link, so give the retry a fresh confirmation window.
          expiresAt: Date.now() + TOKEN_TTL_MS,
        },
        fetchFn,
      );
    } catch (revertErr) {
      reverted = false;
      console.error('[worker] failed to revert account deletion request to pending:', revertErr);
    }
    return {
      status: 502,
      html: renderDeletionHtmlPage({
        title: 'Deletion Failed',
        heading: "Deletion didn't finish",
        message: reverted
          ? 'Something went wrong while deleting your account, so it has not been marked as deleted. Press the button below to try again with the same link.'
          : 'Something went wrong while deleting your account. Please try opening the confirmation link again in a moment, or request a new deletion link from StreamZ Settings.',
        actionToken: reverted ? token : undefined,
        email: doc.email,
      }),
    };
  }

  return {
    status: 200,
    html: renderDeletionHtmlPage({
      title: 'Account Deleted — StreamZ',
      heading: 'Account permanently deleted',
      message:
        'Your StreamZ account, profile, subscription links, and device records have been erased. Return to the StreamZ app and tap "I confirmed via email" to finish clearing this device.',
      done: true,
    }),
  };
}
